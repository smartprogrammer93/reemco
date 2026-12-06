# Reemco self-hosted infrastructure (REEA-1044)

Single dedicated server replacing the Vercel deployment. **Ubuntu 26.04 LTS
(Resolute Raccoon), bare metal — not Proxmox.** The decision record, sizing,
risks and phased cutover are in the issue plan document
(`REEA-1044` → Documents → plan), not duplicated here.

Everything in this directory is the deployable truth. If it is not in git, it
does not exist on the host.

## Layout

| Path | Purpose |
|---|---|
| `cloud-init.yaml` | First boot: users, SSH posture, UFW, chrony, fail2ban, unattended upgrades, 26.04 delta checks |
| `ansible/playbook.yml` | Idempotent host convergence: pinned Docker, `/opt/reemco` config, timers, firewall |
| `ansible/inventory.example.yml` | Copy to `inventory.yml`, set `ansible_host` |
| `compose.prod.yml` | blue/green app slots + local Valkey (native RESP KV) + Caddy |
| `Caddyfile` | TLS + HSTS; active-slot upstream (REEA-1262); readable 5xx with `Retry-After`; on proxied responses the app owns CSP/CTO/Referrer-Policy, and the 5xx path re-asserts one static set exactly once and preserves an app JSON body (REEA-1757); strips `Via` (REEA-1085) |
| `Dockerfile` | Production image, tag = commit sha, standalone Next output |
| `scripts/deploy.sh` | Zero-downtime blue/green deploy of a pinned tag (REEA-1262), auto-rollback on failed verify |
| `scripts/rollback.sh` | Switch back to the recorded previous tag/slot through the same engine |
| `scripts/health-probe.sh` | Scheduled loopback health probe against the ACTIVE slot's port |
| `scripts/verify.sh` | Commit stamp + health build parity + 4 security headers + no `Via` leak + absent `X-Powered-By` + health + container hardening assertions |
| `scripts/assert-compose-hardening.sh` | CI gate: renders the compose file and asserts the hardening invariants |
| `scripts/assert-containers.sh` | Post-deploy `docker inspect` assertions on the running stack (called by `verify.sh`) |
| `scripts/secrets-hygiene.sh` | `/etc/reemco` hygiene: no dead KV token, no stale `*.env.bak-*` env copies; non-env backups ignored (called by `verify.sh`) |
| `scripts/backup.sh` | Restic backup of the durable state (docker volumes + `/opt/reemco` + `/etc/reemco`) |
| `scripts/restore-drill.sh` | Restore latest snapshot to a scratch dir and verify the sample against live volumes |
| `systemd/` | `/api/health` probe timers (the scheduled health cadence) + daily backup |
| `app.env.example` | Runtime **secrets** → `/etc/reemco/app.env` (0640) |
| `release.env.example` | Non-secret site config → `/etc/reemco/release.env` (0640) |
| `backup.env.example` | Backup target config → `/etc/reemco/backup.env` (0640); password file 0600, never committed |

## Provision (once SSH exists)

1. Install Ubuntu 26.04 LTS with `cloud-init.yaml` as user-data. **Before
   wiping disks**, confirm the controller is mdadm and not firmware fake RAID
   (`cat /proc/mdstat` after `mdadm --create`).
2. Run the §3a blocking checks from the plan on the real hardware: `sudo -V`,
   `dpkg -S /usr/bin/cp`, `chronyc tracking`, `sshd -t`, `lspci -k` for NIC/NVMe.
   Any failure → install 24.04 instead; nothing else changes.
3. `cp ansible/inventory.example.yml ansible/inventory.yml` and set the host.
4. `ansible-playbook -i infra/ansible/inventory.yml infra/ansible/playbook.yml --check`
   then without `--check`.
5. Inject secrets into `/etc/reemco/app.env` (never commit them) and set
   `REEMCO_SITE_ADDRESS` in `/etc/reemco/release.env` to the box IP for standup.

## Deploy

`Actions → Deploy self-hosted → Run workflow` with `site_address` = the box IP
or hostname. The workflow builds `reemco/app:<sha>` **on the box** from the pushed
tree, syncs `infra/` to the host, runs `deploy.sh --tag <sha>`, and verifies stamp
+ headers + smoke from outside the box.

Manual equivalent on the host: `sudo /opt/reemco/scripts/deploy.sh --tag <sha>`.

### Zero-downtime deploy (REEA-1262)

The host is the only shopper-facing surface, so a deploy must never leave a
window in which neither build answers. `deploy.sh` therefore runs a blue/green
switch, not a stop-then-start:

1. Read `/etc/reemco/image-tag.env` (blue tag, green tag, active slot, Caddy
   upstream) and record the rollback target in `image-tag.prev.env` first.
2. Start the **inactive** slot (`app` on loopback 3000, `app_green` on loopback
   3001) with the new tag **alongside** the running slot. Nothing is stopped.
3. Refuse to touch the proxy until that slot answers 200 on `/__commit.txt`
   (the exact tag), `/api/health` **and** a real search on its own port
   (`READY_TIMEOUT`, default 360 s; `/api/health` walks the live funnel and
   legitimately 503s once). A slot that cannot answer never receives traffic.
4. Switch Caddy with `docker exec -e REEMCO_APP_UPSTREAM=<slot>:3000 … caddy
   reload`. The Caddyfile reads that placeholder; Caddy validates and keeps the
   running config on error, so a failed reload leaves the old slot serving.
5. Run the full `verify.sh` gate on the switched surface. If it fails, reload
   the upstream back to the old slot and stop the new one.
6. Only then stop the old slot. It is kept **stopped, not removed**, so
   `rollback.sh` is a start + switch, not a rebuild.

Both slots mount the same durable volumes (metrics/events/collect/ledger): the
new slot must read the state the old one wrote after the switch. Writes are
append-only or tmp+rename, so the overlap cannot corrupt a file.
`assert-containers.sh` asserts the active slot's hardening and that its running
image tag matches the recorded state. `health-probe.sh` and `uptime-probe.sh`
follow the active slot's port instead of a hardcoded 3000.

### Reading attestation during a restart (REEA-1591)

`GET /api/health` and `GET /__commit.txt` answer JSON on every 5xx path: the
`@api5xx` branch in both Caddy handlers covers `/api/*` (REEA-1638) and the
`@stamp5xx` branch covers `/__commit.txt` (REEA-1689), so a 503 read names
`ok:false` and a failure reason instead of the HTML page. **When `/api/health`
(or `/__commit.txt`) returns the HTML maintenance page ("Reemco — temporarily
unavailable"), treat it as "box restarting": retry once after 15 s and record
the retry in the verification comment.** A second HTML answer means an old build
or a stale proxy config, not a verdict on the served stamp.

Fault injection for that contract on a served stamp (no outage needed):

```sh
BASE=https://ns539626.ip-144-217-72.net
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' "$BASE/api/health?fault=1"   # 503 application/json
curl -s -o /dev/null -w '%{http_code} %{content_type}\n' "$BASE/api/health?fault=throw" # 503 application/json
curl -s "$BASE/api/health?fault=1" | jq '{ok,build,reason}'                           # ok:false + build + reason
```

(REEA-1757 — `?fault=1` answers the route's own 503 JSON and the proxy PRESERVES
it: the served body carries `ok:false`, the build stamp and the named reason. The
edge re-asserts the static public header set with Caddy's deferred (`>`) form, so
the copied response carries exactly ONE value per header — not the duplicate CSP/
XFO/XCTO/Referrer-Policy/Cache-Control that a plain re-assert left on 5d87ee4.
`scripts/smoke-check.mjs` step 11 forces this path on every deploy gate; a
non-JSON app 5xx (the HTML boundary) still falls back to the proxy's generic JSON.)

A dead-upstream proxy check proves the `/__commit.txt` branch without touching
the live slot: copy the Caddyfile, point `REEMCO_APP_UPSTREAM` at a closed port,
run it on a scratch port, and `curl /__commit.txt` — it must answer
`503 application/json` naming the reason, never `text/html`.

### Deploy provenance ledger (REEA-1291)

`GET /api/deploys` answers **when** each served stamp went live, so a QA verdict
can be scoped to a stable head instead of being silently invalidated by a later
deploy (REEA-1272 PASSed on `7c42e831`, then REEA-1280 served `a62b750`).

- **Source of truth**: `deploy-ledger.sh record`, called by `deploy.sh`
  immediately after a validated Caddy upstream switch (`event=served`), after a
  failed post-switch verify switches back (`event=reverted`), and by the
  reconcile paths when the ledger is behind reality (`event=reconciled`). The
  10-minute `uptime-probe.sh` appends `event=observed` when it sees a served head
  the ledger does not know (manual image swap / restore). **No request ever
  writes to it** — the route is a pure read, with no rate-limit INCR and no
  per-query/per-user storage.
- **Storage**: `deploys.json` in the durable `reemco_ledger` docker volume,
  mounted read-only into the app at `/data/ledger`, written host-side by the
  deploy path. Retention: newest 50 transitions, truncated on append. The volume
  is in `backup.sh`'s path set, so a restore drill carries provenance.
- **Payload**: `current.served_since` (start of the current serving window, or
  `null` when the ledger head disagrees with the served build), `deploys` (the
  transitions, newest first, each with its UTC serving-window start), `stamps`
  (each distinct stamp with its first-seen UTC time) and `methodology`
  (source/retention/stability read on the wire).
- **Latency line (REEA-1302)**: the same route publishes `latency` — the
  rolling p75 budget for `/__commit.txt` and `/api/health` that
  `uptime-probe.sh` writes into the ledger volume. `latency.breach` is
  recomputed from p75 vs budget on read, never trusted from the file.
- **Stability read**: if `current.served_since` is at or before X and no
  `deploys` entry falls inside (X, Y], the head did not move during the window.
- **Cache**: `cache-control: no-store` — a cached provenance read would repeat
  the stale-head defect in another endpoint.
- **Gate**: `verify.sh` check 6 asserts the host ledger head equals the deployed
  tag and, when the artifact serves the route, that it agrees with the served
  stamp and is `no-store`. A rollback to a pre-REEA-1291 artifact (route 404) is
  attested by the host ledger instead of failing the rollback.

### Deploy attempt ledger — `last_attempt.gate` mapping (REEA-1392 / REEA-1551)

`GET /api/deploys.last_attempt` is the record of the last deploy attempt (run id,
head, outcome, failed step, gate, measured-vs-budget, detail), written by the
workflow step **Record deploy attempt in ledger (REEA-1392)** through
`deploy-ledger.sh record-attempt`. `last_attempt.gate` must name the step that
actually failed; a green run is not a gate outcome.

The mapping is a single tested script, `infra/scripts/deploy-attempt-gate.sh`,
invoked by that workflow step and pinned by
`src/reea1551-deploy-ledger-gate.test.ts`:

| outcome | `FAILED_STEP` | `gate` |
| --- | --- | --- |
| `success` / `cancelled` | any | `null` |
| `failed` | `unknown` or empty | `null` |
| `failed` | any named failing step | that step verbatim (e.g. `Verify public surface`, `Deploy pinned tag`, `Page-weight budget gate (REEA-1303)`) |

`measured`/`budget`/`detail` are populated from `page-weight-result.json`
whenever that file exists and parses, **regardless of which gate failed** — they
prove the page-weight gate was green when a different step failed. The app-side
`deploy_blocked_reason` compares bytes only when the gate is the page-weight
gate; the numbers stay in the payload either way.

**Why (REEA-1551).** Run `46689306390` (head `5f49f66`, 2026-12-01 16:23Z) failed
the post-switch host verify (`VERIFY FAILED: stale env backups present in
/etc/reemco`) while the page-weight gate PASSED. The old workflow overwrote
`gate` with `Page-weight budget gate (REEA-1303)` whenever
`page-weight-result.json` existed, so triage spent its first pass on a green
gate. The override is removed; the mapping now only derives from `FAILED_STEP`.

**Rollback Path.** Revert the REEA-1551 commit: the workflow goes back to the
inline mapping, and the host-side writer is unchanged (`record-attempt` already
accepts `--gate`, and an empty `--gate` is stored as `null`), so no box change or
redeploy of infra scripts is needed. This is ledger content only — no production
serving behaviour changes.

### Deploy cadence — one deploy per QA pass window (REEA-1336)

QA verification is the company bottleneck, and a served head that moves during a
verification pass invalidates the verdict. Four deploys landed on 2026-11-28 while
passes were in flight (`bf44986` → `f2e234f` → `ba3afb8` → `54cc0bd2`); that is
why the same first-card p75 gate was re-filed five times (REEA-1275 → 1280 → 1284
→ 1286 → 1319) and why REEA-1316 had to be re-scoped to a moving stamp.

The rule, enforced in code rather than by memory:

1. **At most one production deploy per QA pass window.** QA announces start/end
   on the verify ticket; deploys land outside that window.
2. **Announce the stamp.** Every deploy records the outgoing and incoming stamps
   with their timestamps in the REEA-1291 ledger (`deploy-ledger.sh --from`
   writes `previous_stamp` beside `stamp`/`served_at`) and the incoming stamp is
   posted on the verify ticket that is in flight.
3. **Unavoidable mid-pass deploys** are announced on the verify ticket with both
   stamps, so the verdict is scoped rather than invalidated.

**Mechanism — `scripts/qa-window.sh`** (host, same `reemco_ledger` volume as the
deploy ledger, written host-side only; the app mounts the volume read-only):

```sh
sudo /opt/reemco/scripts/qa-window.sh open --ticket REEA-1300 --stamp <served sha> --ttl-minutes 60
sudo /opt/reemco/scripts/qa-window.sh status      # {"state":"open","orphaned":false,...}
sudo /opt/reemco/scripts/qa-window.sh state --ticket REEA-1300 --state done   # closes its window
sudo /opt/reemco/scripts/qa-window.sh close
sudo /opt/reemco/scripts/qa-window.sh check --from <pass start> --to <pass end>
```

**REEA-1392 — a window is a lease, never a forever-freeze.** The 2026-11-29
incident: a window opened on REEA-1376 at 12:15Z, REEA-1376 went `done` at 14:23Z,
and nothing validated the window against ticket state, so it deferred every deploy
for 3.5 hours. `open` now records the ticket state and an `expires_at` lease
(default 60 min); only `todo`/`in_progress` may open; `state` records a ticket
going terminal and closes its window; `is-open`/`sweep` treat a terminal or
expired window as STALE, log `qa_window STALE (ticket=<id> terminal|expired)`,
close it, and let the deploy proceed. `/api/deploys` publishes
`qa_window.orphaned`/`orphaned_reason` and `deploy_gate.action`
(`deploy`/`defer`/`fail`), so the CI job never has to infer staleness.

`qa-window.sh batch --tickets REEA-1358,REEA-1360 --state in_progress` records
the announced batch. **REEA-1410 — readiness is commit containment, not ticket
status.** Name the commits per ticket (`batch --set "REEA-1358=<sha>[,<sha>]"` or
`--commits ...`); the CI cadence job computes
`git merge-base --is-ancestor <commit> origin/main` and writes the verdict with
`qa-window.sh containment --head <origin/main sha>`. `/api/deploys` publishes
`batch[].{ticket,commits,contained,head,missing_commits}` and
`deploy_gate.{missing_commits,containment_head,unverified_tickets}`;
`deploy_gate.action=fail` + `batch_incomplete` now mean a named commit is
missing from origin/main or was never verified. A non-terminal ticket appears in
`deploy_gate.open_batch_tickets` as a close-out flag and never refuses the
deploy — the 29 Nov stall was the old ticket-state test. `qa_window.note`
carries the batch commit list.

`deploy.sh` calls `qa-window.sh status` **before any mutation**: a LIVE window
makes a switch exit **3** with nothing touched (the CI job reports the deploy as
deferred and green, not failed). Two deliberate exceptions, both logged:

- `rollback.sh` (`--mode rollback`) bypasses the guard — the safety valve is never
  blocked; restoring a known-good head beats waiting.
- `--force-cadence "<reason>"` overrides it for an unavoidable mid-pass deploy.
  The reason goes to `/var/log/reemco/deploy.log` and the ledger still records
  both stamps.

A reconcile (`--reconcile`) and a same-tag redeploy do not move the head, so they
are never blocked. `GET /api/deploys` publishes the window as `qa_window`
(`state`, `current`, `last_closed`) so a verdict can quote it, and the CI deploy
job holds a push for up to `CADENCE_WAIT_MINUTES` (repo variable, default 12 —
deliberately under the 15-minute parity window) before deferring it. The
stamp-parity tripwire stays quiet while a window is open: the divergence is the
cadence rule working, not an incident.

**Success condition for this rule:** a QA pass completes on one stamp with zero
mid-pass head movement and `qa-window.sh check --from <start> --to <end>` prints
`STABLE` (no `/api/deploys` entry inside the pass). Rollback of this change:
delete the `cadence` job + `needs:`/`if:` on the deploy job, drop the
`cadence_guard` call in `deploy.sh` and the `qa_window` block from the route; the
ledger's extra `previous_stamp` field is additive and can stay.

If a 503 is ever unavoidable, the Caddyfile serves a readable page with
`Retry-After: 5` — for both Caddy's own no-upstream error (`handle_errors`) and
an app-generated 5xx (`handle_response`). It is never an empty body.

Evidence for AC-1..AC-5 is the committed probe
`scripts/reea1262-probe.mjs`: a 1 s-interval external probe of `/`,
`/results?q=iphone+17+pro`, `/api/health` and `/product/iphone-17-pro` that
appends JSONL and exits non-zero on any non-200.

```sh
node scripts/reea1262-probe.mjs --base https://ns539626.ip-144-217-72.net \
  --duration 1800 --out /var/log/reemco/reea1262-probe.jsonl
```

## Rollback

Run the same workflow with `rollback_sha` = the previous known-good commit
(no rebuild — it redeploys the existing artifact). On-host equivalent:
`sudo /opt/reemco/scripts/rollback.sh` (uses `/etc/reemco/image-tag.prev.env`,
which records both the previous tag and the slot that served it; written before
every switch). `rollback.sh` delegates to the same blue/green engine, so a
rollback is also zero-downtime and is verified by the same gate. This is the only
rollback path since REEA-1076: the Vercel alias (402 `DEPLOYMENT_DISABLED`) is
gone, so if the box itself is unreachable the recovery path is the host
backup/restore drill, not a DNS flip.

**No rollback path, no deploy.**

## Deploy gate — what blocks, what is advisory, who changes it

Owner: **DevOps Engineer**. This section is the single place the gate's split is
written down; a change to it is a reviewed diff to
`.github/workflows/deploy-selfhosted.yml` **plus this section in the same commit**.
Never edit the gate by hand on the box — every deploy overwrites `/opt/reemco`
from git.

**Push-side gate (REEA-1504) — every lane pushes its own commit; the gate is in the path.**
The committing engineer runs `scripts/push-main.sh` with its own lane credential and no
DevOps pickup ticket; DevOps keeps the gate, the deploy lease, the freeze window, the QA
window pinning, the ledger and monitoring. A push does not move the served head, but a
push that lands during a live hold leaves `origin/main` ahead of the served
`/__commit.txt` and trips the stamp-parity tripwire for no gain, so the script reads the
public `/api/deploys` ledger and refuses (exit 3, nothing pushed) while a LIVE QA pass
window (REEA-1336), release-candidate freeze (REEA-1626) or gate-read pin (REEA-1690) is
open. A STALE hold (expired lease, terminal ticket, orphaned window) never refuses, and
an unreadable ledger fails open with a warning because `deploy.sh` is the enforcement
point for head movement. `--gate-check` prints the verdict without pushing;
`--allow-held` lands the commit anyway when main must advance. The bundle fallback is now
only for a lane with no credential or a failed push. Pinned by
`src/push-main-gate.test.ts`.

**Blocking — a failure fails the deploy and takes the rollback path:**

1. Build gate — `npm run lint` and
   `NODE_ENV=test KV_REST_API_URL= KV_REST_API_TOKEN= npm run test` on the pushed
   tree (REEA-1067). Runs on the GitHub runner **before** any SSH or host build, so
   a red gate never mutates the box; skipped only for an explicit `rollback_sha`
   (redeploys an already-verified artifact, and an emergency rollback must not be
   blocked by a gate that is red on `main`). Pinned by `src/deploy-gate.test.ts`.
2. Production dependency audit gate — `npm audit --omit=dev --audit-level=high` on
   the committed lockfile (skipped only for an explicit `rollback_sha`, which
   redeploys an already-verified commit).
3. Compose hardening invariants — `infra/scripts/assert-compose-hardening.sh`
   (cap_drop ALL / non-root, digest-pinned infra images, segmented networks).
4. On-host build of the pinned commit tag.
5. Deploy of the pinned tag — `deploy.sh` auto-rolls-back if its on-box verify fails.
6. Public-surface verification — served `/__commit.txt` must equal the intended SHA,
   all four security headers (CSP, X-Content-Type-Options, Referrer-Policy, HSTS)
   must be present, and `X-Powered-By` must be absent (REE-1084 F7a: suppressed at
   the source via `poweredByHeader: false`, asserted on the wire by both gates).
   Since REEA-1088 the CSP check is stricter than presence: the served `script-src`
   must carry a per-request nonce plus `'strict-dynamic'` and no `'unsafe-inline'`
   (a bare `'self' 'unsafe-inline'` policy is the pre-F10 regression).
7. Funnel smoke suite (`npm run smoke`: home → results → click-out, freshness, 375px
   mobile pass, offer link-health, adapter-registration parity, cache headers, served
   CSP nonce freshness).
   Restored to blocking in REEA-1059 after the two deterministic failures that had made
   it advisory were fixed: step 5 now proves reachability inside the deliberately
   scrollable coverage row instead of failing on it (REEA-1056), and step 7 no longer
   requires the retired PC Kuwait lane (REEA-901).
   Since REEA-1184 every app GET in the suite is throttle-aware
   (`scripts/smoke-http.mjs`): it retries HTTP 429/503 up to 4 attempts, honouring the
   served `Retry-After` (capped at 30s) and falling back to bounded exponential backoff.
   The app gates `/results` and `/product` with a per-IP budget of 60 requests/minute
   (`src/proxy.ts` PAGE_RATE_LIMIT, REEA-1133), and the smoke's 19 timing queries plus the
   headless browser's link prefetches spend that budget from one runner IP. A 429 there is
   the limiter pacing a machine client, not a broken build — before REEA-1184 it failed
   step 7 and rolled back three healthy deploys of `641c2b7` (run `45728235136`). If every
   attempt is still throttled the smoke exits **2** (not 1); the workflow then cools down
   75s and reruns the smoke once before any rollback, and only a real failure (exit 1) or
   a second throttled run rolls the build back. Pinned in
   `src/lib/metrics/smoke-http.test.ts`.
   **Step 6 (offer link-health) is ADVISORY since REEA-1233.** An outbound retailer URL
   is a third-party dependency; four deploys had been rolled back by its flake, not by
   the build (REEA-1166 CF 403, REEA-1184 burst 429, REEA-1224 funnel-smoke false
   positive). The step still classifies a bot-wall answer as bot-blocked/reachable
   (REEA-1166; the REEA-935 `scripts/dead-link-smoke.mjs` classifier, pinned in
   `src/lib/metrics/link-smoke-checker.test.ts`), retries with bounded exponential
   backoff (2s/4s/8s over four paced attempts) and prints unresolved URLs as a
   `::warning::` annotation. It does not fail the deploy; the weekly link-smoke metric
   owns the dead-link trend. Set `LINK_HEALTH_BLOCKING=1` to restore the hard gate
   deliberately. The timing probe before the functional steps is report-only too.
8. Secrets hygiene — `verify.sh` fails when `/etc/reemco/release.env` still carries a
   `REEMCO_KV_TOKEN=` line (dead: no consumer, the KV REST surface was replaced by
   RESP to Valkey) or when a hand-made **ENV** backup matching
   `/etc/reemco/*.env.bak-*` remains (`app.env`, `release.env`, `backup.env`,
   `image-tag.env` copies — REEA-1086 F8). Both are host-side checks; the deploy gate
   runs them on the box. The glob is env-only on purpose (REEA-1550): a non-env backup
   such as `NOTES.md.bak-*` is reported as an advisory and never fails a deploy —
   REEA-1542 was rolled back for exactly that false positive. **NOTES.md backups belong
   in `/var/backups/reemco/`**, never in `/etc/reemco/`; `src/secrets-hygiene.test.ts`
   pins both sides (a `NOTES.md.bak-*` is ignored, an `app.env.bak-*` still fails).
9. Deploy provenance (REEA-1291) — `verify.sh` fails unless the host ledger head is
   the deployed tag, and, when the artifact serves `GET /api/deploys`, unless the
   route reports `current.agrees_with_ledger: true` with a non-empty `served_since`
   and `cache-control: no-store`. A rollback to a pre-REEA-1291 artifact (route 404)
   is attested by the host ledger head instead, so the rollback path stays usable.

The build gate is CI-side rather than in `infra/Dockerfile`: the box's CPU is
production capacity, and `.dockerignore` excludes `.github` while
`src/ci-secrets.test.ts` reads `.github/workflows/deploy.yml`, so an in-image suite
would need a widened build context to mean anything. The manual on-box build
fallback therefore bypasses CI — treat it as emergency-only and run the gate
commands by hand first.

10. Deploy cadence (REEA-1336 / REEA-1392 / REEA-1410) — the `cadence` job in
   `.github/workflows/deploy-selfhosted.yml` reads `GET /api/deploys` and holds a
   push for up to `CADENCE_WAIT_MINUTES` (repo variable, default 12) only while a
   **LIVE** window is open; an orphaned window (`qa_window.orphaned`, ticket
   terminal or lease expired) is ignored and the deploy proceeds. Readiness is
   **commit containment**: the job computes `git merge-base --is-ancestor
   <commit> origin/main` for every named batch commit and writes the verdict with
   `qa-window.sh containment`, so the app can publish `contained`/`head`/
   `missing_commits` without a git checkout. A missing or unverified commit
   (`deploy_gate.action=fail`, `batch_incomplete`) **fails** the run loudly,
   never defers. Ticket status is a close-out diagnostic
   (`open_batch_tickets`) and is not a gate input. After the deadline a
   live-window hold skips the deploy job green and the head stays put. On the
   box, `deploy.sh` independently refuses the switch (exit 3) only while the
   window is live, and closes a stale window before deploying. Bypasses:
   `rollback_sha` runs (and `--mode rollback`) always deploy, and
   `--force-cadence "<reason>"` is the explicit mid-pass override. A failed
   deploy attempt is recorded to the ledger and surfaced as
   `last_attempt`/`deploy_blocked_reason`. See *Deploy cadence* above; rollback of
   this gate is described there too.

**Advisory — runs and alerts, but does not fail the deploy:**

- Funnel-smoke step 6 (offer link-health) — third-party retailer reachability only,
  retried with bounded backoff and reported as a `::warning::` (REEA-1233). The rest
  of the smoke (steps 1-5, 7, 8) remains blocking. Tracking: REEA-1233 owns the
  invariant; the weekly link-smoke metric (`scripts/dead-link-smoke.mjs`) owns the
  dead-link trend. Flip-back is a one-line `LINK_HEALTH_BLOCKING=1` if the metric
  shows a real regression class.

**Deploy parity invariant (REEA-1233) — checked, not discovered by hand:**

- Maximum acceptable lag between `origin/main` and the served `/__commit.txt` is
  **15 minutes** (one stamp-parity detection window). Exceeding it, or a
  failed/cancelled deploy run for the head (the lag is then final, not in flight),
  makes `.github/workflows/stamp-parity.yml` open/append the deduped
  `stamp-parity-alert` issue naming the failing run. Production keeps serving the
  last good artifact until a green deploy catches up; a rollback is not a resting
  state.
- QA and every lane can read the same state with `npm run parity`
  (`scripts/parity-check.mjs`): it prints `PARITY: served=… origin/main=… lag_min=…
  status=…` and exits 1 when behind beyond the window. The deploy workflow also
  writes that line into its job summary; it is advisory there because a push may
  land while the run is in flight (a queued deploy, not a stale artifact).
- Rollback Path: the tripwire is read-only and deploys nothing; rollback of the
  invariant change is reverting the REEA-1233 commit. Rollback of a bad deploy
  remains `rollback.sh --tag <previous>` / the workflow `rollback_sha` input.

An advisory exception is **not a resting state**: it must carry an open tracking issue
and a named owner who flips it back, and it is recorded in this section in the same
commit that adds it. If a flip-back does not happen, the exception has been forgotten —
treat the gate as wrong, not the check. The one just closed (smoke, advisory under
REEA-1054 while REEA-1056 was open) is the cautionary example: REEA-1056's fix landed
inside another commit and the gate would have stayed advisory by silence.

The workflow only invokes the rollback path when a deploy actually reached the box
(`steps.deploy.outcome == 'success'`), so a CI-only failure (audit gate, hardening
assertion) no longer reverts production for a failure that never touched it.

### True-negative proof (REEA-1194, 2026-11-26)

REEA-1184 proved that throttling no longer rolls healthy builds back; its other
bar — that a genuinely dead link still fails the gate — was argued from the code
path. It is now demonstrated on a run:

- Test commit `dc571d3` changed one `src/lib/catalog.ts` offer URL to
  `https://www.xcite.com/reea1194-deliberately-dead-link/p`; xcite answers that
  slug with HTTP 200 and the title `404: Page Not Found - Xcite Alghanim`.
- Deploy run `45758034793` attempt 2: build gate, audit and hardening assertions
  green; `deploy.sh` deployed `dc571d3`; the public stamp and headers verified;
  then the blocking smoke failed with
  `SMOKE FAILED at step 6 (catalog offer URLs resolve (link-health)): 1/19 offer URL(s) dead: https://www.xcite.com/reea1194-deliberately-dead-link/p (HTTP 200 title="404: Page Not Found - Xcite Alghanim")`
  and exited 1.
- The workflow invoked the on-host rollback: `rollback: dc571d3 -> 76b8da11`,
  `VERIFY PASSED for 76b8da11`, `rollback verified: 76b8da11`. Production was
  back on the previous tag 64 s after the smoke failure (05:07:31Z → 05:08:34Z).
- The dead-link commit was reverted in the next commit, which deployed green.

Incidental true positive from the same window: attempt 1 of that run failed
before the smoke because `assert-containers.sh` refused to pass while a
restore-drill scratch container published `127.0.0.1:3100`. The container
posture assertion works — but it also fails a *rollback* verify, so keep scratch
containers out of deploy windows (see the drill gotcha under Backup and restore).

## Container hardening (REEA-1061)

The stack is capability-minimal and its infrastructure images are immutable:

| Service | Identity | Caps | Rootfs | Limits | Networks |
|---|---|---|---|---|---|
| app | uid 1001 (image user) | `cap_drop: ALL` | writable (volumes + `/tmp`) | 6g / 6 CPU / 2048 pids | `edge`, `data` |
| redis | image user `valkey` (uid 999) | `cap_drop: ALL` | read-only, `/data` volume only | 512m / 256 pids | `data` only |
| proxy | uid 1000 | `cap_drop: ALL` + `NET_BIND_SERVICE` | read-only, `/data`+`/config` volumes + `/tmp` tmpfs | 256m / 128 pids | `edge` only |

`edge` is proxy↔app; `data` is app↔redis and is `internal: true` (no gateway).
The proxy cannot resolve `redis`, and Valkey is not reachable from the edge.

**Browser tier runtime (REEA-1226).** The app container also runs headless
Chromium for the REEA-1221 browser-clearance tier. Its `pids_limit` is 2048
(one Chromium is ~59 threads; the old 512 ceiling was exhausted and `clone()`
failed with `pthread_create: Resource temporarily unavailable`), and the runtime
image installs `libsqlite3-0` because Chromium's NSS certificate store aborts
every navigation without `libsqlite3.so.0`. `assert-containers.sh` asserts both
the pids ceiling and the presence of that library on the running container.
`GET /api/echo` reports `browser.stages.launched` / `gotoOk` as the live probe.

Two invariants are enforced automatically, so a regression cannot ship silently:

- CI: `infra/scripts/assert-compose-hardening.sh` renders
  `docker compose -f infra/compose.prod.yml config` and fails the deploy
  workflow before SSH if any invariant is broken. It rewrites the two
  host-absolute paths (`/etc/reemco/app.env`, `/opt/reemco/Caddyfile`) to empty
  local placeholders so it also runs on a GitHub runner.
- Post-deploy/rollback: `verify.sh` calls `infra/scripts/assert-containers.sh`,
  which `docker inspect`s the running containers and fails the gate if redis or
  proxy is root, `CapDrop` lacks `ALL`, the rootfs is writable, the networks are
  not segmented, or the running image digest differs from the pinned digest.

**Volume ownership.** A named volume is created root-owned, and redis/proxy now
run non-root. `deploy.sh` and `rollback.sh` converge ownership before `up`
(`chown -R valkey:valkey /data`, `chown -R 1000:1000 /data /config` for Caddy)
using the same digest-pinned images. It is idempotent; a fresh volume is handled
on the next deploy. Do not create these volumes outside that path.

**Digest bumps.** The caddy and valkey images are pinned to
`caddy@sha256:003a9780…` and `valkey/valkey@sha256:9971099a…`. To bump one:
record the new digest in the deploy comment, update the `image:` line, run
`bash infra/scripts/assert-compose-hardening.sh`, deploy, and confirm
`assert-containers.sh` reports the running digest matches.

**Caddyfile caveat.** The explicit `http://{$REEMCO_SITE_ADDRESS}` block is what
suppresses `Server: Caddy` on the HTTP→HTTPS 308. It is only valid while the
site address is a DNS name; a bare-IP standup address would define the site
twice and Caddy would refuse to start — comment the block out in that case.

**`Via` suppression (REEA-1085).** `reverse_proxy` appends `Via: 1.1 Caddy` to
forwarded responses after `header`/`header_down` run, so the only working
pattern on the pinned Caddy 2.11.9 is a `handle_response { header -Via;
copy_response }` block inside `reverse_proxy` (caddyserver/caddy#7643).
`omit_via_header` does not exist in 2.11.9. `verify.sh` step 2 fails the deploy
if `Via` is served, and the funnel smoke steps 1–8 (incl. `/results` and
`/search`) prove the wrapper did not change streaming/RSC behaviour. Validate a
Caddyfile edit before deploying:
`docker run --rm -e REEMCO_SITE_ADDRESS=<host> -v $PWD/infra/Caddyfile:/etc/caddy/Caddyfile:ro <pinned-caddy-digest> caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile`.
Rollback: redeploy the previous commit via the workflow `rollback_sha`; the
`handle_response` block simply disappears with that ref.

**Rolling back this change.** Compose/Caddy changes are versioned: redeploy the
previous commit through the deploy workflow with `rollback_sha` (it re-syncs
`/opt/reemco` from that ref, so the old stack shape comes back), then run
`sudo /opt/reemco/scripts/verify.sh --tag <sha>`. The pre-change files were
copied to `/opt/reemco/backup/reea1061-20261122T222355Z/` on the box as a
belt-and-braces restore path.

## Enforced ingress surface (REEA-1087 / F9)

Follow-up to the REEA-1052 security review. Three residuals, each with an
explicit disposition — none is left silent.

**1. SSH source allowlist — deferred with reason.** `ufw` still allows
`22/tcp` from Anywhere (v4 and v6). The admin/office/VPN CIDR was never supplied
by the board, so the recorded decision is to keep 22 world-open and rely on the
compensating controls: key-only SSH (`PasswordAuthentication no`,
`PermitRootLogin no`, `MaxAuthTries 4`) plus the fail2ban sshd jail (maxretry 4,
1h ban). Residual risk: 22 is world-open but unauthenticated clients cannot get
in. Closing it is one versioned knob: set `reemco_ssh_allow_from: "<CIDR>"` in
`infra/ansible/playbook.yml` and run the playbook — it adds
`ufw allow from <CIDR> to any port 22 proto tcp` and deletes the world-open
rule. **Keep the current session open and prove a NEW connection before you
finish; rollback is `sudo ufw allow 22/tcp` from the still-open session.**

**2. DOCKER-USER — closed in code.** Docker publishes ports by DNAT + FORWARD,
which bypasses UFW's INPUT chain entirely; an empty `DOCKER-USER` therefore made
the declared firewall posture a fiction. `infra/scripts/docker-user-firewall.sh`
installs a `REEMCO-DOCKER-INGRESS` chain jumped from `DOCKER-USER` on both
families that allows ESTABLISHED/RELATED, ICMP, tcp 80, tcp 443 and udp 443
(HTTP/3), and drops everything else **arriving on the WAN interface** — the `-i`
scope is deliberate so container egress (the retailer adapters) is untouched.
It is applied by `infra/systemd/reemco-docker-user-firewall.service`, installed
and enabled by the playbook (`WantedBy=multi-user.target`, ordered after
`docker.service`, so a reboot comes up with the rules); `PartOf=docker.service`
re-applies it after a docker restart (Docker recreates the chain, so rules are
not self-persistent).
Rollback: `sudo /opt/reemco/scripts/docker-user-firewall.sh revert` then
`sudo systemctl disable --now reemco-docker-user-firewall.service` — this
restores Docker's default (published ports reachable), so it is fail-open.

The compensating check is in `infra/scripts/assert-containers.sh`, run by
`verify.sh` on every deploy and rollback: the published-port set must be exactly
proxy 80/443 (tcp + udp) on all interfaces and app 3000 on `127.0.0.1`, and
`DOCKER-USER` must carry the jump on v4 and v6. A new `ports:` entry therefore
fails the deploy gate instead of silently widening the attack surface.

**Opting an out-of-band diagnostic container out of the ingress assertion
(REEA-1506).** Deliberate probes — an ACME or brand-domain check started by
hand, a restore drill, a one-off caddy probe — publish their own ports and are
not part of the ingress surface. They may opt out of *only* the published-port
assertion by carrying the explicit label:

```sh
docker run --label com.reemco.ingress=probe ...
```

The assertion prints `ok: <name>: skipped ingress assertion (label
com.reemco.ingress=probe; …)` so the skip is visible in the deploy log. The
default is unchanged and stays strict: an **unlabelled** container publishing
anything outside proxy 80/443 + loopback 3000/3001 still FAILs the gate. Labels
are immutable after creation, so a probe started without the label cannot be
retagged — stop/remove it and re-run it with `--label com.reemco.ingress=probe`
(or stop it before a deploy window). Do not add the label to a service: the
allow-list is the default precisely so a real service cannot widen ingress
silently. The regression test is `src/assert-containers.test.ts` (a labelled
probe on 18080/18443 passes; the same container without the label fails).

**3. docker group — accepted with reason.** `deploy` and `ubuntu` are members of
`docker`, which is root-equivalent on the host: `docker run -v /:/host` is a root
shell. The scoped sudo allow-list (`/etc/sudoers.d/reemco-deploy`, REEA-1054) is
**not** a no-root-shell guarantee — it only narrows the non-Docker surface.
Accepted for the single-tenant box: both accounts are ours, CI runs as `deploy`
and needs Docker to build and deploy. Revisit if the box ever hosts untrusted
workloads or a second tenant — the fix is rootless Docker or sudo-only compose
invocation.

## Backup and restore

The durable state is the docker named volumes (`reemco_metrics`,
`reemco_events`, `reemco_collect`, `reemco_redis`) plus `/opt/reemco` and
`/etc/reemco`. There is **no `/data` on the host** — the compose file mounts
those volumes at `/data/*` *inside* the app container; the host-side paths are
`/var/lib/docker/volumes/<volume>/_data`. `backup.sh` therefore targets the
volume mountpoints, takes a Valkey `BGSAVE` first so the KV snapshot is
self-consistent, and fails fast if any path is missing instead of silently
backing up less than it claims.

`/etc/reemco/backup.env` (0640, host-only) supplies `RESTIC_REPOSITORY` and
`RESTIC_PASSWORD_FILE`; the password file is `0600 root:root` and its value is
escrowed in Paperclip Secrets (`reemco/restic-password`) because losing it means
losing the repository. `reemco-backup.timer` runs nightly at 03:23 UTC.

**Target status: on-box, accepted.** The repository currently lives at
`/var/backups/reemco-restic` on the same RAID1 array. The board accepted this
explicitly on 2026-11-22 ([REEA-1048](/REEA/issues/REEA-1048)), which satisfies
the "explicit no off-box backup yet, accept the risk" branch of that issue. It
protects against bad writes, container/volume removal, accidental deletion and
corruption — **not** against losing the host. Revisit when the dataset grows or
before any provider-side migration; moving to a bucket is a one-line
`RESTIC_REPOSITORY` swap plus `restic init` and one green run, and the drill
re-runs unchanged.

### Inventory, RPO and RTO (REEA-1194 — measured 2026-11-26)

| State | Host path | In the nightly snapshot | RPO |
| --- | --- | --- | --- |
| KV / price-history store (Valkey: `metrics:weekly:v2:*`, `seen:*`, `collect:*`, `pc:*`, `ratelimit`, lane health) | `reemco_redis` volume | yes — `BGSAVE` first, `dump.rdb` captured | ≤ 24 h |
| Weekly metrics store | `reemco_metrics` volume (`metrics.json`) | yes | ≤ 24 h |
| Funnel events | `reemco_events` volume (`events.jsonl`) | yes | ≤ 24 h |
| Collect store (last-seen / job snapshots) | `reemco_collect` volume | yes | ≤ 24 h |
| Server config, compose, Caddyfile, scripts | `/opt/reemco` | yes | ≤ 24 h |
| Env + deploy state (`app.env`, `release.env`, `image-tag*.env`, `backup.env`) | `/etc/reemco` | yes (`restic.pass` excluded; its value is escrowed in Paperclip Secrets) | ≤ 24 h |
| Container images | `/var/lib/docker` | **no** — rebuilt from the git SHA (`infra/Dockerfile`); the rollback tag stays cached on the box | n/a (reproducible) |
| TLS certificate + Caddy state | `reemco_caddy-data`, `reemco_caddy-config` volumes | **no** — re-issued automatically by ACME/Let's Encrypt from `REEMCO_SITE_ADDRESS` | n/a (minutes, no data loss) |
| The restic repository itself | `/var/backups/reemco-restic` (same RAID1) | n/a | **box loss = every snapshot lost** |

Measured restore (drill, 2026-11-26, snapshot `2d4dd7d6` taken 03:26:48Z):
`restic restore` of 538 files / 98.151 MiB into `/var/tmp/reea1194-restore`
completed in **2 seconds**; the full drill (restore + all checks below) took
**1 min 46 s**. End-to-end in-place recovery (restore + `compose up` + verify.sh)
is estimated at **under 10 minutes** — the app start and `verify.sh` are the
long poles, not the restore.

Verified against the restored copy:

- `metrics/metrics.json` and all three `collect/*.json` files byte-identical to
  the live volumes.
- `events/events.jsonl`: 22,720 restored lines, **all present** in the live
  volume (live had 23,157 at drill time — the delta is post-snapshot traffic).
- Restored Valkey keyspace: `DBSIZE` 32,800 (live 34,763 at drill time), and
  `metrics:weekly:v2:*` count **146 = live 146**. Sampled key
  `metrics:weekly:v2:2026-W48:att:Danube Home`: restored `16595`, live `17021`
  (live advanced after the snapshot — the restored value is the snapshot-time
  value, not a copy of live).
- The weekly-metrics endpoint **read the restored store**: a scratch
  `reemco/app` container with `METRICS_DIR`/`EVENTS_DIR`/`COLLECT_CACHE_DIR`
  pointed at the restored directories and `REDIS_URL` pointed at a scratch
  Valkey loaded from the restored `dump.rdb` answered
  `GET /api/metrics/weekly` **HTTP 200** with W47 `searches=1338,
  zero_offer_searches=11` (identical to live) and W48 `searches=17962` vs live
  `18498` (post-snapshot growth).

**Honest RPO answer: 24 hours for data loss/corruption on this box; unlimited
for box loss.** Because the repository is on the same array, losing the host
loses the snapshots too. The cheapest fix (≈ $0 at 193 MB, Backblaze B2 free
tier is 10 GB) is a bucket + key from the board, then
`restic init --repo s3:...` and `restic copy` (or point `RESTIC_REPOSITORY` at
the bucket and re-run the nightly job). One env change, one green run, drill
re-runs unchanged. This is the only backup item still open.

Drill gotcha: the drill leaves scratch containers publishing `127.0.0.1:3100`.
`assert-containers.sh` (run by `verify.sh` on every deploy) fails on any
container outside the compose project publishing outside proxy 80/443 +
loopback 3000, so a drill overlapping a deploy makes that deploy's rollback
verification fail (observed in run `45758034793` attempt 1). Remove the scratch
containers when the drill finishes, or run it outside a deploy window. A
long-lived diagnostic probe should instead be started with
`--label com.reemco.ingress=probe`, which skips only the published-port
assertion and prints the skip reason (REEA-1506).


Backup, on demand (the timer does this nightly):

```sh
sudo systemctl start reemco-backup.service
sudo tail -40 /var/log/reemco/backup.log      # "backup done snapshot=<id>"
sudo bash -c 'set -a; . /etc/reemco/backup.env; set +a; restic snapshots'
```

Restore drill — restores the latest snapshot into a scratch dir and verifies a
sample of metrics/events/collect against the live volumes. Writes only to the
scratch dir, safe against production:

```sh
sudo bash -c 'set -a; . /etc/reemco/backup.env; set +a; /opt/reemco/scripts/restore-drill.sh'
# optional scratch dir: ... /opt/reemco/scripts/restore-drill.sh /var/tmp/my-scratch
```

Restore into place (disaster recovery, app stopped):

```sh
sudo docker compose -f /opt/reemco/compose.prod.yml stop app app_green
sudo bash -c 'set -a; . /etc/reemco/backup.env; set +a; restic restore latest --target /'
# REEA-1262 — --reconcile starts redis/proxy + the ACTIVE slot from the
# restored state file and points Caddy at it (a raw `up -d` would start both).
sudo /opt/reemco/scripts/deploy.sh --reconcile
```

## Observability

### Availability record + alert path (REEA-1194)

Two probes, because they answer different questions and one cannot replace the
other:

| | On-box record | External alert |
| --- | --- | --- |
| Unit / workflow | `reemco-uptime.timer` (every 10 min) → `reemco-uptime.service` → `/opt/reemco/scripts/uptime-probe.sh` | `.github/workflows/uptime.yml` (schedule `*/30`, plus `workflow_dispatch` with a `base_url` override) |
| What it records | `/api/health` (code, seconds, build stamp, `ok`) and `/__commit.txt` (code, seconds, 40-char stamp), one JSON line per run | the same two routes **plus** `/`, `/search`, `/results` — one machine-readable line per check in the run log and the job summary |
| Where the record lives | `/var/log/reemco/uptime.jsonl` (self-rotating at 20 MB, one previous file kept) | the Actions run log + step summary for that run id |
| Where the alert lands | `/var/log/reemco/uptime-alerts.log` + a failed systemd unit (journal). Not a human channel by itself. | a GitHub issue labeled `uptime-alert` in this repo (deduped; later failures append to the open issue), i.e. the repo notification stream |
| Survives the box dying | no | **yes** — this is the only probe that can report the box being down |

Simulate the external alert path (does not touch production):

```sh
gh workflow run uptime.yml -f base_url=https://ns539626.ip-144-217-72.net:9
gh run list --workflow=uptime.yml --limit 1
gh issue list --label uptime-alert --state all
```

**Measured limitation — read this before relying on the alert.** GitHub
throttles scheduled workflows on this repo: between 2026-11-19 and 2026-11-26
the `*/30` uptime probe produced **15 runs** and the `*/15` stamp-parity probe
**16 runs** (≈ 2–3/day instead of 48/96). Worst-case detection of a dead box is
therefore hours, not 30 minutes. The 10-minute on-box record covers the
resolution while the box is alive; the cheapest close for box-loss detection is
a free external monitor (e.g. UptimeRobot free tier, 5-minute checks, email/SMS
alert) pointed at `/api/health` and `/__commit.txt` — no secret on the box and
no new server, so it stays inside the "no second server" constraint. Needs one
human signup; flagged to the CEO in [REEA-1194](/REEA/issues/REEA-1194).

### Latency tripwire + capacity baseline (REEA-1302)

QA's first-card p75 verdicts were being taken on a host whose `/api/health` TTFB
swung 1.8–10.5 s, with nothing recording whether the box was degraded at
measurement time. Two things were wrong, and both are now instrumented:

- **The instruments were conflated.** `/__commit.txt` is the host/control-plane
  probe: a static file served by the app process, measured p75 **26 ms** over 48 h
  on this box. `/api/health` is a full funnel walk (home + staged results +
  product, live retailer adapters, documented cold walk 18–26 s), so its seconds
  are application work, not host latency. It is budgeted separately and must not
  be used as a host-latency gate.
- **Deploy windows were counted as host regression.** The 16:37–17:27Z window on
  2026-11-28 carried three deploys (`bde61be`, `f16d7aa`, `f1e90d9`); deploy
  verification, the funnel smoke and cold starts all raise health latency and
  occasionally time it out. Read `GET /api/deploys` `current.served_since` before
  and after a measurement — do not measure inside a serving-window change.

`infra/scripts/uptime-probe.sh` now computes a rolling **2 h p75** (12 samples,
minimum 6) over successful 200 responses only, and writes it to
`/var/log/reemco/latency.jsonl` and `latency.json` in the ledger volume. Budgets
(`UPTIME_COMMIT_P75_BUDGET_S` default **0.5 s**, `UPTIME_HEALTH_P75_BUDGET_S`
default **20 s**) are versioned here and can be tuned by environment injection.
A breach writes `LATENCY ALERT` to `/var/log/reemco/uptime-alerts.log`, makes the
unit exit 3 (journal), and — because `.github/workflows/uptime.yml` reads
`/api/deploys.latency` — opens the same deduped `uptime-alert` GitHub issue as
downtime. `GET /api/deploys` publishes the line read-only (`latency` block,
`cache-control: no-store`, no per-query storage) so a QA pass can quote the
budget state it measured against.

**Provisioned capacity (measured 2026-11-28):** Xeon D-2141I 8c/16t, 32 GB ECC,
2×512 GB NVMe RAID1. App container limits: 6 CPUs, 6 GiB, pids 2048. Under the
committed 20-row near-miss probe the app peaked at **3.85 / 6 CPU** and
**1.3 GiB / 6 GiB**, host load **2.4 / 16**, PSI cpu/io/memory **0.00**, swap
< 10 MiB. The box is not oversubscribed; the ceiling is app-side funnel work,
not host capacity. Re-measure with `docker stats`, `/proc/pressure/*` and
`GET /__commit.txt` timing before naming a host regression.

### Link-rot guardrail (REEA-1252)

The dead-link smoke is a guardrail, not a spot check. The pre-v5 sample was 320
links/week; it had collapsed to 16 checked / 1 run in `2026-W48` because the
smoke sampled two fixed queries (`sony,iphone`) and one of them now converges to
zero products. The restored rule is recorded here, in the script headers
(`scripts/dead-link-smoke.mjs`, `scripts/link-smoke-monitor.mjs`,
`infra/scripts/link-smoke.sh`) and in the systemd unit comments:

| | Value |
| --- | --- |
| Schedule | `reemco-link-smoke.timer` daily **09:10 UTC** → `reemco-link-smoke.service` → `/opt/reemco/scripts/link-smoke.sh` (installed by the playbook). The app's `/api/health` `after()` runner remains the once-per-UTC-day fallback. |
| Selection | 6 broad queries/day from a 12-query UTC-day-rotated pool; offer URLs are read **live** from `/api/results-followup` (the same converged fan-out the results page paints), so the sample is the rendered offer-link population, never a static list. Max 8 links/retailer, max 96 links/run, round-robin across retailers. |
| Floor | **320 checked links/week** — the pre-v5 design ceiling (20 retailers × 8 links × 2 queries). 7 days × 96 = 672 max; the monitor's daily floor is `ceil(320/7)` = 46. A run that plans fewer than 46 links from the rotated queries tops up from the remaining pool queries (bounded, `LINK_SMOKE_TOPUP_MAX_QUERIES`, default 6) so a low-yield rotation day cannot silently under-fill the week. |
| Alert thresholds | complete week: `checked < 320`, `runs < 7`, `dead_rate > 10%`, `challenge_rate > 25%`. The in-progress week is graded against the prorated floor (46 × armed days) so a mid-week collapse is not silent. |
| Proration start | `armedSince = 2026-11-27` (`scripts/link-smoke-monitor.mjs` THRESHOLDS): the UTC day the daily timer and the first recorded run went live. The restore week `2026-W48` is graded from that Friday (3 armed days → 138 checked / 3 runs when complete), never from a Monday that predates the schedule. Every later week is graded at the full 320 / 7-run floor. |
| Alert path | `.github/workflows/link-smoke-monitor.yml` (daily 10:00 UTC) runs `scripts/link-smoke-monitor.mjs` against `PROD_BASE_URL` and opens/appends a GitHub issue labeled `link-smoke-alert`; it closes the issue when the guardrail is green again. |
| Idempotency | `link_smoke:last_run_day` (Valkey) is stamped only after a successful ingest; the host script and the app fallback share it, so one day is one run. A failed run is not stamped, so the fallback retries. |

Run it by hand / prove the alert path:

```sh
ssh reemco-prod 'sudo systemctl start reemco-link-smoke.service'   # one daily run now
ssh reemco-prod 'journalctl -u reemco-link-smoke.service -n 80 --no-pager'
node scripts/link-smoke-monitor.mjs --base https://ns539626.ip-144-217-72.net
gh workflow run link-smoke-monitor.yml -f simulate_failure=true    # must open link-smoke-alert
```

Rollback: `sudo systemctl disable --now reemco-link-smoke.timer` removes the
extra schedule; the app `after()` runner (REEA-1078) still records the smoke
once/day, and the weekly metrics route is untouched. The smoke change itself
rolls back with the previous image tag via `rollback.sh --tag`.

### 7-day retrospective (best available evidence, 2026-11-19 → 26)

The box is **3.4 days old as production** (cutover 2026-11-22 18:21Z), so no
7-day on-box record can exist yet. What the existing evidence shows:

| Window | `/api/health` | `/__commit.txt` | Source |
| --- | --- | --- | --- |
| 2026-11-19 → 11-21 | unreachable (`STAMP_UNREACHABLE`, `/` → 402) | unreachable | 7 stamp-parity runs, 6 uptime runs — the box was not production yet (Vercel era); expected, not an outage |
| 2026-11-22 | box comes up 18:21Z; loopback health 200 at 19:47Z | served | journal + manual run |
| 2026-11-23 → 11-26 | **200 on every probe** (health journal 2/day + 9 external runs, build stamp present) | **200 on every probe** (9 external runs, stamp read) | journal + stamp-parity/uptime run logs |

No failed probe after the cutover; the only failures in the window are the
pre-cutover "box not live yet" ones. Continuous production uptime observed:
**3 days 9 hours**, 0 failed probes. The `reemco-uptime.timer` started
2026-11-26 turns this into a durable 10-minute record going forward.

Other observability that already exists:

- `reemco-health.timer` hits `/api/health` at 08:17 and 14:57 UTC (the two
  legacy cron slots) via loopback.
- `reemco-backup.timer` runs nightly at 03:23 UTC when `/etc/reemco/backup.env`
  exists; without it the unit no-ops rather than failing red. The run is green
  and logged to `/var/log/reemco/backup.log` (snapshot id included).
- Deploy/rollback output appends to `/var/log/reemco/deploy.log`; container logs
  are rotated by the daemon config (`20m × 5`).
- External uptime probe (`uptime.yml`) probes this box through `PROD_BASE_URL`.
  It is the only production surface (REEA-1076 removed the Vercel alias).


## Still owned by the CEO (blocking cutover, not this commit)

- Off-box backup **target** (S3/B2/R2 bucket or rsync host) + its credentials.
  **Decided 2026-11-22:** accept the on-box repository for now. No longer
  blocking; the backup itself is live and drill-verified. Revisit when the data
  grows or before a provider-side migration — the swap is one line in
  `/etc/reemco/backup.env`.
- Who can flip the DNS A record.
- Confirm the provider means mdadm soft RAID, not fake RAID.

## Standup record — 2026-11-22 (REEA-1044)

Host: `ns539626.ip-144-217-72.net` (`144.217.72.236`), Ubuntu 26.04.1 LTS,
mdadm RAID1 across both NVMe disks (`md1`/`md2`/`md3` all `[UU]`, ~467 GB on
`/`). Converged with `ansible-playbook -i localhost, -c local` (ok=23,
failed=0): Docker CE `29.10.0` + Compose `5.8.0` from Docker's apt repo,
fail2ban, UFW deny-inbound with 22/80/443 only, chrony synced, unattended
upgrades active, `deploy` user in the docker group, health/backup timers
installed. Caddy obtained a Let's Encrypt certificate for the hostname and
serves the app over HTTPS.

The 26.04 delta checks passed on real hardware: `sudo` is sudo-rs 0.2.13 and
`sudo -n` works for our script forms; coreutils is the uutils build and the
deploy/verify/rollback scripts ran under it unchanged; `chronyc tracking`
reports a synced source; `sshd -T` shows key-only auth (`passwordauthentication
no`, `permitrootlogin prohibit-password`).

Deploy path during standup: the image is built **on the host** from the
committed tree (`docker build -f infra/Dockerfile --build-arg REEMCO_COMMIT=<sha>`)
because the GHCR package is private and the host has no registry credentials.
`release.env` therefore sets `REEMCO_IMAGE_REPO=reemco/app`; `deploy.sh`
accepts a failed `pull` only when that exact tag already exists locally, and
`rollback.sh` redeploys the recorded previous tag.

KV: the app now speaks RESP directly to the local Valkey container
(`REDIS_URL=redis://redis:6379/0`, set by `compose.prod.yml`; code in
`src/lib/collect/kv-redis.ts`). No Upstash, no REST gateway, no hosted store,
no extra npm dependency. Valkey is on the private compose network only, AOF on
a named volume, memory capped at 384 MB with `allkeys-lru`. The old
`hiett/serverless-redis-http` gateway was removed: its `latest` image answered
404 for the Upstash path-style commands the app issues, so every KV call
degraded to the per-container `/data` store. `KV_REST_API_URL`/`KV_REST_API_TOKEN`
remain supported for any deployment that binds a hosted KV store (the retired
Vercel one included); with `REDIS_URL` present it wins (kv.ts selection order).

`/api/health` is pinned to `REEMCO_HEALTH_ORIGIN=http://127.0.0.1:3000`: the
public-surface hops (DNS/TLS/proxy) are asserted by `verify.sh` and the smoke
suite, so the scheduled probe does not need NAT hairpin to reach itself. The
pre-fix image (tag `bcbcb53`) derived the origin from the request URL, which on
this box means the public hostname and produced intermittent `fetch failed`
verdicts; the deployed tag from this change fixes that.

### Verified deploy — 2026-11-22 (REEA-1044)

- Deployed tag `f79fe45` (main head, built on the host). `verify.sh`: commit
  stamp OK, 4/4 security headers, `/api/health` 200 through the public proxy.
- Rollback drill: `rollback.sh` moved `f79fe45 → ec96082`, passed the identical
  gate, then `f79fe45` was redeployed and re-verified. The recorded rollback
  target is `/etc/reemco/image-tag.prev.env` (`ec96082`).
- Local Redis is live: `dbsize` grew 69 → 91 → 118 under real shopper traffic;
  keys `metrics:weekly:v2:*`, `seen:*`, `collect:*`, `pc:*`, `ratelimit`,
  `events`. No `kv-rest` container remains.
- Scheduled probe: a manual `reemco-health.service` run returned `health 200 in
  18.2s`; the timer stays at 08:17/14:57 UTC.
- The health walk legitimately returns 503 on a cold/first sample (live retailer
  adapters, `cards=0`); `verify.sh` now retries 5×45 s instead of false-failing
  a healthy artifact, which is what happened on the first standup attempt.

### Backup + restore drill — 2026-11-22 (REEA-1048)

- Found and fixed a real defect before the first backup ever ran: `backup.sh`
  defaulted to `/data/events /data/metrics /data/collect`, but the host has no
  `/data` — those are in-container paths. Pointed it at the docker volume
  mountpoints and added a fail-fast path check, so a path typo cannot silently
  shrink the backup.
- `/etc/reemco/backup.env` created (0640 root:root) with an interim on-box
  repository `/var/backups/reemco-restic`; `restic.pass` is 0600 root:root and
  escrowed in Paperclip Secrets. `systemctl start reemco-backup.service` exited
  0 and wrote snapshot `fff60062` (334 files, 13.6 MiB processed, `restic check`
  clean).
- Board decision recorded: keep the on-box repository for now
  ([REEA-1048](/REEA/issues/REEA-1048), 2026-11-22). That is an explicit,
  documented acceptance of the residual risk, not a silent gap; the swap to an
  off-box bucket stays a one-line change whenever it is revisited.
- Restore drill: `restore-drill.sh` restored `fff60062` to
  `/var/tmp/reemco-restore-drill` and verified the sample — `metrics.json`,
  `last-seen.json`, `completed-jobs.json`, `job-snapshots.json` byte-identical to
  live; all 59 restored `events.jsonl` lines present in the live volume.
- Rollback/blast radius: backup only reads the volumes; the drill writes only to
  the scratch dir. Nothing in the app path changed.
