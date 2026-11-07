#!/usr/bin/env bash
#
# Postgres backup for the single-VPS deployment (docs/DECISIONS.md §3).
#
# A Docker volume on the same disk is not a backup. This dumps the control-plane
# database to a directory you can copy off the box, and prunes old dumps.
#
#   ./backup.sh                      # dump to ./backups
#   BACKUP_DIR=/srv/backups ./backup.sh
#   BACKUP_KEEP_DAYS=30 ./backup.sh
#
# Run it from a systemd timer or cron, for example:
#   15 3 * * * cd /opt/h1bot/deploy && ./backup.sh >> /var/log/h1bot-backup.log 2>&1
#
# Restore (forward-only migrations mean this is the only rollback):
#   docker compose -f docker-compose.yml exec -T postgres \
#     pg_restore -U h1bot -d h1bot --clean --if-exists < backups/<file>.dump
#
# The dump is in Postgres' custom format: compressed, restorable in parallel, and
# it carries the schema version so a restore can be followed by `run --rm migrate`.

set -euo pipefail

cd "$(dirname "$0")"

BACKUP_DIR="${BACKUP_DIR:-./backups}"
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FILE="${BACKUP_DIR}/h1bot-${STAMP}.dump"

if ! command -v docker > /dev/null 2>&1; then
  echo "docker is required" >&2
  exit 1
fi

if [ ! -f .env ]; then
  echo "deploy/.env is missing (copy .env.example and fill it in)" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"

# `-T` is required: without it the exec attaches a TTY and pg_dump output is
# mangled. The password comes from the container's own environment, so it never
# appears in this script's argv.
if ! docker compose -f docker-compose.yml exec -T postgres \
  pg_dump -U h1bot -d h1bot --format=custom --no-owner --no-acl > "$FILE"; then
  rm -f "$FILE"
  echo "pg_dump failed; no backup written" >&2
  exit 1
fi

if [ ! -s "$FILE" ]; then
  rm -f "$FILE"
  echo "pg_dump produced an empty file; no backup written" >&2
  exit 1
fi

SIZE="$(wc -c < "$FILE" | tr -d ' ')"
echo "backup written: ${FILE} (${SIZE} bytes)"

# Prune dumps older than the retention window. `-mtime +N` is whole days, which
# is what a daily timer wants.
find "$BACKUP_DIR" -maxdepth 1 -name 'h1bot-*.dump' -type f -mtime "+${BACKUP_KEEP_DAYS}" -print -delete

# A backup that has only ever existed on this disk is not a backup.
if [ -n "${BACKUP_REMOTE:-}" ]; then
  if ! command -v rsync > /dev/null 2>&1; then
    echo "BACKUP_REMOTE is set but rsync is not installed" >&2
    exit 1
  fi
  rsync -a "$FILE" "$BACKUP_REMOTE"/
  echo "backup copied to ${BACKUP_REMOTE}"
else
  echo "warning: BACKUP_REMOTE is unset — copy ${BACKUP_DIR} off this host" >&2
fi
