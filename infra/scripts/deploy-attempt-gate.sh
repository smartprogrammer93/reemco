#!/usr/bin/env bash
# REEA-1551 — map a failed deploy step to the ledger gate label.
#
# WHY: the ledger writer (`deploy-ledger.sh record-attempt`) is only as honest
# as its caller. On run 46689306390 the post-switch host verify failed
# (`VERIFY FAILED: stale env backups present in /etc/reemco`), but the workflow
# overwrote the gate with the page-weight label merely because
# `page-weight-result.json` existed. Triage then spent its first pass on a gate
# that had in fact PASSED. The measured/budget numbers are still useful beside a
# non-page-weight failure (they prove the page-weight gate was green), so this
# mapping keeps them and only fixes the label.
#
# Contract (the ONLY place the FAILED_STEP -> gate mapping lives):
#   deploy-attempt-gate.sh --outcome <success|failed|cancelled> \
#       --failed-step <name> [--page-weight-result <file>]
#
# stdout (one JSON object, safe to feed to jq):
#   {"gate": null|"<failed step>", "measured": null|<bytes>,
#    "budget": null|<bytes>, "detail": null|"<text>"}
#
# Mapping:
#   - success/cancelled          -> gate null (a green run is not a gate outcome)
#   - failed + step "unknown"/"" -> gate null (nothing actually named a gate)
#   - failed + any other step    -> gate is that step verbatim, including
#                                   "Page-weight budget gate (REEA-1303)"
#   - measured/budget/detail are populated from the page-weight result file
#     whenever it exists and parses, REGARDLESS of which gate failed (AC-3).
#
# Idempotency: pure function of the arguments and one local file; no writes.
# Least privilege: reads only the result file passed in; no secrets.
# Rollback Path: revert the commit that added this script and restore the inline
# mapping in the workflow's "Record deploy attempt in ledger" step. The ledger
# writer accepts the same --gate/--measured/--budget/--detail arguments either
# way, so no host change is needed.
set -euo pipefail

outcome=""
failed_step=""
pw_result=""

while [ $# -gt 0 ]; do
  case "$1" in
    --outcome) outcome="${2:-}"; shift 2 ;;
    --failed-step) failed_step="${2:-}"; shift 2 ;;
    --page-weight-result) pw_result="${2:-}"; shift 2 ;;
    -h | --help)
      sed -n '2,40p' "$0"
      exit 0
      ;;
    *)
      echo "deploy-attempt-gate.sh: unknown argument '$1'" >&2
      exit 2
      ;;
  esac
done

case "$outcome" in
  success | failed | cancelled) : ;;
  *)
    echo "deploy-attempt-gate.sh: --outcome '$outcome' must be success|failed|cancelled" >&2
    exit 2
    ;;
esac

gate=""
if [ "$outcome" = "failed" ]; then
  case "$failed_step" in
    "" | unknown) gate="" ;;
    *) gate="$failed_step" ;;
  esac
fi

measured=""
budget=""
detail=""
if [ -n "$pw_result" ] && [ -f "$pw_result" ]; then
  measured=$(jq -r '.bytes // empty' "$pw_result" 2>/dev/null || true)
  budget=$(jq -r '.budget // empty' "$pw_result" 2>/dev/null || true)
  detail=$(jq -r '(.problems // []) | join("; ")' "$pw_result" 2>/dev/null || true)
  # The ledger writer rejects a non-numeric byte count, and a malformed result
  # file must not cost the attempt record: drop just the bad field.
  printf '%s' "$measured" | grep -Eq '^[0-9]+$' || measured=""
  printf '%s' "$budget" | grep -Eq '^[0-9]+$' || budget=""
fi

jq -cn \
  --arg gate "$gate" \
  --arg measured "$measured" \
  --arg budget "$budget" \
  --arg detail "$detail" '
  {
    gate: (if $gate == "" then null else $gate end),
    measured: (if $measured == "" then null else ($measured | tonumber) end),
    budget: (if $budget == "" then null else ($budget | tonumber) end),
    detail: (if $detail == "" then null else $detail end)
  }'
