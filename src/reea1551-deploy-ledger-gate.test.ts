/**
 * REEA-1551 — the deploy ledger must name the gate that actually failed.
 *
 * The incident (run 46689306390, head 5f49f66): the post-switch host verify
 * failed (`VERIFY FAILED: stale env backups present in /etc/reemco`) while the
 * page-weight gate had PASSED, but the workflow overwrote `gate` with the
 * page-weight label just because `page-weight-result.json` existed. The first
 * triage pass then chased a green gate. These pins hold the mapping so a future
 * workflow edit cannot re-introduce the override:
 *
 *   - `infra/scripts/deploy-attempt-gate.sh` is the single mapping
 *     (FAILED_STEP -> gate) and is exercised as a subprocess, exactly as CI
 *     calls it;
 *   - the workflow delegates to it and keeps the measured/budget/detail fields;
 *   - the app-side blocked reason no longer compares bytes for a non-page-weight
 *     gate (the fields stay in the payload, the reason names the real gate).
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { deployBlockedReason } from "@/lib/deploy-ledger";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mapper = path.join(repoRoot, "infra", "scripts", "deploy-attempt-gate.sh");
const dirs: string[] = [];

function fixtureDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "reemco-attempt-gate-"));
  dirs.push(dir);
  return dir;
}

function pageWeightResult(dir: string, doc: Record<string, unknown>): string {
  const file = path.join(dir, "page-weight-result.json");
  writeFileSync(file, JSON.stringify(doc), "utf8");
  return file;
}

function runMapper(args: string[]): { status: number | null; json: unknown; stderr: string } {
  const res = spawnSync("bash", [mapper, ...args], { encoding: "utf8" });
  let json: unknown = null;
  try {
    json = JSON.parse(res.stdout);
  } catch {
    json = null;
  }
  return { status: res.status, json, stderr: res.stderr };
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

describe("REEA-1551 FAILED_STEP -> gate mapping", () => {
  it("AC-1 — a host-verify failure is not relabelled page-weight even when the result file exists", () => {
    const dir = fixtureDir();
    const result = pageWeightResult(dir, {
      gate: "Page-weight budget gate (REEA-1303)",
      status: "PASS",
      bytes: 227380,
      budget: 640000,
      problems: [],
    });
    const { status, json } = runMapper([
      "--outcome",
      "failed",
      "--failed-step",
      "Verify public surface",
      "--page-weight-result",
      result,
    ]);
    expect(status).toBe(0);
    expect(json).toMatchObject({
      gate: "Verify public surface",
      measured: 227380,
      budget: 640000,
      detail: null,
    });
  });

  it("AC-2 — a successful attempt records a null gate even when the result file exists", () => {
    const dir = fixtureDir();
    const result = pageWeightResult(dir, {
      status: "PASS",
      bytes: 227380,
      budget: 640000,
      problems: [],
    });
    const { status, json } = runMapper([
      "--outcome",
      "success",
      "--failed-step",
      "unknown",
      "--page-weight-result",
      result,
    ]);
    expect(status).toBe(0);
    expect(json).toMatchObject({ gate: null, measured: 227380, budget: 640000 });
  });

  it("AC-3 — the page-weight failure keeps its label and the measured/budget/detail fields", () => {
    const dir = fixtureDir();
    const result = pageWeightResult(dir, {
      status: "FAIL",
      bytes: 670290,
      budget: 640000,
      problems: ["served document 670290 B exceeds the 640000 B budget by 30290 B"],
    });
    const { status, json } = runMapper([
      "--outcome",
      "failed",
      "--failed-step",
      "Page-weight budget gate (REEA-1303)",
      "--page-weight-result",
      result,
    ]);
    expect(status).toBe(0);
    expect(json).toMatchObject({
      gate: "Page-weight budget gate (REEA-1303)",
      measured: 670290,
      budget: 640000,
      detail: "served document 670290 B exceeds the 640000 B budget by 30290 B",
    });
  });

  it("maps other failing steps verbatim and leaves an unnamed failure null", () => {
    expect(
      runMapper(["--outcome", "failed", "--failed-step", "Deploy pinned tag"]).json,
    ).toMatchObject({ gate: "Deploy pinned tag", measured: null, budget: null });
    expect(
      runMapper(["--outcome", "failed", "--failed-step", "unknown"]).json,
    ).toMatchObject({ gate: null });
    expect(
      runMapper(["--outcome", "cancelled", "--failed-step", "Verify public surface"]).json,
    ).toMatchObject({ gate: null });
  });

  it("tolerates a missing or malformed result file instead of losing the attempt", () => {
    const dir = fixtureDir();
    const malformed = path.join(dir, "page-weight-result.json");
    writeFileSync(malformed, "{not json", "utf8");
    expect(
      runMapper([
        "--outcome",
        "failed",
        "--failed-step",
        "Verify public surface",
        "--page-weight-result",
        malformed,
      ]).json,
    ).toMatchObject({ gate: "Verify public surface", measured: null, budget: null });
    expect(
      runMapper([
        "--outcome",
        "failed",
        "--failed-step",
        "Verify public surface",
        "--page-weight-result",
        path.join(dir, "missing.json"),
      ]).json,
    ).toMatchObject({ gate: "Verify public surface", measured: null, budget: null });
  });

  it("AC-4 — the workflow delegates to the tested mapper instead of the page-weight override", () => {
    const workflow = readFileSync(
      path.join(repoRoot, ".github", "workflows", "deploy-selfhosted.yml"),
      "utf8",
    );
    const stepStart = workflow.indexOf("name: Record deploy attempt in ledger (REEA-1392)");
    expect(stepStart).toBeGreaterThan(-1);
    const step = workflow.slice(stepStart);

    expect(step).toContain("infra/scripts/deploy-attempt-gate.sh");
    expect(step).toContain('--failed-step "$FAILED_STEP"');
    expect(step).toContain("--gate");
    // The old override fired on file existence alone; it must be gone.
    expect(step).not.toContain('[ -n "$MEASURED" ] && GATE="Page-weight budget gate (REEA-1303)"');
    // The FAILED_STEP derivation still names the host verify step.
    expect(step).toContain("'Verify public surface'");
  });
});

describe("REEA-1551 blocked reason names the real gate", () => {
  it("does not compare page-weight bytes when the host verify failed", () => {
    const reason = deployBlockedReason({
      run_id: "46689306390",
      head_sha: "5f49f66".padEnd(40, "0"),
      outcome: "failed",
      failed_step: "Verify public surface",
      gate: "Verify public surface",
      measured: 227380,
      budget: 640000,
      detail: null,
      recorded_at: "2026-12-01T16:23:00Z",
    });
    expect(reason).toContain("Verify public surface");
    expect(reason).not.toContain("over by -412620");
  });

  it("still reports measured-vs-budget for a page-weight failure", () => {
    const reason = deployBlockedReason({
      run_id: "46284179592",
      head_sha: "b".repeat(40),
      outcome: "failed",
      failed_step: "Page-weight budget gate (REEA-1303)",
      gate: "Page-weight budget gate (REEA-1303)",
      measured: 670290,
      budget: 640000,
      detail: null,
      recorded_at: "2026-11-29T17:08:00Z",
    });
    expect(reason).toContain("measured 670290 B vs budget 640000 B");
    expect(reason).toContain("over by 30290 B");
  });
});
