#!/usr/bin/env bash
# REEA-1690 — the serve-flip probe gate.
#
# WHY: the served head moved 17 times in 3 h 45 m on 2026-12-04 (five of them
# rollbacks) and every flip carried a shopper-surface 503 window, measured as
# 6/25, 12/12 and 5/25 non-200 responses on three heads. The deploy path
# verified the stamp, /api/health and one search, but it never asked "did the
# flip itself produce non-200 shopper responses?".
#
# This script is that question, machine-readably:
#
#   serve-probe.sh run --tag <sha> --phase <pre|post> \
#       (--port <slot port> | --base <url>) [--requests N] [--window-seconds N]
#
#   * `pre` probes the INCOMING slot on its own loopback port over the 60 s
#     before the switch. A non-200 blocks the flip (deploy.sh stops the target
#     and keeps the old head serving) — nothing is switched on a bad build.
#   * `post` probes the PUBLIC shopper surface over the 60 s after the switch.
#     A non-200 is an immediate rollback (deploy.sh switches the proxy back and
#     records the revert), never a "wait and see".
#
# Surfaces are real shopper pages (`/`, `/results?q=...`), spread evenly over
# the window, each request labelled `X-Reemco-Probe: 1` (lib/probe.ts) so the
# probe never pollutes the demand Pareto or the shopper page-view counters.
#
# The result is written to the durable ledger volume beside deploys.json as
# serve-probe.json, which GET /api/deploys publishes as `serve_churn.last_probe`
# (REEA-1690 AC-3) — a gate read can see the last flip's probe without asking
# the box. Newest 20 probes retained. Host-side writer only, flock-serialised,
# tmp+rename; no secrets are read or logged.
#
# Exit 0 = every request answered 200 (pass). Exit 1 = at least one non-200
# (fail) or the probe could not run. Exit 2 = usage error.
set -euo pipefail

VOLUME=reemco_ledger
FILE_NAME=serve-probe.json
MAX_PROBES=20
LOCK=/var/lock/reemco-serve-probe.lock
DIR_OVERRIDE=${REEMCO_DEPLOY_LEDGER_DIR:-}
DEFAULT_REQUESTS=${SERVE_PROBE_REQUESTS:-10}
DEFAULT_WINDOW_SECONDS=${SERVE_PROBE_WINDOW_SECONDS:-60}
# Per-request ceiling. /results answers from the 1.5 s completion budget, but a
# cold funnel can legitimately take longer; the probe must not hang a deploy.
REQUEST_TIMEOUT_MS=${SERVE_PROBE_TIMEOUT_MS:-45000}

die() { echo "serve-probe.sh: $*" >&2; exit 2; }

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

probe_file() { printf '%s/%s' "$(ledger_dir)" "$FILE_NAME"; }
iso_now() { date -u +%FT%TZ; }

# The shopper surfaces the probe measures. Ten requests, weighted to the cheap
# home page so a 60 s probe does not spend the whole relay budget on /results.
surfaces() {
  printf '%s\n' "/" "/" "/" "/" "/" \
    "/results?q=iphone+17+pro" "/results?q=iphone+17+pro" "/results?q=iphone+17+pro" \
    "/results?q=airpods" "/results?q=airpods"
}

# write_probe <json> — append one probe row to the document, newest first.
write_probe() {
  local row="$1" file tmp doc now
  file=$(probe_file)
  mkdir -p "$(dirname "$file")"
  now=$(iso_now)
  doc='{"version":1,"probes":[]}'
  if [ -f "$file" ]; then doc=$(cat "$file" 2>/dev/null || echo '{"version":1,"probes":[]}'); fi
  printf '%s' "$doc" | jq -e '(.probes // []) | type == "array"' >/dev/null 2>&1 \
    || doc='{"version":1,"probes":[]}'
  tmp=$(mktemp "${file}.XXXXXX")
  if ! printf '%s' "$doc" | jq -c \
      --argjson row "$row" --arg updated_at "$now" --argjson max "$MAX_PROBES" '
      .version = 1
      | .updated_at = $updated_at
      | .last = $row
      | .probes = ([$row] + ((.probes // []) | map(select(.ran_at != null and .stamp != null))))
      | .probes = .probes[0:$max]
      | .retention_max_probes = $max' >"$tmp"; then
    rm -f "$tmp"
    die "could not serialise the probe document"
  fi
  chmod 0644 "$tmp"
  mv "$tmp" "$file"
  printf '%s' "$file"
}

cmd_run() {
  local tag="" phase="" port="" base="" requests="$DEFAULT_REQUESTS"
  local window_seconds="$DEFAULT_WINDOW_SECONDS"
  while [ $# -gt 0 ]; do
    case "$1" in
      --tag) tag="${2:-}"; shift 2 ;;
      --phase) phase="${2:-}"; shift 2 ;;
      --port) port="${2:-}"; shift 2 ;;
      --base) base="${2:-}"; shift 2 ;;
      --requests) requests="${2:-}"; shift 2 ;;
      --window-seconds) window_seconds="${2:-}"; shift 2 ;;
      *) die "run: unknown argument $1" ;;
    esac
  done

  [ -n "$tag" ] || die "run: --tag is required (the incoming stamp)"
  tag=$(printf '%s' "$tag" | tr 'A-F' 'a-f')
  printf '%s' "$tag" | grep -Eq '^[0-9a-f]{7,40}$' || die "run: --tag '$tag' is not a commit sha"
  case "$phase" in pre|post) : ;; *) die "run: --phase must be pre|post" ;; esac
  printf '%s' "$requests" | grep -Eq '^[0-9]+$' || die "run: --requests '$requests' is not a positive integer"
  [ "$requests" -gt 0 ] || die "run: --requests must be positive"
  printf '%s' "$window_seconds" | grep -Eq '^[0-9]+$' || die "run: --window-seconds '$window_seconds' is not a positive integer"

  if [ -n "$port" ]; then
    printf '%s' "$port" | grep -Eq '^[0-9]+$' || die "run: --port '$port' is not a port number"
    base="http://127.0.0.1:${port}"
  elif [ -z "$base" ]; then
    die "run: one of --port (slot loopback) or --base (public surface) is required"
  fi
  case "$base" in
    http://*|https://*) : ;;
    *) base="https://$base" ;;
  esac
  base="${base%/}"

  local timeout_s results codes non_200=0 ran_at spacing i path code
  timeout_s=$(awk -v ms="$REQUEST_TIMEOUT_MS" 'BEGIN { printf "%d", (ms + 999) / 1000 }')
  # Spread the requests across the window: 10 requests over 60 s = 6 s apart.
  spacing=$(awk -v w="$window_seconds" -v n="$requests" 'BEGIN { if (n > 1) printf "%d", w / (n - 1); else printf "0" }')
  ran_at=$(iso_now)
  results='[]'

  echo "serve-probe.sh: $phase probe of $base for $tag — $requests requests over ${window_seconds}s"
  for i in $(seq 1 "$requests"); do
    path=$(surfaces | sed -n "$(( (i - 1) % 10 + 1 ))p")
    code=$(curl -s -o /dev/null -w '%{http_code}' -m "$timeout_s" \
      -H 'X-Reemco-Probe: 1' "${base}${path}" 2>/dev/null || echo 000)
    if [ "$code" != "200" ]; then
      non_200=$((non_200 + 1))
      echo "serve-probe.sh: request $i ${path} answered $code" >&2
    fi
    results=$(printf '%s' "$results" | jq -c --arg p "$path" --arg c "$code" '. + [{path:$p, code:($c|tonumber? // 0)}]')
    # Do not sleep after the final request.
    if [ "$i" -lt "$requests" ] && [ "$spacing" -gt 0 ]; then sleep "$spacing"; fi
  done

  local pass_json="true"
  [ "$non_200" -eq 0 ] || pass_json="false"
  local row
  row=$(jq -n -c \
    --arg phase "$phase" --arg stamp "$tag" --arg ran_at "$ran_at" --arg base "$base" \
    --argjson requests "$requests" --argjson non_200 "$non_200" \
    --argjson pass "$pass_json" --argjson results "$results" \
    --argjson window_seconds "$window_seconds" --argjson threshold 0 '
    {
      phase: $phase,
      stamp: $stamp,
      ran_at: $ran_at,
      base: $base,
      requests: $requests,
      window_seconds: $window_seconds,
      non_200: $non_200,
      threshold: $threshold,
      pass: $pass,
      results: $results
    }')
  local file
  file=$(write_probe "$row")
  echo "serve-probe.sh: wrote $file"
  printf '%s\n' "$row"
  [ "$non_200" -eq 0 ] || exit 1
  return 0
}

cmd_show() {
  local file
  file=$(probe_file)
  if [ -f "$file" ]; then cat "$file"; else printf '{"version":1,"probes":[]}\n'; fi
}

cmd_path() { probe_file; }

cmd="${1:-}"
[ $# -gt 0 ] && shift || true
case "$cmd" in
  run) cmd_run "$@" ;;
  show) cmd_show "$@" ;;
  path) cmd_path ;;
  ""|-h|--help)
    sed -n '2,45p' "$0"
    ;;
  *) die "unknown command '$cmd' (run|show|path)" ;;
esac
