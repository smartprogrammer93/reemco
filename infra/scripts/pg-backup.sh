#!/usr/bin/env bash
# P1.1 — nightly pg_dump of the catalog database, 7-day retention.
#
# Runs from reemco-pg-backup.timer at 22:30 UTC (01:30 AST), inside the plan's
# off-peak window (Kuwait night, 00:00-06:00 AST), so a dump never competes with
# serving or building. The dump lands in /var/backups/reemco/postgres, which
# backup.sh includes in its restic path set, so the same night's off-box backup
# carries it. This directory is the on-box copy, never the only copy.
#
# A dump is only rotated in when pg_dump exits 0 AND the gzip stream verifies: a
# failed night keeps yesterday's file and fails the unit instead of silently
# deleting good history.
set -euo pipefail

LOG=/var/log/reemco/pg-backup.log
DIR=/var/backups/reemco/postgres
CONTAINER=reemco-postgres-1
KEEP=7
log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$LOG"; }

install -d -m 0750 "$DIR"

[ -r /etc/reemco/db.env ] || { log "ERROR: /etc/reemco/db.env missing — no catalog credential"; exit 1; }
# shellcheck disable=SC1091
. /etc/reemco/db.env
: "${REEMCO_DB_PASSWORD:?db.env must set REEMCO_DB_PASSWORD}"

docker inspect "$CONTAINER" >/dev/null 2>&1 \
  || { log "ERROR: $CONTAINER is not running — no dump taken"; exit 1; }

STAMP=$(date -u +%Y%m%dT%H%M%SZ)
TMP="$DIR/.reemco-$STAMP.sql.gz.tmp"
OUT="$DIR/reemco-$STAMP.sql.gz"

log "dump start -> $OUT"
if ! docker exec -e PGPASSWORD="$REEMCO_DB_PASSWORD" "$CONTAINER" \
    pg_dump -U reemco -d reemco --no-owner --clean --if-exists | gzip -c >"$TMP"; then
  rm -f "$TMP"
  log "ERROR: pg_dump failed — the previous dump is kept"
  exit 1
fi

if ! gzip -t "$TMP" >/dev/null 2>&1 || [ ! -s "$TMP" ]; then
  rm -f "$TMP"
  log "ERROR: dump is empty or not valid gzip — the previous dump is kept"
  exit 1
fi

mv "$TMP" "$OUT"
chmod 0640 "$OUT"
log "dump done bytes=$(stat -c%s "$OUT")"

# Retention: the timer is daily, so keep the newest 7 files. Delete only after
# tonight's dump verified.
removed=0
while IFS= read -r old; do
  rm -f "$old"
  removed=$((removed + 1))
done < <(ls -1t "$DIR"/reemco-*.sql.gz 2>/dev/null | tail -n +$((KEEP + 1)))
log "retention: kept $(ls -1 "$DIR"/reemco-*.sql.gz 2>/dev/null | wc -l), removed $removed (KEEP=$KEEP)"
