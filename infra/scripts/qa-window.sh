#!/usr/bin/env bash
# REEA-1336 / REEA-1392 — the QA pass window: make the served head stable for
# the duration of a verification pass, and never let a dead ticket freeze it.
#
# WHY: four production deploys landed on 2026-11-28 while QA passes were in
# flight (bf44986 -> f2e234f -> ba3afb8 -> 54cc0bd2). A verdict written against
# a head that moved is worthless, which is why the same first-card p75 gate was
# re-filed five times (REEA-1275 -> 1280 -> 1284 -> 1286 -> 1319) and why
# REEA-1316 had to be re-scoped to a moving stamp. QA verification is the
# company bottleneck; a moving head during a pass is the biggest waste of it.
#
# REEA-1392 — WHY A WINDOW CANNOT BE FOREVER. On 2026-11-29 the window opened on
# REEA-1376 at 12:15:48Z; REEA-1376 was `done` at 14:23Z, but nothing validated
# the window against ticket state, so it deferred EVERY deploy for 3.5 hours and
# parked a whole batch on origin/main. A window is now a LEASE, not a freeze:
#   * `open` records the owning ticket, its state, and an `expires_at` (default
#     60 min, override `--ttl-minutes` or `QA_WINDOW_TTL_MINUTES`);
#   * only `todo`/`in_progress` may open a window (a terminal ticket is refused);
#   * `state` records a ticket becoming `done`/`cancelled` and closes the window;
#   * `is-open`/`sweep` treat an open window whose ticket is terminal OR whose
#     lease expired as STALE: it logs `qa_window STALE (ticket=<id> terminal)`
#     and closes the window, so the deploy proceeds instead of deferring.
#   * `batch` records the announced batch ticket list; /api/deploys exposes
#     `batch_incomplete` so the deploy gate refuses a half-finished batch.
#   * REEA-1410 — readiness is COMMIT CONTAINMENT, not ticket status. Each batch
#     entry carries the named commits; the CI cadence job computes
#     `git merge-base --is-ancestor <commit> origin/main` and writes the verdict
#     here (`containment`). The app publishes `contained`/`head`/`missing_commits`
#     and the gate refuses only when a named commit is missing or unverified.
#     A non-terminal ticket is a close-out diagnostic, never a refusal.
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
# served head while a LIVE window is open (exit 3), except for a rollback (the
# safety valve must never be blocked) or an explicit `--force-cadence <reason>`.
# `check` answers the ticket's success condition from the ledger alone: "no
# /api/deploys entry between this pass's start and end stamps".
#
#   qa-window.sh open --ticket <REEA-NNNN> [--stamp <sha>] [--owner <name>]
#                     [--ticket-state todo|in_progress] [--ttl-minutes N]
#                     [--batch "REEA-1,REEA-2"] [--note <text>]
#   qa-window.sh close [--ticket <REEA-NNNN>] [--note <text>]
#   qa-window.sh state --ticket <REEA-NNNN> --state <todo|in_progress|in_review|blocked|done|cancelled>
#   qa-window.sh batch --tickets "REEA-1,REEA-2" [--state <state>]
#                     | --set "REEA-1=done" | --set "REEA-1=<sha>[,<sha>]"
#                     | --commits "REEA-1=<sha>[,<sha>]" | --clear
#   qa-window.sh containment --head <origin/main sha> [--file <json>]
#                     # writes the CI containment verdicts (stdin/file JSON)
#   qa-window.sh status            # current window as JSON (state closed when none)
#   qa-window.sh is-open           # exit 0 = live open window (deploy guard), 1 = closed/stale
#   qa-window.sh sweep             # close an orphaned/expired window, print status
#   qa-window.sh check --from <iso> --to <iso>   # no ledger entry inside the pass?
#   qa-window.sh show | path
#
# REEA-1626 — RELEASE-CANDIDATE FREEZE. A QA pass window holds the head for a
# verification pass; a Public-Readiness Gate SCORE holds the head for a release
# decision. The defect: report v12 was scored on 88c05ed and superseded before
# the CEO decision, v13 was scored on f84b3a68 and production moved through four
# more stamps before the decision could cite it. A score is only citable if the
# stamp it was measured on is still the served head when the decision is taken.
#
# A freeze is NOT a second gate: it is a second HOLD STATE in the same gate
# script, the same ledger volume, the same `deploy_gate` decision and the same
# deploy.sh refusal path. It is stricter and longer-lived than a pass window
# because its release condition is a report revision + a CEO decision, not a QA
# pass. Trigger: a Public-Readiness Gate score is commissioned on the served
# head. Release: the score revision is published against the frozen stamp AND
# the CEO release decision is recorded, then `freeze-close` re-attests the same
# stamp before it releases the hold. A freeze is still a LEASE (default 12 h,
# override with --ttl-minutes / RELEASE_FREEZE_TTL_MINUTES): an expired freeze
# is STALE and never defers a deploy forever.
#
#   qa-window.sh freeze-open --ticket <REEA-NNNN> --stamp <sha> [--owner <name>]
#                     [--ttl-minutes N] [--note <text>] [--attest-url <url>] [--no-attest]
#                     # attest /__commit.txt + /api/health + /api/deploys and pin the stamp
#   qa-window.sh freeze-close --stamp <sha> --report-revision <rev> --decision <text>
#                     [--note <text>] [--attest-url <url>] [--no-attest] [--force]
#                     # identity + live re-attestation must equal the frozen stamp
#   qa-window.sh freeze-hold --incoming <sha> [--run-id <id>] [--reason <text>]
#                     # record a refused/deferred pickup in the freeze ledger
#   qa-window.sh freeze-status       # current freeze as JSON (state closed when none)
#   qa-window.sh freeze-is-open      # exit 0 = live open freeze (deploy guard), 1 = closed/stale
#   qa-window.sh freeze-sweep        # close an expired freeze, print status
#
# REEA-1690 — GATE-READ PIN. A QA lease and a release freeze both hold the head;
# a third hold was missing: a REPORT/QA gate READ pinned to one stamp. On
# 2026-12-04 the report read was pinned to de574603/a61c7f67 while the head
# moved twice underneath it (17 serves / 5 rollbacks in 3 h 45 m). A pin is the
# same gate at a third hold state — same script, same ledger volume, same
# `deploy_gate` decision, same deploy.sh exit-3 refusal path — with a shorter
# lease (default 2 h) because a gate read is a bounded measurement, not a
# release decision. Release: the read is published against the pinned stamp and
# `pin-close` re-attests that the served head is still the pinned stamp; a moved
# head is recorded as `violated: true` and the close exits non-zero (a stale
# read must be re-scored, not silently closed).
#
#   qa-window.sh pin-open --ticket <REEA-NNNN> --stamp <sha> [--owner <name>]
#                     [--ttl-minutes N] [--note <text>] [--attest-url <url>] [--no-attest]
#                     # attest /__commit.txt + /api/health + /api/deploys and pin the stamp
#   qa-window.sh pin-close [--stamp <sha>] [--note <text>] [--attest-url <url>]
#                     [--no-attest] [--force]
#                     # re-attest: a moved head is a violated pin (exit 1 unless --force)
#   qa-window.sh pin-hold --incoming <sha> [--run-id <id>] [--reason <text>]
#                     # record a refused/deferred pickup in the pin ledger
#   qa-window.sh pin-status        # current pin as JSON (state closed when none)
#   qa-window.sh pin-is-open       # exit 0 = live open pin (deploy guard), 1 = closed/stale
#   qa-window.sh pin-sweep         # close an expired pin, print status
#
# Storage: qa-window.json and release-freeze.json in the same durable `ledger`
# volume as deploys.json (mounted read-only into the app at /data/ledger, so
# GET /api/deploys can publish both holds without a write on the request path).
# Written host-side only, tmp+rename, flock-serialised, newest 20 closed windows
# and newest 10 closed freezes retained; a freeze keeps its refused-pickup rows.
# REEA-1690 adds gate-read-pin.json in the same volume (newest 20 pins kept).
#
# Least privilege: needs the docker CLI (volume inspect) and jq; writes only
# inside the ledger volume and /var/lock. Reads no secrets.
set -euo pipefail

VOLUME=reemco_ledger
FILE_NAME=qa-window.json
DEPLOY_FILE_NAME=deploys.json
# REEA-1626 — the release-candidate freeze document, beside the window document.
FREEZE_FILE_NAME=release-freeze.json
# REEA-1690 — the gate-read pin document, beside the other two holds.
PIN_FILE_NAME=gate-read-pin.json
MAX_WINDOWS=20
MAX_FREEZES=10
MAX_HOLDS=50
MAX_PINS=20
LOCK=${REEMCO_QA_WINDOW_LOCK:-/var/lock/reemco-qa-window.lock}
# REEA-1392 — a window is a lease. The default is deliberately longer than any
# real QA pass and shorter than an afternoon: an orphaned window must cost
# minutes, not hours. Override per-open with --ttl-minutes.
DEFAULT_TTL_MINUTES=${QA_WINDOW_TTL_MINUTES:-60}
# REEA-1626 — a freeze must outlive a scoring pass plus the CEO decision, but it
# must not wedge a deploy overnight. 12 h is the documented ceiling; an expired
# freeze is STALE and never defers.
DEFAULT_FREEZE_TTL_MINUTES=${RELEASE_FREEZE_TTL_MINUTES:-720}
# REEA-1690 — a gate read is a bounded measurement, so its pin lease is short.
# 2 h is the documented ceiling; an expired pin is STALE and never defers.
DEFAULT_PIN_TTL_MINUTES=${GATE_READ_PIN_TTL_MINUTES:-120}
# REEA-1626 — the live surface the freeze attests. The app has no git checkout,
# so /__commit.txt + /api/health + /api/deploys are the served-head truth.
FREEZE_ATTEST_URL=${REEMCO_FREEZE_ATTEST_URL:-https://ns539626.ip-144-217-72.net}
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
freeze_file() { printf '%s/%s' "$(ledger_dir)" "$FREEZE_FILE_NAME"; }
pin_file() { printf '%s/%s' "$(ledger_dir)" "$PIN_FILE_NAME"; }

iso_now() { date -u +%FT%TZ; }
iso_after_minutes() { date -u -d "@$(( $(date -u +%s) + $1 * 60 ))" +%FT%TZ; }

# REEA-1392 — the ticket states that end a window's right to hold the head.
is_terminal_state() {
  case "$1" in done|cancelled) return 0 ;; *) return 1 ;; esac
}

valid_ticket_state() {
  case "$1" in todo|in_progress|in_review|blocked|done|cancelled) return 0 ;; *) return 1 ;; esac
}

# REEA-1410 — a commit sha in the same 7..40 hex form the app and ledger accept.
# A bash regex, not `printf | grep -q`: grep -q exits at the first match and
# closes the pipe, so under load the writer takes SIGPIPE (exit 141) and
# `set -o pipefail` turns a valid sha into a failed command.
valid_sha() {
  [[ "$1" =~ ^[0-9a-fA-F]{7,40}$ ]]
}

# parse_commits <csv> — a comma-separated commit list as a JSON array. Fails the
# whole command (not a subshell) on a malformed sha, lowercases, dedupes.
parse_commits() {
  local csv="$1" sha out=()
  while IFS= read -r sha; do
    [ -n "$sha" ] || continue
    valid_sha "$sha" || die "batch: '$sha' is not a commit sha"
    out+=("$(printf '%s' "$sha" | tr 'A-F' 'a-f')")
  done < <(printf '%s\n' "$csv" | tr ',' '\n' | sed 's/^ *//;s/ *$//')
  printf '%s\n' "${out[@]}" | jq -R -s -c 'split("\n") | map(select(length > 0)) | unique'
}

# batch_gate_json — REEA-1410: the commit-containment verdict read from the
# document on stdin. Readiness is the commit graph; `open_batch_tickets` is a
# close-out diagnostic and never sets batch_incomplete.
batch_gate_json() {
  jq -c '
    def named: [ (.batch // [])[] | select(((.commits // []) | length) > 0) ];
    named as $named
    | ($named
        | map(select(.contained == false)
              | ((.missing_commits // []) as $m
                 | if ($m | length) > 0 then $m else (.commits // []) end))
        | add // []) as $missing
    | ($named | map(select(.contained == null) | .ticket) | unique) as $unverified
    | ($named | map(.head // empty) | first // null) as $head
    | ([ (.batch // [])[]
         | select((.state // "in_progress") != "done" and (.state // "in_progress") != "cancelled")
         | .ticket ]) as $open
    | {
        missing_commits: $missing,
        unverified_tickets: $unverified,
        containment_head: $head,
        open_batch_tickets: $open,
        batch_incomplete: (($missing | length) > 0 or ($unverified | length) > 0)
      }'
}

# refresh_batch_note — REEA-1410 AC-4: the open window's note carries the batch
# commit list. Idempotent: an existing "| batch commits: ..." suffix is replaced,
# so a manual note survives and repeated batch writes do not accumulate.
refresh_batch_note() {
  jq -c '
    ((.batch // [])
      | map(select(((.commits // []) | length) > 0)
            | .ticket + "=" + ((.commits // []) | join(","))
              + " (" + (if .contained == true then "contained"
                        elif .contained == false then "missing"
                        else "unverified" end) + ")")
      | join("; ")) as $summary
    | if (.current.state // "closed") == "open" then
        .current.note = (
          ((.current.note // "") | sub(" \\| batch commits: [^|]*$"; "")) as $base
          | if $summary == "" then $base
            elif $base == "" then "batch commits: " + $summary
            else $base + " | batch commits: " + $summary end
        )
      else . end'
}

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

# orphan_reason <doc> — "ticket_terminal" | "expired" | "" for an open window.
# Pure function of the document + the current clock, so status and the guard
# agree on exactly what counts as stale.
orphan_reason() {
  printf '%s' "$1" | jq -r --arg now "$(iso_now)" --argjson ttl "$DEFAULT_TTL_MINUTES" '
    if (.current.state // "closed") != "open" then ""
    elif ((.current.ticket_state // "in_progress") == "done"
          or (.current.ticket_state // "in_progress") == "cancelled") then "ticket_terminal"
    elif (.current.expires_at != null and .current.expires_at <= $now) then "expired"
    elif (.current.expires_at == null and .current.started_at != null
          and (((.current.started_at | fromdateiso8601) + ($ttl * 60)) <= ($now | fromdateiso8601))) then "expired"
    else "" end' 2>/dev/null || true
}

# close_open <reason> <note> — close the currently open window, recording why.
# Caller holds the lock.
close_open_locked() {
  local reason="$1" note="${2:-}" doc now open_ticket
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  open_ticket=$(printf '%s' "$doc" | jq -r 'select(.current.state == "open") | .current.ticket // empty' 2>/dev/null || true)
  [ -n "$open_ticket" ] || return 0
  now=$(iso_now)
  doc=$(printf '%s' "$doc" | jq -c \
    --arg ended_at "$now" --arg note "$note" --arg reason "$reason" \
    --argjson max "$MAX_WINDOWS" '
    .version = 1
    | .updated_at = $ended_at
    | .current.ended_at = $ended_at
    | .current.state = "closed"
    | .current.closed_reason = $reason
    | (if $note != "" then .current.note = $note else . end)
    | .windows = ([.current] + ((.windows // []) | map(select(.ticket != null and .started_at != null))))
    | .windows = .windows[0:$max]
    | .retention_max_windows = $max' <<<"$doc")
  write_doc "$doc"
  echo "qa-window.sh: closed QA pass window for $open_ticket at $now (reason=$reason) — deploys may land"
}

cmd_show() {
  local file doc
  file=$(window_file)
  if [ ! -f "$file" ]; then printf '{"version":1,"windows":[]}\n'; return 0; fi
  doc=$(cat "$file" 2>/dev/null || printf '{"version":1,"windows":[]}')
  valid_doc "$doc" || die "window document at $file is not valid JSON with a windows array"
  printf '%s\n' "$doc"
}

cmd_status() {
  local doc reason gate
  doc=$(read_doc)
  valid_doc "$doc" || die "window document is unreadable"
  reason=$(orphan_reason "$doc")
  gate=$(printf '%s' "$doc" | batch_gate_json)
  printf '%s' "$doc" | jq -c --arg reason "$reason" --argjson gate "$gate" '
    {
      state: ((.current.state // "closed") | if . == "open" then "open" else "closed" end),
      orphaned: ($reason != ""),
      orphaned_reason: (if $reason == "" then null else $reason end),
      current: (
        if (.current.state // "closed") == "open" then
          { ticket: .current.ticket, ticket_state: (.current.ticket_state // "in_progress"),
            stamp: .current.stamp, owner: .current.owner,
            started_at: .current.started_at, expires_at: .current.expires_at,
            ttl_minutes: .current.ttl_minutes, note: .current.note }
        else null end
      ),
      batch: ((.batch // []) | map({
        ticket: .ticket,
        state: (.state // "in_progress"),
        commits: (.commits // []),
        contained: (if .contained == true then true elif .contained == false then false else null end),
        head: (.head // null),
        missing_commits: (.missing_commits // [])
      })),
      batch_incomplete: $gate.batch_incomplete,
      missing_commits: $gate.missing_commits,
      unverified_tickets: $gate.unverified_tickets,
      containment_head: $gate.containment_head,
      open_batch_tickets: $gate.open_batch_tickets,
      last_closed: ((.windows // [])[0] // null)
    }'
}

cmd_is_open() {
  local doc state reason ticket
  doc=$(read_doc)
  valid_doc "$doc" || return 1
  state=$(printf '%s' "$doc" | jq -r '.current.state // "closed"')
  [ "$state" = "open" ] || return 1
  reason=$(orphan_reason "$doc")
  if [ -n "$reason" ]; then
    ticket=$(printf '%s' "$doc" | jq -r '.current.ticket // "unknown"')
    echo "qa-window.sh: qa_window STALE (ticket=$ticket $reason) — closing the stale window; deploy proceeds" >&2
    lock
    close_open_locked "$reason" "auto-closed: $reason" >&2 || true
    return 1
  fi
  return 0
}

cmd_sweep() {
  local doc reason ticket
  doc=$(read_doc)
  valid_doc "$doc" || { cmd_status; return 0; }
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] || { cmd_status; return 0; }
  reason=$(orphan_reason "$doc")
  if [ -z "$reason" ]; then cmd_status; return 0; fi
  ticket=$(printf '%s' "$doc" | jq -r '.current.ticket // "unknown"')
  echo "qa-window.sh: qa_window STALE (ticket=$ticket $reason) — closing the stale window; deploy proceeds"
  lock
  close_open_locked "$reason" "auto-closed: $reason" >/dev/null || true
  cmd_status
}

cmd_open() {
  local ticket="" stamp="" owner="${QA_WINDOW_OWNER:-devops}" note="" ticket_state="in_progress"
  local ttl_minutes="$DEFAULT_TTL_MINUTES" batch_csv=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --ticket) ticket="${2:-}"; shift 2 ;;
      --stamp) stamp="${2:-}"; shift 2 ;;
      --owner) owner="${2:-}"; shift 2 ;;
      --ticket-state) ticket_state="${2:-}"; shift 2 ;;
      --ttl-minutes) ttl_minutes="${2:-}"; shift 2 ;;
      --batch) batch_csv="${2:-}"; shift 2 ;;
      --note) note="${2:-}"; shift 2 ;;
      *) die "open: unknown argument $1" ;;
    esac
  done
  [ -n "$ticket" ] || die "open: --ticket is required (the QA verify ticket, e.g. REEA-1300)"
  printf '%s' "$ticket" | grep -Eq '^[A-Z][A-Z0-9]*-[0-9]+$' || die "open: --ticket '$ticket' is not an issue identifier"
  # REEA-1392 AC-2: only work that can still move may open a window. The
  # opener records its own ticket id; a terminal ticket is refused.
  case "$ticket_state" in
    todo|in_progress) : ;;
    done|cancelled) die "open: ticket $ticket is $ticket_state (terminal) — a closed ticket cannot hold a QA window" ;;
    *) die "open: --ticket-state '$ticket_state' must be todo|in_progress (a window is opened only by work that can still move)" ;;
  esac
  printf '%s' "$ttl_minutes" | grep -Eq '^[0-9]+$' || die "open: --ttl-minutes '$ttl_minutes' is not a positive integer"
  [ "$ttl_minutes" -gt 0 ] || die "open: --ttl-minutes must be positive"
  if [ -n "$stamp" ]; then
    stamp=$(printf '%s' "$stamp" | tr 'A-F' 'a-f')
    printf '%s' "$stamp" | grep -Eq '^[0-9a-f]{7,40}$' || die "open: --stamp '$stamp' is not a commit sha"
  fi

  local doc current_ticket now expires_at batch_json
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  current_ticket=$(printf '%s' "$doc" | jq -r 'select(.current.state == "open") | .current.ticket // empty' 2>/dev/null || true)
  if [ -n "$current_ticket" ]; then
    # REEA-1392 — a stale window must not block opening the next one: sweep it.
    if [ -n "$(orphan_reason "$doc")" ]; then
      echo "qa-window.sh: replacing STALE window on $current_ticket (terminal/expired)"
      lock
      close_open_locked "$(orphan_reason "$doc")" "auto-closed before reopening"
      doc=$(read_doc)
    else
      [ "$current_ticket" = "$ticket" ] || die "a QA pass window is already open on $current_ticket — close it before opening one for $ticket"
      echo "qa-window.sh: $ticket is already open (no-op)"
      return 0
    fi
  fi

  now=$(iso_now)
  expires_at=$(iso_after_minutes "$ttl_minutes")
  if [ -n "$batch_csv" ]; then
    batch_json=$(printf '%s' "$batch_csv" | tr ',' '\n' | sed 's/^ *//;s/ *$//' | grep -v '^$' | jq -R -s -c '
      split("\n") | map(select(length > 0) | {ticket: ., state: "in_progress", commits: [], contained: null, head: null, missing_commits: []})' 2>/dev/null || printf '[]')
  else
    batch_json=$(printf '%s' "$doc" | jq -c '(.batch // [])')
  fi
  lock
  # Re-read under the lock: two opens must not both win.
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  if [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] \
     && [ -z "$(orphan_reason "$doc")" ]; then
    echo "qa-window.sh: $(printf '%s' "$doc" | jq -r '.current.ticket') is already open (no-op)"
    return 0
  fi
  doc=$(printf '%s' "$doc" | jq -c \
    --arg ticket "$ticket" --arg stamp "$stamp" --arg owner "$owner" \
    --arg started_at "$now" --arg expires_at "$expires_at" --arg note "$note" \
    --arg ticket_state "$ticket_state" --argjson ttl "$ttl_minutes" \
    --argjson batch "$batch_json" '
    .version = 2
    | .updated_at = $started_at
    | .current = {state:"open", ticket:$ticket, ticket_state:$ticket_state,
                  stamp:$stamp, owner:$owner, started_at:$started_at,
                  expires_at:$expires_at, ttl_minutes:$ttl, ended_at:null,
                  closed_reason:null, note:$note}
    | .batch = $batch
    | .windows = (.windows // [])' <<<"$doc")
  doc=$(printf '%s' "$doc" | refresh_batch_note)
  write_doc "$doc"
  echo "qa-window.sh: opened QA pass window for $ticket ($ticket_state) at $now, lease until $expires_at (served stamp ${stamp:-unrecorded}) — deploys are blocked until close/expiry"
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

  local doc open_ticket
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
  lock
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  if [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" != "open" ]; then
    echo "qa-window.sh: no QA pass window is open (no-op)"
    return 0
  fi
  close_open_locked "manual" "$note"
}

# cmd_state — REEA-1392: record the owning ticket's state. A ticket that goes
# terminal closes its window in the same write, so the deploy guard can never
# outlive the work it was protecting.
cmd_state() {
  local ticket="" state=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --ticket) ticket="${2:-}"; shift 2 ;;
      --state) state="${2:-}"; shift 2 ;;
      *) die "state: unknown argument $1" ;;
    esac
  done
  [ -n "$ticket" ] || die "state: --ticket is required"
  printf '%s' "$ticket" | grep -Eq '^[A-Z][A-Z0-9]*-[0-9]+$' || die "state: --ticket '$ticket' is not an issue identifier"
  valid_ticket_state "$state" || die "state: --state '$state' must be todo|in_progress|in_review|blocked|done|cancelled"

  local doc open_ticket now
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  now=$(iso_now)
  lock
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  open_ticket=$(printf '%s' "$doc" | jq -r 'select(.current.state == "open") | .current.ticket // empty' 2>/dev/null || true)
  doc=$(printf '%s' "$doc" | jq -c \
    --arg ticket "$ticket" --arg state "$state" --arg now "$now" '
    .version = 2
    | .updated_at = $now
    | .batch = ((.batch // []) | map(if .ticket == $ticket then .state = $state else . end))
    | (if .current.state == "open" and .current.ticket == $ticket then .current.ticket_state = $state else . end)' <<<"$doc")
  doc=$(printf '%s' "$doc" | refresh_batch_note)
  write_doc "$doc"
  if [ "$open_ticket" = "$ticket" ] && is_terminal_state "$state"; then
    echo "qa-window.sh: ticket $ticket is $state (terminal) — closing its QA window; deploy proceeds"
    lock
    close_open_locked "ticket_terminal" "ticket $ticket is $state" >/dev/null
  else
    echo "qa-window.sh: recorded $ticket state=$state"
  fi
}

# cmd_batch — REEA-1392/REEA-1410: the announced batch the next deploy is
# shipping. Each entry carries the named commits; the gate refuses only when a
# named commit is missing from origin/main (or has no containment verdict).
# Ticket state is recorded here but is a close-out signal, not a gate input.
cmd_batch() {
  local tickets="" state="in_progress" set_pair="" commits_pair="" clear=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --tickets) tickets="${2:-}"; shift 2 ;;
      --state) state="${2:-}"; shift 2 ;;
      --set) set_pair="${2:-}"; shift 2 ;;
      --commits) commits_pair="${2:-}"; shift 2 ;;
      --clear) clear=1; shift ;;
      *) die "batch: unknown argument $1" ;;
    esac
  done
  local doc now batch_json set_ticket set_value commits_json
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  now=$(iso_now)
  lock
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  if [ "$clear" = "1" ]; then
    doc=$(printf '%s' "$doc" | jq -c --arg now "$now" '.version = 2 | .updated_at = $now | .batch = []' <<<"$doc")
  elif [ -n "$set_pair" ] || [ -n "$commits_pair" ]; then
    set_value="${set_pair:-$commits_pair}"
    set_ticket="${set_value%%=*}"
    set_value="${set_value#*=}"
    [ "$set_ticket" != "$set_value" ] || die "batch: '$set_pair$commits_pair' must be TICKET=VALUE"
    printf '%s' "$set_ticket" | grep -Eq '^[A-Z][A-Z0-9]*-[0-9]+$' || die "batch: ticket '$set_ticket' is not an issue identifier"
    if [ -n "$set_pair" ] && valid_ticket_state "$set_value"; then
      # A state update is a close-out signal; it never invalidates the verdict.
      doc=$(printf '%s' "$doc" | jq -c --arg t "$set_ticket" --arg s "$set_value" --arg now "$now" '
        .version = 2 | .updated_at = $now
        | .batch = ((.batch // []) | if any(.ticket == $t)
            then map(if .ticket == $t then .state = $s else . end)
            else . + [{ticket:$t, state:$s, commits:[], contained:null, head:null, missing_commits:[]}] end)' <<<"$doc")
    else
      commits_json=$(parse_commits "$set_value")
      doc=$(printf '%s' "$doc" | jq -c --arg t "$set_ticket" --argjson c "$commits_json" --arg now "$now" '
        .version = 2 | .updated_at = $now
        | .batch = ((.batch // []) | if any(.ticket == $t)
            then map(if .ticket == $t then (.commits = $c | .contained = null | .head = null | .missing_commits = []) else . end)
            else . + [{ticket:$t, state:"in_progress", commits:$c, contained:null, head:null, missing_commits:[]}] end)' <<<"$doc")
    fi
  elif [ -n "$tickets" ]; then
    valid_ticket_state "$state" || die "batch: --state '$state' is invalid"
    batch_json=$(printf '%s' "$tickets" | tr ',' '\n' | sed 's/^ *//;s/ *$//' | grep -v '^$' | jq -R -s -c \
      --arg s "$state" 'split("\n") | map(select(length > 0) | {ticket: ., state: $s, commits: [], contained: null, head: null, missing_commits: []})' 2>/dev/null || printf '[]')
    doc=$(printf '%s' "$doc" | jq -c --argjson batch "$batch_json" --arg now "$now" \
      '.version = 2 | .updated_at = $now | .batch = $batch' <<<"$doc")
  else
    die "batch: one of --tickets, --set, --commits, or --clear is required"
  fi
  doc=$(printf '%s' "$doc" | refresh_batch_note)
  write_doc "$doc"
  local gate
  gate=$(printf '%s' "$doc" | batch_gate_json)
  printf '%s' "$doc" | jq -c --argjson gate "$gate" '{batch: (.batch // [])} + $gate'
}

# cmd_containment — REEA-1410: write the CI containment verdict into the batch
# document. The app cannot run git (it serves from a tree, not a checkout), so
# the cadence job computes `git merge-base --is-ancestor <commit> origin/main`
# for every named batch commit and records the result here. Input (stdin or
# --file) is {"verdicts":{"REEA-1234":{"contained":true|false,"missing":[<sha>]}}}.
cmd_containment() {
  local head="" file="" input doc now gate
  while [ $# -gt 0 ]; do
    case "$1" in
      --head) head="${2:-}"; shift 2 ;;
      --file) file="${2:-}"; shift 2 ;;
      *) die "containment: unknown argument $1" ;;
    esac
  done
  [ -n "$head" ] || die "containment: --head is required (the origin/main sha checked)"
  head=$(printf '%s' "$head" | tr 'A-F' 'a-f')
  valid_sha "$head" || die "containment: --head '$head' is not a commit sha"
  if [ -n "$file" ]; then
    [ -r "$file" ] || die "containment: cannot read verdict file '$file'"
    input=$(cat "$file")
  else
    input=$(cat)
  fi
  [ -n "$input" ] || die "containment: no verdict JSON on stdin (or --file)"
  printf '%s' "$input" | jq -e '(.verdicts // {}) | type == "object"' >/dev/null 2>&1 \
    || die "containment: expected {\"verdicts\": {...}}"
  printf '%s' "$input" | jq -e '
    (.verdicts // {}) | to_entries | all(
      (.key | test("^[A-Z][A-Z0-9]*-[0-9]+$"))
      and (.value.contained | type == "boolean")
      and ((.value.missing // []) | type == "array")
      and (((.value.missing // []) | all(test("^[0-9a-fA-F]{7,40}$"))))
    )' >/dev/null 2>&1 \
    || die "containment: malformed verdicts (ticket id, contained boolean, missing sha list)"

  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  now=$(iso_now)
  lock
  doc=$(read_doc)
  valid_doc "$doc" || doc='{"version":1,"windows":[]}'
  local verdicts
  verdicts=$(printf '%s' "$input" | jq -c '(.verdicts // {}) | with_entries(.value.missing = ((.value.missing // []) | map(ascii_downcase)))')
  printf '%s' "$verdicts" | jq -r --argjson batch "$(printf '%s' "$doc" | jq -c '[.batch[]?.ticket]')" '
    keys[] | . as $k | select(($batch | index($k)) == null)' \
    | while IFS= read -r t; do echo "qa-window.sh: warning: containment verdict for $t is not in the announced batch" >&2; done
  doc=$(printf '%s' "$doc" | jq -c --arg head "$head" --arg now "$now" --argjson verdicts "$verdicts" '
    .version = 2 | .updated_at = $now
    | .batch = ((.batch // []) | map(
        . as $e
        | ($verdicts[$e.ticket] // null) as $v
        | if $v == null then .
          else (.contained = $v.contained | .head = $head | .missing_commits = ($v.missing // [])) end))
    | .containment = {head: $head, recorded_at: $now}' <<<"$doc")
  doc=$(printf '%s' "$doc" | refresh_batch_note)
  write_doc "$doc"
  gate=$(printf '%s' "$doc" | batch_gate_json)
  echo "qa-window.sh: containment verdict written for head $head (verdicts=$(printf '%s' "$verdicts" | jq 'length'))"
  printf '%s' "$doc" | jq -c --argjson gate "$gate" '{batch: (.batch // [])} + $gate'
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

# ===========================================================================
# REEA-1626 — release-candidate freeze. Same gate, same ledger volume, same
# deploy.sh refusal path; see the header contract for trigger + release rule.
# ===========================================================================

read_freeze_doc() {
  local file
  file=$(freeze_file)
  if [ -f "$file" ]; then
    cat "$file" 2>/dev/null || printf '{"version":1,"current":{"state":"closed"},"freezes":[]}'
  else
    printf '{"version":1,"current":{"state":"closed"},"freezes":[]}'
  fi
}

valid_freeze_doc() {
  printf '%s' "$1" | jq -e '(.freezes // []) | type == "array"' >/dev/null 2>&1
}

write_freeze_doc() {
  local doc="$1" file tmp
  file=$(freeze_file)
  mkdir -p "$(dirname "$file")"
  tmp=$(mktemp "${file}.XXXXXX")
  printf '%s' "$doc" | jq -c '.' >"$tmp" || { rm -f "$tmp"; die "could not serialise the freeze document"; }
  chmod 0644 "$tmp"
  mv "$tmp" "$file"
}

freeze_path() { freeze_file; }

# stamp_matches <a> <b> — the artifact identity rule /__commit.txt and
# /api/health already share: a prefix match in either direction is the same
# build (short forms are tolerated).
stamp_matches() {
  local a b
  a=$(printf '%s' "$1" | tr 'A-F' 'a-f')
  b=$(printf '%s' "$2" | tr 'A-F' 'a-f')
  [ -n "$a" ] && [ -n "$b" ] || return 1
  case "$a" in "$b"*) return 0 ;; esac
  case "$b" in "$a"*) return 0 ;; esac
  return 1
}

# freeze_attest <url> — the served-head attestation a freeze pins and re-checks:
# /__commit.txt, /api/health build, /api/deploys current stamp + served_since +
# agrees_with_ledger. A failed fetch yields nulls; callers decide whether to
# refuse (freeze-open and freeze-close do refuse by default).
freeze_attest() {
  local url="$1" commit health deploys
  commit=$(curl -fsS -m 10 "$url/__commit.txt" 2>/dev/null | tr -d '[:space:]' || true)
  health=$(curl -fsS -m 20 "$url/api/health" 2>/dev/null || true)
  deploys=$(curl -fsS -m 20 "$url/api/deploys" 2>/dev/null || true)
  jq -n -c --arg commit "$commit" --arg health "$health" --arg deploys "$deploys" --arg at "$(iso_now)" '
    def j($s): (try ($s | fromjson) catch null);
    (j($health)) as $h | (j($deploys)) as $d |
    {
      attested_at: $at,
      commit_txt: (if ($commit | test("^[0-9a-fA-F]{7,40}$")) then ($commit | ascii_downcase) else null end),
      health_build: (if ($h | type) == "object" then ($h.build // null) else null end),
      health_ok: (if ($h | type) == "object" then ($h.ok // null) else null end),
      deploys_stamp: (if ($d | type) == "object" then ($d.current.stamp // null) else null end),
      served_since: (if ($d | type) == "object" then ($d.current.served_since // null) else null end),
      agrees_with_ledger: (if ($d | type) == "object" then ($d.current.agrees_with_ledger // null) else null end)
    }'
}

# freeze_stale_reason <doc> — "expired" | "" for an open freeze. A freeze is a
# lease too: an expired freeze never defers a deploy forever.
freeze_stale_reason() {
  printf '%s' "$1" | jq -r --arg now "$(iso_now)" '
    if (.current.state // "closed") != "open" then ""
    elif (.current.expires_at != null and .current.expires_at <= $now) then "expired"
    else "" end' 2>/dev/null || true
}

# close_freeze_locked <closed_at> <reason> <report_revision> <decision> <note> <close_att_json> <forced>
# Caller holds the lock. Archives the current freeze (with its refused pickups)
# and closes it; the archive is the freeze-close attestation record.
close_freeze_locked() {
  local closed_at="$1" reason="$2" report_revision="$3" decision="$4" note="$5"
  local close_att="$6" forced="$7" doc stamp
  doc=$(read_freeze_doc)
  valid_freeze_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"freezes":[]}'
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] || return 0
  stamp=$(printf '%s' "$doc" | jq -r '.current.stamp // "unknown"')
  doc=$(printf '%s' "$doc" | jq -c \
    --arg at "$closed_at" --arg reason "$reason" --arg rev "$report_revision" \
    --arg decision "$decision" --arg note "$note" --argjson close_att "$close_att" \
    --argjson forced "$forced" --argjson max "$MAX_FREEZES" '
    .version = 1
    | .updated_at = $at
    | .current.state = "closed"
    | .current.closed_at = $at
    | .current.closed_reason = $reason
    | .current.report_revision = (if $rev == "" then null else $rev end)
    | .current.decision = (if $decision == "" then null else $decision end)
    | .current.close_attestation = $close_att
    | .current.forced = $forced
    | (if $note != "" then .current.note = $note else . end)
    | .freezes = ([.current] + ((.freezes // []) | map(select(.stamp != null and .opened_at != null))))
    | .freezes = .freezes[0:$max]
    | .retention_max_freezes = $max' <<<"$doc")
  write_freeze_doc "$doc"
  echo "qa-window.sh: closed release freeze on $stamp (reason=$reason) — deploys may move the head"
}

cmd_freeze_open() {
  local ticket="" stamp="" owner="${QA_WINDOW_OWNER:-devops}" note=""
  local ttl_minutes="$DEFAULT_FREEZE_TTL_MINUTES" url="$FREEZE_ATTEST_URL" attest=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --ticket) ticket="${2:-}"; shift 2 ;;
      --stamp) stamp="${2:-}"; shift 2 ;;
      --owner) owner="${2:-}"; shift 2 ;;
      --ttl-minutes) ttl_minutes="${2:-}"; shift 2 ;;
      --note) note="${2:-}"; shift 2 ;;
      --attest-url) url="${2:-}"; shift 2 ;;
      --no-attest) attest=0; shift ;;
      *) die "freeze-open: unknown argument $1" ;;
    esac
  done
  [ -n "$ticket" ] || die "freeze-open: --ticket is required (the gate-score ticket, e.g. REEA-1630)"
  printf '%s' "$ticket" | grep -Eq '^[A-Z][A-Z0-9]*-[0-9]+$' || die "freeze-open: --ticket '$ticket' is not an issue identifier"
  [ -n "$stamp" ] || die "freeze-open: --stamp is required (the served head the score will measure)"
  stamp=$(printf '%s' "$stamp" | tr 'A-F' 'a-f')
  valid_sha "$stamp" || die "freeze-open: --stamp '$stamp' is not a commit sha"
  printf '%s' "$ttl_minutes" | grep -Eq '^[0-9]+$' || die "freeze-open: --ttl-minutes '$ttl_minutes' is not a positive integer"
  [ "$ttl_minutes" -gt 0 ] || die "freeze-open: --ttl-minutes must be positive"

  local doc state stale_reason current_stamp current_ticket att="" ct="" now expires_at
  doc=$(read_freeze_doc)
  valid_freeze_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"freezes":[]}'
  state=$(printf '%s' "$doc" | jq -r '.current.state // "closed"')
  if [ "$state" = "open" ]; then
    stale_reason=$(freeze_stale_reason "$doc")
    current_stamp=$(printf '%s' "$doc" | jq -r '.current.stamp // ""')
    current_ticket=$(printf '%s' "$doc" | jq -r '.current.ticket // ""')
    if [ -z "$stale_reason" ]; then
      if [ "$current_ticket" = "$ticket" ] && stamp_matches "$current_stamp" "$stamp"; then
        echo "qa-window.sh: freeze on $current_stamp for $ticket is already open (no-op)"
        return 0
      fi
      die "a release freeze is already open on $current_stamp for $current_ticket — close it before opening one for $ticket"
    fi
    echo "qa-window.sh: replacing STALE freeze on $current_stamp ($stale_reason)"
    lock
    close_freeze_locked "$(iso_now)" "expired" "" "" "auto-closed before reopening" "null" "false" >/dev/null
    doc=$(read_freeze_doc)
  fi

  if [ "$attest" = "1" ]; then
    att=$(freeze_attest "$url")
    ct=$(printf '%s' "$att" | jq -r '.commit_txt // empty')
    if [ -z "$ct" ]; then
      die "freeze-open: could not attest $url/__commit.txt — refusing to pin an unattested stamp (use --no-attest only for tests)"
    fi
    stamp_matches "$stamp" "$ct" || die "freeze-open: --stamp '$stamp' is not the served head ($ct at $url) — re-read /__commit.txt and pin that"
  else
    att=$(printf 'null')
  fi

  now=$(iso_now)
  expires_at=$(iso_after_minutes "$ttl_minutes")
  lock
  doc=$(read_freeze_doc)
  valid_freeze_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"freezes":[]}'
  if [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] \
     && [ -z "$(freeze_stale_reason "$doc")" ]; then
    echo "qa-window.sh: freeze already open on $(printf '%s' "$doc" | jq -r '.current.stamp // "unknown"') (no-op)"
    return 0
  fi
  doc=$(printf '%s' "$doc" | jq -c \
    --arg ticket "$ticket" --arg stamp "$stamp" --arg owner "$owner" \
    --arg opened_at "$now" --arg expires_at "$expires_at" --arg note "$note" \
    --argjson ttl "$ttl_minutes" --argjson att "$att" '
    .version = 1
    | .updated_at = $opened_at
    | .current = {state:"open", ticket:$ticket, stamp:$stamp, owner:$owner,
                  opened_at:$opened_at, expires_at:$expires_at, ttl_minutes:$ttl,
                  note:$note, attestation:$att, holds:[],
                  closed_at:null, closed_reason:null, report_revision:null,
                  decision:null, close_attestation:null, forced:false}
    | .freezes = (.freezes // [])' <<<"$doc")
  write_freeze_doc "$doc"
  echo "qa-window.sh: OPENED release freeze on $stamp for $ticket at $now (lease until $expires_at) — deploys are blocked until freeze-close"
}

cmd_freeze_close() {
  local stamp="" report_revision="" decision="" note="" url="$FREEZE_ATTEST_URL" attest=1 force=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --stamp) stamp="${2:-}"; shift 2 ;;
      --report-revision) report_revision="${2:-}"; shift 2 ;;
      --decision) decision="${2:-}"; shift 2 ;;
      --note) note="${2:-}"; shift 2 ;;
      --attest-url) url="${2:-}"; shift 2 ;;
      --no-attest) attest=0; shift ;;
      --force) force=1; shift ;;
      *) die "freeze-close: unknown argument $1" ;;
    esac
  done
  [ -n "$report_revision" ] || die "freeze-close: --report-revision is required (the gate report revision published against the frozen stamp)"
  [ -n "$decision" ] || die "freeze-close: --decision is required (the CEO release decision that closes the freeze)"
  [ -n "$stamp" ] || die "freeze-close: --stamp is required (must equal the frozen stamp)"
  stamp=$(printf '%s' "$stamp" | tr 'A-F' 'a-f')
  valid_sha "$stamp" || die "freeze-close: --stamp '$stamp' is not a commit sha"

  local doc frozen att="" ct="" hb="" forced_json="false" now
  doc=$(read_freeze_doc)
  valid_freeze_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"freezes":[]}'
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] \
    || die "freeze-close: no release freeze is open (nothing to close)"
  frozen=$(printf '%s' "$doc" | jq -r '.current.stamp // ""')
  [ "$frozen" = "$stamp" ] || die "freeze-close: --stamp '$stamp' does not match the frozen stamp '$frozen' — the freeze is pinned to one stamp"

  if [ "$attest" = "1" ]; then
    att=$(freeze_attest "$url")
    ct=$(printf '%s' "$att" | jq -r '.commit_txt // empty')
    hb=$(printf '%s' "$att" | jq -r '.health_build // empty')
    if [ -z "$ct" ] || ! stamp_matches "$frozen" "$ct"; then
      if [ "$force" = "1" ]; then
        echo "qa-window.sh: WARNING: served head '${ct:-unreadable}' != frozen '$frozen' — closing under --force"
        forced_json="true"
      else
        die "freeze-close: the served head has moved ('${ct:-unreadable}' at $url) — the frozen stamp '$frozen' is no longer what is served; the freeze was violated (re-score, or close with --force)"
      fi
    fi
    if [ -n "$hb" ] && ! stamp_matches "$frozen" "$hb"; then
      if [ "$force" = "1" ]; then
        echo "qa-window.sh: WARNING: /api/health build '$hb' != frozen '$frozen' — closing under --force"
        forced_json="true"
      else
        die "freeze-close: /api/health build '$hb' != frozen '$frozen' — the served build moved"
      fi
    fi
  else
    att=$(printf 'null')
  fi

  now=$(iso_now)
  lock
  doc=$(read_freeze_doc)
  valid_freeze_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"freezes":[]}'
  [ "$(printf '%s' "$doc" | jq -r '.current.stamp // ""')" = "$frozen" ] \
    || die "freeze-close: the frozen stamp changed while closing (was $frozen) — re-read freeze-status"
  close_freeze_locked "$now" "released" "$report_revision" "$decision" "$note" "$att" "$forced_json"
}

cmd_freeze_hold() {
  local incoming="" run_id="manual" reason=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --incoming) incoming="${2:-}"; shift 2 ;;
      --run-id) run_id="${2:-}"; shift 2 ;;
      --reason) reason="${2:-}"; shift 2 ;;
      *) die "freeze-hold: unknown argument $1" ;;
    esac
  done
  [ -n "$incoming" ] || die "freeze-hold: --incoming is required (the stamp whose pickup was refused)"
  incoming=$(printf '%s' "$incoming" | tr 'A-F' 'a-f')
  valid_sha "$incoming" || die "freeze-hold: --incoming '$incoming' is not a commit sha"

  local doc now
  doc=$(read_freeze_doc)
  valid_freeze_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"freezes":[]}'
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] || {
    echo "qa-window.sh: no release freeze is open — hold for $incoming not recorded"
    return 0
  }
  now=$(iso_now)
  lock
  doc=$(read_freeze_doc)
  valid_freeze_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"freezes":[]}'
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] || {
    echo "qa-window.sh: release freeze closed while recording — hold for $incoming not recorded"
    return 0
  }
  doc=$(printf '%s' "$doc" | jq -c \
    --arg incoming "$incoming" --arg run_id "$run_id" --arg reason "$reason" \
    --arg at "$now" --argjson max "$MAX_HOLDS" '
    .version = 1
    | .updated_at = $at
    | .current.holds = ([{incoming:$incoming, run_id:$run_id,
                          reason:(if $reason == "" then null else $reason end),
                          at:$at}]
                        + ((.current.holds // []) | map(select(.incoming != null and .at != null))))
    | .current.holds = .current.holds[0:$max]
    | .retention_max_holds = $max' <<<"$doc")
  write_freeze_doc "$doc"
  echo "qa-window.sh: recorded HELD pickup $incoming (run=$run_id) under the open release freeze at $now"
}

cmd_freeze_status() {
  local doc stale_reason
  doc=$(read_freeze_doc)
  valid_freeze_doc "$doc" || die "freeze document is unreadable"
  stale_reason=$(freeze_stale_reason "$doc")
  printf '%s' "$doc" | jq -c --arg reason "$stale_reason" '
    {
      state: ((.current.state // "closed") | if . == "open" then "open" else "closed" end),
      stale: ($reason != ""),
      stale_reason: (if $reason == "" then null else $reason end),
      current: (
        if (.current.state // "closed") == "open" then
          { ticket: .current.ticket, stamp: .current.stamp, owner: .current.owner,
            opened_at: .current.opened_at, expires_at: .current.expires_at,
            ttl_minutes: .current.ttl_minutes, note: .current.note,
            attestation: (.current.attestation // null),
            holds: (.current.holds // []) }
        else null end
      ),
      closed: (
        if (.current.state // "closed") == "closed" and .current.closed_at != null then
          { ticket: .current.ticket, stamp: .current.stamp,
            opened_at: .current.opened_at, closed_at: .current.closed_at,
            closed_reason: .current.closed_reason,
            report_revision: .current.report_revision,
            decision: .current.decision,
            forced: (.current.forced // false),
            attestation: (.current.attestation // null),
            close_attestation: (.current.close_attestation // null),
            holds: (.current.holds // []) }
        else null end
      ),
      history: ((.freezes // []) | map({
        stamp: .stamp, ticket: .ticket, opened_at: .opened_at,
        closed_at: .closed_at, closed_reason: .closed_reason,
        report_revision: (.report_revision // null),
        decision: (.decision // null),
        holds_count: ((.holds // []) | length)
      }))
    }'
}

cmd_freeze_is_open() {
  local doc stale_reason
  doc=$(read_freeze_doc)
  valid_freeze_doc "$doc" || return 1
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] || return 1
  stale_reason=$(freeze_stale_reason "$doc")
  [ -z "$stale_reason" ] || return 1
  return 0
}

cmd_freeze_sweep() {
  local doc stale_reason stamp
  doc=$(read_freeze_doc)
  valid_freeze_doc "$doc" || { cmd_freeze_status; return 0; }
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] || { cmd_freeze_status; return 0; }
  stale_reason=$(freeze_stale_reason "$doc")
  [ -n "$stale_reason" ] || { cmd_freeze_status; return 0; }
  stamp=$(printf '%s' "$doc" | jq -r '.current.stamp // "unknown"')
  echo "qa-window.sh: release freeze STALE ($stale_reason) on $stamp — closing it; deploys proceed"
  lock
  close_freeze_locked "$(iso_now)" "$stale_reason" "" "" "auto-closed: $stale_reason" "null" "false" >/dev/null
  cmd_freeze_status
}

# ===========================================================================
# REEA-1690 — gate-read pin. A report/QA gate read pinned to one stamp is a
# third hold state in the same gate: same ledger volume, same deploy_gate,
# same deploy.sh refusal path. See the header contract for trigger + release.
# ===========================================================================

read_pin_doc() {
  local file
  file=$(pin_file)
  if [ -f "$file" ]; then
    cat "$file" 2>/dev/null || printf '{"version":1,"current":{"state":"closed"},"pins":[]}'
  else
    printf '{"version":1,"current":{"state":"closed"},"pins":[]}'
  fi
}

valid_pin_doc() {
  printf '%s' "$1" | jq -e '(.pins // []) | type == "array"' >/dev/null 2>&1
}

write_pin_doc() {
  local doc="$1" file tmp
  file=$(pin_file)
  mkdir -p "$(dirname "$file")"
  tmp=$(mktemp "${file}.XXXXXX")
  printf '%s' "$doc" | jq -c '.' >"$tmp" || { rm -f "$tmp"; die "could not serialise the pin document"; }
  chmod 0644 "$tmp"
  mv "$tmp" "$file"
}

pin_path() { pin_file; }

# pin_stale_reason <doc> — "expired" | "" for an open pin. A pin is a lease too.
pin_stale_reason() {
  printf '%s' "$1" | jq -r --arg now "$(iso_now)" '
    if (.current.state // "closed") != "open" then ""
    elif (.current.expires_at != null and .current.expires_at <= $now) then "expired"
    else "" end' 2>/dev/null || true
}

# close_pin_locked <closed_at> <reason> <note> <att_json> <forced> <violated>
# Caller holds the lock. Archives the current pin (with its refused pickups).
close_pin_locked() {
  local closed_at="$1" reason="$2" note="$3" att="$4" forced="$5" violated="$6" doc stamp
  doc=$(read_pin_doc)
  valid_pin_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"pins":[]}'
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] || return 0
  stamp=$(printf '%s' "$doc" | jq -r '.current.stamp // "unknown"')
  doc=$(printf '%s' "$doc" | jq -c \
    --arg at "$closed_at" --arg reason "$reason" --arg note "$note" \
    --argjson att "$att" --argjson forced "$forced" --argjson violated "$violated" \
    --argjson max "$MAX_PINS" '
    .version = 1
    | .updated_at = $at
    | .current.state = "closed"
    | .current.closed_at = $at
    | .current.closed_reason = $reason
    | .current.close_attestation = $att
    | .current.forced = $forced
    | .current.violated = $violated
    | (if $note != "" then .current.note = $note else . end)
    | .pins = ([.current] + ((.pins // []) | map(select(.stamp != null and .opened_at != null))))
    | .pins = .pins[0:$max]
    | .retention_max_pins = $max' <<<"$doc")
  write_pin_doc "$doc"
  if [ "$violated" = "true" ]; then
    echo "qa-window.sh: closed gate-read pin on $stamp (reason=$reason) — VIOLATED: the served head moved while the read was pinned"
  else
    echo "qa-window.sh: closed gate-read pin on $stamp (reason=$reason) — deploys may move the head"
  fi
}

cmd_pin_open() {
  local ticket="" stamp="" owner="${QA_WINDOW_OWNER:-devops}" note=""
  local ttl_minutes="$DEFAULT_PIN_TTL_MINUTES" url="$FREEZE_ATTEST_URL" attest=1
  while [ $# -gt 0 ]; do
    case "$1" in
      --ticket) ticket="${2:-}"; shift 2 ;;
      --stamp) stamp="${2:-}"; shift 2 ;;
      --owner) owner="${2:-}"; shift 2 ;;
      --ttl-minutes) ttl_minutes="${2:-}"; shift 2 ;;
      --note) note="${2:-}"; shift 2 ;;
      --attest-url) url="${2:-}"; shift 2 ;;
      --no-attest) attest=0; shift ;;
      *) die "pin-open: unknown argument $1" ;;
    esac
  done
  [ -n "$ticket" ] || die "pin-open: --ticket is required (the ticket whose gate read is pinned, e.g. REEA-1675)"
  printf '%s' "$ticket" | grep -Eq '^[A-Z][A-Z0-9]*-[0-9]+$' || die "pin-open: --ticket '$ticket' is not an issue identifier"
  [ -n "$stamp" ] || die "pin-open: --stamp is required (the served head the read measures)"
  stamp=$(printf '%s' "$stamp" | tr 'A-F' 'a-f')
  valid_sha "$stamp" || die "pin-open: --stamp '$stamp' is not a commit sha"
  printf '%s' "$ttl_minutes" | grep -Eq '^[0-9]+$' || die "pin-open: --ttl-minutes '$ttl_minutes' is not a positive integer"
  [ "$ttl_minutes" -gt 0 ] || die "pin-open: --ttl-minutes must be positive"

  local doc state stale_reason current_stamp current_ticket att="" ct="" now expires_at
  doc=$(read_pin_doc)
  valid_pin_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"pins":[]}'
  state=$(printf '%s' "$doc" | jq -r '.current.state // "closed"')
  if [ "$state" = "open" ]; then
    stale_reason=$(pin_stale_reason "$doc")
    current_stamp=$(printf '%s' "$doc" | jq -r '.current.stamp // ""')
    current_ticket=$(printf '%s' "$doc" | jq -r '.current.ticket // ""')
    if [ -z "$stale_reason" ]; then
      if [ "$current_ticket" = "$ticket" ] && stamp_matches "$current_stamp" "$stamp"; then
        echo "qa-window.sh: pin on $current_stamp for $ticket is already open (no-op)"
        return 0
      fi
      die "a gate-read pin is already open on $current_stamp for $current_ticket — close it before opening one for $ticket"
    fi
    echo "qa-window.sh: replacing STALE pin on $current_stamp ($stale_reason)"
    lock
    close_pin_locked "$(iso_now)" "expired" "auto-closed before reopening" "null" "false" "false" >/dev/null
    doc=$(read_pin_doc)
  fi

  if [ "$attest" = "1" ]; then
    att=$(freeze_attest "$url")
    ct=$(printf '%s' "$att" | jq -r '.commit_txt // empty')
    if [ -z "$ct" ]; then
      die "pin-open: could not attest $url/__commit.txt — refusing to pin an unattested stamp (use --no-attest only for tests)"
    fi
    stamp_matches "$stamp" "$ct" || die "pin-open: --stamp '$stamp' is not the served head ($ct at $url) — re-read /__commit.txt and pin that"
  else
    att=$(printf 'null')
  fi

  now=$(iso_now)
  expires_at=$(iso_after_minutes "$ttl_minutes")
  lock
  doc=$(read_pin_doc)
  valid_pin_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"pins":[]}'
  if [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] \
     && [ -z "$(pin_stale_reason "$doc")" ]; then
    echo "qa-window.sh: pin already open on $(printf '%s' "$doc" | jq -r '.current.stamp // "unknown"') (no-op)"
    return 0
  fi
  doc=$(printf '%s' "$doc" | jq -c \
    --arg ticket "$ticket" --arg stamp "$stamp" --arg owner "$owner" \
    --arg opened_at "$now" --arg expires_at "$expires_at" --arg note "$note" \
    --argjson ttl "$ttl_minutes" --argjson att "$att" '
    .version = 1
    | .updated_at = $opened_at
    | .current = {state:"open", ticket:$ticket, stamp:$stamp, owner:$owner,
                  opened_at:$opened_at, expires_at:$expires_at, ttl_minutes:$ttl,
                  note:$note, attestation:$att, holds:[],
                  closed_at:null, closed_reason:null, close_attestation:null,
                  forced:false, violated:false}
    | .pins = (.pins // [])' <<<"$doc")
  write_pin_doc "$doc"
  echo "qa-window.sh: OPENED gate-read pin on $stamp for $ticket at $now (lease until $expires_at) — deploys are blocked until pin-close"
}

cmd_pin_close() {
  local stamp="" note="" url="$FREEZE_ATTEST_URL" attest=1 force=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --stamp) stamp="${2:-}"; shift 2 ;;
      --note) note="${2:-}"; shift 2 ;;
      --attest-url) url="${2:-}"; shift 2 ;;
      --no-attest) attest=0; shift ;;
      --force) force=1; shift ;;
      *) die "pin-close: unknown argument $1" ;;
    esac
  done

  local doc pinned att="" ct="" hb="" violated_json="false" forced_json="false" now
  doc=$(read_pin_doc)
  valid_pin_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"pins":[]}'
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] \
    || die "pin-close: no gate-read pin is open (nothing to close)"
  pinned=$(printf '%s' "$doc" | jq -r '.current.stamp // ""')
  if [ -n "$stamp" ]; then
    stamp=$(printf '%s' "$stamp" | tr 'A-F' 'a-f')
    valid_sha "$stamp" || die "pin-close: --stamp '$stamp' is not a commit sha"
    stamp_matches "$pinned" "$stamp" || die "pin-close: --stamp '$stamp' does not match the pinned stamp '$pinned'"
  fi

  if [ "$attest" = "1" ]; then
    att=$(freeze_attest "$url")
    ct=$(printf '%s' "$att" | jq -r '.commit_txt // empty')
    hb=$(printf '%s' "$att" | jq -r '.health_build // empty')
    if [ -z "$ct" ] || ! stamp_matches "$pinned" "$ct"; then
      violated_json="true"
      echo "qa-window.sh: WARNING: served head '${ct:-unreadable}' != pinned '$pinned' — the gate read is VIOLATED" >&2
    fi
    if [ -n "$hb" ] && ! stamp_matches "$pinned" "$hb"; then
      violated_json="true"
      echo "qa-window.sh: WARNING: /api/health build '$hb' != pinned '$pinned' — the served build moved" >&2
    fi
  else
    att=$(printf 'null')
  fi

  now=$(iso_now)
  lock
  doc=$(read_pin_doc)
  valid_pin_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"pins":[]}'
  [ "$(printf '%s' "$doc" | jq -r '.current.stamp // ""')" = "$pinned" ] \
    || die "pin-close: the pinned stamp changed while closing (was $pinned) — re-read pin-status"
  close_pin_locked "$now" "released" "$note" "$att" "$forced_json" "$violated_json"
  if [ "$violated_json" = "true" ] && [ "$force" != "1" ]; then
    echo "qa-window.sh: pin-close: the head moved during the pin — re-score the gate read (or close with --force to accept it)" >&2
    return 1
  fi
  return 0
}

cmd_pin_hold() {
  local incoming="" run_id="manual" reason=""
  while [ $# -gt 0 ]; do
    case "$1" in
      --incoming) incoming="${2:-}"; shift 2 ;;
      --run-id) run_id="${2:-}"; shift 2 ;;
      --reason) reason="${2:-}"; shift 2 ;;
      *) die "pin-hold: unknown argument $1" ;;
    esac
  done
  [ -n "$incoming" ] || die "pin-hold: --incoming is required (the stamp whose pickup was refused)"
  incoming=$(printf '%s' "$incoming" | tr 'A-F' 'a-f')
  valid_sha "$incoming" || die "pin-hold: --incoming '$incoming' is not a commit sha"

  local doc now
  doc=$(read_pin_doc)
  valid_pin_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"pins":[]}'
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] || {
    echo "qa-window.sh: no gate-read pin is open — hold for $incoming not recorded"
    return 0
  }
  now=$(iso_now)
  lock
  doc=$(read_pin_doc)
  valid_pin_doc "$doc" || doc='{"version":1,"current":{"state":"closed"},"pins":[]}'
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] || {
    echo "qa-window.sh: gate-read pin closed while recording — hold for $incoming not recorded"
    return 0
  }
  doc=$(printf '%s' "$doc" | jq -c \
    --arg incoming "$incoming" --arg run_id "$run_id" --arg reason "$reason" \
    --arg at "$now" --argjson max "$MAX_HOLDS" '
    .version = 1
    | .updated_at = $at
    | .current.holds = ([{incoming:$incoming, run_id:$run_id,
                          reason:(if $reason == "" then null else $reason end),
                          at:$at}]
                        + ((.current.holds // []) | map(select(.incoming != null and .at != null))))
    | .current.holds = .current.holds[0:$max]
    | .retention_max_holds = $max' <<<"$doc")
  write_pin_doc "$doc"
  echo "qa-window.sh: recorded HELD pickup $incoming (run=$run_id) under the open gate-read pin at $now"
}

cmd_pin_status() {
  local doc stale_reason
  doc=$(read_pin_doc)
  valid_pin_doc "$doc" || die "pin document is unreadable"
  stale_reason=$(pin_stale_reason "$doc")
  printf '%s' "$doc" | jq -c --arg reason "$stale_reason" '
    {
      state: ((.current.state // "closed") | if . == "open" then "open" else "closed" end),
      stale: ($reason != ""),
      stale_reason: (if $reason == "" then null else $reason end),
      current: (
        if (.current.state // "closed") == "open" then
          { ticket: .current.ticket, stamp: .current.stamp, owner: .current.owner,
            opened_at: .current.opened_at, expires_at: .current.expires_at,
            ttl_minutes: .current.ttl_minutes, note: .current.note,
            attestation: (.current.attestation // null),
            holds: (.current.holds // []) }
        else null end
      ),
      closed: (
        if (.current.state // "closed") == "closed" and .current.closed_at != null then
          { ticket: .current.ticket, stamp: .current.stamp,
            opened_at: .current.opened_at, closed_at: .current.closed_at,
            closed_reason: .current.closed_reason,
            forced: (.current.forced // false),
            violated: (.current.violated // false),
            attestation: (.current.attestation // null),
            close_attestation: (.current.close_attestation // null),
            holds: (.current.holds // []) }
        else null end
      ),
      history: ((.pins // []) | map({
        stamp: .stamp, ticket: .ticket, opened_at: .opened_at,
        closed_at: .closed_at, closed_reason: .closed_reason,
        violated: (.violated // false),
        holds_count: ((.holds // []) | length)
      }))
    }'
}

cmd_pin_is_open() {
  local doc stale_reason
  doc=$(read_pin_doc)
  valid_pin_doc "$doc" || return 1
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] || return 1
  stale_reason=$(pin_stale_reason "$doc")
  [ -z "$stale_reason" ] || return 1
  return 0
}

cmd_pin_sweep() {
  local doc stale_reason stamp
  doc=$(read_pin_doc)
  valid_pin_doc "$doc" || { cmd_pin_status; return 0; }
  [ "$(printf '%s' "$doc" | jq -r '.current.state // "closed"')" = "open" ] || { cmd_pin_status; return 0; }
  stale_reason=$(pin_stale_reason "$doc")
  [ -n "$stale_reason" ] || { cmd_pin_status; return 0; }
  stamp=$(printf '%s' "$doc" | jq -r '.current.stamp // "unknown"')
  echo "qa-window.sh: gate-read pin STALE ($stale_reason) on $stamp — closing it; deploys proceed"
  lock
  close_pin_locked "$(iso_now)" "$stale_reason" "auto-closed: $stale_reason" "null" "false" "false" >/dev/null
  cmd_pin_status
}

cmd="${1:-}"
[ $# -gt 0 ] && shift || true
case "$cmd" in
  open) cmd_open "$@" ;;
  close) cmd_close "$@" ;;
  state) cmd_state "$@" ;;
  batch) cmd_batch "$@" ;;
  containment) cmd_containment "$@" ;;
  status) cmd_status "$@" ;;
  is-open) cmd_is_open "$@" ;;
  sweep) cmd_sweep "$@" ;;
  check) cmd_check "$@" ;;
  show) cmd_show "$@" ;;
  freeze-open) cmd_freeze_open "$@" ;;
  freeze-close) cmd_freeze_close "$@" ;;
  freeze-hold) cmd_freeze_hold "$@" ;;
  freeze-status) cmd_freeze_status "$@" ;;
  freeze-is-open) cmd_freeze_is_open "$@" ;;
  freeze-sweep) cmd_freeze_sweep "$@" ;;
  freeze-path) freeze_path ;;
  pin-open) cmd_pin_open "$@" ;;
  pin-close) cmd_pin_close "$@" ;;
  pin-hold) cmd_pin_hold "$@" ;;
  pin-status) cmd_pin_status "$@" ;;
  pin-is-open) cmd_pin_is_open "$@" ;;
  pin-sweep) cmd_pin_sweep "$@" ;;
  pin-path) pin_path ;;
  path) cmd_path ;;
  ""|-h|--help)
    sed -n '2,130p' "$0"
    ;;
  *) die "unknown command '$cmd' (open|close|state|batch|containment|status|is-open|sweep|check|show|path|freeze-open|freeze-close|freeze-hold|freeze-status|freeze-is-open|freeze-sweep|freeze-path|pin-open|pin-close|pin-hold|pin-status|pin-is-open|pin-sweep|pin-path)" ;;
esac
