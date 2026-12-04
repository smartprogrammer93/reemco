/**
 * REEA-1700 — the smoke cooldown rerun must publish its own result.
 *
 * Deploy run 47335524170 (head b2fb956) throttled out of step 4 with exit 2,
 * cooled down 75 s, and the rerun PASSED all 10 steps — yet the step exited 2
 * and the workflow rolled a healthy build back, costing a serve event (the
 * churn REEA-1690 exists to stop). The branch was alive (REEA-1224), but its
 * verdict was discarded: `npm run smoke || code=$?` never resets `code` when
 * the rerun SUCCEEDS, so the first run's exit 2 survived.
 *
 * This pins the real workflow shell, not a paraphrase: the step body is
 * extracted from `.github/workflows/deploy-selfhosted.yml` and executed with a
 * stubbed `npm`/`sleep`, so a future edit that reintroduces the stale verdict
 * fails here instead of in production.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const workflow = readFileSync(
  path.join(repoRoot, ".github", "workflows", "deploy-selfhosted.yml"),
  "utf8",
);

/**
 * The cooldown/rerun block, verbatim, dedented. It starts at the `code=0`
 * verdict reset and ends at the `fi` that closes the non-zero check.
 */
function smokeBranch(): string {
  // Anchor on the cooldown condition (stable across the fix) and expand to the
  // enclosing verdict block: the other `code=0` occurrences are different steps.
  // Extracting the block regardless of the rerun line lets a regression fail on
  // the behaviour below instead of on a missing anchor.
  const anchor = workflow.indexOf('if [ "$code" -eq 2 ]; then');
  expect(anchor).toBeGreaterThan(-1);
  const start = workflow.lastIndexOf("\n          code=0\n", anchor);
  expect(start).toBeGreaterThan(-1);
  const endMarker = '\n            exit "$code"\n          fi\n';
  const end = workflow.indexOf(endMarker, anchor);
  expect(end).toBeGreaterThan(-1);
  return workflow
    .slice(start + 1, end + endMarker.length)
    .split("\n")
    .map((line) => (line.startsWith("          ") ? line.slice(10) : line))
    .join("\n");
}

/** Run the extracted branch with a stubbed npm that answers `codes` in order. */
function runBranch(codes: number[]): number {
  const dir = mkdtempSync(path.join(os.tmpdir(), "reea1700-"));
  try {
    const seq = path.join(dir, "seq");
    const codeFile = path.join(dir, "codes");
    writeFileSync(seq, "0");
    writeFileSync(codeFile, codes.join("\n") + "\n");
    const script = [
      // GitHub runs `run:` blocks as `bash -e`; mirror that.
      "set -euo pipefail",
      `seq=${JSON.stringify(seq)}`,
      `codes=${JSON.stringify(codeFile)}`,
      'npm() {',
      '  if [ "$1" = "run" ] && [ "$2" = "smoke" ]; then',
      '    n=$(( $(cat "$seq") + 1 )); echo "$n" > "$seq"',
      // `return`, not `exit`: `exit` inside a function would kill the whole
      // step script instead of answering the caller's exit status.
      '    return "$(sed -n "${n}p" "$codes")"',
      "  fi",
      "}",
      "sleep() { :; }",
      smokeBranch(),
    ].join("\n");
    const scriptPath = path.join(dir, "step.sh");
    writeFileSync(scriptPath, script + "\n");
    const res = spawnSync("bash", [scriptPath], { encoding: "utf8" });
    return res.status ?? -1;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("REEA-1700 smoke cooldown rerun verdict", () => {
  it("passes when the cooldown rerun succeeds after a throttle", () => {
    // The run 47335524170 case: first attempt throttled (2), rerun passed (0).
    expect(runBranch([2, 0])).toBe(0);
  });

  it("still fails with the rerun's own exit code when it throttles again", () => {
    expect(runBranch([2, 2])).toBe(2);
  });

  it("rolls back immediately on a real smoke failure (exit 1), no cooldown", () => {
    expect(runBranch([1])).toBe(1);
  });

  it("passes a clean first run", () => {
    expect(runBranch([0])).toBe(0);
  });
});
