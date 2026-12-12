/**
 * The matcher-restart guard must refuse a MATCHER_VERSION / ENRICHMENT_VERSION
 * bump while the full pass it restarts is still running, and must fail OPEN
 * when the production stats are unreachable.
 *
 * These pins hold the decisions over saved payloads and saved diffs (running
 * 5% / 38% / idle / unreachable; bump / comment-only / no change), the CLI exit
 * codes the `gate` job reads, and the wiring that makes the check required.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const guard: any = await import("../scripts/ci/matcher-restart-guard.mjs");

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const fixture = (name: string) =>
  readFileSync(path.join(repoRoot, "scripts", "ci", "fixtures", name), "utf8");
const scriptPath = path.join(repoRoot, "scripts", "ci", "matcher-restart-guard.mjs");

/** A fixed "now" the saved payloads were authored against. */
const NOW = Date.parse("2026-12-12T20:00:00.000Z");

const text = (result: { lines: Array<{ level: string; text: string }> }) =>
  result.lines.map((line) => `${line.level}: ${line.text}`).join("\n");

describe("version bumps are read from the constant's own value", () => {
  it("sees a MATCHER_VERSION bump", () => {
    expect(guard.parseVersionBumps(fixture("diff-bump.diff"))).toEqual({
      matcher: { from: 21, to: 22 },
    });
  });

  it("sees an ENRICHMENT_VERSION bump", () => {
    expect(guard.parseVersionBumps(fixture("diff-enrich-bump.diff"))).toEqual({
      enrich: { from: 104, to: 105 },
    });
  });

  it("ignores a comment-only edit to version.ts", () => {
    expect(guard.parseVersionBumps(fixture("diff-comment-only.diff"))).toEqual({});
  });

  it("ignores a whitespace-only edit that keeps the value", () => {
    expect(guard.parseVersionBumps(fixture("diff-no-change.diff"))).toEqual({});
  });

  it("ignores a PR that does not touch the version files", () => {
    expect(guard.parseVersionBumps(fixture("diff-other-file.diff"))).toEqual({});
    expect(
      guard.evaluate({
        diffText: fixture("diff-other-file.diff"),
        stats: JSON.parse(fixture("stats-running-38pct.json")),
        now: NOW,
      }).ok,
    ).toBe(true);
  });
});

describe("a MATCHER_VERSION bump while the pass is running", () => {
  it("passes at 5% just started — a restart would lose under an hour", () => {
    const result = guard.evaluate({
      diffText: fixture("diff-bump.diff"),
      stats: JSON.parse(fixture("stats-running-5pct.json")),
      now: NOW,
    });
    expect(result.ok).toBe(true);
    expect(text(result)).toContain("5.0%");
  });

  it("refuses at 38% after 17 h and names the version, progress, hours and way out", () => {
    const result = guard.evaluate({
      diffText: fixture("diff-bump.diff"),
      stats: JSON.parse(fixture("stats-running-38pct.json")),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    const message = text(result);
    expect(message).toContain("MATCHER_VERSION 21 → 22 refused");
    expect(message).toContain("38.0%");
    expect(message).toContain("145,920 of 384,000 offers");
    expect(message).toContain("17.0 h");
    expect(message).toContain("2026-12-12T03:00:00.000Z");
    expect(message).toContain("matcher-restart-approved");
    expect(message).toContain("REEA-1769");
  });

  it("refuses a 5% pass that has been running for more than 2 h", () => {
    const stats = JSON.parse(fixture("stats-running-5pct.json"));
    stats.matcher.report.started_at = "2026-12-12T16:00:00.000Z";
    const result = guard.evaluate({
      diffText: fixture("diff-bump.diff"),
      stats,
      now: NOW,
    });
    expect(result.ok).toBe(false);
    expect(text(result)).toContain("4.0 h");
  });

  it("passes when the pass has finished", () => {
    const result = guard.evaluate({
      diffText: fixture("diff-bump.diff"),
      stats: JSON.parse(fixture("stats-idle.json")),
      now: NOW,
    });
    expect(result.ok).toBe(true);
    expect(text(result)).toContain("allowed");
  });

  it("falls back to the catalog offer count when the report carries no before.offers", () => {
    const stats = JSON.parse(fixture("stats-running-38pct.json"));
    delete stats.matcher.report.before;
    const result = guard.evaluate({
      diffText: fixture("diff-bump.diff"),
      stats,
      now: NOW,
    });
    expect(result.ok).toBe(false);
    expect(text(result)).toContain("of 393,918 offers");
  });
});

describe("an ENRICHMENT_VERSION bump while the re-classification is running", () => {
  it("refuses when meaningful work is done and meaningful work remains", () => {
    const result = guard.evaluate({
      diffText: fixture("diff-enrich-bump.diff"),
      stats: JSON.parse(fixture("stats-enrich-running.json")),
      now: NOW,
    });
    expect(result.ok).toBe(false);
    const message = text(result);
    expect(message).toContain("ENRICHMENT_VERSION 104 → 105 refused");
    expect(message).toContain("60,000 of 352,506");
    expect(message).toContain("17.0%");
  });

  it("passes when the pass is nearly done (32 products left)", () => {
    const result = guard.evaluate({
      diffText: fixture("diff-enrich-bump.diff"),
      stats: JSON.parse(fixture("stats-enrich-nearly-done.json")),
      now: NOW,
    });
    expect(result.ok).toBe(true);
  });

  it("skips with a warning when the deployed stats do not publish enrichment yet", () => {
    const stats = JSON.parse(fixture("stats-enrich-running.json"));
    delete stats.enrichment;
    const result = guard.evaluate({
      diffText: fixture("diff-enrich-bump.diff"),
      stats,
      now: NOW,
    });
    expect(result.ok).toBe(true);
    expect(text(result)).toContain("does not publish `enrichment`");
  });

  it("does not check enrichment for a matcher-only bump", () => {
    const stats = JSON.parse(fixture("stats-enrich-running.json"));
    stats.matcher.report.status = "ok";
    const result = guard.evaluate({
      diffText: fixture("diff-bump.diff"),
      stats,
      now: NOW,
    });
    expect(result.ok).toBe(true);
  });
});

describe("unreachable stats fail open", () => {
  it("passes with a warning when there is no payload", () => {
    const result = guard.evaluate({
      diffText: fixture("diff-bump.diff"),
      stats: null,
      statsError: "fetch failed",
      now: NOW,
    });
    expect(result.ok).toBe(true);
    expect(text(result)).toContain("failing open");
    expect(text(result)).toContain("fetch failed");
  });

  it("exits 0 with a warning against a closed port", () => {
    const run = spawnSync(
      process.execPath,
      [
        scriptPath,
        "--diff-file",
        path.join(repoRoot, "scripts", "ci", "fixtures", "diff-bump.diff"),
        "--stats-url",
        "http://127.0.0.1:1/api/catalog/stats",
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    expect(run.status).toBe(0);
    expect(`${run.stdout}${run.stderr}`).toContain("failing open");
  }, 30_000);
});

describe("the approval label bypass", () => {
  it("passes a refused bump when matcher-restart-approved is on the PR", () => {
    const result = guard.evaluate({
      diffText: fixture("diff-bump.diff"),
      stats: JSON.parse(fixture("stats-running-38pct.json")),
      labels: "needs-review,matcher-restart-approved",
      prBody: "Approved in https://paperclip/REEA/issues/REEA-1769#comment-abc",
      now: NOW,
    });
    expect(result.ok).toBe(true);
    expect(text(result)).toContain("the restart is approved");
  });

  it("warns when the PR description does not link the approval on REEA-1769", () => {
    const result = guard.evaluate({
      diffText: fixture("diff-bump.diff"),
      stats: JSON.parse(fixture("stats-running-38pct.json")),
      labels: "matcher-restart-approved",
      prBody: "Please merge",
      now: NOW,
    });
    expect(result.ok).toBe(true);
    expect(text(result)).toContain("does not link the CEO's approval comment on REEA-1769");
  });
});

describe("the CLI the gate runs", () => {
  it("exits 1 on a refused bump and 0 when the pass is idle", () => {
    const refused = spawnSync(
      process.execPath,
      [
        scriptPath,
        "--diff-file",
        path.join(repoRoot, "scripts", "ci", "fixtures", "diff-bump.diff"),
        "--stats-file",
        path.join(repoRoot, "scripts", "ci", "fixtures", "stats-running-38pct.json"),
        "--now",
        "2026-12-12T20:00:00.000Z",
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    expect(refused.status).toBe(1);
    expect(`${refused.stdout}${refused.stderr}`).toContain("refused");

    const allowed = spawnSync(
      process.execPath,
      [
        scriptPath,
        "--diff-file",
        path.join(repoRoot, "scripts", "ci", "fixtures", "diff-bump.diff"),
        "--stats-file",
        path.join(repoRoot, "scripts", "ci", "fixtures", "stats-idle.json"),
      ],
      { encoding: "utf8", timeout: 30_000 },
    );
    expect(allowed.status).toBe(0);
  }, 30_000);
});

describe("wiring — the guard is part of the required gate", () => {
  const workflow = readFileSync(
    path.join(repoRoot, ".github", "workflows", "deploy-selfhosted.yml"),
    "utf8",
  );
  const pushMain = readFileSync(path.join(repoRoot, "scripts", "push-main.sh"), "utf8");
  const agents = readFileSync(path.join(repoRoot, "AGENTS.md"), "utf8");
  const statsRoute = readFileSync(
    path.join(repoRoot, "src", "app", "api", "catalog", "stats", "route.ts"),
    "utf8",
  );

  it("runs the guard inside the required `gate` job, before the green check", () => {
    const gateAt = workflow.indexOf("\n  gate:");
    expect(gateAt).toBeGreaterThan(-1);
    const gate = workflow.slice(gateAt);
    expect(gate).toContain("node scripts/ci/matcher-restart-guard.mjs");
    expect(gate).toContain("--stats-url");
    expect(gate).toContain("--labels");
    expect(gate.indexOf("matcher-restart-guard.mjs")).toBeLessThan(
      gate.indexOf("All checks green"),
    );
    // The guard is a pull-request check; a push to main has already restarted
    // the pass (or not), so there is nothing left to refuse.
    expect(gate).toContain("if: github.event_name == 'pull_request'");
  });

  it("re-runs the check when the approval label is added", () => {
    const pullRequest = workflow.slice(
      workflow.indexOf("  pull_request:"),
      workflow.indexOf("  workflow_dispatch:"),
    );
    expect(pullRequest).toContain("types:");
    expect(pullRequest).toContain("labeled");
  });

  it("publishes the enrichment progress the guard reads", () => {
    expect(statsRoute).toContain("enrichment:");
    expect(statsRoute).toContain("ENRICHMENT_VERSION");
    expect(statsRoute).toContain("pending");
  });

  it("documents the label in push-main.sh and AGENTS.md", () => {
    expect(pushMain).toContain("matcher-restart-approved");
    expect(pushMain).toContain("MATCHER_VERSION");
    expect(agents).toContain("matcher-restart-approved");
    expect(agents).toContain("MATCHER_VERSION");
  });
});
