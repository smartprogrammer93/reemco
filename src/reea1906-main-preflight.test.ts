import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A push to main re-ran the whole check matrix even when the merged tree had
 * already passed it on its pull request. These pins keep the skip path narrow:
 * same tree, same gated commit, and a failed lookup always runs the checks.
 */
const workflow = readFileSync(join(process.cwd(), ".github/workflows/deploy-selfhosted.yml"), "utf8");

function job(name: string): string {
  const start = workflow.indexOf(`\n  ${name}:\n`);
  expect(start).toBeGreaterThan(-1);
  const rest = workflow.slice(start + 1);
  const next = rest.slice(1).search(/\n  [a-z][a-z-]*:\n/);
  return next === -1 ? rest : rest.slice(0, next + 1);
}

describe("main push preflight", () => {
  it("finds the PR for the pushed commit and reads the gate check on its head", () => {
    const preflight = job("preflight");
    expect(preflight).toContain("if: github.event_name == 'push'");
    expect(preflight).toContain("skip_checks: ${{ steps.decide.outputs.skip }}");
    expect(preflight).toContain("commits/$SHA/pulls");
    expect(preflight).toContain("commits/$pr_head/check-runs?filter=latest");
    expect(preflight).toContain('.name == "gate" and .conclusion == "success"');
  });

  it("compares the PR head tree with the pushed tree before skipping", () => {
    const preflight = job("preflight");
    expect(preflight).toContain('git fetch --no-tags --depth=1 origin "pull/$pr/head"');
    expect(preflight).toContain("git rev-parse FETCH_HEAD^{tree}");
    expect(preflight).toContain("git rev-parse HEAD^{tree}");
    expect(preflight).toContain("tree differs from PR #$pr head (another merge landed)");
    expect(preflight).toContain("skip=true");
  });

  it("runs the checks on any API error or missing evidence", () => {
    const preflight = job("preflight");
    expect(preflight).toContain('reason="pulls API failed"');
    expect(preflight).toContain('reason="check-runs API failed for PR #$pr"');
    expect(preflight).toContain('reason="no pull request for $SHA"');
    expect(preflight).toContain('skip=false');
    expect(preflight).toContain('echo "preflight path: skip_checks=$skip ($reason)"');
  });

  it("skips the matrix only on the preflight's positive decision", () => {
    const checks = job("checks");
    expect(checks).toContain("needs: preflight");
    expect(checks).toContain("needs.preflight.outputs.skip_checks != 'true'");
  });

  it("lets deploy and the required gate proceed on a skipped matrix", () => {
    expect(job("deploy")).toContain("needs.preflight.outputs.skip_checks == 'true'");
    const gate = job("gate");
    expect(gate).toContain("needs: [preflight, checks]");
    expect(gate).toContain('if [ "${{ needs.preflight.outputs.skip_checks }}" = "true" ]');
  });

  it("grants the read scopes the preflight calls need", () => {
    expect(workflow).toContain("checks: read");
    expect(workflow).toContain("pull-requests: read");
  });
});
