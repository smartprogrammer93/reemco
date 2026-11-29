#!/usr/bin/env bash
# REEA-1336 — the QA pass window: make the served head stable for the duration
# of a verification pass.
#
# WHY: four production deploys landed on 2026-11-28 while QA passes were in
# flight (bf44986 -> f2e234f -> ba3afb8 -> 54cc0bd2). A verdict written against
# a head that moved is worthless, which is why the same first-card p75 gate was
# re-filed five times (REEA-1275 -> 1280 -> 1284 -> 1286 -> 1319) and why
# REEA-1316 had to be re-scoped to a moving stamp. QA verification is the
# company bottleneck; a moving head during a pass is the biggest waste of it.
#
# The cadence rule this file implements:
#   1. At most one production deploy per QA pass window. QA announces start/end
#      on the verify ticket; deploys land OUTSIDE that window.
#   2. Before each deploy the outgoing and incoming stamps + timestamps are
#      appended to the REEA-1291 ledger (deploy-ledger.sh --from records the
#      outgoing stamp) and the incoming stamp is posted on the verify ticket.
#   3. An unavoidable mid-pass deploy is announced on the verify ticket with
#      both stamps so the verdict can be scoped instead of invalidated.
#
# This script is the machine-readable half: `deploy.sh` refuses to switch the
# served head while a window is open (exit 3), except for a rollback (the
# safety valve must never be blocked) or an explicit `--force-cadence <reason>`.
# `check` answers the ticket's success condition from the ledger alone: "no
# /api/deploys entry between this pass's start and end stamps".
#
#   qa-window.sh open --ticket <REEA-NNNN> [--stamp <sha>] [--owner <name>] [--note <text>]
#   qa-window.sh close [--ticket <REEA-NNNN>] [--note <text>]
#   qa-window.sh status            # current window as JSON (state closed when none)
#   qa-window.sh is-open           # exit 0 = open (deploy guard), 1 = closed
#   qa-window.sh check --from <iso> --to <iso>   # no ledger entry inside the pass?
#   qa-window.sh show | path
#
# Storage: qa-window.json in the same durable `ledger` volume as deploys.json
# (mounted read-only into the app at /data/ledger, so GET /api/deploys can
# publish the window without a write on the request path). Written host-side
# only, tmp+rename, flock-serialised, newest 20 closed windows retained.
#
# Least privilege: needs the docker CLI (volume inspect) and jq; writes only
# inside the ledger volume and /var/lock. Reads no secrets.
set -euo pipefail

VOLUME=reemco_ledger
FILE_NAME=qa-window.json
DEPLOY_FILE_NAME=deploys.json
MAX_WINDOWS=20
LOCK=/var/lock/reemco-qa-window.lock
# Local/test override only (production never sets it): point the writer at an
# explicit directory instead of resolving the docker volume.
DIR_OVERRIDE=${REEMCO_DEPLOY_LEDGER_DIR:-}

die() { echo "qa-window.sh: $*" >&2; exit 1; }

ledger_dir() {
  if [ -n "$DIR_OVERRIDE" ]; then
    printf '%s' "$DIR_OVERRIDE"
    return 0
  fi
  local mp=""
  mp=$(docker volume inspect "$VOLUME" --format '{{.Mountpoint}}' 2>/dev/null || true)
  [ -n "$mp" ] || mp="/var/lib/docker/volumes/${VOLUME}/_data"
  printf '%s' "$mp"
}

window_file() { printf '%s/%s' "$(ledger_dir)" "$FILE_NAME"; }
deploy_file() { printf '%s/%s' "$(ledger_dir)" "$DEPLOY_FILE_NAME"; }

iso_now() { date -u +%FT%TZ; }

# read_doc — the current document, or an empty skeleton. A corrupt file is
# reported (not silently rebuilt) by `status`; the writers rebuild it, because
# a wedged deploy guard would be worse than a lost window record.
read_doc() {
  local file
  file=$(window_file)
  if [ -f "$file" ]; then cat "$file" 2>/dev/null || printf '{"version":1,"windows":[]}'; else printf '{"version":1,"windows":[]}'; fi
}

valid_doc() {
  printf '%s' "$1" | jq -e '(.windows // []) | type == "array"' >/dev/null 2>&1
}

write_doc() {
  local doc="$1" file tmp
  file=$(window_file)
  mkdir -p "$(dirname "$file")"
  tmp=$(mktemp "${file}.XXXXXX")
  printf '%s' "$doc" | jq -c '.' >"$tmp" || { rm -f "$tmp"; die "could not serialise the window document"; }
  chmod 0644 "$tmp"
  mv "$tmp" "$file"
}

lock() {
  exec 9>"$LOCK"
  flock -w 20 9 || echo "qa-window.sh: warning: could not lock $LOCK" >&2
}

cmd_path() { window_file; }

cmd_show() {
  local file doc
  file=$(window_file)
  if [ ! -f "$file" ]; then printf '{"version":1,"windows":[]}\n'; return 0; fi
  doc=$(cat "$file" 2>/dev/null || printf '{"version":1,"windows":[]}')
  valid_doc "$doc" || die "window document at $file is not valid JSON with a windows array"
  printf '%s\n' "$doc"
}

cmd_status() {
  local doc
  doc=$(read_doc)
  valid_doc "$doc" || die "window document is unreadable"
  printf '%s' "$doc" | jq -c '
    {
      state: ((.current.state // "closed") | if . == "open" then "open" else "closed" end),
      current: (
        if (.current.state // "closed") == "open" then
          { ticket: .current.ticket, stamp: .current.stamp, owner: .current.owner,
            started_at: .current.started_at, note: .current.note }
        else null end
      ),
      last_closed: ((.windows // [])[0] // null)
    }'
}

cmd_is_open() {
  local doc state
  doc=$(read_doc)
  valid_doc "$doc" || return 1
  state=$(printf '%s' "$doc" | jq -r '.current.state // "closed"')
  [ "$state" = "open" ]
}

cmd_open() {
  local ticket="" stamp="" owner="${QA_WINDOW_OWNER:-devops}" note=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --ticket) ticket="${2:-}"; shift 2 ;;
      --stamp) stamp="${2:-}"; shift 2 ;;
      --owner) owner="${2:-}"; shift 2 ;;
      --note) note="${2:-}"; shift 2 ;;
      *) die "open: unknown argument $1" ;;
    esac
  done
  [ -n "$ticket" ] || die "open: --ticket is required (the QA verify ticket, e.g. REEA-1300)"
  printf '%s' "$ticket" | grep -Eq '^[A-Z][A-Z0-9]*-[0-9]+$' || die "open: --ticket '$ticket' is not an issue identifier"
  if [ -n "$stamp" ]; then
    stamp=$(printf '%s' "$stamp" | tr 'A-F' 'a-f')
    printf '%s' "$stamp" | grep -Eq '^[0-9a-f]{7,40}$' || die "open: --stamp '$stamp' is not a commit sha"
  fi

  local doc current_ticket now
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  current_ticket=$(printf '%s' "$doc" | jq -r 'select(.current.state == "open") | .current.ticket // empty' 2>/dev/null || true)
  if [ -n "$current_ticket" ]; then
    [ "$current_ticket" = "$ticket" ] || die "a QA pass window is already open on $current_ticket — close it before opening one for $ticket"
    echo "qa-window.sh: $ticket is already open (no-op)"
    return 0
  fi

  now=$(iso_now)
  lock
  # Re-read under the lock: two opens must not both win.
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  if [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ]; then
    echo "qa-window.sh: $(printf '%s' "$doc" | jq -r '.current.ticket') is already open (no-op)"
    return 0
  fi
  doc=$(printf '%s' "$doc" | jq -c \
    --arg ticket "$ticket" --arg stamp "$stamp" --arg owner "$owner" \
    --arg started_at "$now" --arg note "$note" '
    .version = 1
    | .updated_at = $started_at
    | .current = {state:"open", ticket:$ticket, stamp:$stamp, owner:$owner,
                  started_at:$started_at, ended_at:null, note:$note}
    | .windows = (.windows // [])' <<<"$doc")
  write_doc "$doc"
  echo "qa-window.sh: opened QA pass window for $ticket at $now (served stamp ${stamp:-unrecorded}) — deploys are blocked until close"
}

cmd_close() {
  local ticket="" note=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --ticket) ticket="${2:-}"; shift 2 ;;
      --note) note="${2:-}"; shift 2 ;;
      *) die "close: unknown argument $1" ;;
    esac
  done

  local doc open_ticket now
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  open_ticket=$(printf '%s' "$doc" | jq -r 'select(.current.state == "open") | .current.ticket // empty' 2>/dev/null || true)
  if [ -z "$open_ticket" ]; then
    echo "qa-window.sh: no QA pass window is open (no-op)"
    return 0
  fi
  if [ -n "$ticket" ] && [ "$ticket" != "$open_ticket" ]; then
    die "the open window belongs to $open_ticket, not $ticket"
  fi

  now=$(iso_now)
  lock
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  if [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" != "open" ]; then
    echo "qa-window.sh: no QA pass window is open (no-op)"
    return 0
  fi
  doc=$(printf '%s' "$doc" | jq -c \
    --arg ended_at "$now" --arg note "$note" --argjson max "$MAX_WINDOWS" '
    .version = 1
    | .updated_at = $ended_at
    | .current.ended_at = $ended_at
    | .current.state = "closed"
    | (if $note != "" then .current.note = $note else . end)
    | .windows = ([.current] + ((.windows // []) | map(select(.ticket != null and .started_at != null))))
    | .windows = .windows[0:$max]
    | .retention_max_windows = $max' <<<"$doc")
  write_doc "$doc"
  echo "qa-window.sh: closed QA pass window for $open_ticket at $now — deploys may land"
}

# cmd_check --from <iso> --to <iso> — the ticket's success condition, read from
# the deploy ledger: is there any transition inside the pass window?
cmd_check() {
  local from="" to="" file doc
  while [ $# -gt 0 ]; do
    case "$1" in
      --from) from="${2:-}"; shift 2 ;;
      --to) to="${2:-}"; shift 2 ;;
      *) die "check: unknown argument $1" ;;
    esac
  done
  [ -n "$from" ] && [ -n "$to" ] || die "check: --from and --to are required (UTC ISO timestamps)"
  printf '%s' "$from" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' || die "check: --from '$from' is not an ISO-8601 UTC timestamp"
  printf '%s' "$to" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$' || die "check: --to '$to' is not an ISO-8601 UTC timestamp"
  [ "$from" \< "$to" ] || [ "$from" = "$to" ] || die "check: --from must not be after --to"

  file=$(deploy_file)
  [ -f "$file" ] || die "check: no deploy ledger at $file (no provenance to read)"
  doc=$(cat "$file" 2>/dev/null || true)
  printf '%s' "$doc" | jq -e '(.entries // []) | type == "array"' >/dev/null 2>&1 \
    || die "check: deploy ledger at $file is not valid JSON with an entries array"

  local hits head
  hits=$(printf '%s' "$doc" | jq -c \
    --arg from "$from" --arg to "$to" '
    [ (.entries // [])
      | map(select(.served_at != null and .stamp != null))
      | .[]
      | select((.served_at | fromdateiso8601) > ($from | fromdateiso8601))
      | select((.served_at | fromdateiso8601) <= ($to | fromdateiso8601))
      | {stamp, served_at, event, mode, run_id, previous_stamp}
    ]' 2>/dev/null) || die "check: could not evaluate the ledger timestamps"
  head=$(printf '%s' "$doc" | jq -r '(.entries // [])[0] | "\(.stamp // "unknown") served_at=\(.served_at // "unknown")"' 2>/dev/null || echo "unknown")

  echo "CADENCE CHECK: pass window $from .. $to"
  echo "ledger head: $head"
  if [ "$(printf '%s' "$hits" | jq 'length')" = "0" ]; then
    echo "STABLE: no deploy ledger entry between $from and $to — the served head did not move during this pass"
    exit 0
  fi
  echo "MOVED: $(printf '%s' "$hits" | jq 'length') ledger entry/entries inside the pass window:"
  printf '%s\n' "$hits" | jq -c '.[]'
  exit 1
}

cmd="${1:-}"
[ $# -gt 0 ] && shift || true
case "$cmd" in
  open) cmd_open "$@" ;;
  close) cmd_close "$@" ;;
  status) cmd_status "$@" ;;
  is-open) cmd_is_open "$@" ;;
  check) cmd_check "$@" ;;
  show) cmd_show "$@" ;;
  path) cmd_path ;;
  ""|-h|--help)
    sed -n '2,40p' "$0"
    ;;
  *) die "unknown command '$cmd' (open|close|status|is-open|check|show|path)" ;;
esac
