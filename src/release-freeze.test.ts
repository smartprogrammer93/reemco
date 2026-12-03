/**
 * REEA-1626 — release-candidate freeze lifecycle pins.
 *
 * The defect: a Public-Readiness Gate score was commissioned on one served
 * stamp and production moved four times before the CEO decision could cite it,
 * so every score was stale on arrival. The fix is a freeze in the existing
 * deploy gate (qa-window.sh + deploy.sh + /api/deploys), not a second gate.
 *
 * These pins exercise the real script as a subprocess — open, hold, identity
 * refusal, release with the report revision + decision, and stale expiry — so a
 * future edit cannot silently turn the hold into prose again.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const script = path.join(repoRoot, "infra", "scripts", "qa-window.sh");
const dirs: string[] = [];

function fixtureDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "reemco-release-freeze-"));
  dirs.push(dir);
  return dir;
}

function runFreeze(dir: string, args: string[]): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync("bash", [script, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      REEMCO_DEPLOY_LEDGER_DIR: dir,
      REEMCO_QA_WINDOW_LOCK: path.join(dir, "qa-window.lock"),
    },
  });
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

function status(dir: string): Record<string, unknown> {
  const res = runFreeze(dir, ["freeze-status"]);
  expect(res.status).toBe(0);
  return JSON.parse(res.stdout) as Record<string, unknown>;
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const FROZEN = "c".repeat(40);
const INCOMING = "d".repeat(40);

describe("REEA-1626 release-candidate freeze", () => {
  it("opens on a named stamp, records a refused pickup, and releases only with the report revision + decision", () => {
    const dir = fixtureDir();
    const opened = runFreeze(dir, [
      "freeze-open",
      "--ticket",
      "REEA-1630",
      "--stamp",
      FROZEN,
      "--no-attest",
      "--note",
      "Public-Readiness Gate v14 commissioned",
    ]);
    expect(opened.status).toBe(0);
    expect(opened.stdout).toContain("OPENED release freeze");

    const open = status(dir);
    expect(open.state).toBe("open");
    expect(open.stale).toBe(false);
    expect((open.current as Record<string, unknown>).stamp).toBe(FROZEN);
    expect((open.current as Record<string, unknown>).ticket).toBe("REEA-1630");

    // A live freeze is the deploy guard's hold.
    expect(runFreeze(dir, ["freeze-is-open"]).status).toBe(0);

    // AC-2: the refused pickup must be a ledger row, not prose.
    const held = runFreeze(dir, [
      "freeze-hold",
      "--incoming",
      INCOMING,
      "--run-id",
      "47199999999",
      "--reason",
      "deploy refused by release-candidate freeze",
    ]);
    expect(held.status).toBe(0);
    const withHold = status(dir);
    const holds = (withHold.current as Record<string, unknown>).holds as Array<Record<string, unknown>>;
    expect(holds).toHaveLength(1);
    expect(holds[0].incoming).toBe(INCOMING);
    expect(holds[0].run_id).toBe("47199999999");

    // AC-1: the freeze is pinned to ONE stamp; a different --stamp is refused.
    const wrongStamp = runFreeze(dir, [
      "freeze-close",
      "--stamp",
      INCOMING,
      "--report-revision",
      "265dfe45",
      "--decision",
      "CEO approves",
      "--no-attest",
    ]);
    expect(wrongStamp.status).not.toBe(0);
    expect(wrongStamp.stderr).toContain("does not match the frozen stamp");
    expect(status(dir).state).toBe("open");

    // The release condition is both halves: report revision AND CEO decision.
    expect(
      runFreeze(dir, ["freeze-close", "--stamp", FROZEN, "--report-revision", "265dfe45", "--no-attest"]).status,
    ).not.toBe(0);
    expect(
      runFreeze(dir, ["freeze-close", "--stamp", FROZEN, "--decision", "CEO approves", "--no-attest"]).status,
    ).not.toBe(0);

    const closed = runFreeze(dir, [
      "freeze-close",
      "--stamp",
      FROZEN,
      "--report-revision",
      "265dfe45",
      "--decision",
      "CEO approves public release on the frozen stamp",
      "--no-attest",
    ]);
    expect(closed.status).toBe(0);
    const after = status(dir);
    expect(after.state).toBe("closed");
    expect((after.closed as Record<string, unknown>).stamp).toBe(FROZEN);
    expect((after.closed as Record<string, unknown>).report_revision).toBe("265dfe45");
    expect((after.closed as Record<string, unknown>).decision).toContain("CEO approves");
    expect((after.closed as Record<string, unknown>).holds as Array<unknown>).toHaveLength(1);
    expect(runFreeze(dir, ["freeze-is-open"]).status).not.toBe(0);
  });

  it("an expired freeze is STALE and does not hold the deploy queue", () => {
    const dir = fixtureDir();
    expect(runFreeze(dir, ["freeze-open", "--ticket", "REEA-1630", "--stamp", FROZEN, "--no-attest"]).status).toBe(0);
    // Rewrite the lease into the past: a freeze must never wedge forever.
    const file = path.join(dir, "release-freeze.json");
    const doc = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
    const current = doc.current as Record<string, unknown>;
    current.expires_at = "2020-01-01T00:00:00Z";
    writeFileSync(file, JSON.stringify(doc), "utf8");

    const stale = status(dir);
    expect(stale.state).toBe("open");
    expect(stale.stale).toBe(true);
    expect(stale.stale_reason).toBe("expired");
    expect(runFreeze(dir, ["freeze-is-open"]).status).not.toBe(0);

    const swept = runFreeze(dir, ["freeze-sweep"]);
    expect(swept.status).toBe(0);
    expect(status(dir).state).toBe("closed");
    expect(runFreeze(dir, ["freeze-is-open"]).status).not.toBe(0);
  });

  it("pins the deploy gate wiring: deploy.sh consults the freeze and records the refusal", () => {
    const deploy = readFileSync(path.join(repoRoot, "infra", "scripts", "deploy.sh"), "utf8");
    expect(deploy).toContain("freeze_guard");
    expect(deploy).toContain("freeze-status");
    expect(deploy).toContain("freeze-hold");
    expect(deploy).toContain("freeze-sweep");
    // The refusal is the same exit-3 path the QA pass window uses.
    const guardAt = deploy.indexOf("freeze_guard()");
    const exitAt = deploy.indexOf("exit 3", guardAt);
    expect(guardAt).toBeGreaterThan(-1);
    expect(exitAt).toBeGreaterThan(guardAt);

    const workflow = readFileSync(
      path.join(repoRoot, ".github", "workflows", "deploy-selfhosted.yml"),
      "utf8",
    );
    expect(workflow).toContain("release_freeze");
    expect(workflow).toContain("Record held pickup in ledger (REEA-1626)");
    expect(workflow).toContain("--outcome deferred");
  });
});
