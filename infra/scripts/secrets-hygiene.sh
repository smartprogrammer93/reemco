#!/usr/bin/env bash
# REEA-1086 F8 / REEA-1550 — secrets-hygiene assertion for the on-box config dir.
#
#   infra/scripts/secrets-hygiene.sh [etc-dir]     (default /etc/reemco)
#
# verify.sh step 5 calls this on every deploy/rollback. It fails closed when:
#   * release.env still carries a `REEMCO_KV_TOKEN=` line — the KV REST surface
#     is dead (the app talks to Valkey over RESP via REDIS_URL from
#     compose.prod.yml) so the line is dead credential material; and
#   * a hand-made ENV backup matching `*.env.bak-*` remains in the dir — those
#     copies keep the old KV URL/token alive on disk and have no consumer
#     (deploy.sh/rollback.sh read release.env + image-tag*.env only).
#
# REEA-1550: the glob is deliberately narrowed to env backups. A non-env backup
# (e.g. NOTES.md.bak-1539 from a notes compaction) is NOT a stale env copy and
# must never fail a deploy — that is exactly how REEA-1542 was rolled back for a
# non-secret reason. NOTES.md backups belong in /var/backups/reemco/; when one is
# found here it is reported as an advisory, not a failure.
#
# Exit 0 = clean (or release.env unreadable -> skipped); 1 = hygiene violation.
set -uo pipefail

DIR="${1:-/etc/reemco}"

# verify.sh runs as root from deploy.sh; the on-box manual path may run as the
# `ubuntu`/`deploy` user. Only escalate when the file is not readable as-is, so
# a temp-dir fixture test needs no sudo at all.
SUDO=""
if [ "$(id -u)" -ne 0 ] && [ ! -r "$DIR/release.env" ]; then
  SUDO="sudo -n"
fi

fail() {
  echo "FAIL secrets hygiene: $*" >&2
  exit 1
}

if ! $SUDO test -r "$DIR/release.env"; then
  echo "secrets hygiene: skipped (cannot read $DIR/release.env)"
  exit 0
fi

$SUDO grep -q '^REEMCO_KV_TOKEN=' "$DIR/release.env" 2>/dev/null \
  && fail "dead REEMCO_KV_TOKEN present in $DIR/release.env"

# Env backups only. `*.env.bak-*` covers app.env / release.env / backup.env /
# image-tag.env copies; NOTES.md.bak-* and any other non-env backup is ignored.
STALE_BAKS=$($SUDO ls -d "$DIR"/*.env.bak-* 2>/dev/null || true)
[ -z "$STALE_BAKS" ] || fail "stale env backups present in $DIR: $STALE_BAKS"

# Advisory only (never fails): a notes backup parked here means the convention
# drifted; the deploy must not be refused for it.
NOTES_BAKS=$($SUDO ls -d "$DIR"/NOTES.md.bak-* 2>/dev/null || true)
[ -z "$NOTES_BAKS" ] \
  || echo "secrets hygiene: ignoring non-env backup(s) in $DIR: $NOTES_BAKS (notes backups belong in /var/backups/reemco/)"

echo "secrets hygiene OK in $DIR (no dead REEMCO_KV_TOKEN, no stale *.env.bak-*)"
