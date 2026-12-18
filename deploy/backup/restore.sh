#!/usr/bin/env sh
# Restore a Flakemetry instance from a dump taken by backup.sh.
#
#   deploy/backup/restore.sh ./backups/flakemetry-20260818T101500Z.dump
#
# This DROPS the current contents of the database. It is the recovery path, not a merge.
set -eu

DUMP="${1:?usage: restore.sh <dump-file>}"
COMPOSE="${FLAKEMETRY_COMPOSE:-docker compose}"
PG_SERVICE="${FLAKEMETRY_PG_SERVICE:-postgres}"

in_postgres() {
  $COMPOSE exec -T "$PG_SERVICE" "$@"
}

[ -f "$DUMP" ] || { echo "restore: no such dump: $DUMP" >&2; exit 1; }

PG_USER="${POSTGRES_USER:-$(in_postgres sh -c 'echo "${POSTGRES_USER:-flakemetry}"' </dev/null)}"
PG_DB="${POSTGRES_DB:-$(in_postgres sh -c 'echo "${POSTGRES_DB:-flakemetry}"' </dev/null)}"
RESTORING="restoring_$PG_DB"
REPLACED="replaced_$PG_DB"
RESERVE=restore-reserve.tmp

admin_sql() {
  in_postgres psql -U "$PG_USER" -d template1 -qtA -v ON_ERROR_STOP=1 \
    -v live="$PG_DB" -v restoring="$RESTORING" -v replaced="$REPLACED"
}

postgres_answers() {
  in_postgres pg_isready -q -U "$PG_USER" -d template1 </dev/null >/dev/null 2>&1
}

revive_postgres() {
  postgres_answers && return
  $COMPOSE restart "$PG_SERVICE"
  attempt=0
  until postgres_answers; do
    attempt=$((attempt + 1))
    [ "$attempt" -lt 300 ] || return 1
    sleep 1
  done
}

reserve_disk_space() {
  in_postgres sh -c "dd if=/dev/urandom of=\"\$PGDATA/$RESERVE\" bs=1048576 count=64 2>/dev/null" </dev/null
}

free_reserved_space() {
  $COMPOSE run --rm -T --no-deps --entrypoint sh "$PG_SERVICE" \
    -c "rm -f \"\$PGDATA/$RESERVE\"" </dev/null
}

drop_side_databases() {
  admin_sql <<'SQL'
SET client_min_messages = warning;
DROP DATABASE IF EXISTS :"restoring" WITH (FORCE);
DROP DATABASE IF EXISTS :"replaced" WITH (FORCE);
SQL
}

swap_databases() {
  admin_sql >/dev/null <<'SQL'
BEGIN;
SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname IN (:'live', :'restoring');
SELECT format('ALTER DATABASE %I RENAME TO %I', :'live', :'replaced')
WHERE EXISTS (SELECT FROM pg_database WHERE datname = :'live') \gexec
ALTER DATABASE :"restoring" RENAME TO :"live";
COMMIT;
SQL
}

swap_is_done() {
  [ "$STAGE" = swap ] &&
    [ "$(echo "SELECT count(*) FROM pg_database WHERE datname = :'restoring';" | admin_sql)" = 0 ]
}

start_services() {
  if [ "$1" = 0 ]; then
    $COMPOSE up -d api worker web
  else
    $COMPOSE start api worker web || $COMPOSE up -d api worker web
  fi
}

finish() {
  status=$?
  set +e
  trap - EXIT
  trap '' HUP INT TERM

  free_reserved_space
  revive_postgres

  if swap_is_done; then
    status=0
  else
    [ "$status" != 0 ] || status=1
    echo "restore: FAILED. $PG_DB is as it was before" >&2
  fi

  drop_side_databases ||
    echo "restore: could not drop $RESTORING and $REPLACED, the next restore will" >&2

  echo "restore: starting the services again"
  if ! start_services "$status"; then
    echo "restore: the services did not start, run: $COMPOSE up -d" >&2
    status=1
  fi

  [ "$status" != 0 ] || echo "restore: done — verify with deploy/backup/verify.sh"
  exit "$status"
}

trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

echo "restore: reading $DUMP to its end"
in_postgres pg_restore --file=/dev/null < "$DUMP" || {
  echo "restore: $DUMP is damaged or cut short. Nothing was changed" >&2
  exit 1
}

STAGE=load
trap finish EXIT
reserve_disk_space || {
  echo "restore: the disk of $PG_SERVICE has no room for a second copy of the database" >&2
  exit 1
}

# The api and worker hold connections and would write into a database being replaced under
# them. Postgres itself stays up — it is the thing being restored into.
echo "restore: stopping the services that write"
$COMPOSE stop api worker web || true

echo "restore: loading $DUMP next to the current database"
drop_side_databases
echo 'CREATE DATABASE :"restoring" TEMPLATE template0;' | admin_sql
in_postgres pg_restore -U "$PG_USER" -d "$RESTORING" --no-owner --exit-on-error < "$DUMP"

echo "restore: running the migrations of the installed version"
$COMPOSE run --rm -T --no-deps -e "RESTORING=$RESTORING" migrate sh -c '
  DATABASE_URL="$(node -p "
    const url = new URL(process.env.DATABASE_URL)
    url.pathname = process.env.RESTORING
    url.href
  ")" && export DATABASE_URL && corepack pnpm exec prisma migrate deploy' </dev/null

echo "restore: putting it in place of the current one"
STAGE=swap
swap_databases
