#!/usr/bin/env bash
# scripts/push-main.sh — land a commit on origin/main through the CI gate.
#
# This is the ONE push path for every lane. `main` is protected: nobody pushes
# to it directly. This script pushes your commit to a `land/...` branch, opens a
# pull request, turns on auto-merge, and waits while the same checks the deploy
# runs (lint, typecheck, tests, page-weight, LCP) run on the pull request. The
# required check is the `gate` job in deploy-selfhosted.yml. Green → GitHub
# squash-merges it (the only merge method main allows) and the deploy follows.
# A pull request that changes MATCHER_VERSION (src/lib/match/version.ts) or ENRICHMENT_VERSION (src/lib/enrich/taxonomy.ts) while the full pass it restarts is still running gets a red `gate`: wait for the pass, or link the CEO's approval comment on REEA-1769 in the pull request description and add the `matcher-restart-approved` label (adding the label re-runs the check).
# A squash creates a NEW commit, so after LANDED the script moves your local
# branch onto it (`git reset --keep`, uncommitted changes kept) when HEAD is
# still the commit it sent: `git rev-parse HEAD` then names what is on main,
# and the served-build check (`merge-base --is-ancestor HEAD <served>`) works. Red → the failing checks and their log lines are printed and
# the script exits 1. The pull request STAYS OPEN with auto-merge armed: fix,
# commit, rebase, run the script again — it force-pushes the same branch, the
# same pull request re-runs its checks, and it merges itself once green.
# A broken commit therefore never reaches main, and never blocks anyone's deploy.
#
# One branch per ticket: `land/<issue>` (e.g. land/reea-1839), so every attempt
# for a ticket lives in one pull request with its full history. Outside a
# Paperclip run the key is `manual-<sha>`; set PUSH_MAIN_KEY to choose one.
# A land pull request with no new push for 24 h is closed by
# .github/workflows/land-sweeper.yml.
#
# Why a script: the remote is https, the repo has no credential helper, and git
# never reads $DEV_GITHUB_PAT on its own. The token is resolved at run time and
# handed to git through a one-shot credential helper, and to curl through a
# config read on stdin: it is never written to .git/config, never echoed, and
# never placed in an argument, so it cannot be read from `ps`.
#
# Usage:
#   scripts/push-main.sh              # land the current HEAD
#   scripts/push-main.sh --ref <sha>  # land a specific commit
#   scripts/push-main.sh --no-wait    # open the PR with auto-merge, don't wait
#   scripts/push-main.sh --status     # report this ticket's land PR: landed,
#                                     # still running, or the failing checks
#                                     # with their error lines (pushes nothing)
#   scripts/push-main.sh --dry-run    # check auth + rebase state + type check, push nothing
#
# Before pushing it runs the gate's type check locally (`next typegen && tsc
# --noEmit`) when HEAD is the commit being sent; set PUSH_MAIN_SKIP_TYPECHECK=1
# to skip it.
#
# It waits at most PUSH_MAIN_WAIT_MIN minutes (default 8, inside an agent's
# 10-minute command limit). Still running then → it says so and exits 4: run
# `scripts/push-main.sh --status` a few minutes later to read the result.
#
# When checks fail, READ the printed failures and fix the code. Never disable
# or re-enable auto-merge, re-run checks, or merge by hand to get past a red
# check: the gate only lets a green change through, and a red one is a bug.
#
# Exit codes: 0 landed (or already on main, or --no-wait); 1 checks failed or
# merge conflict (pull request kept open with auto-merge on), or push failed;
# 2 usage / not rebased / no land pull request (--status); 4 checks still
# running (auto-merge is on: run --status later).
#
# Guarantees:
#   * idempotent — no-op when origin/main already contains the commit; a re-run
#     reuses the ticket's open pull request and keeps waiting
#   * the commit must be rebased on the current origin/main before it is sent
#   * on an auth/network failure it writes a git bundle and attaches it to the
#     current Paperclip issue, so the hand-off cannot be forgotten
set -euo pipefail

REF="HEAD"
DRY_RUN=0
WAIT=1
WAIT_MIN="${PUSH_MAIN_WAIT_MIN:-8}"
STATUS=0
POLL_S="${PUSH_MAIN_POLL_S:-20}"
while [ $# -gt 0 ]; do
  case "$1" in
    --ref)
      REF="${2:?--ref needs a commit}"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    --no-wait)
      WAIT=0
      shift
      ;;
    --status)
      STATUS=1
      shift
      ;;
    -h | --help)
      awk 'NR > 1 && /^set -euo pipefail$/ { exit } NR > 1 { print }' "$0"
      exit 0
      ;;
    *)
      echo "push-main: unknown argument '$1' (see --help)" >&2
      exit 2
      ;;
  esac
done

REPO_ROOT=$(git rev-parse --show-toplevel 2>/dev/null) || {
  echo "push-main: not inside a git repository" >&2
  exit 2
}
cd "$REPO_ROOT"

SHA=$(git rev-parse --verify --quiet "$REF^{commit}") || {
  echo "push-main: cannot resolve '$REF' to a commit" >&2
  exit 2
}
SHORT=$(git rev-parse --short=10 "$SHA")

ORIGIN=$(git remote get-url origin 2>/dev/null) || {
  echo "push-main: no 'origin' remote" >&2
  exit 2
}
case "$ORIGIN" in
  https://github.com/*) ;;
  *)
    echo "push-main: origin is '$ORIGIN'; expected an https://github.com/... remote" >&2
    exit 2
    ;;
esac
SLUG=${ORIGIN#https://github.com/}
SLUG=${SLUG%.git}
SLUG=${SLUG%/}
OWNER=${SLUG%%/*}
API="https://api.github.com/repos/$SLUG"

# --- idempotency pre-check --------------------------------------------------
remote_main_tip() {
  GIT_TERMINAL_PROMPT=0 git ls-remote --heads "$ORIGIN" refs/heads/main 2>/dev/null | cut -f1
}

already_landed() {
  local tip
  tip=$(remote_main_tip || true)
  if [ -z "$tip" ]; then
    tip=$(git rev-parse --verify --quiet origin/main 2>/dev/null || true)
  fi
  [ -n "$tip" ] || return 1
  [ "$tip" = "$SHA" ] && return 0
  git merge-base --is-ancestor "$SHA" "$tip" 2>/dev/null && return 0
  return 1
}

if [ "$STATUS" = 0 ] && already_landed; then
  echo "push-main: origin/main already contains $SHA — nothing to push"
  exit 0
fi

# --- run context ------------------------------------------------------------
if [ -z "${PAPERCLIP_API_KEY:-}" ] && [ -f /tmp/paperclip/env ]; then
  # shellcheck disable=SC1091
  . /tmp/paperclip/env
fi

# --- token resolution -------------------------------------------------------
TOKEN="${DEV_GITHUB_PAT:-}"
if [ -z "$TOKEN" ] && [ -n "${PAPERCLIP_API_KEY:-}" ]; then
  API_BASE="${PAPERCLIP_API_URL%/}"
  TOKEN=$(curl -fsS -X POST \
    -H "Authorization: Bearer $PAPERCLIP_API_KEY" \
    -H "X-Paperclip-Run-Id: ${PAPERCLIP_RUN_ID:-}" \
    "$API_BASE/api/agents/me/secrets/dev-github-pat/value" 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).value||"")}catch{process.stdout.write("")}})' || true)
fi

# The credential helper below runs in a child shell, so the token must be
# exported for it. It is still never printed.
export DEV_GITHUB_PAT="$TOKEN"

# One credential helper for EVERY authenticated git call: the only token-bearing
# argument is the literal string `$DEV_GITHUB_PAT`, expanded by the helper's child
# shell from the environment.
CRED_HELPER='!f() { echo username=x-access-token; echo "password=$DEV_GITHUB_PAT"; }; f'

fallback_bundle() {
  local base remote bundle sha256 comment tmp_ref created
  remote="${REMOTE:-}"
  if [ -z "$remote" ]; then
    remote=$(git rev-parse --verify --quiet origin/main 2>/dev/null || true)
  fi
  base=""
  if [ -n "$remote" ]; then
    base=$(git merge-base "$remote" "$SHA" 2>/dev/null || true)
  fi
  if [ -n "$base" ] && [ "$base" = "$SHA" ]; then
    echo "push-main: nothing to bundle — origin/main already contains $SHA" >&2
    return 1
  fi
  bundle="/tmp/reemco-$(git rev-parse --short "$SHA").bundle"
  tmp_ref="refs/push-main-export"
  git update-ref "$tmp_ref" "$SHA"
  created=0
  if [ -n "$base" ]; then
    git bundle create "$bundle" "$base..$tmp_ref" >/dev/null 2>&1 && created=1
  fi
  if [ "$created" = 0 ]; then
    git bundle create "$bundle" "$tmp_ref" >/dev/null 2>&1 && created=1
  fi
  git update-ref -d "$tmp_ref" 2>/dev/null || true
  if [ "$created" = 0 ]; then
    echo "push-main: could not create a bundle for $SHA" >&2
    return 0
  fi
  sha256=$(sha256sum "$bundle" | cut -d' ' -f1)
  echo "push-main: fallback bundle written to $bundle (sha256 $sha256)" >&2

  local attached="the bundle file"
  if [ -n "${PAPERCLIP_API_KEY:-}" ] && [ -n "${PAPERCLIP_COMPANY_ID:-}" ] &&
    [ -n "${PAPERCLIP_TASK_ID:-}" ]; then
    if curl -fsS -X POST \
      -H "Authorization: Bearer $PAPERCLIP_API_KEY" \
      -H "X-Paperclip-Run-Id: ${PAPERCLIP_RUN_ID:-}" \
      -F "file=@$bundle" \
      "${PAPERCLIP_API_URL%/}/api/companies/$PAPERCLIP_COMPANY_ID/issues/$PAPERCLIP_TASK_ID/attachments" >/dev/null; then
      echo "push-main: bundle attached to the current Paperclip issue" >&2
      attached="the issue attachment"
    else
      attached="$bundle (upload failed, attach it by hand)"
    fi
  else
    attached="$bundle (attach it to the issue by hand)"
  fi

  comment="Commit $SHA is not on origin/main. Fallback bundle: $attached (sha256 $sha256, base $base). DevOps: \`git fetch <bundle> $SHA && scripts/push-main.sh --ref $SHA\`."
  echo "push-main: pickup request — $comment" >&2
}

fail_push() {
  if already_landed; then
    echo "push-main: $1" >&2
    echo "push-main: origin/main already contains $SHA — nothing to push (no-op)" >&2
    exit 0
  fi
  echo "push-main: $1" >&2
  if fallback_bundle; then
    exit 1
  fi
  echo "push-main: origin/main already contains $SHA — nothing to push (no-op)" >&2
  exit 0
}

if [ -z "$TOKEN" ]; then
  fail_push "no DEV_GITHUB_PAT (env binding empty and the Paperclip secret is not readable for this agent)"
fi

# --- GitHub API -------------------------------------------------------------
# The Authorization header reaches curl through a config on stdin (-K -), never
# through argv. Bodies go through a temp file. Prints the response body; the
# HTTP status lands in $GH_STATUS_FILE.
GH_TMP=$(mktemp -d)
trap 'rm -rf "$GH_TMP"' EXIT
GH_STATUS_FILE="$GH_TMP/status"
gh_api() {
  local method="$1" url="$2" data="${3:-}"
  local args=(-sS -X "$method" -o "$GH_TMP/body" -w '%{http_code}' -K -
    -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28")
  if [ -n "$data" ]; then
    printf '%s' "$data" >"$GH_TMP/req"
    args+=(-H "Content-Type: application/json" --data-binary "@$GH_TMP/req")
  fi
  case "$url" in http*) ;; *) url="$API$url" ;; esac
  printf 'header = "Authorization: Bearer %s"\n' "$DEV_GITHUB_PAT" |
    curl "${args[@]}" -L "$url" >"$GH_STATUS_FILE" 2>/dev/null || echo 000 >"$GH_STATUS_FILE"
  cat "$GH_TMP/body" 2>/dev/null || true
}
gh_status() { cat "$GH_STATUS_FILE"; }
# jq-free JSON access: `json '<js expression over d>'` reads JSON on stdin.
json() {
  node -e 'let s="";process.stdin.on("data",c=>s+=c).on("end",()=>{let d;try{d=JSON.parse(s)}catch{d=null}
    let v;try{v=('"$1"')}catch{v=""}
    if(v===undefined||v===null)v="";process.stdout.write(typeof v==="string"?v:JSON.stringify(v))})'
}
jstr() { node -e 'process.stdout.write(JSON.stringify(process.argv[1]))' "$1"; }

# One branch per ticket. The Paperclip identifier (REEA-1839) reads better than
# the task UUID; fall back to the UUID's first 8 characters if the lookup fails.
LAND_KEY="${PUSH_MAIN_KEY:-}"
if [ -z "$LAND_KEY" ] && [ -n "${PAPERCLIP_TASK_ID:-}" ]; then
  if [ -n "${PAPERCLIP_API_KEY:-}" ]; then
    LAND_KEY=$(curl -fsS -H "Authorization: Bearer $PAPERCLIP_API_KEY" \
      -H "X-Paperclip-Run-Id: ${PAPERCLIP_RUN_ID:-}" \
      "${PAPERCLIP_API_URL%/}/api/issues/$PAPERCLIP_TASK_ID" 2>/dev/null |
      json 'd && d.identifier ? d.identifier : ""' || true)
  fi
  [ -n "$LAND_KEY" ] || LAND_KEY="${PAPERCLIP_TASK_ID:0:8}"
fi
[ -n "$LAND_KEY" ] || LAND_KEY="manual-$SHORT"
LAND_KEY=$(printf '%s' "$LAND_KEY" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9._-' '-')
BRANCH="land/$LAND_KEY"

# --- --status: report this ticket's land pull request, push nothing ----------
if [ "$STATUS" = 1 ]; then
  PR_JSON=$(gh_api GET "/pulls?state=all&head=$OWNER:$BRANCH&sort=created&direction=desc&per_page=1")
  PR_NUM=$(printf '%s' "$PR_JSON" | json 'd && d[0] ? String(d[0].number) : ""')
  if [ -z "$PR_NUM" ]; then
    echo "push-main: no land pull request for $BRANCH — run scripts/push-main.sh to open one" >&2
    exit 2
  fi
  SHA=$(printf '%s' "$PR_JSON" | json 'd[0].head.sha')
  GIT_TERMINAL_PROMPT=0 git -c credential.helper="$CRED_HELPER" \
    fetch --no-tags --quiet origin refs/heads/main 2>/dev/null || true
  REMOTE=$(git rev-parse FETCH_HEAD 2>/dev/null || git rev-parse origin/main)
fi

if [ "$STATUS" = 0 ]; then
# A squash-merged commit is not an ancestor of main, so the git check above
# cannot see it: ask GitHub whether a merged pull request carried this commit.
SQUASHED=$(gh_api GET "/commits/$SHA/pulls" |
  json '((Array.isArray(d)?d:[]).find(p=>p.merged_at&&p.base&&p.base.ref==="main")||{}).merge_commit_sha||""')
if [ -n "$SQUASHED" ]; then
  echo "push-main: $SHA already landed — squash-merged into main as $SQUASHED"
  exit 0
fi

# --- rebase pre-flight ------------------------------------------------------
GIT_TERMINAL_PROMPT=0 git -c credential.helper="$CRED_HELPER" \
  fetch --no-tags --quiet origin refs/heads/main 2>/dev/null ||
  fail_push "could not fetch origin/main (auth rejected or network down)"
REMOTE=$(git rev-parse FETCH_HEAD)

if [ "$REMOTE" = "$SHA" ]; then
  echo "push-main: origin/main already equals $SHA — nothing to push"
  exit 0
fi

if ! git merge-base --is-ancestor "$REMOTE" "$SHA"; then
  echo "push-main: $SHA is not rebased on the current origin/main ($REMOTE)." >&2
  echo "push-main: run \`git fetch origin && git rebase origin/main\`, re-run your checks, then run this again." >&2
  exit 2
fi

# --- type-check pre-flight --------------------------------------------------
# The gate's typecheck job (`next typegen && tsc --noEmit`) fails a push in
# ~1 min of local work but costs a whole CI round (~8 min) when it fails there.
# Run the same command here first when the working tree is the commit being
# sent. PUSH_MAIN_SKIP_TYPECHECK=1 skips it (e.g. a docs-only change).
if [ "${PUSH_MAIN_SKIP_TYPECHECK:-0}" != 1 ] && [ "$(git rev-parse HEAD)" = "$SHA" ]; then
  if [ -d node_modules ]; then
    echo "push-main: type-checking $SHA locally (next typegen && tsc --noEmit) before sending it"
    if ! { npx --no-install next typegen >/dev/null && npx --no-install tsc --noEmit; } 2>&1 | tail -40; then
      echo "push-main: the type check failed — the gate's typecheck job would fail the same way. Fix it, commit, and run this again (nothing was pushed)." >&2
      exit 1
    fi
  else
    echo "push-main: no node_modules — skipping the local type check (the gate still runs it)"
  fi
fi

if [ "$DRY_RUN" = 1 ]; then
  echo "push-main: dry run OK — $SHA is rebased on origin/main ($REMOTE); nothing pushed"
  exit 0
fi

# --- push the land branch ---------------------------------------------------
GIT_TERMINAL_PROMPT=0 git \
  -c credential.helper="$CRED_HELPER" \
  push --quiet --force origin "$SHA:refs/heads/$BRANCH" ||
  fail_push "git push of $BRANCH failed (see the message above)"

PUSHED=$(GIT_TERMINAL_PROMPT=0 git -c credential.helper="$CRED_HELPER" \
  ls-remote --heads origin "refs/heads/$BRANCH" | cut -f1)
if [ "$PUSHED" != "$SHA" ]; then
  fail_push "push did not land: $BRANCH is '$PUSHED', expected $SHA"
fi

# --- open (or reuse) the pull request ----------------------------------------
PR_JSON=$(gh_api GET "/pulls?state=open&head=$OWNER:$BRANCH")
PR_NUM=$(printf '%s' "$PR_JSON" | json 'd && d[0] ? String(d[0].number) : ""')
if [ -z "$PR_NUM" ]; then
  SUBJECT=$(git log -1 --format=%s "$SHA")
  COUNT=$(git rev-list --count "$REMOTE..$SHA")
  TITLE="$SUBJECT"
  [ "$COUNT" -gt 1 ] && TITLE="$SUBJECT (+$((COUNT - 1)) more)"
  BODY="Landed by \`scripts/push-main.sh\`. Merges automatically when the \`gate\` check is green.

$(git log --format='- %h %s' "$REMOTE..$SHA")

Paperclip task: ${PAPERCLIP_TASK_ID:-n/a} · run: ${PAPERCLIP_RUN_ID:-n/a}"
  PR_JSON=$(gh_api POST "/pulls" "{\"title\":$(jstr "$TITLE"),\"head\":$(jstr "$BRANCH"),\"base\":\"main\",\"body\":$(jstr "$BODY")}")
  if [ "$(gh_status)" != "201" ]; then
    MSG=$(printf '%s' "$PR_JSON" | json '(d && (d.message + " " + JSON.stringify(d.errors||""))) || ""')
    fail_push "could not open a pull request for $BRANCH (HTTP $(gh_status)): $MSG"
  fi
  PR_NUM=$(printf '%s' "$PR_JSON" | json 'String(d.number)')
else
  # A new attempt on the ticket's open pull request: record it in the timeline.
  NOTE="New attempt: \`$SHORT\` (force-pushed by \`scripts/push-main.sh\`; checks re-run).

$(git log --format='- %h %s' "$REMOTE..$SHA")"
  gh_api POST "/issues/$PR_NUM/comments" "{\"body\":$(jstr "$NOTE")}" >/dev/null
  gh_api PATCH "/pulls/$PR_NUM" "{\"title\":$(jstr "$(git log -1 --format=%s "$SHA")")}" >/dev/null
fi
fi # STATUS=0
PR_JSON=$(gh_api GET "/pulls/$PR_NUM")
PR_URL=$(printf '%s' "$PR_JSON" | json 'd.html_url')
PR_NODE=$(printf '%s' "$PR_JSON" | json 'd.node_id')
echo "push-main: pull request #$PR_NUM for $SHA — $PR_URL"
if [ "$STATUS" = 1 ]; then
  WAIT=1
  WAIT_MIN=0
fi

# Auto-merge: GitHub squash-merges by itself once `gate` is green, even if this
# run ends first.
AUTO=0
if [ -n "$(printf '%s' "$PR_JSON" | json 'd && d.auto_merge ? "on" : ""')" ]; then
  AUTO=1
  [ "$STATUS" = 1 ] || echo "push-main: auto-merge is already on"
fi
[ "$AUTO" = 1 ] || [ "$STATUS" = 1 ] || AM=$(gh_api POST "https://api.github.com/graphql" \
  "{\"query\":\"mutation(\$id:ID!){enablePullRequestAutoMerge(input:{pullRequestId:\$id,mergeMethod:SQUASH}){pullRequest{number}}}\",\"variables\":{\"id\":$(jstr "$PR_NODE")}}")
if [ "$AUTO" = 1 ] || [ "$STATUS" = 1 ]; then
  :
elif [ "$(printf '%s' "${AM:-}" | json 'd && d.data && d.data.enablePullRequestAutoMerge ? "ok" : ""')" = "ok" ]; then
  AUTO=1
  echo "push-main: auto-merge is on"
else
  echo "push-main: auto-merge not enabled ($(printf '%s' "${AM:-}" | json '(d && d.errors && d.errors[0] && d.errors[0].message) || "unknown"')); this script will merge when green"
fi

if [ "$WAIT" = 0 ]; then
  echo "push-main: not waiting (--no-wait). Watch $PR_URL; once merged, the deploy follows."
  exit 0
fi

report_failure() {
  local runs failed
  runs=$(gh_api GET "/commits/$SHA/check-runs?per_page=100")
  failed=$(printf '%s' "$runs" | json '(d.check_runs||[]).filter(r=>r.status==="completed"&&r.name!=="gate"&&!["success","skipped","neutral"].includes(r.conclusion)).map(r=>r.id+"\t"+r.name+"\t"+r.conclusion+"\t"+r.html_url).join("\n")')
  echo "push-main: CHECKS FAILED for $SHA — the commit did NOT land, nothing was deployed." >&2
  if [ -z "$failed" ]; then
    echo "push-main: (no failing job found; see $PR_URL)" >&2
  fi
  local n=0
  while IFS=$'\t' read -r id name concl url; do
    [ -n "$id" ] || continue
    echo "push-main: ✗ $name — $concl — $url" >&2
    n=$((n + 1))
    [ "$n" -le 3 ] || continue
    gh_api GET "https://api.github.com/repos/$SLUG/actions/jobs/$id/logs" |
      sed -E 's/^[0-9T:.-]+Z //; s/\x1b\[[0-9;]*m//g' |
      grep -E "FAIL |AssertionError|Error:|error TS|##\[error\]|✗|×|expected " |
      grep -vE "health FAIL|link smoke run failed|^[[:space:]]*stdout \||act\(async" | head -25 | sed 's/^/    /' >&2 || true
  done <<<"$failed"
  # If main itself is red, say so: the failure may not be this commit's.
  local main_gate
  main_gate=$(gh_api GET "/commits/$REMOTE/check-runs?check_name=gate" | json '((d.check_runs||[])[0]||{}).conclusion||""')
  if [ "$main_gate" = "failure" ]; then
    echo "push-main: NOTE — origin/main ($REMOTE) is itself red. Rebase once it is fixed; if the failure above is not yours, say so on your issue." >&2
  fi
  echo "push-main: pull request #$PR_NUM stays open with auto-merge on — $PR_URL" >&2
  echo "push-main: READ the failures above and fix the code (or the test, if the test is wrong). Then commit, rebase on origin/main, and run scripts/push-main.sh again: it updates #$PR_NUM, the checks re-run, and it merges itself once green." >&2
  echo "push-main: do NOT toggle auto-merge, re-run the checks or merge by hand — a red check never lands." >&2
}

# --- wait for the gate ------------------------------------------------------
DEADLINE=$(($(date +%s) + WAIT_MIN * 60))
GREEN_SINCE=0
while :; do
  PR_JSON=$(gh_api GET "/pulls/$PR_NUM")
  MERGED=$(printf '%s' "$PR_JSON" | json 'd && d.merged ? "yes" : ""')
  if [ "$MERGED" = "yes" ]; then
    MC=$(printf '%s' "$PR_JSON" | json 'd.merge_commit_sha')
    echo "push-main: LANDED — #$PR_NUM squash-merged into main as $MC. The deploy runs on that push."
    # Keep the local branch in step with main: the squash replaced $SHA.
    if [ "$(git rev-parse HEAD)" = "$SHA" ]; then
      GIT_TERMINAL_PROMPT=0 git -c credential.helper="$CRED_HELPER" \
        fetch --no-tags --quiet origin refs/heads/main 2>/dev/null || true
      if git cat-file -e "$MC^{commit}" 2>/dev/null && git reset --quiet --keep "$MC"; then
        echo "push-main: your branch now points at $MC (uncommitted changes kept). Use \`git rev-parse HEAD\` for the served-build check."
      else
        echo "push-main: could not move your branch onto $MC — run \`git fetch origin && git reset --keep $MC\` before the next change, and use $MC for the served-build check."
      fi
    else
      echo "push-main: use $MC (not $SHA) for the served-build check; rebase later work on origin/main."
    fi
    exit 0
  fi
  STATE=$(printf '%s' "$PR_JSON" | json 'd && d.state')
  if [ "$STATE" = "closed" ]; then
    echo "push-main: pull request #$PR_NUM was closed without merging — $PR_URL. Run this again to open a new one." >&2
    exit 1
  fi
  MSTATE=$(printf '%s' "$PR_JSON" | json 'd && d.mergeable_state')
  if [ "$MSTATE" = "dirty" ]; then
    echo "push-main: MERGE CONFLICT — main moved and conflicts with $SHA. Rebase on origin/main, resolve, and run this again: it updates #$PR_NUM ($PR_URL)." >&2
    exit 1
  fi
  GATE=$(gh_api GET "/commits/$SHA/check-runs?check_name=gate&filter=latest" |
    json '(()=>{const r=(d.check_runs||[]).sort((a,b)=>b.id-a.id)[0];return r?(r.status==="completed"?r.conclusion:r.status):""})()')
  case "$GATE" in
    failure | cancelled | timed_out | action_required)
      report_failure
      exit 1
      ;;
    success)
      [ "$GREEN_SINCE" = 0 ] && GREEN_SINCE=$(date +%s)
      # Auto-merge normally fires within seconds; merge ourselves if it doesn't.
      if [ "$AUTO" = 0 ] || [ $(($(date +%s) - GREEN_SINCE)) -ge 60 ]; then
        gh_api PUT "/pulls/$PR_NUM/merge" "{\"merge_method\":\"squash\",\"sha\":\"$SHA\"}" >/dev/null
      fi
      ;;
  esac
  if [ "$(date +%s)" -ge "$DEADLINE" ]; then
    DONE=$(gh_api GET "/commits/$SHA/check-runs?per_page=100" |
      json '(()=>{const r=(d.check_runs||[]).filter(x=>x.name.startsWith("checks"));return r.filter(x=>x.status==="completed").length+"/"+r.length})()')
    echo "push-main: NOT LANDED YET — checks still running on #$PR_NUM (${DONE} check jobs done, gate: ${GATE:-not started}) — $PR_URL"
    echo "push-main: auto-merge is on: it merges by itself if green. Run \`bash scripts/push-main.sh --status\` in a few minutes to see the result (landed, or the failing checks with their errors)."
    exit 4
  fi
  POLLS=$((${POLLS:-0} + 1))
  if [ $((POLLS % 6)) = 0 ]; then
    echo "push-main: waiting on #$PR_NUM — gate: ${GATE:-not started} ($(( ($(date +%s) - DEADLINE + WAIT_MIN * 60) / 60 )) min)"
  fi
  sleep "$POLL_S"
done
