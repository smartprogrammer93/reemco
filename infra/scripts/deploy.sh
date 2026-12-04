#!/usr/bin/env bash
# REEA-1044 / REEA-1262 — deploy a pinned image tag on the Reemco host.
#
#   /opt/reemco/scripts/deploy.sh --tag <40-char-sha> [--dry-run]
#   /opt/reemco/scripts/deploy.sh --reconcile
#   /opt/reemco/scripts/rollback.sh [--tag <sha>]     (wrapper: prev slot/tag)
#
# REEA-1336 — DEPLOY CADENCE. QA verification is the company bottleneck and a
# served head that moves during a verification pass invalidates the verdict
# (the same first-card p75 gate was re-filed five times). `qa-window.sh` keeps
# the pass window machine-readable; this script refuses to switch the served
# head while one is open (exit 3), so a deploy lands outside the pass instead
# of inside it. Two deliberate exceptions, both logged:
#   * `--mode rollback` (rollback.sh): the safety valve must never be blocked —
#     restoring a known-good head is worth the announcement, not the wait.
#   * `--force-cadence "<reason>"`: an unavoidable mid-pass deploy. The reason
#     is written to the deploy log and the ledger records both stamps, so the
#     verdict can be scoped instead of invalidated.
# A reconcile (`--reconcile`) and a same-tag redeploy do not move the head, so
# they are never blocked.
#
# REEA-1626 — RELEASE-CANDIDATE FREEZE. A commissioned Public-Readiness Gate
# score pins the served head (qa-window.sh freeze-open) until the report revision
# is published against that stamp and the CEO release decision is recorded
# (freeze-close re-attests the same stamp). While a LIVE freeze is open this
# script refuses to move the head (exit 3), records the refused pickup in the
# freeze ledger (`freeze-hold`), and shares the pass window's exceptions: a
# rollback is the safety valve, `--force-cadence "<reason>"` is an announced
# override, and an expired freeze is STALE. A same-tag reconcile is never held.
#
# REEA-1690 — SERVE-WINDOW HYGIENE. Three defects from 2026-12-04 (17 serves /
# 5 rollbacks in 3 h 45 m, each with a shopper-surface 503 window):
#   1. GATE-READ PIN — a report/QA gate read pinned to one stamp was not a hold,
#      so the head moved twice under the read (de574603/a61c7f67). `pin_guard`
#      now refuses a head move while a LIVE pin is open (exit 3, recorded as
#      `pin-hold`), same exceptions as the freeze. A pin is a lease (default
#      2 h); an expired pin is STALE and does not defer.
#   2. SERVE RATE CAP — more than two head flips in a trailing hour is churn.
#      `serve_rate_guard` defers a third deploy (exit 3) unless it is a rollback
#      or an explicit `--force-cadence` reason. Counted from the provenance
#      ledger's served/reverted rows, never from prose.
#   3. PROBE-GATED FLIP — a 10-request shopper-surface probe (serve-probe.sh) in
#      the 60 s before and after the switch. A non-200 pre-flip blocks the flip
#      (the old head keeps serving); a non-200 post-flip triggers an immediate
#      rollback. The probe result is written to the ledger volume so
#      GET /api/deploys publishes `serve_churn.last_probe`.
#
# REEA-1262 — ZERO-DOWNTIME BLUE/GREEN. The defect this fixes: the old
# single-service deploy stopped the only shopper-facing build before the new one
# could answer, so every push produced ~50 s of 503 / connection-refused. The
# contract is now:
#
#   1. Start the INACTIVE app slot (`app` or `app_green`) with the new tag on its
#      own loopback port, ALONGSIDE the running slot. Nothing is stopped yet.
#   2. Do not touch the proxy until that slot answers 200 on /__commit.txt (the
#      exact tag), /api/health AND a real search on its own port (AC-2). A slot
#      that cannot answer never receives shopper traffic.
#   3. Switch Caddy's upstream with a validated `caddy reload` (the Caddyfile
#      reads REEMCO_APP_UPSTREAM). Caddy keeps the running config on error, so a
#      failed reload leaves the old slot serving (AC-3).
#   4. Run the full verify.sh gate on the switched surface. If it fails, reload
#      the upstream back to the old slot and stop the new one (AC-3).
#   5. Only then stop the old slot. Its container is kept (stopped, not removed)
#      so a rollback is a start + switch, not a rebuild.
#
# The tag is the ONLY variable; deploy state lives in /etc/reemco/image-tag.env
# (blue tag, green tag, active slot, upstream) and the rollback target in
# /etc/reemco/image-tag.prev.env. Nothing is edited on the host by hand.
#
# Idempotency: deploying the tag that is already active reconciles the stack
# shape and re-verifies instead of switching. The whole run holds an flock, so
# two deploys cannot interleave (the workflow also serialises them).
set -euo pipefail

COMPOSE=/opt/reemco/compose.prod.yml
ETC=/etc/reemco
TAG_FILE="$ETC/image-tag.env"
PREV_FILE="$ETC/image-tag.prev.env"
RELEASE_ENV="$ETC/release.env"
APP_ENV="$ETC/app.env"
LOG=/var/log/reemco/deploy.log
LOCK=/var/lock/reemco-deploy.lock
# REEA-1291 — the single writer of the deploy provenance ledger. GET
# /api/deploys reads it; it is appended here at the upstream switch (and on a
# revert), never from a request.
LEDGER=/opt/reemco/scripts/deploy-ledger.sh
# REEA-1336 — the QA pass window (open/close/check). deploy.sh reads it before
# it switches the served head; the app reads the same file for /api/deploys.
QA_WINDOW=/opt/reemco/scripts/qa-window.sh
# REEA-1690 — the serve-flip probe gate: 10 shopper-surface requests before and
# after the switch; a non-200 blocks the flip or forces an immediate rollback.
SERVE_PROBE=/opt/reemco/scripts/serve-probe.sh
# REEA-1690 — the per-hour serve-event cap (AC-3). Override only with
# --force-cadence or a rollback.
SERVE_EVENTS_PER_HOUR_MAX=${SERVE_EVENTS_PER_HOUR_MAX:-2}

TAG=""
DRY_RUN=0
RECONCILE=0
MODE="deploy"
FORCE_CADENCE=""
DEPLOY_RUN_ID="${REEMCO_DEPLOY_RUN_ID:-manual}"
while [ $# -gt 0 ]; do
  case "$1" in
    --tag) TAG="${2:-}"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    --reconcile) RECONCILE=1; shift ;;
    --mode) MODE="${2:-deploy}"; shift 2 ;;
    --run-id) DEPLOY_RUN_ID="${2:-manual}"; shift 2 ;;
    --force-cadence) FORCE_CADENCE="${2:-}"; shift 2 ;;
    *) echo "deploy.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done

log() { printf '%s %s\n' "$(date -u +%FT%TZ)" "$*" | tee -a "$LOG"; }
die() { log "FAILED: $*"; exit 1; }

# REEA-1291 / REEA-1336 — record_served <tag> <slot> <event> [<outgoing tag>]
#
# Appends the deploy provenance transition the moment the served head changes:
# right after a validated Caddy upstream switch (event=served), right after a
# failed post-switch verify switches back (event=reverted), or when a reconcile
# finds the ledger behind reality (event=reconciled). The outgoing stamp is
# recorded with it (`--from`), so one row is the complete transition the
# cadence rule requires ("outgoing and incoming stamps + timestamps").
# Best-effort on purpose: a ledger write must never turn a healthy deploy into
# a failed one — the deploy gate still attests the ledger separately (verify.sh
# check 6).
record_served() {
  local tag="$1" slot="$2" event="$3" from="${4:-}"
  [ -n "$tag" ] || return 0
  if [ -x "$LEDGER" ]; then
    "$LEDGER" record --stamp "$tag" --slot "$slot" --mode "$MODE" --event "$event" \
      --run-id "$DEPLOY_RUN_ID" --from "$from" >>"$LOG" 2>&1 \
      || log "warning: deploy ledger write failed for $tag (GET /api/deploys may report served_since=null)"
  else
    log "warning: $LEDGER missing — deploy ledger not updated for $tag"
  fi
}

# REEA-1626 — freeze_guard <outgoing tag> <incoming tag>
#
# The release-candidate freeze is the SAME gate at a different hold state: it is
# written by qa-window.sh into the same ledger volume and published by the same
# /api/deploys `deploy_gate`, and it refuses through this same exit-3 path. A
# Public-Readiness Gate score is only citable if the stamp it measured is still
# the served head when the CEO decision is recorded, so a commissioned score
# pins the head until the report revision + decision are recorded and
# `freeze-close` re-attests the same stamp.
#
# Same exceptions as the pass window, for the same reasons: a rollback is the
# safety valve, an explicit --force-cadence reason is an announced override, and
# an expired freeze is STALE (a lease must not wedge the deploy queue). A
# same-artifact reconcile does not move the head and is never held.
freeze_guard() {
  local outgoing="$1" incoming="$2" freeze state stale reason ticket stamp status
  [ -x "$QA_WINDOW" ] || return 0
  freeze=$("$QA_WINDOW" freeze-status 2>/dev/null || true)
  [ -n "$freeze" ] || return 0
  state=$(printf '%s' "$freeze" | jq -r '.state // "closed"' 2>/dev/null || echo "closed")
  [ "$state" = "open" ] || return 0
  stale=$(printf '%s' "$freeze" | jq -r '.stale // false' 2>/dev/null || echo "false")
  reason=$(printf '%s' "$freeze" | jq -r '.stale_reason // empty' 2>/dev/null || true)
  ticket=$(printf '%s' "$freeze" | jq -r '.current.ticket // "unknown"' 2>/dev/null || echo "unknown")
  stamp=$(printf '%s' "$freeze" | jq -r '.current.stamp // ""' 2>/dev/null || true)

  if [ "$stale" = "true" ]; then
    log "freeze: STALE ($reason) on ${stamp:-unknown} for $ticket — closing the stale freeze; deploying ${outgoing:-none} -> $incoming"
    "$QA_WINDOW" freeze-sweep >>"$LOG" 2>&1 || log "warning: qa-window.sh freeze-sweep failed — freeze will be swept on the next deploy"
    return 0
  fi

  if [ "$MODE" = "rollback" ]; then
    log "freeze: rollback — bypassed (restoring ${outgoing:-previous} -> $incoming; the safety valve is never blocked)"
    return 0
  fi

  if [ -n "$FORCE_CADENCE" ]; then
    log "freeze: OVERRIDE — release freeze on $stamp for $ticket; deploying ${outgoing:-none} -> $incoming anyway: $FORCE_CADENCE"
    return 0
  fi

  # Same artifact: a reconcile / same-tag redeploy does not move the head.
  if [ -n "$incoming" ] && [ -n "$stamp" ] && [ "${stamp:0:12}" = "${incoming:0:12}" ]; then
    log "freeze: incoming $incoming is the frozen stamp — no head movement, deploying"
    return 0
  fi

  status=$(printf '%s' "$freeze" | jq -r '(.current.ticket // "unknown") + " pinned to " + ((.current.stamp // "unrecorded")[0:12]) + " since " + (.current.opened_at // "unknown") + " (lease until " + (.current.expires_at // "unknown") + ")"' 2>/dev/null || echo "unknown")
  # REEA-1626 AC-2 — the refusal must be in the ledger, not only in prose.
  "$QA_WINDOW" freeze-hold --incoming "$incoming" --run-id "$DEPLOY_RUN_ID" \
    --reason "deploy refused by release-candidate freeze: ${outgoing:-none} -> $incoming (no head movement)" >>"$LOG" 2>&1 \
    || log "warning: could not record the held pickup in the freeze ledger"
  log "freeze: BLOCKED — release freeze $status; ${outgoing:-none} -> $incoming deferred (no head movement). Release with qa-window.sh freeze-close, or re-run with --force-cadence '<reason>'."
  exit 3
}

# REEA-1690 — pin_guard <outgoing tag> <incoming tag>
#
# A report/QA gate READ pinned to one stamp is a third hold state in the same
# gate (qa-window.sh pin-open writes it into the same ledger volume and
# /api/deploys publishes it). While a LIVE pin is open this script refuses to
# move the head (exit 3), records the refused pickup (`pin-hold`), and shares
# the freeze's exceptions: a rollback is the safety valve, an explicit
# --force-cadence reason is an announced override, and an expired pin is STALE.
# A same-artifact reconcile does not move the head and is never held.
pin_guard() {
  local outgoing="$1" incoming="$2" pin state stale reason ticket stamp status
  [ -x "$QA_WINDOW" ] || return 0
  pin=$("$QA_WINDOW" pin-status 2>/dev/null || true)
  [ -n "$pin" ] || return 0
  state=$(printf '%s' "$pin" | jq -r '.state // "closed"' 2>/dev/null || echo "closed")
  [ "$state" = "open" ] || return 0
  stale=$(printf '%s' "$pin" | jq -r '.stale // false' 2>/dev/null || echo "false")
  reason=$(printf '%s' "$pin" | jq -r '.stale_reason // empty' 2>/dev/null || true)
  ticket=$(printf '%s' "$pin" | jq -r '.current.ticket // "unknown"' 2>/dev/null || echo "unknown")
  stamp=$(printf '%s' "$pin" | jq -r '.current.stamp // ""' 2>/dev/null || true)

  if [ "$stale" = "true" ]; then
    log "pin: STALE ($reason) on ${stamp:-unknown} for $ticket — closing the stale pin; deploying ${outgoing:-none} -> $incoming"
    "$QA_WINDOW" pin-sweep >>"$LOG" 2>&1 || log "warning: qa-window.sh pin-sweep failed — pin will be swept on the next deploy"
    return 0
  fi

  if [ "$MODE" = "rollback" ]; then
    log "pin: rollback — bypassed (restoring ${outgoing:-previous} -> $incoming; the safety valve is never blocked)"
    return 0
  fi

  if [ -n "$FORCE_CADENCE" ]; then
    log "pin: OVERRIDE — gate-read pin on $stamp for $ticket; deploying ${outgoing:-none} -> $incoming anyway: $FORCE_CADENCE"
    return 0
  fi

  if [ -n "$incoming" ] && [ -n "$stamp" ] && [ "${stamp:0:12}" = "${incoming:0:12}" ]; then
    log "pin: incoming $incoming is the pinned stamp — no head movement, deploying"
    return 0
  fi

  status=$(printf '%s' "$pin" | jq -r '(.current.ticket // "unknown") + " pinned to " + ((.current.stamp // "unrecorded")[0:12]) + " since " + (.current.opened_at // "unknown") + " (lease until " + (.current.expires_at // "unknown") + ")"' 2>/dev/null || echo "unknown")
  "$QA_WINDOW" pin-hold --incoming "$incoming" --run-id "$DEPLOY_RUN_ID" \
    --reason "deploy refused by gate-read pin: ${outgoing:-none} -> $incoming (no head movement)" >>"$LOG" 2>&1 \
    || log "warning: could not record the held pickup in the pin ledger"
  log "pin: BLOCKED — gate-read pin $status; ${outgoing:-none} -> $incoming deferred (no head movement). Release with qa-window.sh pin-close, or re-run with --force-cadence '<reason>'."
  exit 3
}

# REEA-1690 — serve_rate_guard <outgoing tag> <incoming tag>
#
# AC-3: at most two serve events per trailing hour unless a rollback is
# required. Counted from the provenance ledger's served/reverted rows (the only
# head-moving events), so the count is evidence, not a guess. A third deploy is
# deferred (exit 3, nothing touched); the next hour's window lets it land. An
# explicit --force-cadence reason overrides.
serve_rate_guard() {
  local outgoing="$1" incoming="$2" since hits
  [ -x "$LEDGER" ] || { log "serve-rate: $LEDGER missing — guard skipped"; return 0; }
  if [ "$MODE" = "rollback" ]; then
    log "serve-rate: rollback — cap bypassed (the safety valve is never blocked)"
    return 0
  fi
  if [ -n "$FORCE_CADENCE" ]; then
    log "serve-rate: OVERRIDE — cap ignored for ${outgoing:-none} -> $incoming: $FORCE_CADENCE"
    return 0
  fi
  since=$(( $(date -u +%s) - 3600 ))
  hits=$("$LEDGER" show 2>/dev/null | jq --argjson since "$since" '
    [ (.entries // [])[]
      | select(.served_at != null)
      | select((.event // "") == "served" or (.event // "") == "reverted")
      | select((.served_at | fromdateiso8601) > $since) ]
    | length' 2>/dev/null || echo 0)
  case "$hits" in ''|*[!0-9]*) hits=0 ;; esac
  if [ "$hits" -ge "$SERVE_EVENTS_PER_HOUR_MAX" ]; then
    log "serve-rate: BLOCKED — $hits serve event(s) in the trailing 60 min (cap $SERVE_EVENTS_PER_HOUR_MAX); ${outgoing:-none} -> $incoming deferred (no head movement). Re-run later or pass --force-cadence '<reason>'."
    exit 3
  fi
  log "serve-rate: $hits serve event(s) in the trailing 60 min (cap $SERVE_EVENTS_PER_HOUR_MAX) — deploying ${outgoing:-none} -> $incoming"
  return 0
}

# REEA-1690 — serve_probe <pre|post> <tag> <base>
#
# AC-2: a 10-request shopper-surface probe in the 60 s before and after each
# flip. `pre` measures the incoming slot on its loopback port (a non-200 blocks
# the flip); `post` measures the public shopper surface (a non-200 triggers an
# immediate rollback). The result row is written to the ledger volume by
# serve-probe.sh and published by GET /api/deploys. Best-effort if the script
# is missing (pre-REEA-1690 host sync): the stamp/health gate still runs.
serve_probe() {
  local phase="$1" tag="$2" base="$3"
  [ -x "$SERVE_PROBE" ] || { log "probe: $SERVE_PROBE missing — probe gate skipped (pre-REEA-1690 sync)"; return 0; }
  if "$SERVE_PROBE" run --tag "$tag" --phase "$phase" --base "$base" \
      --requests "${SERVE_PROBE_REQUESTS:-10}" \
      --window-seconds "${SERVE_PROBE_WINDOW_SECONDS:-60}" >>"$LOG" 2>&1; then
    log "probe: $phase PASS — 10/10 shopper-surface 200 on $base for $tag"
    return 0
  fi
  log "probe: $phase FAIL — at least one non-200 shopper-surface response on $base for $tag"
  return 1
}

# REEA-1336 / REEA-1392 — cadence_guard <outgoing tag> <incoming tag>
#
# Exit 3 (a distinct code the workflow reports as "deferred", not "failed")
# when a LIVE QA pass window is open and neither exception applies. The check
# runs BEFORE any mutation, so a blocked deploy leaves the served head untouched.
#
# REEA-1392 — a window whose owning ticket is `done`/`cancelled`, or whose lease
# has expired, is STALE, not live. It must not defer anything: the guard logs
# `qa_window STALE (ticket=<id> terminal|expired)`, closes it on the host, and
# proceeds. This is the structural fix for the 2026-11-29 freeze, where a window
# on REEA-1376 outlived the ticket by 80 minutes and deferred every deploy for
# 3.5 hours.
cadence_guard() {
  local outgoing="$1" incoming="$2" window state orphaned reason ticket status
  [ -x "$QA_WINDOW" ] || { log "cadence: $QA_WINDOW missing — guard skipped (pre-REEA-1336 sync)"; return 0; }

  # REEA-1690 — a pinned gate read is checked first: it is the hold the
  # 2026-12-04 incident violated. Then the freeze, then the serve-rate cap.
  pin_guard "$outgoing" "$incoming"

  # REEA-1626 — a release-candidate freeze is checked next; it is the stricter
  # hold and shares this guard's exceptions.
  freeze_guard "$outgoing" "$incoming"

  # REEA-1690 — no more than two head flips per trailing hour.
  serve_rate_guard "$outgoing" "$incoming"

  if [ "$MODE" = "rollback" ]; then
    log "cadence: rollback — guard bypassed (restoring ${outgoing:-previous} -> $incoming; the safety valve is never blocked)"
    return 0
  fi

  window=$("$QA_WINDOW" status 2>/dev/null || true)
  state=$(printf '%s' "$window" | jq -r '.state // "closed"' 2>/dev/null || echo "closed")
  orphaned=$(printf '%s' "$window" | jq -r '.orphaned // false' 2>/dev/null || echo "false")
  reason=$(printf '%s' "$window" | jq -r '.orphaned_reason // empty' 2>/dev/null || true)
  ticket=$(printf '%s' "$window" | jq -r '.current.ticket // "unknown"' 2>/dev/null || echo "unknown")

  if [ "$state" != "open" ]; then
    log "cadence: no QA pass window open — deploying ${outgoing:-none} -> $incoming"
    return 0
  fi

  # REEA-1392 AC-1: a stale window is closed and the deploy proceeds.
  if [ "$orphaned" = "true" ]; then
    log "cadence: qa_window STALE (ticket=$ticket $reason) — closing the stale window; deploying ${outgoing:-none} -> $incoming"
    "$QA_WINDOW" sweep >>"$LOG" 2>&1 || log "warning: qa-window.sh sweep failed — window will be swept on the next deploy"
    return 0
  fi

  status=$(printf '%s' "$window" | jq -r '(.current.ticket // "unknown") + " open since " + (.current.started_at // "unknown") + " (served " + ((.current.stamp // "unrecorded")[0:12]) + ", lease until " + (.current.expires_at // "unknown") + ")"' 2>/dev/null || echo "unknown")

  if [ -n "$FORCE_CADENCE" ]; then
    log "cadence: OVERRIDE — QA pass window $status; deploying ${outgoing:-none} -> $incoming anyway: $FORCE_CADENCE"
    return 0
  fi

  log "cadence: BLOCKED — QA pass window $status; ${outgoing:-none} -> $incoming deferred (no head movement). Close the window with qa-window.sh close, or re-run with --force-cadence '<reason>'."
  exit 3
}

# ledger_head_stamp — newest recorded stamp (empty when none/unreadable).
ledger_head_stamp() {
  [ -x "$LEDGER" ] || { printf ''; return 0; }
  "$LEDGER" head-stamp 2>/dev/null || true
}

# reconcile_ledger <tag> <slot> — if the ledger's newest transition is not the
# tag this stack is actually serving, append a reconciled entry. This is the
# anti-drift guard for a stack brought up without a switch (restore, manual
# `compose up`, ansible reconcile).
reconcile_ledger() {
  local tag="$1" slot="$2" head
  [ -n "$tag" ] || return 0
  head=$(ledger_head_stamp)
  if [ "$head" = "$tag" ]; then
    log "deploy ledger head already $tag"
  else
    log "deploy ledger head '${head:-none}' != served $tag — recording reconciled transition"
    record_served "$tag" "$slot" "reconciled" "$head"
  fi
}

# --- static config ----------------------------------------------------------
[ -f "$COMPOSE" ] || die "missing $COMPOSE (run infra/ansible/playbook.yml)"
[ -f "$RELEASE_ENV" ] || die "missing $RELEASE_ENV (site address is unset)"
[ -f "$APP_ENV" ] || die "missing $APP_ENV (runtime secrets are unset)"

REPO=$(sed -n 's/^REEMCO_IMAGE_REPO=//p' "$RELEASE_ENV" | tail -1)
REPO=${REPO:-ghcr.io/smartprogrammer93/reemco}
# REEA-1690 — the public shopper surface the post-flip probe measures. Non-secret
# site config; a bare host gets TLS, matching verify.sh.
SITE=$(sed -n 's/^REEMCO_SITE_ADDRESS=//p' "$RELEASE_ENV" | tail -1)
case "$SITE" in
  http://*|https://*) : ;;
  "") : ;;
  *) SITE="https://$SITE" ;;
esac
SITE="${SITE%/}"
PROFILES=$(sed -n 's/^REEMCO_COMPOSE_PROFILES=//p' "$RELEASE_ENV" | tail -1)
PROFILE_ARGS=()
for p in $PROFILES; do PROFILE_ARGS+=(--profile "$p"); done

# One deploy at a time. A half-applied slot switch is worse than a queued run.
mkdir -p "$(dirname "$LOCK")"
exec 9>"$LOCK"
flock -w 900 9 || die "another deploy is holding $LOCK (waited 900s)"

# --- deploy state -----------------------------------------------------------
BLUE_TAG=""
GREEN_TAG=""
ACTIVE="app"

read_state() {
  if [ -f "$TAG_FILE" ]; then
    BLUE_TAG=$(sed -n 's/^REEMCO_IMAGE_TAG=//p' "$TAG_FILE" | tail -1)
    GREEN_TAG=$(sed -n 's/^REEMCO_IMAGE_TAG_GREEN=//p' "$TAG_FILE" | tail -1)
    ACTIVE=$(sed -n 's/^REEMCO_ACTIVE_SLOT=//p' "$TAG_FILE" | tail -1)
  fi
  case "$ACTIVE" in
    app|app_green) : ;;
    *) ACTIVE="app" ;;
  esac
  # Migration from the pre-REEA-1262 single-slot file: the green slot did not
  # exist, so it starts on the same image as blue until the first switch.
  [ -n "$GREEN_TAG" ] || GREEN_TAG="$BLUE_TAG"
}

# write_state <blue_tag> <green_tag> <active_slot>
# Atomic (tmp + rename) so an interrupted deploy cannot leave a half-written
# state file, and it keeps the 0640 root:deploy posture of /etc/reemco.
write_state() {
  local blue="$1" green="$2" active="$3" tmp
  tmp=$(mktemp "$ETC/image-tag.env.XXXXXX")
  {
    echo "# Written by deploy.sh/rollback.sh. Do not hand-edit."
    echo "REEMCO_IMAGE_TAG=$blue"
    echo "REEMCO_IMAGE_TAG_GREEN=$green"
    echo "REEMCO_ACTIVE_SLOT=$active"
    echo "REEMCO_APP_UPSTREAM=$active:3000"
  } >"$tmp"
  chmod 0640 "$tmp"
  chown root:deploy "$tmp" 2>/dev/null || true
  mv "$tmp" "$TAG_FILE"
}

# write_prev <tag> <slot> — the rollback target, written BEFORE any mutation.
write_prev() {
  local tag="$1" slot="$2" tmp
  tmp=$(mktemp "$ETC/image-tag.prev.env.XXXXXX")
  {
    echo "# Written by deploy.sh. Do not hand-edit."
    echo "REEMCO_IMAGE_TAG=$tag"
    echo "REEMCO_PREV_SLOT=$slot"
  } >"$tmp"
  chmod 0640 "$tmp"
  chown root:deploy "$tmp" 2>/dev/null || true
  mv "$tmp" "$PREV_FILE"
}

slot_tag() {
  case "$1" in
    app) printf '%s' "$BLUE_TAG" ;;
    app_green) printf '%s' "$GREEN_TAG" ;;
  esac
}
slot_port() {
  case "$1" in
    app) echo 3000 ;;
    app_green) echo 3001 ;;
  esac
}
other_slot() {
  if [ "$1" = "app" ]; then echo app_green; else echo app; fi
}

compose() {
  docker compose -f "$COMPOSE" "${PROFILE_ARGS[@]}" \
    --env-file "$RELEASE_ENV" --env-file "$TAG_FILE" "$@"
}

# REEA-1061 — redis and the proxy run as non-root users, but a named volume is
# created root-owned on first use. Chown the volumes idempotently before `up`
# using the same digest-pinned images (no extra image, no mutable tag).
ensure_volume_ownership() {
  local cfg redis_img proxy_img redis_vol caddy_data caddy_config
  cfg=$(compose config --format json 2>/dev/null) || {
    log "warning: compose config failed; skipping volume ownership fix"
    return 0
  }
  redis_img=$(jq -r '.services.redis.image // empty' <<<"$cfg")
  proxy_img=$(jq -r '.services.proxy.image // empty' <<<"$cfg")
  redis_vol=$(jq -r '.volumes.redis.name // "reemco_redis"' <<<"$cfg")
  caddy_data=$(jq -r '.volumes["caddy-data"].name // "reemco_caddy-data"' <<<"$cfg")
  caddy_config=$(jq -r '.volumes["caddy-config"].name // "reemco_caddy-config"' <<<"$cfg")

  if [ -n "$redis_img" ] && docker volume inspect "$redis_vol" >/dev/null 2>&1; then
    docker run --rm -v "$redis_vol:/data" --entrypoint sh "$redis_img" \
      -c 'chown -R valkey:valkey /data' >/dev/null 2>&1 \
      || log "warning: could not chown $redis_vol to valkey"
  fi
  if [ -n "$proxy_img" ] && docker volume inspect "$caddy_data" >/dev/null 2>&1; then
    docker run --rm -v "$caddy_data:/data" -v "$caddy_config:/config" --entrypoint sh "$proxy_img" \
      -c 'chown -R 1000:1000 /data /config' >/dev/null 2>&1 \
      || log "warning: could not chown $caddy_data/$caddy_config to 1000:1000"
  fi
}

# switch_upstream <slot> — point Caddy at the given slot. The CLI adapts the
# versioned Caddyfile with the exec environment (the same placeholder the
# proxy's own env carries), and Caddy validates before swapping: on error the
# RUNNING config is kept, so the caller can rely on the old slot still serving.
switch_upstream() {
  local slot="$1" proxy_cid
  proxy_cid=$(compose ps -q proxy 2>/dev/null | head -1)
  [ -n "$proxy_cid" ] || proxy_cid=$(docker ps -q --filter "label=com.docker.compose.service=proxy" | head -1)
  [ -n "$proxy_cid" ] || die "no proxy container found (compose project reemco)"

  log "switching proxy upstream to ${slot}:3000"
  docker exec -e REEMCO_APP_UPSTREAM="${slot}:3000" "$proxy_cid" \
    caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile >>"$LOG" 2>&1
}

# wait_ready <slot> <tag> — AC-2: the new build must answer 200 on the commit
# stamp (the exact artifact), /api/health AND one real search on its OWN port
# before it can receive a shopper request. /api/health walks the live funnel
# (18-26 s cold) and legitimately 503s once, so retry until the bounded
# deadline; a genuinely broken build fails every attempt.
wait_ready() {
  local slot="$1" tag="$2" port deadline commit code search
  port=$(slot_port "$slot")
  deadline=$((SECONDS + ${READY_TIMEOUT:-360}))
  while [ "$SECONDS" -lt "$deadline" ]; do
    commit=$(curl -fsS -m 5 "http://127.0.0.1:${port}/__commit.txt" 2>/dev/null | tr -d '[:space:]' || true)
    if [ "$commit" = "$tag" ]; then
      code=$(curl -s -o /tmp/reemco-ready-health.json -w '%{http_code}' -m 60 \
        "http://127.0.0.1:${port}/api/health" || echo 000)
      if [ "$code" = "200" ]; then
        # REEA-1463 — the readiness GET is a probe, not shopper demand.
        search=$(curl -s -o /dev/null -w '%{http_code}' -m 90 \
          -H 'X-Reemco-Probe: 1' \
          "http://127.0.0.1:${port}/results?q=iphone+17+pro" || echo 000)
        if [ "$search" = "200" ]; then
          log "slot $slot ready: stamp=$tag health=200 search=200"
          return 0
        fi
        log "slot $slot: search returned $search — retrying"
      else
        log "slot $slot: health returned $code — retrying"
      fi
    else
      log "slot $slot: stamp '${commit:-none}' != $tag — waiting"
    fi
    sleep 5
  done
  return 1
}

# reconcile_stack <slot> — converge the stack shape without a switch: start
# redis/proxy plus the ACTIVE slot, then make sure Caddy points at it. Used by
# the ansible "reconcile stack" task and by the idempotent same-tag deploy.
reconcile_stack() {
  local slot="$1"
  ensure_volume_ownership
  compose up -d --remove-orphans redis proxy "$slot" >>"$LOG" 2>&1 \
    || log "warning: compose reconcile failed; verifying the running stack as-is"
  switch_upstream "$slot" || log "warning: caddy reload failed — proxy keeps its previous upstream"
}

# ---------------------------------------------------------------------------
read_state

if [ "$RECONCILE" = "1" ]; then
  log "reconcile requested: active=$ACTIVE blue=${BLUE_TAG:-none} green=${GREEN_TAG:-none}"
  # Normalise the state file (also migrates a pre-REEA-1262 single-slot file).
  write_state "$BLUE_TAG" "$GREEN_TAG" "$ACTIVE"
  reconcile_stack "$ACTIVE"
  ACTIVE_TAG=$(slot_tag "$ACTIVE")
  case "$ACTIVE_TAG" in
    ""|0000000000000000000000000000000000000000)
      log "no tag deployed yet — reconcile only"
      exit 0
      ;;
  esac
  reconcile_ledger "$ACTIVE_TAG" "$ACTIVE"
  exec /opt/reemco/scripts/verify.sh --tag "$ACTIVE_TAG"
fi

[ -n "$TAG" ] || die "--tag is required (the pinned 40-char commit sha)"
printf '%s' "$TAG" | grep -Eq '^[0-9a-f]{40}$' || die "tag '$TAG' is not a 40-char lowercase commit sha"

ACTIVE_TAG=$(slot_tag "$ACTIVE")
log "${MODE} requested: tag=$TAG active=$ACTIVE (${ACTIVE_TAG:-none}) dry_run=$DRY_RUN"

if [ "$TAG" = "$ACTIVE_TAG" ]; then
  # Idempotent re-check: the tag is unchanged, but the stack shape may not be
  # (e.g. a service was added). Converge it, then run the same gate.
  log "tag $TAG is already active on $ACTIVE — reconciling stack shape, then re-verifying"
  write_state "$BLUE_TAG" "$GREEN_TAG" "$ACTIVE"
  reconcile_stack "$ACTIVE"
  reconcile_ledger "$TAG" "$ACTIVE"
  exec /opt/reemco/scripts/verify.sh --tag "$TAG"
fi

TARGET=$(other_slot "$ACTIVE")
TARGET_TAG=$(slot_tag "$TARGET")

# Fail BEFORE mutating anything if the artifact is not on the box. The CI
# workflow builds it; the manual fallback builds it by hand first.
if ! docker image inspect "${REPO}:${TAG}" >/dev/null 2>&1; then
  die "image ${REPO}:${TAG} is not present on this host — service untouched (still on ${ACTIVE_TAG:-nothing}). Build it first: docker build -f infra/Dockerfile --build-arg REEMCO_COMMIT=$TAG -t ${REPO}:$TAG ."
fi

# REEA-1336 — cadence guard BEFORE any mutation. A QA pass window in flight
# defers this switch (exit 3, nothing touched) unless it is a rollback or an
# explicit --force-cadence override; see the header contract.
cadence_guard "$ACTIVE_TAG" "$TAG"

if [ "$DRY_RUN" = "1" ]; then
  log "dry run: would start $TARGET with $TAG alongside $ACTIVE, probe the slot 10x, switch the proxy only after health+search 200 and the pre-flip probe, probe the public surface 10x, then stop $ACTIVE"
  exit 0
fi

# Save the rollback target BEFORE mutating anything: the tag the currently
# active slot is serving. rollback.sh starts that slot again and switches back.
write_prev "$ACTIVE_TAG" "$ACTIVE"
log "rollback target recorded: $ACTIVE (${ACTIVE_TAG:-none})"

# Point the target slot at the new tag in the state file. The active slot keeps
# its tag, so both images stay addressable by compose.
if [ "$TARGET" = "app" ]; then
  NEW_BLUE="$TAG"
  NEW_GREEN="$GREEN_TAG"
else
  NEW_BLUE="$BLUE_TAG"
  NEW_GREEN="$TAG"
fi
write_state "$NEW_BLUE" "$NEW_GREEN" "$ACTIVE"

log "starting $TARGET with $TAG alongside $ACTIVE (${ACTIVE_TAG:-none})"
ensure_volume_ownership
if ! compose up -d --no-deps --force-recreate "$TARGET" >>"$LOG" 2>&1; then
  log "compose up failed for $TARGET — $ACTIVE is still serving; no switch happened"
  compose stop "$TARGET" >>"$LOG" 2>&1 || true
  exit 1
fi

if ! wait_ready "$TARGET" "$TAG"; then
  log "new build $TAG never became ready on $TARGET — stopping it; $ACTIVE keeps serving ${ACTIVE_TAG:-nothing} (AC-3)"
  compose stop "$TARGET" >>"$LOG" 2>&1 || true
  exit 1
fi

# REEA-1690 AC-2 — the 60 s BEFORE probe on the incoming slot's own port. Ten
# shopper-surface requests must all be 200; any non-200 blocks the flip and the
# old head keeps serving. Nothing has been switched yet, so this is reversible
# by construction.
if ! serve_probe pre "$TAG" "http://127.0.0.1:$(slot_port "$TARGET")"; then
  log "pre-flip probe FAILED on $TARGET:$TAG — blocking the flip; $ACTIVE keeps serving ${ACTIVE_TAG:-nothing}"
  compose stop "$TARGET" >>"$LOG" 2>&1 || true
  exit 1
fi

if ! switch_upstream "$TARGET"; then
  log "caddy reload failed — proxy kept ${ACTIVE}:3000; stopping $TARGET (AC-3)"
  compose stop "$TARGET" >>"$LOG" 2>&1 || true
  exit 1
fi

# From here the new build is the served one. Record it before verifying so the
# state file cannot describe an upstream that is no longer live.
write_state "$NEW_BLUE" "$NEW_GREEN" "$TARGET"
# REEA-1291 — the head changed NOW: append the provenance transition before the
# gate runs, so a build that fails verification is still recorded as having been
# served (and the revert below records the way back). REEA-1336 — the outgoing
# stamp is recorded with it, so one row carries both sides of the transition.
record_served "$TAG" "$TARGET" "served" "$ACTIVE_TAG"

# REEA-1690 AC-2 — the 60 s AFTER probe on the public shopper surface. A
# non-200 is an immediate rollback: the flip itself must not leave shoppers on
# 503 for the verify gate's duration.
if ! serve_probe post "$TAG" "$SITE"; then
  log "post-flip probe FAILED for $TAG — switching the proxy back to $ACTIVE immediately"
  if ! switch_upstream "$ACTIVE"; then
    log "ROLLBACK SWITCH FAILED — page the on-call (proxy may still point at $TARGET)"
  else
    record_served "$ACTIVE_TAG" "$ACTIVE" "reverted" "$TAG"
  fi
  write_state "$NEW_BLUE" "$NEW_GREEN" "$ACTIVE"
  compose stop "$TARGET" >>"$LOG" 2>&1 || true
  exit 1
fi

if /opt/reemco/scripts/verify.sh --tag "$TAG"; then
  log "deploy verified: $TAG on $TARGET"
else
  log "post-switch verify FAILED for $TAG — switching the proxy back to $ACTIVE"
  if ! switch_upstream "$ACTIVE"; then
    log "ROLLBACK SWITCH FAILED — page the on-call (proxy may still point at $TARGET)"
  else
    # REEA-1291 — the head moved back; record the revert so a QA verdict taken
    # across this window can see the flip instead of an unchanged first-seen.
    record_served "$ACTIVE_TAG" "$ACTIVE" "reverted" "$TAG"
  fi
  # The active slot is the old one again; the target slot keeps the new tag
  # recorded (it will be overwritten by the next deploy or rollback).
  write_state "$NEW_BLUE" "$NEW_GREEN" "$ACTIVE"
  compose stop "$TARGET" >>"$LOG" 2>&1 || true
  exit 1
fi

log "stopping $ACTIVE (${ACTIVE_TAG:-none}) — kept stopped for rollback, not removed"
compose stop "$ACTIVE" >>"$LOG" 2>&1 || log "warning: could not stop $ACTIVE; it is idle (proxy points at $TARGET)"

log "deploy complete: $TAG is served by $TARGET; rollback target $ACTIVE (${ACTIVE_TAG:-none}) recorded in $PREV_FILE"
