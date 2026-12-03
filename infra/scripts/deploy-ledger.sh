#!/usr/bin/env bash
# REEA-1291 — the deploy provenance ledger writer.
#
# WHY: /api/health says WHICH build is live, never WHEN it went live, so a QA
# verdict could silently stop describing the served head after a later deploy
# (REEA-1272 PASSed on 7c42e831, then REEA-1280 served a62b750). GET
# /api/deploys reads this ledger; QA answers "was the head stable from X to Y?"
# from it. The ledger is only as honest as its writer, so this script is the
# SINGLE writer, called from the deploy path at the exact moment of a switch —
# never from a request, never per user.
#
#   deploy-ledger.sh record --stamp <sha> --slot <app|app_green> \
#       --mode <deploy|rollback|reconcile|observed> --event <served|reverted|reconciled|observed> \
#       [--run-id <github run id>] [--from <outgoing sha>]
#
# REEA-1336 — `--from` records the OUTGOING stamp beside the incoming one, so
# one ledger row is the complete transition (outgoing -> incoming + timestamp)
# the deploy-cadence rule requires. deploy.sh always passes it: the currently
# served tag for a deploy, the failed tag for a revert, and the ledger head for
# a reconcile. Absent (a first deploy, or a pre-REEA-1336 row) it is null.
#   deploy-ledger.sh head-stamp          # newest recorded stamp, empty if none
#   deploy-ledger.sh path                # absolute path of the ledger file
#   deploy-ledger.sh show                # the raw ledger document
#
# REEA-1392 — the SIBLING defect: a failed deploy attempt was invisible. Two
# runs (46275060619, 46284179592) failed the page-weight gate, /api/deploys
# reported a healthy `qa_window: closed`, and nothing said why the head did not
# move; the cause existed only in GitHub Actions logs and cost five hours. This
# writer now also records the LAST DEPLOY ATTEMPT in the same ledger volume:
#
#   deploy-ledger.sh record-attempt --run-id <id> --head-sha <sha> \
#       --outcome <success|failed|cancelled> [--failed-step <name>] \
#       [--gate <name>] [--measured <bytes>] [--budget <bytes>] [--detail <text>]
#   deploy-ledger.sh attempt             # the last attempt document
#   deploy-ledger.sh attempt-path        # absolute path of last-attempt.json
#
# `/api/deploys` publishes it as `last_attempt` plus `deploy_blocked` and
# `deploy_blocked_reason` when the outcome is not success, so "why did the last
# deploy not land?" is answered from the ledger instead of from CI logs.
#
# Storage: <ledger volume mountpoint>/deploys.json, the durable `ledger` docker
# volume mounted read-only into the app at /data/ledger (compose.prod.yml). It
# is in backup.sh's path set. Retention: newest 50 transitions; older rows are
# dropped on append. The app reads the same file; it never writes. The last
# attempt lives beside it as last-attempt.json.
#
# Idempotency: appending the stamp that is already the newest transition is a
# no-op (a same-tag reconcile or a repeated probe cannot inflate the ledger).
# Concurrent writers are serialised with flock. Every write is tmp+rename, so a
# reader never sees a half-written document.
#
# Least privilege: needs the docker CLI (volume inspect) and jq; writes only
# inside the ledger volume and /var/lock. No secrets are read or logged.
set -euo pipefail

VOLUME=reemco_ledger
FILE_NAME=deploys.json
ATTEMPT_FILE_NAME=last-attempt.json
MAX_ENTRIES=50
LOCK=/var/lock/reemco-deploy-ledger.lock
# Local/test override only (production never sets it): point the writer at an
# explicit file instead of resolving the docker volume. The app side has its own
# override (REEMCO_DEPLOY_LEDGER_DIR).
LEDGER_FILE_OVERRIDE=${REEMCO_DEPLOY_LEDGER_FILE:-}

die() { echo "deploy-ledger.sh: $*" >&2; exit 1; }

ledger_dir() {
  if [ -n "$LEDGER_FILE_OVERRIDE" ]; then
    dirname "$LEDGER_FILE_OVERRIDE"
    return 0
  fi
  local mp=""
  mp=$(docker volume inspect "$VOLUME" --format '{{.Mountpoint}}' 2>/dev/null || true)
  # Fallback keeps a read useful before the volume exists (first deploy).
  [ -n "$mp" ] || mp="/var/lib/docker/volumes/${VOLUME}/_data"
  printf '%s' "$mp"
}

ledger_file() {
  if [ -n "$LEDGER_FILE_OVERRIDE" ]; then
    printf '%s' "$LEDGER_FILE_OVERRIDE"
    return 0
  fi
  printf '%s/%s' "$(ledger_dir)" "$FILE_NAME"
}

attempt_file() { printf '%s/%s' "$(ledger_dir)" "$ATTEMPT_FILE_NAME"; }

cmd_path() { ledger_file; }
cmd_attempt_path() { attempt_file; }

cmd_show() {
  local file
  file=$(ledger_file)
  if [ -f "$file" ]; then cat "$file"; else printf '{"version":1,"entries":[]}\n'; fi
}

# Newest recorded stamp, empty when the ledger has none (or is unreadable).
cmd_head_stamp() {
  local file
  file=$(ledger_file)
  [ -f "$file" ] || return 0
  jq -r '(.entries // [])[0].stamp // empty' "$file" 2>/dev/null || true
}

# REEA-1392 — the last deploy attempt, or an empty skeleton when none is
# recorded yet (so /api/deploys can say "no attempt" instead of guessing).
cmd_attempt() {
  local file
  file=$(attempt_file)
  if [ -f "$file" ]; then cat "$file"; else printf '{"version":1,"attempts":[]}\n'; fi
}

# cmd_record_attempt — write the last deploy attempt at the point of failure
# (and on success), so a blocked deploy is visible from /api/deploys rather
# than only in CI logs. Best-effort by contract: the caller treats a failure
# here as a warning, never as a reason to change the deploy outcome.
cmd_record_attempt() {
  local run_id="" head_sha="" outcome="" failed_step="" gate="" measured="" budget="" detail=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --run-id) run_id="${2:-}"; shift 2 ;;
      --head-sha) head_sha="${2:-}"; shift 2 ;;
      --outcome) outcome="${2:-}"; shift 2 ;;
      --failed-step) failed_step="${2:-}"; shift 2 ;;
      --gate) gate="${2:-}"; shift 2 ;;
      --measured) measured="${2:-}"; shift 2 ;;
      --budget) budget="${2:-}"; shift 2 ;;
      --detail) detail="${2:-}"; shift 2 ;;
      *) die "record-attempt: unknown argument $1" ;;
    esac
  done
  case "$outcome" in success|failed|cancelled|deferred) : ;; *) die "record-attempt: --outcome '$outcome' must be success|failed|cancelled|deferred" ;; esac
  [ -n "$run_id" ] || die "record-attempt: --run-id is required"
  if [ -n "$head_sha" ]; then
    head_sha=$(printf '%s' "$head_sha" | tr 'A-F' 'a-f')
    printf '%s' "$head_sha" | grep -Eq '^[0-9a-f]{7,40}$' || die "record-attempt: --head-sha '$head_sha' is not a commit sha"
  fi
  # measured/budget are byte counts when present; reject a typo so the reason
  # string cannot publish a bogus comparison.
  local m_json="null" b_json="null"
  if [ -n "$measured" ]; then
    printf '%s' "$measured" | grep -Eq '^[0-9]+$' || die "record-attempt: --measured '$measured' is not a byte count"
    m_json="$measured"
  fi
  if [ -n "$budget" ]; then
    printf '%s' "$budget" | grep -Eq '^[0-9]+$' || die "record-attempt: --budget '$budget' is not a byte count"
    b_json="$budget"
  fi

  local file now tmp doc
  file=$(attempt_file)
  mkdir -p "$(dirname "$file")"
  exec 9>"$LOCK"
  flock -w 20 9 || { echo "deploy-ledger.sh: warning: could not lock $LOCK" >&2; }
  now=$(date -u +%FT%TZ)
  doc='{"version":1,"attempts":[]}'
  if [ -f "$file" ]; then doc=$(cat "$file" 2>/dev/null || echo '{"version":1,"attempts":[]}'); fi
  printf '%s' "$doc" | jq -e '(.attempts // []) | type == "array"' >/dev/null 2>&1 \
    || doc='{"version":1,"attempts":[]}'

  tmp=$(mktemp "${file}.XXXXXX")
  if ! jq -c \
      --arg run_id "$run_id" --arg head_sha "$head_sha" --arg outcome "$outcome" \
      --arg failed_step "$failed_step" --arg gate "$gate" --arg detail "$detail" \
      --arg recorded_at "$now" --argjson measured "$m_json" --argjson budget "$b_json" \
      --argjson max "$MAX_ENTRIES" '
      .version = 1
      | .updated_at = $recorded_at
      | .last_attempt = {
          run_id: $run_id,
          head_sha: (if $head_sha == "" then null else $head_sha end),
          outcome: $outcome,
          failed_step: (if $failed_step == "" then null else $failed_step end),
          gate: (if $gate == "" then null else $gate end),
          measured: $measured,
          budget: $budget,
          detail: (if $detail == "" then null else $detail end),
          recorded_at: $recorded_at
        }
      | .attempts = ([.last_attempt] + ((.attempts // []) | map(select(.run_id != null and .recorded_at != null))))
      | .attempts = .attempts[0:$max]' \
      <<<"$doc" >"$tmp"; then
    rm -f "$tmp"
    die "record-attempt: jq could not build the attempt document"
  fi
  chmod 0644 "$tmp"
  mv "$tmp" "$file"
  echo "deploy-ledger.sh: recorded attempt run=$run_id head=${head_sha:-unknown} outcome=$outcome${gate:+ gate=$gate} at $now -> $file"
}

cmd_record() {
  local stamp="" slot="" mode="" event="" run_id="manual" from_stamp=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --stamp) stamp="${2:-}"; shift 2 ;;
      --slot) slot="${2:-}"; shift 2 ;;
      --mode) mode="${2:-}"; shift 2 ;;
      --event) event="${2:-}"; shift 2 ;;
      --run-id) run_id="${2:-manual}"; shift 2 ;;
      --from) from_stamp="${2:-}"; shift 2 ;;
      *) die "record: unknown argument $1" ;;
    esac
  done
  stamp=$(printf '%s' "$stamp" | tr 'A-F' 'a-f')
  printf '%s' "$stamp" | grep -Eq '^[0-9a-f]{7,40}$' || die "record: --stamp '$stamp' is not a commit sha"
  # REEA-1336 — the outgoing stamp is optional (a first deploy has none), but a
  # value that is present must be a sha: a typo must not publish a bogus
  # transition to a QA reader.
  if [ -n "$from_stamp" ]; then
    from_stamp=$(printf '%s' "$from_stamp" | tr 'A-F' 'a-f')
    printf '%s' "$from_stamp" | grep -Eq '^[0-9a-f]{7,40}$' || die "record: --from '$from_stamp' is not a commit sha"
  fi
  case "$slot" in app|app_green|"") : ;; *) die "record: --slot '$slot' must be app or app_green" ;; esac
  [ -n "$mode" ] || die "record: --mode is required"
  [ -n "$event" ] || die "record: --event is required"

  local file now tmp doc
  file=$(ledger_file)
  mkdir -p "$(dirname "$file")"

  # Serialise appends (deploy.sh, a rollback and the uptime probe can meet).
  exec 9>"$LOCK"
  flock -w 20 9 || { echo "deploy-ledger.sh: warning: could not lock $LOCK" >&2; }

  now=$(date -u +%FT%TZ)
  doc='{"version":1,"entries":[]}'
  if [ -f "$file" ]; then
    doc=$(cat "$file" 2>/dev/null || echo '{"version":1,"entries":[]}')
  fi
  # A corrupt ledger must not wedge the deploy: rebuild it rather than abort.
  printf '%s' "$doc" | jq -e '(.entries // []) | type == "array"' >/dev/null 2>&1 \
    || doc='{"version":1,"entries":[]}'

  # Idempotent: the same stamp is already the newest transition.
  if [ "$(printf '%s' "$doc" | jq -r '(.entries // [])[0].stamp // empty' 2>/dev/null || true)" = "$stamp" ]; then
    echo "deploy-ledger.sh: $stamp already recorded as the newest transition (no-op)"
    return 0
  fi

  tmp=$(mktemp "${file}.XXXXXX")
  if ! jq -c \
      --arg stamp "$stamp" \
      --arg served_at "$now" \
      --arg slot "$slot" \
      --arg mode "$mode" \
      --arg event "$event" \
      --arg run_id "$run_id" \
      --arg previous_stamp "$from_stamp" \
      --argjson max "$MAX_ENTRIES" \
      '.version = 1
       | .updated_at = $served_at
       | .retention_max_entries = $max
       | .entries = ([{stamp:$stamp, served_at:$served_at, slot:$slot, mode:$mode, event:$event, run_id:$run_id, previous_stamp:(if $previous_stamp == "" then null else $previous_stamp end)}]
                     + ((.entries // []) | map(select(.stamp != null and .served_at != null))))
       | .entries = .entries[0:$max]' \
      <<<"$doc" >"$tmp"; then
    rm -f "$tmp"
    die "record: jq could not build the ledger document"
  fi
  chmod 0644 "$tmp"
  mv "$tmp" "$file"
  echo "deploy-ledger.sh: recorded ${from_stamp:-none} -> $stamp ($event/$mode, slot ${slot:-n/a}) at $now -> $file"
}

cmd="${1:-}"
[ $# -gt 0 ] && shift || true
case "$cmd" in
  record) cmd_record "$@" ;;
  record-attempt) cmd_record_attempt "$@" ;;
  head-stamp) cmd_head_stamp ;;
  attempt) cmd_attempt ;;
  attempt-path) cmd_attempt_path ;;
  path) cmd_path ;;
  show) cmd_show ;;
  ""|-h|--help)
    sed -n '2,40p' "$0"
    ;;
  *) die "unknown command '$cmd' (record|record-attempt|head-stamp|attempt|attempt-path|path|show)" ;;
esac
