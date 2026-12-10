#!/usr/bin/env bash
# REEA-1194 — availability record for /api/health and /__commit.txt.
#
# Why: the 7-day availability question had no durable answer on the box. The
# legacy reemco-health.timer only samples /api/health twice a day and writes to
# the journal, and the GitHub-hosted probe measures the public pages, not these
# two routes. This script is the on-box half of the record: a timestamped JSONL
# line every run, so "was the app answering at 02:40?" has a file to read
# instead of a journal that rotates.
#
# Scope / Least Privilege: read-only HTTP against loopback. No secrets, no
# credentials, no writes outside /var/log/reemco. It runs as root only because
# /var/log/reemco is root-owned; the work itself needs no privilege.
#
# Loopback only, deliberately: this records the APP. The public edge (DNS, TLS,
# Caddy) is measured by .github/workflows/uptime.yml from outside the box, which
# is also the only probe that survives the box dying.
#
# Record:  /var/log/reemco/uptime.jsonl  (one JSON object per run, self-rotated)
# Alerts:  /var/log/reemco/uptime-alerts.log + a failed systemd unit (journal).
#          A failed unit is NOT a human alert by itself — the human-facing alert
#          is the deduped GitHub issue opened by .github/workflows/uptime.yml.
#
# Usage: /opt/reemco/scripts/uptime-probe.sh
# Exit:  0 = both routes answered and matched; 1 = a route failed (alert line
#         written, systemd unit goes red).
set -uo pipefail

# REEA-1731 — captured BEFORE any slot resolution or HTTP read, so the ledger
# drift guard below can tell a deploy-path transition written during this run
# (the deploy switch is exact and owns the head) from a change made outside it.
run_started_at=$(date -u +%FT%TZ)

RECORD=${UPTIME_RECORD:-/var/log/reemco/uptime.jsonl}
ALERTS=${UPTIME_ALERTS:-/var/log/reemco/uptime-alerts.log}
# REEA-1262/REEA-1291 — the app runs as a blue/green pair and a hardcoded
# 127.0.0.1:3000 probes the STOPPED slot after a switch to `app_green`, so every
# 10-minute tick would alert against a healthy box (and the ledger drift guard
# below would never see the served head). Resolve the ACTIVE slot from the
# deploy state, exactly as health-probe.sh/link-smoke.sh do.
TAG_FILE=/etc/reemco/image-tag.env
ACTIVE=$(sed -n 's/^REEMCO_ACTIVE_SLOT=//p' "$TAG_FILE" 2>/dev/null | tail -1 || true)
case "$ACTIVE" in
  app_green) PORT=3001 ;;
  app) PORT=3000 ;;
  *)
    printf 'uptime-probe: no REEMCO_ACTIVE_SLOT in %s; falling back to the blue slot\n' "$TAG_FILE" >&2
    PORT=3000
    ACTIVE="app"
    ;;
esac
HEALTH_URL=${UPTIME_HEALTH_URL:-http://127.0.0.1:${PORT}/api/health}
COMMIT_URL=${UPTIME_COMMIT_URL:-http://127.0.0.1:${PORT}/__commit.txt}
TIMEOUT_S=${UPTIME_TIMEOUT_S:-45}
# 20 MB at ~1 line/10 min is ~3 years; rotate anyway so a bad loop cannot fill
# the disk. One previous file is kept for post-incident forensics.
MAX_RECORD_BYTES=${UPTIME_MAX_RECORD_BYTES:-20971520}
# REEA-1302 — latency tripwire. The availability record above already stores the
# measured seconds for both routes; this turns that history into a budget that
# ALERTS on regression instead of being read by hand. /__commit.txt is the
# host/control-plane probe (a static file served by the app process); /api/health
# is now a cheap static liveness answer (build stamp only, no funnel walk), so
# it is budgeted like a host-latency metric. The funnel walk moved to
# /api/health/deep and is run by verify.sh and the twice-daily health timer.
LATENCY_RECORD=${UPTIME_LATENCY_RECORD:-/var/log/reemco/latency.jsonl}
# The deploy ledger volume is mounted read-only in the app, so writing the
# summary here lets GET /api/deploys publish the same line QA reads on the box.
LEDGER_DIR=${UPTIME_LEDGER_DIR:-/var/lib/docker/volumes/reemco_ledger/_data}
LATENCY_WINDOW=${UPTIME_LATENCY_WINDOW:-12}      # 12 x 10 min = 2 h rolling
LATENCY_MIN_SAMPLES=${UPTIME_LATENCY_MIN_SAMPLES:-6}
COMMIT_P75_BUDGET_S=${UPTIME_COMMIT_P75_BUDGET_S:-0.5}
HEALTH_P75_BUDGET_S=${UPTIME_HEALTH_P75_BUDGET_S:-20}

ts=$(date -u +%FT%TZ)
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# curl only creates the -o file after it connects, so pre-create both: the
# parsers below must never trip on a missing file after a dead route.
: >"$tmp/health.json"
: >"$tmp/commit.txt"

probe() { # <url> <outfile> -> "<http_code> <seconds>"
  local url="$1" out="$2" res
  res=$(curl -sS -m "$TIMEOUT_S" -o "$out" -w '%{http_code} %{time_total}' "$url" 2>/dev/null || true)
  [ -n "$res" ] || res="000 0"
  printf '%s' "$res"
}

read -r hcode htime <<<"$(probe "$HEALTH_URL" "$tmp/health.json")"
read -r ccode ctime <<<"$(probe "$COMMIT_URL" "$tmp/commit.txt")"

# /api/health must be a real 200 with ok:true and a build stamp; a 200 error
# envelope or an empty body is a failure, not availability.
build=$(jq -r '.build // empty' "$tmp/health.json" 2>/dev/null || true)
okfield=$(jq -r '.ok // false' "$tmp/health.json" 2>/dev/null || true)
sha=$(tr -d '[:space:]' <"$tmp/commit.txt" 2>/dev/null | head -c 64 || true)

health_ok=false
commit_ok=false
[ "$hcode" = "200" ] && [ "$okfield" = "true" ] && [[ "$build" =~ ^[0-9a-f]{12,40}$ ]] && health_ok=true
[ "$ccode" = "200" ] && [[ "$sha" =~ ^[0-9a-f]{40}$ ]] && commit_ok=true
ok=false
[ "$health_ok" = "true" ] && [ "$commit_ok" = "true" ] && ok=true

if [ -f "$RECORD" ] && [ "$(stat -c %s "$RECORD" 2>/dev/null || echo 0)" -gt "$MAX_RECORD_BYTES" ]; then
  mv -f "$RECORD" "$RECORD.1"
fi

jq -nc \
  --arg ts "$ts" \
  --arg hc "$hcode" --arg ht "$htime" --arg hb "$build" \
  --arg cc "$ccode" --arg ct "$ctime" --arg cs "$sha" \
  --argjson ok "$ok" \
  '{ts:$ts,
    health_code:($hc|tonumber? // 0), health_s:($ht|tonumber? // 0), health_build:$hb,
    commit_code:($cc|tonumber? // 0), commit_s:($ct|tonumber? // 0), commit_sha:$cs,
    ok:$ok}' >>"$RECORD" 2>/dev/null \
  || printf '%s {"ts":"%s","health_code":"%s","commit_code":"%s","ok":%s}\n' \
       "$ts" "$ts" "$hcode" "$ccode" "$ok" >>"$RECORD"

# REEA-1291 — ledger drift guard. The deploy path writes the provenance ledger
# at the switch; if the head changes WITHOUT that path (a manual image swap, a
# restore, a container restarted on an older tag), the ledger would keep naming
# the previous stamp and QA's "stable since" read would be wrong. Ten minutes is
# the reconciliation granularity — the deploy path itself is exact.
#
# REEA-1731 — the guard used to append an `observed` row for the stamp it had
# probed whenever the ledger head differed, without asking WHEN the head row was
# written. A deploy switch that landed inside this run (the probe resolves the
# slot from image-tag.env, which deploy.sh only rewrites after verify) therefore
# appended the PRE-switch stamp on top of the deploy's exact `served` row; the
# next verify.sh check 6 read that observed row as the head and auto-reverted a
# healthy deploy. The deploy path is exact, so an `observed` row is only correct
# for a head whose served_at is not newer than this run's start: a row written
# after run_started_at is the deploy's transition, not an out-of-band change.
# A missing/malformed served_at stays conservative (append) so a manual change
# is never silently dropped.
LEDGER=${UPTIME_DEPLOY_LEDGER:-/opt/reemco/scripts/deploy-ledger.sh}
if [ "$commit_ok" = "true" ] && [ -x "$LEDGER" ]; then
  ledger_head=$("$LEDGER" head-stamp 2>/dev/null || true)
  if [ "$ledger_head" != "$sha" ]; then
    ledger_served_at=$("$LEDGER" show 2>/dev/null \
      | jq -r '(.entries // [])[0].served_at // empty' 2>/dev/null || true)
    if [[ "$ledger_served_at" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$ ]] \
       && [[ "$ledger_served_at" > "$run_started_at" ]]; then
      printf '%s ledger head %s served_at=%s is newer than probe start %s; deploy path owns the transition, skipping observed row for %s\n' \
        "$ts" "$ledger_head" "$ledger_served_at" "$run_started_at" "$sha" >&2
    else
      "$LEDGER" record --stamp "$sha" --slot "$ACTIVE" --mode observed --event observed \
        --run-id "uptime-probe" >/dev/null 2>&1 \
        || printf '%s WARN deploy ledger could not record observed head %s\n' "$ts" "$sha" >&2
    fi
  fi
fi

# REEA-1302 — rolling p75 latency budget. Only 200 responses count: a refused
# connection during a blue/green switch or a 503 from the funnel cap is an
# availability event already alerted above, not a latency reading. The p75 is
# over a 2 h window so one deploy-verification spike cannot trip the budget, and
# the same budget that alerts is published (latency.jsonl + latency.json in the
# ledger volume) so a QA verdict can quote the reading it was measured against.
tail -n "$LATENCY_WINDOW" "$RECORD" 2>/dev/null >"$tmp/window.jsonl" || true
lat_json=$(jq -s \
  --arg ts "$ts" \
  --argjson window "$LATENCY_WINDOW" \
  --argjson minn "$LATENCY_MIN_SAMPLES" \
  --argjson cb "$COMMIT_P75_BUDGET_S" \
  --argjson hb "$HEALTH_P75_BUDGET_S" '
  def pct($a;$p): ($a|sort) as $s | ($s|length) as $n
    | if $n==0 then null else $s[([(($n*$p)|floor),($n-1)]|min)] end;
  ([.[]|select(type=="object")]) as $rows
  | ([$rows[]|select(.commit_code==200)|.commit_s]) as $c
  | ([$rows[]|select(.health_code==200)|.health_s]) as $h
  | ($c|length) as $cn | ($h|length) as $hn
  | {version:1,
     generated_at:$ts,
     source:"infra/scripts/uptime-probe.sh (10-minute on-box loopback probe)",
     window:{samples:($rows|length), max_samples:$window, min_samples:$minn},
     static:{samples:$cn, p50_s:pct($c;0.5), p75_s:pct($c;0.75), budget_s:$cb,
             verdict:(if $cn<$minn then "insufficient"
                      elif (pct($c;0.75)//0) > $cb then "breach" else "ok" end)},
     health:{samples:$hn, p50_s:pct($h;0.5), p75_s:pct($h;0.75), budget_s:$hb,
             verdict:(if $hn<$minn then "insufficient"
                      elif (pct($h;0.75)//0) > $hb then "breach" else "ok" end)}}
  | .breach = ((.static.verdict=="breach") or (.health.verdict=="breach"))' \
  "$tmp/window.jsonl" 2>/dev/null) || lat_json='{}'

if [ -n "$lat_json" ] && [ "$lat_json" != "{}" ]; then
  # The JSONL record must be one object per line (forensics/parsing), while the
  # published ledger file stays human-readable.
  printf '%s' "$lat_json" | jq -c . >>"$LATENCY_RECORD" 2>/dev/null || true
  printf '%s' "$lat_json" >"$tmp/latency.json"
  install -m 0644 "$tmp/latency.json" "$LEDGER_DIR/latency.json" 2>/dev/null \
    || cp -f "$tmp/latency.json" "$LEDGER_DIR/latency.json" 2>/dev/null || true
fi
lat_breach=$(printf '%s' "$lat_json" | jq -r '.breach // false' 2>/dev/null || echo false)
lat_static_p75=$(printf '%s' "$lat_json" | jq -r '.static.p75_s // "n/a"' 2>/dev/null || echo n/a)
lat_health_p75=$(printf '%s' "$lat_json" | jq -r '.health.p75_s // "n/a"' 2>/dev/null || echo n/a)

if [ "$lat_breach" = "true" ]; then
  printf '%s LATENCY ALERT static_p75=%ss budget=%ss health_p75=%ss budget=%ss window=%s\n' \
    "$ts" "$lat_static_p75" "$COMMIT_P75_BUDGET_S" "$lat_health_p75" "$HEALTH_P75_BUDGET_S" "$LATENCY_WINDOW" \
    | tee -a "$ALERTS" >&2
fi

if [ "$ok" = "true" ]; then
  printf '%s OK health=%s/%ss build=%s commit=%s/%ss latency_static_p75=%ss/%ss latency_health_p75=%ss/%ss\n' \
    "$ts" "$hcode" "$htime" "$build" "$ccode" "$ctime" \
    "$lat_static_p75" "$COMMIT_P75_BUDGET_S" "$lat_health_p75" "$HEALTH_P75_BUDGET_S"
  [ "$lat_breach" = "true" ] && exit 3
  exit 0
fi

printf '%s ALERT health=%s/%ss ok=%s build=%s commit=%s/%ss sha=%s\n' \
  "$ts" "$hcode" "$htime" "$okfield" "$build" "$ccode" "$ctime" "$sha" \
  | tee -a "$ALERTS" >&2
exit 1
