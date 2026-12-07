#!/usr/bin/env bash
# REEA-1845 — keep the /api/catalog/stats memo warm on the ACTIVE app slot.
#
# That endpoint is a reporting read: a cold computation scans `offers` and
# `images` many times (8.7 s measured on the live box). The route serves a 60 s
# memo and answers its last payload while it refreshes, so a shopper/admin call
# is fast — except the first one after an app restart, which has no payload to
# serve. This timer computes it ahead of that call (every 5 minutes), so the
# memo is populated whenever the process is up.
#
# Loopback only, same slot resolution as health-probe.sh: the active slot's port
# comes from the deploy state, so the warm follows a switch instead of warming
# an idle slot.
set -euo pipefail

TAG_FILE=/etc/reemco/image-tag.env
ACTIVE=$(sed -n 's/^REEMCO_ACTIVE_SLOT=//p' "$TAG_FILE" 2>/dev/null | tail -1 || true)
case "$ACTIVE" in
  app_green) PORT=3001 ;;
  app) PORT=3000 ;;
  *)
    echo "stats-warm: no REEMCO_ACTIVE_SLOT in $TAG_FILE; falling back to the blue slot" >&2
    PORT=3000
    ACTIVE="app"
    ;;
esac

curl -fsS -m 180 -o /dev/null \
  -w "stats-warm %{http_code} in %{time_total}s (slot ${ACTIVE} port ${PORT})\n" \
  "http://127.0.0.1:${PORT}/api/catalog/stats"
