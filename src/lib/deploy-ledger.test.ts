/**
 * REEA-1291 — deploy provenance ledger pins.
 *
 * The ticket's Done bar is "QA can answer 'was the head stable from X to Y?'
 * from the route alone". These pins hold that property: transitions are
 * newest-first with their UTC serving-window start, a stamp that was served
 * twice shows both windows, malformed rows are dropped rather than trusted,
 * retention is enforced on read, and a missing/unreadable ledger is reported
 * as a status instead of a 500 (or, worse, as a stable head).
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import {
  DEPLOY_LEDGER_MAX_ENTRIES,
  buildDeployProvenance,
  readDeployLedger,
  readQaWindow,
  readReleaseFreeze,
  stampFirstSeen,
  stampMatches,
} from "@/lib/deploy-ledger";

const dirs: string[] = [];
function ledgerDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "reemco-test-ledger-"));
  dirs.push(dir);
  return dir;
}
function writeLedger(dir: string, doc: unknown): string {
  const path = join(dir, "deploys.json");
  writeFileSync(path, typeof doc === "string" ? doc : JSON.stringify(doc), "utf8");
  return path;
}
function writeQaWindow(dir: string, doc: unknown): string {
  const path = join(dir, "qa-window.json");
  writeFileSync(path, typeof doc === "string" ? doc : JSON.stringify(doc), "utf8");
  return path;
}
function writeAttempt(dir: string, doc: unknown): string {
  const path = join(dir, "last-attempt.json");
  writeFileSync(path, typeof doc === "string" ? doc : JSON.stringify(doc), "utf8");
  return path;
}
function writeFreeze(dir: string, doc: unknown): string {
  const path = join(dir, "release-freeze.json");
  writeFileSync(path, typeof doc === "string" ? doc : JSON.stringify(doc), "utf8");
  return path;
}
function entry(stamp: string, served_at: string, extra: Record<string, unknown> = {}) {
  return { stamp, served_at, slot: "app", mode: "deploy", event: "served", run_id: "123", ...extra };
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const A = "a".repeat(40);
const B = "b".repeat(40);

describe("REEA-1291 deploy ledger read", () => {
  it("reads transitions newest-first and derives first-seen per stamp", () => {
    const dir = ledgerDir();
    const path = writeLedger(dir, {
      version: 1,
      updated_at: "2026-11-28T10:00:00Z",
      retention_max_entries: DEPLOY_LEDGER_MAX_ENTRIES,
      entries: [
        entry(B, "2026-11-28T10:00:00Z"),
        entry(A, "2026-11-27T09:00:00Z"),
      ],
    });
    const ledger = readDeployLedger({ path });
    expect(ledger.status).toBe("ok");
    expect(ledger.entries.map((e) => e.stamp)).toEqual([B, A]);

    const stamps = stampFirstSeen(ledger.entries);
    expect(stamps.map((s) => [s.stamp, s.first_seen_at, s.windows])).toEqual([
      [B, "2026-11-28T10:00:00Z", 1],
      [A, "2026-11-27T09:00:00Z", 1],
    ]);
  });

  it("answers 'was the head stable from X to Y' from the payload alone", () => {
    // A pass that started at 09:30 and ended at 09:50 on A: A was the head for
    // the whole window, and no transition falls inside it.
    const dir = ledgerDir();
    const path = writeLedger(dir, {
      version: 1,
      entries: [entry(A, "2026-11-28T09:00:00Z")],
    });
    const stable = buildDeployProvenance({
      path,
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-28T09:50:00Z"),
    });
    expect(stable.current.agrees_with_ledger).toBe(true);
    expect(stable.current.served_since).toBe("2026-11-28T09:00:00Z");
    expect(stable.current.served_since! <= "2026-11-28T09:30:00Z").toBe(true);
    expect(
      stable.deploys.filter((e) => e.served_at > "2026-11-28T09:30:00Z" && e.served_at <= "2026-11-28T09:50:00Z"),
    ).toEqual([]);

    // Now a deploy lands mid-pass (B at 10:00): the same read names the move.
    writeLedger(dir, {
      version: 1,
      entries: [entry(B, "2026-11-28T10:00:00Z"), entry(A, "2026-11-28T09:00:00Z")],
    });
    const moved = buildDeployProvenance({
      path,
      servedStamp: B.slice(0, 12),
      now: Date.parse("2026-11-28T10:05:00Z"),
    });
    expect(moved.current.served_since).toBe("2026-11-28T10:00:00Z");
    expect(moved.current.served_for_seconds).toBe(300);
    const inWindow = moved.deploys.filter(
      (e) => e.served_at > "2026-11-28T09:30:00Z" && e.served_at <= "2026-11-28T10:05:00Z",
    );
    expect(inWindow.map((e) => e.stamp)).toEqual([B]);

    // Drift: the ledger head is B but the box answers with A — name both and
    // refuse to claim a served_since rather than assert a false stability.
    const drift = buildDeployProvenance({
      path,
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-28T10:05:00Z"),
    });
    expect(drift.current.agrees_with_ledger).toBe(false);
    expect(drift.current.served_since).toBeNull();
    expect(drift.current.ledger_head?.stamp).toBe(B);
  });

  it("keeps a revert visible as a second serving window for the same stamp", () => {
    const dir = ledgerDir();
    const path = writeLedger(dir, {
      version: 1,
      entries: [
        entry(A, "2026-11-28T10:00:00Z", { mode: "rollback", event: "reverted" }),
        entry(B, "2026-11-28T09:58:00Z", { mode: "deploy", event: "served" }),
        entry(A, "2026-11-28T09:00:00Z", { mode: "deploy", event: "served" }),
      ],
    });
    const payload = buildDeployProvenance({
      path,
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-28T10:01:00Z"),
    });
    // served_since is the LATEST window start, not the earliest: a revert is a
    // head move, and an earliest-first-seen read would hide it.
    expect(payload.current.served_since).toBe("2026-11-28T10:00:00Z");
    const stampA = payload.stamps.find((s) => s.stamp === A);
    expect(stampA).toMatchObject({
      first_seen_at: "2026-11-28T09:00:00Z",
      last_served_at: "2026-11-28T10:00:00Z",
      windows: 2,
    });
  });

  it("drops malformed rows and enforces retention on read", () => {
    const dir = ledgerDir();
    const entries = [];
    for (let i = 0; i < DEPLOY_LEDGER_MAX_ENTRIES + 12; i++) {
      const minute = String(i % 60).padStart(2, "0");
      const hour = String(Math.floor(i / 60)).padStart(2, "0");
      entries.push(entry("c".repeat(40), `2026-11-28T${hour}:${minute}:00Z`));
    }
    entries.push({ stamp: "not-a-sha", served_at: "2026-11-28T11:00:00Z" });
    entries.push({ stamp: "d".repeat(40), served_at: "yesterday-ish" });
    entries.push({ stamp: "e".repeat(40) });
    const path = writeLedger(dir, { version: 1, entries });
    const ledger = readDeployLedger({ path });
    expect(ledger.status).toBe("ok");
    expect(ledger.entries.length).toBe(DEPLOY_LEDGER_MAX_ENTRIES);
    expect(ledger.entries.every((e) => e.stamp === "c".repeat(40))).toBe(true);
  });

  it("reports a missing ledger as missing, not as a stable head", () => {
    const path = join(ledgerDir(), "deploys.json");
    const payload = buildDeployProvenance({
      path,
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-28T10:00:00Z"),
    });
    expect(payload.ledger.status).toBe("missing");
    expect(payload.deploys).toEqual([]);
    expect(payload.current.agrees_with_ledger).toBe(false);
    expect(payload.current.served_since).toBeNull();
    expect(payload.current.ledger_head).toBeNull();
  });

  it("reports an unparseable ledger as unreadable and empty", () => {
    const dir = ledgerDir();
    const path = writeLedger(dir, "{not json");
    const ledger = readDeployLedger({ path });
    expect(ledger.status).toBe("unreadable");
    expect(ledger.entries).toEqual([]);
    // A document with no entries array is also unreadable, never "empty ok".
    const path2 = writeLedger(ledgerDir(), { version: 1, rows: [] });
    expect(readDeployLedger({ path: path2 }).status).toBe("unreadable");
  });

  it("matches a truncated build stamp to its ledger row in either direction", () => {
    expect(stampMatches(A.slice(0, 12), A)).toBe(true);
    expect(stampMatches(A, A.slice(0, 12))).toBe(true);
    expect(stampMatches(B.slice(0, 12), A)).toBe(false);
    expect(stampMatches("", A)).toBe(false);
  });

  it("publishes the source of truth, retention and stability method on the wire", () => {
    const dir = ledgerDir();
    const path = writeLedger(dir, { version: 1, entries: [entry(A, "2026-11-28T09:00:00Z")] });
    const payload = buildDeployProvenance({
      path,
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-28T09:30:00Z"),
    });
    expect(payload.methodology.source_of_truth).toContain("deploy.sh");
    expect(payload.methodology.retention).toContain(String(DEPLOY_LEDGER_MAX_ENTRIES));
    expect(payload.methodology.stability_read).toContain("served_since");
    expect(payload.ledger.source_of_truth).toContain("deploy-ledger.sh");
  });
});

describe("REEA-1291 GET /api/deploys", () => {
  it("answers 200 no-store with real entries from the configured ledger dir", async () => {
    const dir = ledgerDir();
    writeLedger(dir, {
      version: 1,
      updated_at: "2026-11-28T10:00:00Z",
      entries: [entry(B, "2026-11-28T10:00:00Z"), entry(A, "2026-11-27T09:00:00Z")],
    });
    process.env.REEMCO_DEPLOY_LEDGER_DIR = dir;
    const { GET } = await import("@/app/api/deploys/route");
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.ledger.status).toBe("ok");
    expect(body.ledger.entries_count).toBe(2);
    expect(body.deploys.map((e: { stamp: string }) => e.stamp)).toEqual([B, A]);
    expect(body.stamps).toHaveLength(2);
    expect(typeof body.current.stamp).toBe("string");
    expect(body.current.ledger_head.stamp).toBe(B);
    // REEA-1336: the cadence window is published even when no window file
    // exists — "closed" is the honest default, never an omitted field.
    expect(body.qa_window.state).toBe("closed");
    expect(body.qa_window.status).toBe("missing");
    // REEA-1392: the deploy decision and the last attempt are first-class
    // fields, so a blocked deploy never requires reading CI logs.
    expect(body.qa_window.orphaned).toBe(false);
    expect(body.deploy_gate.action).toBe("deploy");
    expect(body.deploy_gate.deploy).toBe(true);
    expect(body.deploy_blocked).toBe(false);
    expect(body).toHaveProperty("last_attempt");
    expect(Array.isArray(body.batch)).toBe(true);
    expect(body.batch_incomplete).toBe(false);
    expect(body.methodology.cadence).toContain("one production deploy per LIVE QA pass window");
    // AC-3: the weekly schema is untouched — this route is the chosen surface.
    expect(body).not.toHaveProperty("weeks");
  });
});

describe("REEA-1336 QA pass window + outgoing stamp", () => {
  it("records the outgoing stamp beside the incoming one", () => {
    const dir = ledgerDir();
    const path = writeLedger(dir, {
      version: 1,
      entries: [entry(B, "2026-11-29T00:57:26Z", { previous_stamp: A })],
    });
    const ledger = readDeployLedger({ path });
    expect(ledger.entries[0].previous_stamp).toBe(A);
    const payload = buildDeployProvenance({
      path,
      servedStamp: B.slice(0, 12),
      now: Date.parse("2026-11-29T01:00:00Z"),
    });
    expect(payload.current.ledger_head?.previous_stamp).toBe(A);
  });

  it("keeps a row whose outgoing stamp is malformed, with previous_stamp null", () => {
    const dir = ledgerDir();
    const path = writeLedger(dir, {
      version: 1,
      entries: [entry(A, "2026-11-29T00:57:26Z", { previous_stamp: "not-a-sha" })],
    });
    const ledger = readDeployLedger({ path });
    expect(ledger.entries).toHaveLength(1);
    expect(ledger.entries[0].previous_stamp).toBeNull();
  });

  it("reads an open pass window, and treats a missing file as closed", () => {
    const dir = ledgerDir();
    const missing = readQaWindow({ path: join(dir, "qa-window.json") });
    expect(missing.status).toBe("missing");
    expect(missing.state).toBe("closed");

    const path = writeQaWindow(dir, {
      version: 1,
      updated_at: "2026-11-29T01:00:00Z",
      current: {
        state: "open",
        ticket: "REEA-1300",
        stamp: A,
        owner: "devops",
        started_at: "2026-11-29T01:00:00Z",
        ended_at: null,
        note: "",
      },
      windows: [],
    });
    const open = readQaWindow({ path });
    expect(open.status).toBe("ok");
    expect(open.state).toBe("open");
    expect(open.current?.ticket).toBe("REEA-1300");
    expect(open.current?.stamp).toBe(A);

    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(A, "2026-11-29T00:57:26Z")] }),
      qaWindowPath: path,
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-29T01:05:00Z"),
    });
    expect(payload.qa_window.state).toBe("open");
    expect(payload.qa_window.current?.started_at).toBe("2026-11-29T01:00:00Z");
  });

  it("reports the last closed pass and drops a corrupt window document", () => {
    const dir = ledgerDir();
    const path = writeQaWindow(dir, {
      version: 1,
      current: { state: "closed", ticket: "REEA-1300", started_at: "2026-11-29T00:00:00Z", ended_at: "2026-11-29T01:00:00Z" },
      windows: [
        { state: "closed", ticket: "REEA-1300", started_at: "2026-11-29T00:00:00Z", ended_at: "2026-11-29T01:00:00Z" },
      ],
    });
    const closed = readQaWindow({ path });
    expect(closed.state).toBe("closed");
    expect(closed.last_closed?.ended_at).toBe("2026-11-29T01:00:00Z");

    const corrupt = readQaWindow({ path: writeQaWindow(ledgerDir(), "{not json") });
    expect(corrupt.status).toBe("unreadable");
    expect(corrupt.state).toBe("closed");
  });
});

describe("REEA-1392 orphaned QA window + deploy gate", () => {
  const openWindow = (ticket: string, ticketState: string, expiresAt: string) => ({
    version: 2,
    updated_at: "2026-11-29T15:43:00Z",
    current: {
      state: "open",
      ticket,
      ticket_state: ticketState,
      stamp: A,
      owner: "devops",
      started_at: "2026-11-29T12:15:48Z",
      expires_at: expiresAt,
      ttl_minutes: 60,
      ended_at: null,
      closed_reason: null,
      note: "",
    },
    windows: [],
    batch: [],
  });

  it("AC-1/AC-4 — a window pinned to a done ticket is STALE and the gate deploys", () => {
    const dir = ledgerDir();
    const qaPath = writeQaWindow(dir, openWindow("REEA-1376", "done", "2026-11-29T13:15:48Z"));
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(A, "2026-11-29T12:10:16Z")] }),
      qaWindowPath: qaPath,
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-29T15:43:00Z"),
    });
    // The window file still says "open" — the read must call it orphaned.
    expect(payload.qa_window.state).toBe("open");
    expect(payload.qa_window.orphaned).toBe(true);
    expect(payload.qa_window.orphaned_reason).toBe("ticket_terminal");
    expect(payload.deploy_gate.action).toBe("deploy");
    expect(payload.deploy_gate.deploy).toBe(true);
    expect(payload.deploy_gate.defer).toBe(false);
    expect(payload.deploy_gate.stale_window).toBe(true);
    expect(payload.deploy_gate.reason).toContain("STALE");
  });

  it("a cancelled ticket is terminal too", () => {
    const dir = ledgerDir();
    const qaPath = writeQaWindow(dir, openWindow("REEA-1380", "cancelled", "2026-11-29T23:59:59Z"));
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(A, "2026-11-29T12:10:16Z")] }),
      qaWindowPath: qaPath,
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-29T15:43:00Z"),
    });
    expect(payload.qa_window.orphaned).toBe(true);
    expect(payload.deploy_gate.deploy).toBe(true);
  });

  it("an expired lease is STALE even while the ticket is in_progress", () => {
    const dir = ledgerDir();
    const qaPath = writeQaWindow(dir, openWindow("REEA-1370", "in_progress", "2026-11-29T13:15:48Z"));
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(A, "2026-11-29T12:10:16Z")] }),
      qaWindowPath: qaPath,
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-29T15:43:00Z"),
    });
    expect(payload.qa_window.orphaned).toBe(true);
    expect(payload.qa_window.orphaned_reason).toBe("expired");
    expect(payload.deploy_gate.deploy).toBe(true);
  });

  it("a LIVE window still defers — the guard must not become a no-op", () => {
    const dir = ledgerDir();
    const qaPath = writeQaWindow(dir, openWindow("REEA-1370", "in_progress", "2026-11-29T16:30:00Z"));
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(A, "2026-11-29T12:10:16Z")] }),
      qaWindowPath: qaPath,
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-29T15:43:00Z"),
    });
    expect(payload.qa_window.orphaned).toBe(false);
    expect(payload.deploy_gate.action).toBe("defer");
    expect(payload.deploy_gate.deploy).toBe(false);
    expect(payload.deploy_gate.reason).toContain("REEA-1370");
  });
});

describe("REEA-1392 last deploy attempt is surfaced, never CI-only", () => {
  const failedAttempt = {
    version: 1,
    last_attempt: {
      run_id: "46284179592",
      head_sha: B,
      outcome: "failed",
      failed_step: "Page-weight budget gate (REEA-1303)",
      gate: "Page-weight budget gate (REEA-1303)",
      measured: 670290,
      budget: 640000,
      detail: "served document 670290 B exceeds the 640000 B budget by 30290 B",
      recorded_at: "2026-11-29T17:08:00Z",
    },
  };

  it("AC-2/AC-3 — a synthetic gate failure populates deploy_blocked_reason", () => {
    const dir = ledgerDir();
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(A, "2026-11-29T12:10:16Z")] }),
      qaWindowPath: writeQaWindow(dir, { version: 2, current: { state: "closed" }, windows: [] }),
      attemptPath: writeAttempt(dir, failedAttempt),
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-29T17:08:00Z"),
    });
    expect(payload.last_attempt).toMatchObject({
      run_id: "46284179592",
      head_sha: B,
      outcome: "failed",
      failed_step: "Page-weight budget gate (REEA-1303)",
      gate: "Page-weight budget gate (REEA-1303)",
      measured: 670290,
      budget: 640000,
    });
    expect(payload.deploy_blocked).toBe(true);
    expect(payload.deploy_blocked_reason).toBeTruthy();
    expect(payload.deploy_blocked_reason).toContain("Page-weight budget gate");
    expect(payload.deploy_blocked_reason).toContain("670290");
    expect(payload.deploy_blocked_reason).toContain("640000");
    // A blocked last attempt does not itself freeze the next push.
    expect(payload.deploy_gate.deploy).toBe(true);
  });

  it("a successful attempt clears deploy_blocked", () => {
    const dir = ledgerDir();
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(A, "2026-11-29T12:10:16Z")] }),
      qaWindowPath: writeQaWindow(dir, { version: 2, current: { state: "closed" }, windows: [] }),
      attemptPath: writeAttempt(dir, {
        version: 1,
        last_attempt: { ...failedAttempt.last_attempt, outcome: "success", failed_step: null, gate: null },
      }),
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-29T17:08:00Z"),
    });
    expect(payload.last_attempt?.outcome).toBe("success");
    expect(payload.deploy_blocked).toBe(false);
    expect(payload.deploy_blocked_reason).toBeNull();
  });

  it("a missing attempt file is a status, not a fake failure", () => {
    const dir = ledgerDir();
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(A, "2026-11-29T12:10:16Z")] }),
      qaWindowPath: writeQaWindow(dir, { version: 2, current: { state: "closed" }, windows: [] }),
      attemptPath: join(dir, "last-attempt.json"),
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-29T17:08:00Z"),
    });
    expect(payload.last_attempt).toBeNull();
    expect(payload.deploy_blocked).toBe(false);
  });
});

describe("REEA-1410 deploy readiness is commit containment, not ticket status", () => {
  const C = "c".repeat(40);
  const D = "d".repeat(40);
  const closedWindow = (ticketState = "in_progress") => ({
    version: 2,
    current: { state: "closed", ticket: "REEA-1370", ticket_state: ticketState },
    windows: [],
  });
  const liveWindow = () => ({
    version: 2,
    updated_at: "2026-11-29T21:23:00Z",
    current: {
      state: "open",
      ticket: "REEA-1370",
      ticket_state: "in_progress",
      stamp: B,
      owner: "devops",
      started_at: "2026-11-29T21:23:00Z",
      expires_at: "2026-11-30T01:23:00Z",
      ttl_minutes: 240,
      ended_at: null,
      closed_reason: null,
      note: "",
    },
    windows: [],
  });

  it("AC-1 synthetic case A — all tickets done, one named commit not contained → fail", () => {
    const dir = ledgerDir();
    const qaPath = writeQaWindow(dir, {
      ...closedWindow("done"),
      batch: [
        {
          ticket: "REEA-1358",
          state: "done",
          commits: [A],
          contained: true,
          head: B,
          missing_commits: [],
        },
        {
          ticket: "REEA-1363",
          state: "done",
          commits: [C],
          contained: false,
          head: B,
          missing_commits: [C],
        },
      ],
    });
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(B, "2026-11-29T20:00:00Z")] }),
      qaWindowPath: qaPath,
      servedStamp: B.slice(0, 12),
      now: Date.parse("2026-11-29T22:30:00Z"),
    });
    expect(payload.deploy_gate.action).toBe("fail");
    expect(payload.deploy_gate.deploy).toBe(false);
    expect(payload.deploy_gate.batch_incomplete).toBe(true);
    expect(payload.deploy_gate.missing_commits).toEqual([C]);
    expect(payload.deploy_gate.containment_head).toBe(B);
    expect(payload.deploy_gate.reason).toContain(C);
    expect(payload.deploy_gate.reason).toContain(B);
    // No open tickets: this refusal is purely the commit graph.
    expect(payload.deploy_gate.open_batch_tickets).toEqual([]);
  });

  it("AC-2 synthetic case B — every named commit contained, one ticket in_progress → not fail", () => {
    const dir = ledgerDir();
    const qaPath = writeQaWindow(dir, {
      ...closedWindow(),
      batch: [
        {
          ticket: "REEA-1358",
          state: "in_progress",
          commits: [A],
          contained: true,
          head: B,
          missing_commits: [],
        },
        {
          ticket: "REEA-1360",
          state: "done",
          commits: [D],
          contained: true,
          head: B,
          missing_commits: [],
        },
      ],
    });
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(B, "2026-11-29T20:00:00Z")] }),
      qaWindowPath: qaPath,
      servedStamp: B.slice(0, 12),
      now: Date.parse("2026-11-29T22:30:00Z"),
    });
    expect(payload.deploy_gate.action).toBe("deploy");
    expect(payload.deploy_gate.deploy).toBe(true);
    expect(payload.deploy_gate.batch_incomplete).toBe(false);
    expect(payload.deploy_gate.missing_commits).toEqual([]);
    // The open ticket is published as a close-out flag, not a refusal.
    expect(payload.deploy_gate.open_batch_tickets).toEqual(["REEA-1358"]);
    expect(payload.batch.map((b) => [b.ticket, b.commits, b.contained])).toEqual([
      ["REEA-1358", [A], true],
      ["REEA-1360", [D], true],
    ]);
  });

  it("AC-2 — a LIVE window still defers a contained batch (never fails it)", () => {
    const dir = ledgerDir();
    const qaPath = writeQaWindow(dir, {
      ...liveWindow(),
      batch: [
        {
          ticket: "REEA-1358",
          state: "in_progress",
          commits: [A],
          contained: true,
          head: B,
          missing_commits: [],
        },
      ],
    });
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(B, "2026-11-29T20:00:00Z")] }),
      qaWindowPath: qaPath,
      servedStamp: B.slice(0, 12),
      now: Date.parse("2026-11-29T22:30:00Z"),
    });
    expect(payload.deploy_gate.action).toBe("defer");
    expect(payload.deploy_gate.defer).toBe(true);
    expect(payload.deploy_gate.batch_incomplete).toBe(false);
    expect(payload.deploy_gate.open_batch_tickets).toEqual(["REEA-1358"]);
  });

  it("a named commit with no containment verdict refuses as unverified", () => {
    const dir = ledgerDir();
    const qaPath = writeQaWindow(dir, {
      ...closedWindow(),
      batch: [{ ticket: "REEA-1358", state: "done", commits: [A], contained: null }],
    });
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(B, "2026-11-29T20:00:00Z")] }),
      qaWindowPath: qaPath,
      servedStamp: B.slice(0, 12),
      now: Date.parse("2026-11-29T22:30:00Z"),
    });
    expect(payload.deploy_gate.action).toBe("fail");
    expect(payload.deploy_gate.unverified_tickets).toEqual(["REEA-1358"]);
    expect(payload.deploy_gate.reason).toContain("unverified");
  });

  it("a batch that names no commits is not a gate input (the old stall case)", () => {
    const dir = ledgerDir();
    const qaPath = writeQaWindow(dir, {
      ...closedWindow(),
      batch: [
        { ticket: "REEA-1358", state: "in_progress", commits: [] },
        { ticket: "REEA-1363", state: "todo", commits: [] },
      ],
    });
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(B, "2026-11-29T20:00:00Z")] }),
      qaWindowPath: qaPath,
      servedStamp: B.slice(0, 12),
      now: Date.parse("2026-11-29T22:30:00Z"),
    });
    expect(payload.deploy_gate.action).toBe("deploy");
    expect(payload.deploy_gate.batch_incomplete).toBe(false);
    expect(payload.deploy_gate.open_batch_tickets).toEqual(["REEA-1358", "REEA-1363"]);
  });

  it("a fully terminal contained batch arms the deploy", () => {
    const dir = ledgerDir();
    const qaPath = writeQaWindow(dir, {
      ...closedWindow("done"),
      batch: [
        {
          ticket: "REEA-1358",
          state: "done",
          commits: [A],
          contained: true,
          head: B,
          missing_commits: [],
        },
        {
          ticket: "REEA-1360",
          state: "cancelled",
          commits: [D],
          contained: true,
          head: B,
          missing_commits: [],
        },
      ],
    });
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(B, "2026-11-29T20:00:00Z")] }),
      qaWindowPath: qaPath,
      servedStamp: B.slice(0, 12),
      now: Date.parse("2026-11-29T22:30:00Z"),
    });
    expect(payload.batch_incomplete).toBe(false);
    expect(payload.deploy_gate.action).toBe("deploy");
    expect(payload.deploy_gate.deploy).toBe(true);
  });
});


describe("REEA-1392 legacy window ceiling", () => {
  it("a pre-1392 window with no lease expires after the documented ceiling", () => {
    const dir = ledgerDir();
    // The exact live shape at 2026-11-29T15:43Z: open, no expires_at, no
    // ticket_state, started 3.5h earlier — it must not defer forever.
    const qaPath = writeQaWindow(dir, {
      version: 1,
      current: {
        state: "open",
        ticket: "REEA-1376",
        stamp: A,
        owner: "devops",
        started_at: "2026-11-29T12:15:48Z",
        ended_at: null,
        note: "",
      },
      windows: [],
    });
    const payload = buildDeployProvenance({
      path: writeLedger(dir, { version: 1, entries: [entry(A, "2026-11-29T12:10:16Z")] }),
      qaWindowPath: qaPath,
      servedStamp: A.slice(0, 12),
      now: Date.parse("2026-11-29T15:43:00Z"),
    });
    expect(payload.qa_window.orphaned).toBe(true);
    expect(payload.qa_window.orphaned_reason).toBe("expired");
    expect(payload.deploy_gate.deploy).toBe(true);
  });
});

/**
 * REEA-1626 — the release-candidate freeze. A commissioned Public-Readiness
 * Gate score pins one served stamp; the gate must defer while that freeze is
 * live, publish the refused pickups as ledger evidence, ignore an expired
 * freeze, and keep the frozen stamp named in the payload.
 */
describe("REEA-1626 release-candidate freeze", () => {
  const FROZEN = "c".repeat(40);
  const INCOMING = "d".repeat(40);
  const attestation = {
    attested_at: "2026-12-03T20:30:00Z",
    commit_txt: FROZEN,
    health_build: FROZEN.slice(0, 12),
    health_ok: true,
    deploys_stamp: FROZEN.slice(0, 12),
    served_since: "2026-12-03T20:01:31Z",
    agrees_with_ledger: true,
  };

  it("defers the gate on a live freeze and publishes the frozen stamp + holds", () => {
    const dir = ledgerDir();
    writeLedger(dir, { version: 1, entries: [entry(FROZEN, "2026-12-03T20:01:31Z")] });
    writeQaWindow(dir, { version: 2, current: { state: "closed" }, windows: [] });
    const freezePath = writeFreeze(dir, {
      version: 1,
      current: {
        state: "open",
        ticket: "REEA-1630",
        stamp: FROZEN,
        owner: "devops",
        opened_at: "2026-12-03T20:30:00Z",
        expires_at: "2026-12-04T08:30:00Z",
        ttl_minutes: 720,
        note: "Public-Readiness Gate v14 commissioned",
        attestation,
        holds: [
          {
            incoming: INCOMING,
            run_id: "47199999999",
            reason: "deploy refused by release-candidate freeze",
            at: "2026-12-03T20:35:00Z",
          },
        ],
        closed_at: null,
        closed_reason: null,
        report_revision: null,
        decision: null,
        close_attestation: null,
        forced: false,
      },
      freezes: [],
    });

    const payload = buildDeployProvenance({
      path: join(dir, "deploys.json"),
      qaWindowPath: join(dir, "qa-window.json"),
      freezePath,
      servedStamp: FROZEN.slice(0, 12),
      now: Date.parse("2026-12-03T20:40:00Z"),
    });
    expect(payload.release_freeze.state).toBe("open");
    expect(payload.release_freeze.stale).toBe(false);
    expect(payload.release_freeze.current?.stamp).toBe(FROZEN);
    expect(payload.release_freeze.current?.attestation).toMatchObject({
      commit_txt: FROZEN,
      agrees_with_ledger: true,
    });
    expect(payload.release_freeze.current?.holds).toHaveLength(1);
    expect(payload.release_freeze.current?.holds[0].incoming).toBe(INCOMING);
    expect(payload.deploy_gate.action).toBe("defer");
    expect(payload.deploy_gate.defer).toBe(true);
    expect(payload.deploy_gate.reason).toContain("release-candidate freeze");
    expect(payload.deploy_gate.reason).toContain(FROZEN.slice(0, 12));
  });

  it("treats an expired freeze as stale so it cannot wedge the deploy queue", () => {
    const dir = ledgerDir();
    writeLedger(dir, { version: 1, entries: [entry(FROZEN, "2026-12-03T20:01:31Z")] });
    writeQaWindow(dir, { version: 2, current: { state: "closed" }, windows: [] });
    const freezePath = writeFreeze(dir, {
      version: 1,
      current: {
        state: "open",
        ticket: "REEA-1630",
        stamp: FROZEN,
        owner: "devops",
        opened_at: "2026-12-03T20:30:00Z",
        expires_at: "2026-12-03T21:00:00Z",
        ttl_minutes: 30,
        attestation,
        holds: [],
      },
      freezes: [],
    });
    const payload = buildDeployProvenance({
      path: join(dir, "deploys.json"),
      qaWindowPath: join(dir, "qa-window.json"),
      freezePath,
      servedStamp: FROZEN.slice(0, 12),
      now: Date.parse("2026-12-03T21:30:00Z"),
    });
    expect(payload.release_freeze.state).toBe("open");
    expect(payload.release_freeze.stale).toBe(true);
    expect(payload.release_freeze.stale_reason).toBe("expired");
    expect(payload.deploy_gate.action).toBe("deploy");
  });

  it("publishes a released freeze with its report revision + CEO decision", () => {
    const dir = ledgerDir();
    writeLedger(dir, { version: 1, entries: [entry(FROZEN, "2026-12-03T20:01:31Z")] });
    writeQaWindow(dir, { version: 2, current: { state: "closed" }, windows: [] });
    const closed = {
      state: "closed",
      ticket: "REEA-1630",
      stamp: FROZEN,
      owner: "devops",
      opened_at: "2026-12-03T20:30:00Z",
      expires_at: "2026-12-04T08:30:00Z",
      ttl_minutes: 720,
      attestation,
      holds: [
        { incoming: INCOMING, run_id: "47199999999", reason: "held", at: "2026-12-03T20:35:00Z" },
      ],
      closed_at: "2026-12-03T21:00:00Z",
      closed_reason: "released",
      report_revision: "265dfe45",
      decision: "CEO approves public release on the frozen stamp",
      close_attestation: { ...attestation, attested_at: "2026-12-03T21:00:00Z" },
      forced: false,
    };
    const freezePath = writeFreeze(dir, {
      version: 1,
      current: closed,
      freezes: [closed],
    });
    const payload = buildDeployProvenance({
      path: join(dir, "deploys.json"),
      qaWindowPath: join(dir, "qa-window.json"),
      freezePath,
      servedStamp: FROZEN.slice(0, 12),
      now: Date.parse("2026-12-03T21:05:00Z"),
    });
    expect(payload.release_freeze.state).toBe("closed");
    expect(payload.release_freeze.last_closed?.stamp).toBe(FROZEN);
    expect(payload.release_freeze.last_closed?.report_revision).toBe("265dfe45");
    expect(payload.release_freeze.last_closed?.decision).toContain("CEO approves");
    expect(payload.release_freeze.last_closed?.close_attestation?.commit_txt).toBe(FROZEN);
    expect(payload.deploy_gate.action).toBe("deploy");
  });

  it("reports a missing freeze document as closed (fail-open publish, not a 500)", () => {
    const dir = ledgerDir();
    writeLedger(dir, { version: 1, entries: [entry(FROZEN, "2026-12-03T20:01:31Z")] });
    writeQaWindow(dir, { version: 2, current: { state: "closed" }, windows: [] });
    const freeze = readReleaseFreeze({ path: join(dir, "release-freeze.json") });
    expect(freeze.status).toBe("missing");
    expect(freeze.state).toBe("closed");
    expect(freeze.stale).toBe(false);
    const payload = buildDeployProvenance({
      path: join(dir, "deploys.json"),
      qaWindowPath: join(dir, "qa-window.json"),
      servedStamp: FROZEN.slice(0, 12),
      now: Date.parse("2026-12-03T21:05:00Z"),
    });
    expect(payload.deploy_gate.action).toBe("deploy");
  });
});
