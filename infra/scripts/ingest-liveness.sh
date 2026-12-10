#!/usr/bin/env bash
# REEA-1919 — is the ingest worker actually alive?
#
#   ingest-liveness.sh [<restart-baseline>]
#
# Exit 0 with "ok …" when the worker is running, not unhealthy, and has not
# restarted since the baseline recorded at the last good deploy; exit 1 with the
# reason otherwise. A deploy must not treat State.Running as proof of life:
# Docker reports Running=true during a restart back-off, which is how a
# crash-looping worker sat under green deploys.
#
# The baseline is the RestartCount observed at the last successful check (line 3
# of /etc/reemco/ingest-source.sha). A restart newer than the start window
# (default 600 s) with a count above the baseline is a crash loop; an older
# restart is a one-off recovery and is reported ok so the caller can re-baseline.
set -uo pipefail

BASELINE=${1:-}
WINDOW=${INGEST_START_WINDOW_S:-600}

cid=$(docker ps -aq --filter "label=com.docker.compose.service=ingest" 2>/dev/null | head -1)
if [ -z "$cid" ]; then
  echo "not-running no ingest container"
  exit 1
fi

field() { docker inspect --format "$1" "$cid" 2>/dev/null || true; }
running=$(field '{{.State.Running}}')
health=$(field '{{if .State.Health}}{{.State.Health.Status}}{{end}}')
count=$(field '{{.RestartCount}}')
started=$(field '{{.State.StartedAt}}')
case "$count" in ''|*[!0-9]*) count=0 ;; esac

age=""
if [ -n "$started" ]; then
  started_s=$(date -d "$started" +%s 2>/dev/null || true)
  [ -n "$started_s" ] && age=$(( $(date +%s) - started_s ))
fi
summary="restarts=${count} health=${health:-none} started=${started:-unknown} age_s=${age:-unknown}"

if [ "$running" != "true" ]; then
  echo "not-running running=${running:-unknown} ${summary}"
  exit 1
fi
if [ "$health" = "unhealthy" ]; then
  echo "unhealthy ${summary}"
  exit 1
fi
case "$BASELINE" in
  ''|*[!0-9]*) : ;;
  *)
    if [ "$count" -gt "$BASELINE" ] && [ -n "$age" ] && [ "$age" -lt "$WINDOW" ]; then
      echo "crashloop baseline=${BASELINE} ${summary}"
      exit 1
    fi
    ;;
esac
echo "ok ${summary}"
exit 0
