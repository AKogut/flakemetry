#!/usr/bin/env sh
# Take a consistent backup of a Flakemetry instance.
#
#   deploy/backup/backup.sh [destination-directory]
#
# Postgres is the system of record: the queue, every run, identity and score. Artifacts are
# mirrored too when object storage is configured, but they are the recoverable half — losing
# them costs screenshots, not intelligence.
set -eu
umask 077

DEST="${1:-./backups}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
COMPOSE="${FLAKEMETRY_COMPOSE:-docker compose}"
PG_SERVICE="${FLAKEMETRY_PG_SERVICE:-postgres}"
KEEP="${FLAKEMETRY_BACKUP_KEEP:-14}"

fail() {
  echo "backup: $1" >&2
  exit 1
}

in_postgres() {
  $COMPOSE exec -T "$PG_SERVICE" "$@"
}

case "$KEEP" in
  *[!0-9]*) fail "FLAKEMETRY_BACKUP_KEEP is the number of dumps to keep, not '$KEEP'" ;;
esac
[ "$KEEP" -ge 1 ] || fail "FLAKEMETRY_BACKUP_KEEP=$KEEP would delete the dump it just took"

PG_USER="${POSTGRES_USER:-$(in_postgres sh -c 'echo "${POSTGRES_USER:-flakemetry}"' </dev/null)}"
PG_DB="${POSTGRES_DB:-$(in_postgres sh -c 'echo "${POSTGRES_DB:-flakemetry}"' </dev/null)}"

mkdir -p "$DEST"
DUMP="$DEST/flakemetry-$STAMP.dump"
PARTIAL="$DUMP.partial"
find "$DEST/" -maxdepth 1 -name 'flakemetry-*.dump.partial' -mtime +0 -exec rm -f {} +

trap 'rm -f "$PARTIAL"' EXIT
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Custom format, not plain SQL: it restores selectively, in parallel, and refuses to load
# into a schema it does not match — a plain dump will happily half-apply.
in_postgres pg_dump -U "$PG_USER" -d "$PG_DB" --format=custom --no-owner </dev/null > "$PARTIAL" ||
  fail "pg_dump did not finish, nothing was kept"

SIZE="$(wc -c < "$PARTIAL" | tr -d ' ')"
[ "$SIZE" -ge 1000 ] ||
  fail "refusing a $SIZE byte dump — pg_dump did not produce a database"

in_postgres pg_restore --file=/dev/null < "$PARTIAL" ||
  fail "pg_restore cannot read the dump to its end, nothing was kept"

mv "$PARTIAL" "$DUMP"
echo "backup: wrote $DUMP ($SIZE bytes)"

# Rotation is deliberate rather than infinite: a disk that fills is an outage, and the
# oldest dump is the least useful thing on it.
DAY='[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]'
TIME='[0-9][0-9][0-9][0-9][0-9][0-9]'
find "$DEST/" -maxdepth 1 -name "flakemetry-${DAY}T${TIME}Z.dump" ! -name "${DUMP##*/}" |
  sort -r | tail -n "+$KEEP" | while IFS= read -r old; do
  echo "backup: rotating out $old"
  rm -f "$old"
done

if [ -n "${FLAKEMETRY_BACKUP_MIRROR:-}" ]; then
  MC_SERVICE="${FLAKEMETRY_MC_SERVICE:-createbuckets}"
  BUCKET="${FLAKEMETRY_S3_BUCKET:-${S3_BUCKET:-}}"
  mkdir -p "$FLAKEMETRY_BACKUP_MIRROR"
  MIRROR="$(cd "$FLAKEMETRY_BACKUP_MIRROR" && pwd)"
  echo "backup: mirroring artifacts to $MIRROR"
  $COMPOSE run --rm -T -v "$MIRROR:/mirror" -e "MIRROR_BUCKET=$BUCKET" --entrypoint /bin/sh \
    "$MC_SERVICE" -c \
    'BUCKET="${MIRROR_BUCKET:-${S3_BUCKET:-flakemetry-artifacts}}"
     echo "backup: the bucket is $BUCKET"
     mc alias set local http://minio:9000 "$MINIO_ROOT_USER" "$MINIO_ROOT_PASSWORD" >/dev/null &&
     mc mirror --overwrite "local/$BUCKET" /mirror' </dev/null
fi
