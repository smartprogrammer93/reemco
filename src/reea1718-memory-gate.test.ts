/**
 * REEA-1718 — the memory headroom deploy gate must PASS under budget and FAIL
 * over budget, and the ledger must publish the gate's own numbers.
 *
 * The incident (run 47398621381, head f2f02125): a head QA had already
 * verified was rolled back by the "Memory headroom gate" with
 * `measured: 263910, budget: 640000`. Both numbers belong to the PAGE-WEIGHT
 * gate (263910 B served document against its 640000 B budget — a PASS), which
 * the attempt mapper copied beside any failure. The memory gate itself failed
 * because the old argument parser collapsed every default to 1, so the gate
 * drove a single /results query and then died on a single 60 s `/api/echo`
 * timeout ("The operation was aborted due to timeout").
 *
 * These pins hold:
 *   - the gate's decision logic, in both directions (under budget PASS, at/over
 *     budget FAIL, heap-cap / restart / burst-miss checks);
 *   - the argument defaults that the old parser silently zeroed;
 *   - the ledger mapping: a memory-gate failure publishes anonBytes vs 70% of
 *     the cgroup, never page-weight bytes;
 *   - the workflow wiring: the result file, the conservative exit 2, and
 *     `failed_step: null` on a successful attempt.
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const core: any = await import("../scripts/memory-gate-core.mjs");

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const mapper = path.join(repoRoot, "infra", "scripts", "deploy-attempt-gate.sh");
const dirs: string[] = [];

const LIMIT_BYTES = 6 * 1024 ** 3; // the app's 6 GiB cgroup

function fixtureDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "reemco-memory-gate-"));
  dirs.push(dir);
  return dir;
}

afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

/** A plausible `/api/echo` memory sample at a chosen anonymous percentage. */
function sample(anonPercent: number, overrides: Record<string, unknown> = {}) {
  return {
    limitBytes: LIMIT_BYTES,
    anonBytes: Math.round((LIMIT_BYTES * anonPercent) / 100),
    anonPercent,
    usedBytes: Math.round(LIMIT_BYTES * 0.42),
    usedPercent: 42,
    heapCapOk: true,
    heapCapBytes: 2 * 1024 ** 3,
    heapLimitBytes: 2 * 1024 ** 3,
    uptimeSeconds: 3_600,
    ...overrides,
  };
}

const config = {
  maxBurstFailures: 4,
  maxAnonPercent: 70,
  warnUsedPercent: 85,
  returnTolerance: 0.2,
};

describe("REEA-1718 memory gate — under budget PASSES", () => {
  it("a 41.2% anonymous sample with a clean 40-query burst has no problems", () => {
    const verdict = core.evaluatePostBurst({
      before: sample(38.9),
      after: sample(41.2),
      burst: { answered: 40, failed: 0 },
      config,
    });
    expect(verdict.problems).toEqual([]);
    expect(verdict.numbers.measured).toBe(Math.round((LIMIT_BYTES * 41.2) / 100));
    expect(verdict.numbers.budget).toBe(Math.round(LIMIT_BYTES * 0.7));
  });

  it("tolerates a transient burst miss (4 of 40) as a warning, not a failure", () => {
    const verdict = core.evaluatePostBurst({
      before: sample(38.9),
      after: sample(44),
      burst: { answered: 36, failed: 4 },
      config,
    });
    expect(verdict.problems).toEqual([]);
    expect(verdict.warnings.join(" ")).toContain("transient misses");
  });

  it("the settled sample may sit within 20% of the baseline", () => {
    const verdict = core.evaluateSettled({
      before: sample(40),
      settled: sample(46),
      config,
    });
    expect(verdict.problems).toEqual([]);
    expect(verdict.ratio).toBeCloseTo(1.15, 2);
  });
});

describe("REEA-1718 memory gate — genuine over-budget FAILS", () => {
  it("an anonymous sample at the 70% ceiling fails with the arithmetic", () => {
    const verdict = core.evaluatePostBurst({
      before: sample(45),
      after: sample(70),
      burst: { answered: 40, failed: 0 },
      config,
    });
    expect(verdict.problems.length).toBe(1);
    expect(verdict.problems[0]).toContain("70.00% >= 70%");
    expect(verdict.problems[0]).toContain(`${Math.round(LIMIT_BYTES * 0.7)} B`);
    expect(verdict.numbers.measured).toBe(Math.round(LIMIT_BYTES * 0.7));
  });

  it("a clearly over-budget sample fails", () => {
    const verdict = core.evaluatePostBurst({
      before: sample(45),
      after: sample(78.5),
      burst: { answered: 40, failed: 0 },
      config,
    });
    expect(verdict.problems.join(" ")).toContain("78.50% >= 70%");
  });

  it("a missing heap cap fails", () => {
    const verdict = core.evaluatePostBurst({
      before: sample(40),
      after: sample(41, { heapCapOk: false }),
      burst: { answered: 40, failed: 0 },
      config,
    });
    expect(verdict.problems.join(" ")).toContain("heap cap missing");
  });

  it("a restart during the burst fails (the OOM signature)", () => {
    const verdict = core.evaluatePostBurst({
      before: sample(40),
      after: sample(41, { uptimeSeconds: 30 }),
      burst: { answered: 40, failed: 0 },
      config,
    });
    expect(verdict.problems.join(" ")).toContain("restarted during the burst");
  });

  it("more than 10% burst failures fail (the fan-out did not run)", () => {
    const verdict = core.evaluatePostBurst({
      before: sample(40),
      after: sample(41),
      burst: { answered: 35, failed: 5 },
      config,
    });
    expect(verdict.problems.join(" ")).toContain("5/40 burst queries failed");
  });

  it("a settled sample more than 20% above baseline fails", () => {
    const verdict = core.evaluateSettled({
      before: sample(40),
      settled: sample(52),
      config,
    });
    expect(verdict.problems.join(" ")).toContain("above the");
  });

  it("the baseline check fails a build without the V8 heap cap", () => {
    expect(core.evaluateBaseline(sample(40, { heapCapOk: false })).problems.length).toBe(1);
    expect(core.evaluateBaseline(null).problems).toEqual(["/api/echo carried no memory object"]);
  });
});

describe("REEA-1718 — the gate really runs its documented burst", () => {
  it("no flags means 40 queries at concurrency 2, not 1 and 1", () => {
    const parsed = core.parseConfig([], {});
    expect(parsed.queries).toBe(40);
    expect(parsed.concurrency).toBe(2);
    expect(parsed.maxBurstFailures).toBe(4);
  });

  it("an absent flag falls back to the default instead of Number(\"\") === 0", () => {
    expect(core.argNumber([], "--queries", 40)).toBe(40);
    expect(core.argNumber(["--queries"], "--queries", 40)).toBe(40);
    expect(core.argNumber(["--queries", "abc"], "--queries", 40)).toBe(40);
    expect(core.argNumber(["--queries", ""], "--queries", 40)).toBe(40);
    expect(core.argNumber(["--queries", "-3"], "--queries", 40)).toBe(40);
  });

  it("explicit values are honoured and clamped", () => {
    expect(core.parseConfig(["--queries", "12", "--concurrency", "3"], {}).queries).toBe(12);
    expect(core.parseConfig(["--queries", "0"], {}).queries).toBe(1);
    expect(core.parseConfig(["--queries", "500"], {}).queries).toBe(200);
    expect(core.parseConfig(["--concurrency", "99"], {}).concurrency).toBe(8);
  });

  it("the runner no longer contains the Number(\"\") argument parser", () => {
    const script = readFileSync(path.join(repoRoot, "scripts", "memory-gate.mjs"), "utf8");
    expect(script).toContain("parseConfig");
    expect(script).toContain("MEMORY_GATE_RESULT_FILE");
    expect(script).toContain("EXIT_UNMEASURED");
    expect(script).not.toContain('Number(argValue(name, ""))');
  });

  it("the result document carries the memory comparison, never page weight", () => {
    const doc = core.buildResultDocument({
      config: { queries: 40, concurrency: 2, base: "https://host" },
      status: "fail",
      problems: ["cgroup anonymous memory 72.00% >= 70%"],
      baseline: sample(40),
      post: sample(72),
      burst: { answered: 40, failed: 0 },
    });
    expect(doc.gate).toBe("Memory headroom gate (REEA-1250)");
    expect(doc.status).toBe("fail");
    expect(doc.measured).toBe(Math.round((LIMIT_BYTES * 72) / 100));
    expect(doc.budget).toBe(Math.round(LIMIT_BYTES * 0.7));
    expect(doc.measured).not.toBe(263910);
    expect(doc.measured).not.toBe(640000);
  });
});

describe("REEA-1718 — the ledger publishes the memory gate's own numbers", () => {
  function runMapper(args: string[]): { status: number | null; json: Record<string, unknown> } {
    const res = spawnSync("bash", [mapper, ...args], { encoding: "utf8" });
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(res.stdout) as Record<string, unknown>;
    } catch {
      json = {};
    }
    return { status: res.status, json };
  }

  it("a memory-gate failure publishes anonBytes vs the cgroup budget", () => {
    const dir = fixtureDir();
    const pw = path.join(dir, "page-weight-result.json");
    writeFileSync(
      pw,
      JSON.stringify({ status: "PASS", bytes: 263910, budget: 640000, problems: [] }),
      "utf8",
    );
    const memory = path.join(dir, "memory-gate-result.json");
    writeFileSync(
      memory,
      JSON.stringify({
        gate: "Memory headroom gate (REEA-1250)",
        status: "fail",
        measured: 4523302912,
        budget: 4509715661,
        problems: ["cgroup anonymous memory 70.21% >= 70%"],
      }),
      "utf8",
    );
    const { status, json } = runMapper([
      "--outcome",
      "failed",
      "--failed-step",
      "Memory headroom gate",
      "--page-weight-result",
      pw,
      "--memory-gate-result",
      memory,
    ]);
    expect(status).toBe(0);
    expect(json).toMatchObject({
      gate: "Memory headroom gate",
      measured: 4523302912,
      budget: 4509715661,
    });
    expect(json.detail as string).toContain("70.21% >= 70%");
    // The old behaviour published the page-weight numbers here; it must not.
    expect(json.measured).not.toBe(263910);
  });

  it("a memory gate that could not measure publishes null numbers and the reason", () => {
    const dir = fixtureDir();
    const memory = path.join(dir, "memory-gate-result.json");
    writeFileSync(
      memory,
      JSON.stringify({
        gate: "Memory headroom gate (REEA-1250)",
        status: "unmeasured",
        measured: null,
        budget: null,
        problems: ["post-burst /api/echo did not answer after 2 attempt(s)"],
        error: "The operation was aborted due to timeout",
      }),
      "utf8",
    );
    const { json } = runMapper([
      "--outcome",
      "failed",
      "--failed-step",
      "Memory headroom gate",
      "--memory-gate-result",
      memory,
    ]);
    expect(json).toMatchObject({ gate: "Memory headroom gate", measured: null, budget: null });
    expect(json.detail as string).toContain("/api/echo did not answer");
    expect(json.detail as string).toContain("aborted due to timeout");
  });

  it("a non-memory failure still carries the page-weight numbers (REEA-1551 AC-3)", () => {
    const dir = fixtureDir();
    const pw = path.join(dir, "page-weight-result.json");
    writeFileSync(
      pw,
      JSON.stringify({ status: "PASS", bytes: 263910, budget: 640000, problems: [] }),
      "utf8",
    );
    const memory = path.join(dir, "memory-gate-result.json");
    writeFileSync(memory, JSON.stringify({ measured: 1, budget: 2 }), "utf8");
    const { json } = runMapper([
      "--outcome",
      "failed",
      "--failed-step",
      "Verify public surface",
      "--page-weight-result",
      pw,
      "--memory-gate-result",
      memory,
    ]);
    expect(json).toMatchObject({
      gate: "Verify public surface",
      measured: 263910,
      budget: 640000,
    });
  });

  it("an empty failed step (a successful attempt) maps to a null gate", () => {
    const dir = fixtureDir();
    const pw = path.join(dir, "page-weight-result.json");
    writeFileSync(
      pw,
      JSON.stringify({ status: "PASS", bytes: 263910, budget: 640000, problems: [] }),
      "utf8",
    );
    const { json } = runMapper([
      "--outcome",
      "success",
      "--failed-step",
      "",
      "--page-weight-result",
      pw,
    ]);
    expect(json).toMatchObject({ gate: null, measured: 263910, budget: 640000 });
  });
});

describe("REEA-1718 — workflow wiring", () => {
  const workflow = readFileSync(
    path.join(repoRoot, ".github", "workflows", "deploy-selfhosted.yml"),
    "utf8",
  );

  it("writes the memory result file and passes it to the attempt mapper", () => {
    const memoryStart = workflow.indexOf("name: Memory headroom gate (REEA-1250)");
    expect(memoryStart).toBeGreaterThan(-1);
    const memoryStep = workflow.slice(memoryStart, memoryStart + 3_000);
    expect(memoryStep).toContain("MEMORY_GATE_RESULT_FILE: memory-gate-result.json");
    expect(memoryStep).toContain('if [ "$code" -eq 2 ]');

    const ledgerStart = workflow.indexOf("name: Record deploy attempt in ledger (REEA-1392)");
    expect(ledgerStart).toBeGreaterThan(-1);
    const ledgerStep = workflow.slice(ledgerStart, ledgerStart + 4_000);
    expect(ledgerStep).toContain("--memory-gate-result memory-gate-result.json");
    // A green run must record a null failed_step, not "unknown".
    expect(ledgerStep).toContain('if [ "$OUTCOME" != "failed" ]');
    expect(ledgerStep).toContain('FAILED_STEP=""');
  });

  it("the gate step has room for a real 40-query burst plus retried samples", () => {
    const memoryStart = workflow.indexOf("name: Memory headroom gate (REEA-1250)");
    const memoryStep = workflow.slice(memoryStart, memoryStart + 1_500);
    expect(memoryStep).toMatch(/timeout-minutes:\s*20/);
  });
});
