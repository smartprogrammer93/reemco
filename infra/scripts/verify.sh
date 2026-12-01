#!/usr/bin/env bash
# REEA-1044 — post-deploy verification gate. A deploy is only "done" when this
# passes. A rollback is verified by the exact same checks (no special path).
#
#   /opt/reemco/scripts/verify.sh --tag <sha> [--base https://host]
#
# Checks, in order:
#   1. /__commit.txt equals the tag that was deployed (artifact identity)
#   2. the four security headers the Vercel pipeline asserts are present
#   3. /api/health answers 200 through the proxy
#   4. container hardening on the running stack (REEA-1061): non-root redis and
#      proxy, cap_drop ALL, read-only rootfs, pinned image digests, segmented
#      networks; plus the enforced ingress surface (REEA-1087 F9): the published
#      port set is exactly proxy 80/443 + loopback app 3000, and DOCKER-USER
#      carries the Reemco allow-list on v4 and v6. Runs only when docker is
#      available (i.e. on the host).
#   5. secrets hygiene (REEA-1086 F8): no dead KV token, no stale ENV backups
#      (*.env.bak-*); non-env backups such as NOTES.md.bak-* are ignored
#      (REEA-1550 — notes backups belong in /var/backups/reemco/).
#   6. deploy provenance (REEA-1291): the ledger head names the deployed tag, and
#      when the artifact serves GET /api/deploys the wire agrees with it and is
#      no-store. Skipped for a pre-REEA-1291 artifact on rollback (route 404).
# Exit 0 = verified; non-zero = treat the deploy as failed.
set -uo pipefail

TAG=""
BASE=""
while [ $# -gt 0 ]; do
  case "$1" in
    --tag) TAG="${2:-}"; shift 2 ;;
    --base) BASE="${2:-}"; shift 2 ;;
    *) echo "verify.sh: unknown argument $1" >&2; exit 2 ;;
  esac
done

if [ -z "$BASE" ] && [ -f /etc/reemco/release.env ]; then
  BASE=$(sed -n 's/^REEMCO_SITE_ADDRESS=//p' /etc/reemco/release.env | tail -1)
fi
[ -n "$BASE" ] || { echo "verify.sh: no --base and no REEMCO_SITE_ADDRESS" >&2; exit 2; }
# A bare IP has no TLS; a hostname does.
case "$BASE" in
  http://*|https://*) : ;;
  *) BASE="https://$BASE" ;;
esac
BASE="${BASE%/}"

fail() { echo "VERIFY FAILED: $*" >&2; exit 1; }
echo "verifying $BASE"

# 1. Artifact identity. Retry briefly: Caddy may still be warming the upstream.
SERVED=""
for _ in $(seq 1 20); do
  SERVED=$(curl -fsS -m 10 "$BASE/__commit.txt" 2>/dev/null | tr -d '[:space:]' || true)
  [ "$SERVED" = "$TAG" ] && break
  sleep 3
done
if [ -z "$TAG" ]; then
  echo "commit stamp: $SERVED (no --tag given, not compared)"
elif [ "$SERVED" != "$TAG" ]; then
  fail "commit stamp mismatch: served '$SERVED' != deployed '$TAG'"
else
  echo "commit stamp OK: $SERVED"
fi

# 2. Security headers. The app's middleware owns CSP/CTO/Referrer-Policy;
# Caddy adds HSTS. Missing any of them means the proxy or app is misconfigured.
# REEA-1088 — presence alone is not enough for the CSP: the policy must be the
# strict per-request nonce policy. `script-src 'self' 'unsafe-inline'` is what
# shipped on 682f3db and let inline-script XSS through; a nonce policy without
# 'strict-dynamic' (or with the nonce missing from the served header) means the
# proxy stopped running. Either is a regression, so fail the deploy.
HEADERS=$(curl -fsSI -m 15 "$BASE/" 2>/dev/null || true)
[ -n "$HEADERS" ] || fail "GET / returned no headers"
for H in content-security-policy x-content-type-options referrer-policy strict-transport-security; do
  printf '%s\n' "$HEADERS" | grep -iq "^$H:" || fail "missing security header: $H"
done
CSP=$(printf '%s\n' "$HEADERS" | grep -i '^content-security-policy:' | sed -E 's/^[^:]+:[[:space:]]*//' | tail -1)
SCRIPT_SRC=$(printf '%s' "$CSP" | tr ';' '\n' | grep -i '^[[:space:]]*script-src' | head -1)
[ -n "$SCRIPT_SRC" ] || fail "CSP has no script-src directive (REEA-1088)"
printf '%s' "$SCRIPT_SRC" | grep -Eq "'nonce-[A-Za-z0-9+/_-]+={0,2}'" || fail "CSP script-src has no nonce (REEA-1088)"
printf '%s' "$SCRIPT_SRC" | grep -q "'strict-dynamic'" || fail "CSP script-src lacks 'strict-dynamic' (REEA-1088)"
if printf '%s' "$SCRIPT_SRC" | grep -q "'unsafe-inline'"; then
  fail "CSP script-src still allows 'unsafe-inline' (REEA-1088)"
fi
# REEA-1085 (F7b): reverse_proxy must not fingerprint the proxy. The Caddyfile
# strips Via with handle_response; if it leaks again the edge config regressed.
printf '%s\n' "$HEADERS" | grep -iq "^via:" && fail "Via leaked"
# REEA-1084 (F7a) — Next sends `X-Powered-By: Next.js` by default, which
# fingerprints the framework for an attacker at no benefit to the shopper. It is
# suppressed via `poweredByHeader: false` in next.config.ts; assert the wire,
# not the config, so a stripped/regressed config cannot reach production.
printf '%s\n' "$HEADERS" | grep -iq "^x-powered-by:" && fail "X-Powered-By leaked"
echo "security headers OK (4/4), CSP nonce + strict-dynamic, no Via leak, X-Powered-By absent"

# 3. Health through the proxy — proves Caddy→app routing, not just loopback.
# REEA-1044: this endpoint walks the live shopper funnel (home → results →
# product against real retailer adapters), so a single sample is not a stable
# gate: a cold walk legitimately takes ~20-26 s and one transient adapter
# error returns 503. Retry with a generous per-attempt timeout instead of
# failing the deploy on the first flake; a genuinely dead origin still fails
# every attempt. The gate is "eventually healthy", not "healthy on one sample".
HEALTH_OK=0
for attempt in 1 2 3 4 5; do
  CODE=$(curl -s -o /tmp/reemco-health.json -w '%{http_code}' -m 45 "$BASE/api/health" || echo 000)
  if [ "$CODE" = "200" ]; then HEALTH_OK=1; break; fi
  echo "health attempt $attempt/5 returned $CODE — retrying in 15s"
  sleep 15
done
[ "$HEALTH_OK" = "1" ] || fail "/api/health never returned 200 (last: $CODE)"
echo "health OK: 200"

# 3b. REEA-1262 (AC-5) — the artifact identity must agree across both stamps.
# /__commit.txt is the shipped static file; /api/health.build resolves the same
# file, so a disagreement means the proxy is answering from a different build
# than the one the stamp advertises (e.g. a half-applied slot switch). Compare
# the health build to the deployed tag; skip only when no --tag was given.
if [ -n "$TAG" ]; then
  BUILD=$(jq -r '.build // empty' /tmp/reemco-health.json 2>/dev/null || true)
  [ -n "$BUILD" ] || fail "/api/health returned no build field (REEA-1262 AC-5)"
  case "$TAG" in
    "$BUILD"*) : ;;
    *) fail "/api/health build '$BUILD' does not match deployed tag '$TAG' (REEA-1262 AC-5)" ;;
  esac
  echo "health build agrees with the deployed tag: $BUILD"
fi

# 4. Container hardening (REEA-1061). The compose file is only a declaration;
# this proves the RUNNING containers actually carry it. It needs the docker CLI
# and daemon, so it is skipped when verify.sh is run from outside the host (the
# external CI step still covers stamp/headers over the public surface).
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  ASSERT=/opt/reemco/scripts/assert-containers.sh
  [ -x "$ASSERT" ] || fail "missing $ASSERT (infra/scripts/assert-containers.sh was not synced)"
  "$ASSERT" || fail "container hardening assertions failed (see FAIL lines above)"
else
  echo "container hardening: skipped (docker unavailable in this shell)"
fi

# 5. Secrets hygiene (REEA-1086 F8 / REEA-1550). The KV REST surface is dead:
# the app talks to Valkey over RESP via REDIS_URL set by compose.prod.yml, and
# both KV_REST_API_* values in app.env are intentionally empty. So a
# REEMCO_KV_TOKEN line in release.env is dead credential material, and
# hand-made ENV backups (*.env.bak-*) keep the old KV URL/token alive on disk.
# Neither has a consumer — deploy.sh and rollback.sh read release.env +
# image-tag*.env only — so both are removable without touching the stack.
# REEA-1550: the glob is env-only. A non-env backup such as NOTES.md.bak-1539
# is NOT a stale env copy and must never fail a deploy; NOTES backups belong in
# /var/backups/reemco/. The assertion lives in secrets-hygiene.sh so the
# ignored/fail-closed split is pinned by src/secrets-hygiene.test.ts.
HYGIENE=/opt/reemco/scripts/secrets-hygiene.sh
[ -x "$HYGIENE" ] || fail "missing $HYGIENE (infra/scripts/secrets-hygiene.sh was not synced)"
"$HYGIENE" /etc/reemco || fail "secrets hygiene assertion failed (see FAIL line above)"

# 6. Deploy provenance (REEA-1291). The ledger is the record QA scopes a verdict
# against, so the deploy gate must prove it names THIS head: a deploy whose
# ledger write failed would leave /api/deploys reporting an older served_since
# and silently re-open the defect the ticket closes. Host-side only (docker +
# the ledger volume). A rollback to a pre-REEA-1291 artifact cannot serve the
# route (404) — for that artifact the host-side ledger is still the attestation,
# and the rollback gate must not fail merely because the route is new.
if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  LEDGER=/opt/reemco/scripts/deploy-ledger.sh
  [ -x "$LEDGER" ] || fail "missing $LEDGER (infra/scripts/deploy-ledger.sh was not synced)"
  LEDGER_PATH=$("$LEDGER" path 2>/dev/null || true)
  [ -n "$LEDGER_PATH" ] || fail "deploy ledger path unresolved (REEA-1291)"
  LEDGER_HEAD=$("$LEDGER" head-stamp 2>/dev/null || true)
  [ -n "$TAG" ] || fail "deploy ledger check needs --tag"
  [ "$LEDGER_HEAD" = "$TAG" ] \
    || fail "deploy ledger head '${LEDGER_HEAD:-none}' != deployed '$TAG' at $LEDGER_PATH (REEA-1291)"
  echo "deploy ledger head OK: $TAG ($LEDGER_PATH)"

  # When the artifact serves the route, the wire must agree with the host ledger
  # and must not be cacheable: a cached provenance read repeats the stale-head
  # defect in a different endpoint.
  DEPLOY_HEADERS=$(curl -sS -D- -o /tmp/reemco-deploys.json -m 20 "$BASE/api/deploys" 2>/dev/null || true)
  DEPLOY_CODE=$(printf '%s' "$DEPLOY_HEADERS" | awk 'NR==1{print $2}')
  if [ "$DEPLOY_CODE" = "404" ]; then
    echo "deploy ledger route absent on this artifact (pre-REEA-1291) — host ledger attests $TAG"
  elif [ "$DEPLOY_CODE" = "200" ]; then
    printf '%s\n' "$DEPLOY_HEADERS" | grep -iq '^cache-control:.*no-store' \
      || fail "/api/deploys is cacheable (expected cache-control: no-store, REEA-1291 AC-2)"
    AGREES=$(jq -r '.current.agrees_with_ledger // false' /tmp/reemco-deploys.json 2>/dev/null || true)
    [ "$AGREES" = "true" ] || fail "/api/deploys does not agree with the served head (REEA-1291)"
    DEPLOY_STAMP=$(jq -r '.current.stamp // empty' /tmp/reemco-deploys.json 2>/dev/null || true)
    DEPLOY_SINCE=$(jq -r '.current.served_since // empty' /tmp/reemco-deploys.json 2>/dev/null || true)
    case "$TAG" in
      "$DEPLOY_STAMP"*) : ;;
      *) fail "/api/deploys current.stamp '$DEPLOY_STAMP' does not match deployed '$TAG' (REEA-1291)" ;;
    esac
    [ -n "$DEPLOY_SINCE" ] || fail "/api/deploys returned no served_since for the served head (REEA-1291)"
    echo "deploy ledger route OK: served_since $DEPLOY_SINCE, no-store"
  else
    fail "/api/deploys returned ${DEPLOY_CODE:-no response} (expected 200 or 404, REEA-1291)"
  fi
else
  echo "deploy ledger: skipped (docker unavailable in this shell)"
fi

echo "VERIFY PASSED for ${TAG:-$BASE}"
