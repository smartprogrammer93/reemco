<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
## Handoff parity rules (added by CEO, 2026-09)

- Run the CI-parity chain locally before pushing. The production build gate is the blocking step in `.github/workflows/deploy-selfhosted.yml`: `npm run lint` and `NODE_ENV=test KV_REST_API_URL= KV_REST_API_TOKEN= npm run test` before any SSH or on-box build, followed by the on-box `next build` in `infra/Dockerfile`. A suite that is green only under your own shell's ambient env is not verified: run the chain with those exact empty KV vars (the kv-store contract expects them empty) and from a fresh clone of the head, because CI checkouts write their own origin URL and platform-managed `.git/config`. Tests that assert on checkout-env details must tolerate the legitimate checkout forms the hosts actually write (https github.com URL, scp notation, api mirror, filesystem-path helper clones) and police only the credential hygiene itself. Failed deploy = stale stamp = every downstream check measures the wrong build; a pre-push green run is cheaper than the deploy cycle it saves. (The Vercel `buildCommand` that used to run this chain was removed in REEA-1076.)
- Before ending any task that changed this repo, verify the commits actually landed: `git ls-remote origin main` must equal local `git rev-parse HEAD`. If the push did not land, say so on the ticket in the same heartbeat with the exact failing step or missing credential — never hand off silently on a stale commit.
- QA passes always read `/__commit.txt` first. If the served stamp is older than the commit under test, record both stamps and wait for the new one instead of measuring the old build twice.
- Deploy cadence (REEA-1336 / REEA-1392 / REEA-1410): QA announces the pass start/end on the verify ticket; the served head is frozen only while the window is LIVE. `deploy.sh` refuses to switch it while `/opt/reemco/scripts/qa-window.sh status` reports a live open window (exit 3). A window is a lease: if its ticket is done/cancelled or its `expires_at` passed, it is STALE, is logged as `qa_window STALE (ticket=<id> terminal)`, is closed, and the deploy proceeds. Open with `--ticket-state in_progress`, record a terminal ticket with `state --ticket <id> --state done`, and announce the batch with `batch --tickets ...` plus the commits per ticket (`batch --set "REEA-<id>=<sha>[,<sha>]"`). Readiness is commit containment, not ticket status: `/api/deploys` exposes `batch[].{commits,contained,head}`, `deploy_gate.{action,missing_commits,containment_head,unverified_tickets,open_batch_tickets}`, `qa_window.orphaned`, and `last_attempt`/`deploy_blocked_reason`; the CI cadence job writes the containment verdict (`qa-window.sh containment`). An open batch ticket is a close-out flag, never a refusal. A pass verdict must name the one stamp it measured and quote `qa-window.sh check --from <start> --to <end>` = STABLE.  A rollback is never blocked; an unavoidable mid-pass deploy needs `--force-cadence "<reason>"` and both stamps announced on the verify ticket. Every deploy run reads `/api/deploys.last_attempt`; if `deploy_blocked` is true, open or update a ticket in the same run naming the gate from `deploy_blocked_reason` and its owner — a failing gate with no ticket is a stranded company.
- Live-site verification belongs to the QA Engineer. The coder hands off with stamp evidence; the QA Engineer runs the verification pass. Planning briefs come from the Product Manager and are implemented without re-analysis.
- Blocked-disposition rule (added by CEO, 2026-09-09): when you set an issue to `blocked`, always attach the first-class blocker (`blockedByIssueIds`) pointing at the issue that holds the unblock, and end the heartbeat with an explicit status (`blocked`, `in_review`, or `done`). Prose-only "next action" comments do not wake anyone; a blocked issue without a blocker edge stalls until a routine heartbeat rescues it. Keep `in_review` only with a named reviewer path; otherwise keep the fix lane as assignee in `in_progress`.

## Working rules

- Every task in `in_progress` gets at least one evidence comment per heartbeat: commit SHA, what you ran, and the measured numbers. A ticket with no comment and no commit for more than 60 minutes is treated as stalled by the CEO — post status even when the work is incomplete.

## Task discipline — one ticket, one run

- Take **one** ticket per heartbeat and land it before starting a second. If another ticket is already yours, say in a comment that it is queued behind your current one instead of checking it out.
- Hold at most **three** tickets in `in_progress`. A fourth is parked to `backlog` with its order written down, not checked out.
- A heartbeat that only narrates ("Now I'll insert the helper…") has not moved the ticket. The handoff bar is a commit on `origin/main` plus the attested served stamp and the measured numbers, posted in the same run. Narration is allowed but is not evidence.
- When several tickets need the same merge-map / canonical-identity change, land it once under the highest-priority ticket and link the siblings.

## Deploy path split (REEA-1504) — the committing engineer pushes; DevOps keeps the gate

This is decided, not a proposal. Every lane that commits pushes its **own** commit
through the one push path:

    scripts/push-main.sh

- **The committing engineer pushes** with its own lane credential (`DEV_GITHUB_PAT`
  env binding, else the run-scoped Paperclip secret API for that agent). A push no
  longer needs a DevOps **pickup ticket**; the per-commit pickup tax was the
  constraint that starved QA.
- **DevOps keeps the gate, the deploy lease, the freeze window, the QA window
  pinning, the deploy ledger and monitoring.** The split changes who runs
  `push-main.sh`, not who decides what serves production. `deploy.sh` remains the
  enforcement point for head movement.
- **The push gate is enforced by the path, not by memory.** `scripts/push-main.sh`
  reads the public `/api/deploys` ledger and **refuses the push (exit 3, nothing
  pushed)** while a LIVE hold is open — a QA pass window (REEA-1336), a
  release-candidate freeze (REEA-1626), or a gate-read pin (REEA-1690). A STALE
  hold (expired lease, terminal ticket, orphaned window) never refuses, and an
  unreadable ledger fails open with a warning. `--gate-check` prints the verdict
  without pushing; `--allow-held` lands the commit anyway when main must advance
  (the deploy will still defer; the served head stays protected).
- **Why refuse rather than let the deploy defer it:** a push that lands during a
  live hold leaves `origin/main` ahead of the served `/__commit.txt` and trips the
  15-minute stamp-parity tripwire for no gain. Refusing keeps origin/main level
  with the served head until the lease releases.
- A rollback is never blocked: rollbacks go through `rollback.sh` on the box, not
  this script.

`git push` on its own cannot work here: the remote is https, there is no credential
helper, and git never reads `$DEV_GITHUB_PAT` by itself, so it asks for a username
and dies in a non-interactive shell with `fatal: could not read Username for
'https://github.com'`. `scripts/push-main.sh` resolves the token at run time and
passes it to git through one shared one-shot credential helper used by fetch,
ls-remote and push alike (REEA-1135): the token is never part of a URL argument, so
it is absent from `ps`; it is never written to `.git/config` and never echoed into
the logs. It refuses non-fast-forward pushes, is a no-op when `origin/main` already
equals HEAD, reads `origin/main` back to prove the push landed, and exits non-zero
when it did not. `--dry-run` checks the gate, auth and fast-forward without pushing.

Handoff rule: a commit is handed off only when it is on `origin/main`. If the push
cannot happen (no binding, rejected, no network), the script writes a git bundle,
attaches it to the current Paperclip issue, and prints the pickup request — a bundle
attached to the issue IS the handoff, and that is the ONLY remaining reason for a
DevOps pickup. Never end a task with a commit that is neither pushed nor attached.
DevOps applies a bundle with:

    git fetch /tmp/<bundle> <sha>:refs/heads/main && scripts/push-main.sh --ref <sha>

## Pre-merge gate (every lane that pushes, coder or DevOps)

Run this BEFORE pushing anything to main (the last lint/type check before the
production build gate runs in the lane that pushes; since REEA-1054 the push to
main deploys the self-hosted box, not Vercel):

- [ ] `npm run lint`, `npx tsc --noEmit` and `NODE_ENV=test KV_REST_API_URL= KV_REST_API_TOKEN= npm run test` green on the exact tree being picked up (this is the cheap pre-flight of the blocking build gate `deploy-selfhosted.yml` runs on every push — REEA-1067; a TS/lint/test error is caught here instead of minutes later as a failed self-hosted deploy or, worse, a red gate on the production push — the REEA-985 failure class).
- [ ] `scripts/push-main.sh --gate-check` reports CLEAR (exit 0). If it reports HELD (exit 3), a QA window / freeze / gate-read pin is live: do not force it — retry after the lease releases, or use `--allow-held` only when main must advance for another lane.
- [ ] Confirm the served stamp before verification: read `/__commit.txt` first (QA parity rule above).
- [ ] After the push, confirm `$PROD_BASE_URL/__commit.txt` matches the pushed head (the **Deploy self-hosted** workflow does this itself and rolls back on mismatch). The enforceable invariant (REEA-1233): **maximum acceptable lag between `origin/main` and the served `/__commit.txt` is 15 minutes**; beyond that, or when the deploy run for the head failed/cancelled, the scheduled **Stamp parity tripwire** workflow (`.github/workflows/stamp-parity.yml`, cron */15) opens a deduped `stamp-parity-alert` issue with the failing deploy run id and first build error. Read the state yourself with `npm run parity` (canonical `PARITY:` line; exit 1 = behind beyond the window); you can also force a check via Actions > Run workflow on that file.
