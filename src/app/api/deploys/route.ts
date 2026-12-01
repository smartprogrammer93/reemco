/**
 * REEA-1291 — GET /api/deploys: when did each served stamp go live?
 *
 * QA cannot prove a verdict still describes the served head: /api/health names
 * the build but not its age, and a deploy that lands mid-verification silently
 * invalidates the measurement. This route reads the append-only ledger the
 * deploy path writes (infra/scripts/deploy-ledger.sh at the deploy.sh upstream
 * switch) and answers, from one read:
 *
 *   - `current.served_since` — when the answering build became the served head
 *     (null when the ledger has no matching head: missing file, drift, or a
 *     head that was never recorded);
 *   - `deploys` — the recent transitions, newest first, each with the UTC time
 *     that serving window began;
 *   - `stamps` — distinct stamps with their first-seen UTC time (literally
 *     "when this stamp first went live").
 *
 * Stability is derivable from the payload alone: if `current.served_since` is
 * at or before the start of the pass and no `deploys` entry falls inside the
 * pass window, the head did not move. See `methodology.stability_read`.
 *
 * Read-only by design (REEA-1291 AC-1/AC-3): a request does no write — no
 * per-query or per-user storage, no rate-limit INCR (unlike /api/health and
 * /api/events, which own counters). The payload comes from one local file read
 * of the durable ledger volume, so it is cheap enough to be the thing QA reads
 * before and after a measurement.
 *
 * Cache: no-store (REEA-1291 AC-2). The entire point is to see a transition at
 * the instant it happens; a cached ledger would repeat the defect (a stale
 * head) in a different endpoint. The read is a local file, not a KV walk.
 *
 * A missing/unreadable ledger answers 200 with `ledger.status` set and
 * `current.served_since: null` rather than 503: the route still names the
 * served head, and "no provenance" is visible instead of being retried as a
 * transient failure. The weekly metrics route keeps its 503 rule for its own
 * store — /api/metrics/weekly's schema is untouched by this ticket.
 *
 * REEA-1302 — the same read now also publishes `latency`: the rolling p75
 * budget for `/__commit.txt` (host/control-plane) and `/api/health` (a funnel
 * walk) that the 10-minute on-box probe writes into the same ledger volume.
 * A QA pass can therefore quote the box state it measured against instead of
 * discovering later that the host was degraded. It is still one local file
 * read per route, still no writes on a request.
 *
 * REEA-1336 — the payload also carries `qa_window`, the QA pass window written
 * host-side by infra/scripts/qa-window.sh, and each transition carries
 * `previous_stamp` (the outgoing side). A QA reader can therefore quote the
 * one stamp a verdict describes, prove no deploy landed inside the pass, and
 * scope an unavoidable mid-pass deploy by both stamps. Still a pure read.
 *
 * REEA-1392 — two sibling defects are now loud instead of inferred:
 *   - `qa_window.orphaned: true` (plus `orphaned_reason`) when an open window's
 *     ticket is `done`/`cancelled` or its lease expired. `deploy_gate` carries
 *     the machine-readable decision (`deploy`/`defer`/`fail`), so a stale
 *     window can never silently defer and a half-batch fails loudly.
 *   - `last_attempt` is the recorded last deploy attempt (run id, head, outcome,
 *     failed step, gate, measured-vs-budget); when it failed, `deploy_blocked`
 *     and `deploy_blocked_reason` say why the head did not move. This is the
 *     record that used to exist only in GitHub Actions logs.
 */
import { buildDeployProvenance } from "@/lib/deploy-ledger";
import { readLatencyTripwire } from "@/lib/latency-tripwire";
// REEA-1527 — the shared diagnostic gate: no-store on every answer plus the
// namespaced REEA-827 caller budget, enforced BEFORE the ledger/tripwire reads.
import { DEPLOYS_RATE_LIMIT, diagnosticDenied, gateDiagnostic } from "@/lib/public-diagnostics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req?: Request): Promise<Response> {
  // REEA-1527 — the gate sits ahead of the two local file reads: a spent caller
  // answers 429 without touching the ledger volume. The bucket is namespaced
  // (`deploys:<ip>`) so it cannot drain /api/health's bare-IP budget.
  const gate = await gateDiagnostic(req, "deploys", DEPLOYS_RATE_LIMIT);
  if (!gate.allowed) return diagnosticDenied(gate);
  return Response.json(
    { ...buildDeployProvenance(), latency: readLatencyTripwire() },
    {
      status: 200,
      headers: gate.headers,
    },
  );
}
