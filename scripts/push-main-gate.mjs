#!/usr/bin/env node
// REEA-1504 — the push-side half of the deploy cadence gate.
//
// The deploy path split makes every committing lane run `scripts/push-main.sh`
// with its own credential; DevOps keeps the gate, the deploy lease, the freeze
// window, the ledger and the QA pinning. That split only holds if the gate is
// enforced by the path rather than by memory, so the push command asks the
// public deploy ledger whether a head hold is live BEFORE it pushes.
//
// A hold is a lease, not a freeze. `state: "open"` alone is not enough: a stale
// hold (expired lease, terminal owning ticket, orphaned window) must never
// refuse a push, exactly as `deploy.sh` never lets one defer a deploy.
//
// Input: the public `/api/deploys` payload on stdin. Output: one JSON verdict
// line on stdout. Exit 0 = clear, 3 = held (the same code `deploy.sh` uses for
// a deferred head move), 1 = the payload could not be evaluated.
//
// Holds checked (mirrors the three hold states in infra/scripts/qa-window.sh):
//   * qa_window        — a QA pass window pinning the served head (REEA-1336)
//   * release_freeze   — a Public-Readiness Gate score pinning the stamp (REEA-1626)
//   * gate_read_pin    — a report/QA gate read pinned to one stamp (REEA-1690)
//
// Deliberately NOT a refusal: `deploy_gate.action == "defer"` from the
// serve-rate cap (REEA-1690). A push is not a head flip; the deploy defers it,
// and refusing the push would stall the lane for no reliability gain. A
// containment `fail` is likewise not a push refusal: the fix for a missing
// named commit is often the very push being attempted.
//
// Usage:
//   curl -fsS https://<prod>/api/deploys | node scripts/push-main-gate.mjs
//   node scripts/push-main-gate.mjs < fixture.json

const HOLD_SPECS = [
  {
    key: "qa_window",
    kind: "qa_window",
    label: "QA pass window",
    release: "sudo /opt/reemco/scripts/qa-window.sh close",
    orphanedMatters: true,
  },
  {
    key: "release_freeze",
    kind: "release_freeze",
    label: "release-candidate freeze",
    release:
      'sudo /opt/reemco/scripts/qa-window.sh freeze-close --stamp <frozen sha> --report-revision <rev> --decision "<decision>"',
    orphanedMatters: false,
  },
  {
    key: "gate_read_pin",
    kind: "gate_read_pin",
    label: "gate-read pin",
    release: "sudo /opt/reemco/scripts/qa-window.sh pin-close",
    orphanedMatters: false,
  },
];

function str(value) {
  return typeof value === "string" ? value : "";
}

function shortStamp(stamp) {
  return stamp ? stamp.slice(0, 12) : "unrecorded";
}

function readStdin() {
  return new Promise((resolve, reject) => {
    let body = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (chunk) => {
      body += chunk;
    });
    process.stdin.on("end", () => resolve(body));
    process.stdin.on("error", reject);
  });
}

function fail(message) {
  process.stderr.write(`push-main-gate: ${message}\n`);
  process.stdout.write(
    `${JSON.stringify({ held: false, unreadable: true, error: message })}\n`,
  );
  process.exit(1);
}

const raw = (await readStdin()).trim();
if (!raw) fail("empty payload (the deploy ledger could not be read)");

let payload;
try {
  payload = JSON.parse(raw);
} catch (error) {
  fail(`payload is not JSON (${error instanceof Error ? error.message : error})`);
}

if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
  fail("payload is not an object");
}

const holds = [];
const stale = [];
for (const spec of HOLD_SPECS) {
  const hold = payload[spec.key];
  if (hold === null || typeof hold !== "object") continue;
  const state = str(hold.state) || "closed";
  if (state !== "open") continue;
  const isStale = hold.stale === true;
  const isOrphaned = spec.orphanedMatters && hold.orphaned === true;
  const current =
    hold.current !== null && typeof hold.current === "object"
      ? hold.current
      : {};
  const record = {
    kind: spec.kind,
    ticket: str(current.ticket) || "unknown",
    stamp: str(current.stamp),
    lease_until: str(current.expires_at) || "unknown",
    release: spec.release,
  };
  if (isStale || isOrphaned) {
    stale.push({
      ...record,
      reason: str(hold.stale_reason) || str(hold.orphaned_reason) || "stale",
    });
    continue;
  }
  holds.push(record);
}

const summary = holds
  .map(
    (hold) =>
      `${hold.kind} on ${hold.ticket} (stamp ${shortStamp(hold.stamp)}, lease until ${hold.lease_until}); release: ${hold.release}`,
  )
  .join("; ");

const verdict = {
  held: holds.length > 0,
  holds,
  stale,
  checked_at: new Date().toISOString(),
  summary,
};

process.stdout.write(`${JSON.stringify(verdict)}\n`);
process.exit(verdict.held ? 3 : 0);
