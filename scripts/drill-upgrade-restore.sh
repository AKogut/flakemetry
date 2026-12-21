#!/usr/bin/env bash
set -euo pipefail

[ "$#" -gt 0 ] || { echo "usage: drill-upgrade-restore.sh <image tag of an older release>..." >&2; exit 2; }

cd "$(dirname "$0")/.."

CURRENT=drill
WORKDIR="$(mktemp -d)"
SETTINGS="$WORKDIR/settings"
printf '%s\n' POSTGRES_USER=drill_user POSTGRES_DB=drill_db S3_BUCKET=drill-artifacts > "$SETTINGS"
export FLAKEMETRY_COMPOSE="docker compose -p flakemetry-drill -f deploy/compose/docker-compose.yml --env-file $SETTINGS"
export WEB_DOMAIN=web.localhost API_DOMAIN=api.localhost ARTIFACTS_DOMAIN=artifacts.localhost
export AUTH_SECRET=drill AUTH_GITHUB_ID=drill AUTH_GITHUB_SECRET=drill
export POSTGRES_PASSWORD=drill MINIO_ROOT_USER=flakemetry MINIO_ROOT_PASSWORD=flakemetry-drill

compose() {
  $FLAKEMETRY_COMPOSE "$@"
}

sql() {
  compose exec -T postgres psql -U drill_user -d drill_db -qtAc "$1" </dev/null
}

fail() {
  echo "::error::$1"
  compose ps -a
  compose logs --tail 60
  exit 1
}

clean_up() {
  compose down -v >/dev/null 2>&1 || true
  rm -rf "$WORKDIR"
}

serves() {
  compose exec -T api wget -qO- http://127.0.0.1:4000/health </dev/null >/dev/null 2>&1 &&
    compose exec -T web wget -qO- http://127.0.0.1:3000/health </dev/null >/dev/null 2>&1 &&
    [ -n "$(compose ps --status running --quiet worker)" ]
}

wait_until_it_serves() {
  for _ in $(seq 1 90); do
    if serves; then return; fi
    sleep 2
  done
  fail "$1: the api, the worker and the dashboard are not all up"
}

start_empty() {
  export FLAKEMETRY_IMAGE_TAG="$1"
  compose down -v
  compose up -d --no-build api worker web
  wait_until_it_serves "$1"
}

rows() {
  sh deploy/backup/verify.sh | grep -v migrations:
}

migrations() {
  sql 'select count(*) from _prisma_migrations where finished_at is not null'
}

dump_into() {
  rm -rf "$1"
  sh deploy/backup/backup.sh "$1" >&2
  find "$1" -name '*.dump'
}

in_the_store() {
  compose run --rm -T "${@:2}" --entrypoint /bin/sh createbuckets -c "
    mc alias set local http://minio:9000 \"\$MINIO_ROOT_USER\" \"\$MINIO_ROOT_PASSWORD\" >/dev/null && $1" </dev/null
}

mirror_holds_the_artifact() {
  in_the_store 'echo drill | mc pipe local/drill-artifacts/org/marker.txt'
  FLAKEMETRY_BACKUP_MIRROR="$WORKDIR/mirror" sh deploy/backup/backup.sh "$WORKDIR/mirrored" ||
    fail 'the artifacts were not mirrored'
  grep -qx drill "$WORKDIR/mirror/org/marker.txt" || fail 'the mirror does not hold the artifact'
  in_the_store 'rm -rf /work/mirror' -v "$WORKDIR:/work"
}

restore_must_fail() {
  rows > "$WORKDIR/rows-before-failure"
  if sh deploy/backup/restore.sh "$2"; then fail "$1: the restore said it worked"; fi
  wait_until_it_serves "$1"
  rows | diff "$WORKDIR/rows-before-failure" - || fail "$1: the failed restore changed the database"
  [ "$(sql "select count(*) from org where name = 'Written after the dump'")" = 1 ] ||
    fail "$1: the failed restore replaced the database"
  [ "$(sql "select count(*) from pg_database where datname ~ '^(restoring|replaced)_'")" = 0 ] ||
    fail "$1: the failed restore left its copy behind"
  echo "$1: the database and the services are as they were"
}

trap clean_up EXIT
trap 'exit 130' INT TERM

shipped="$(find packages/db/prisma/migrations -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')"
behind=0

FLAKEMETRY_IMAGE_TAG="$CURRENT" compose build migrate api worker web

for release in "$@"; do
  echo "=== $release into this version"
  FLAKEMETRY_IMAGE_TAG="$release" compose pull --quiet migrate api worker web
  start_empty "$release"
  compose run --rm -T --no-deps migrate sh -c 'corepack pnpm exec tsx prisma/seed.ts' </dev/null
  sql "insert into org (id, name, slug) values (gen_random_uuid(), 'Upgrade drill', 'upgrade-drill')"
  rows | tee "$WORKDIR/rows"
  applied="$(migrations)"
  [ "$applied" -ge "$shipped" ] || behind=$((behind + 1))
  dump="$(dump_into "$WORKDIR/backups")"

  start_empty "$CURRENT"
  [ "$(sql 'select count(*) from org')" = 0 ] || fail "$release: the old rows survived the new volume"
  sh deploy/backup/restore.sh "$dump"
  wait_until_it_serves "$release"
  rows | diff "$WORKDIR/rows" - || fail "$release: rows differ after the restore"
  [ "$(sql "select count(*) from org where name = 'Upgrade drill'")" = 1 ] ||
    fail "$release: the marker is not back"
  [ "$(migrations)" = "$shipped" ] || fail "$release: not every migration ran on the restored database"
  echo "$release: restored, migrations $applied -> $shipped"
done

[ "$behind" -gt 0 ] || fail "every release given has all the migrations of this version, so nothing was upgraded"

sql "insert into org (id, name, slug) values (gen_random_uuid(), 'Written after the dump', 'after-the-dump')"
head -c "$(($(wc -c < "$dump") / 2))" "$dump" > "$WORKDIR/cut.dump"
restore_must_fail 'a dump that was cut short' "$WORKDIR/cut.dump"

sql "insert into _prisma_migrations (id, checksum, migration_name, started_at) values ('half', 'half', '29990101000000_half_done', now())"
unfinished="$(dump_into "$WORKDIR/unfinished")"
sql "delete from _prisma_migrations where id = 'half'"
restore_must_fail 'a dump whose migrations fail' "$unfinished"

mirror_holds_the_artifact

compose stop postgres
if sh deploy/backup/verify.sh; then fail 'verify.sh counted the rows of a database that is stopped'; fi
