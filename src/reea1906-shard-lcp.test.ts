import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * REEA-1906 items 5-6: shard the suite across three matrix legs, and sample the
 * mobile LCP five times on every run. A three-run pull-request sample made p75
 * the maximum of three, so one noisy paint failed the gate. The required check
 * stays `gate`, so the merge bar is unchanged.
 */
const workflow = readFileSync(join(process.cwd(), ".github/workflows/deploy-selfhosted.yml"), "utf8");
const lcp = readFileSync(join(process.cwd(), "scripts/lcp-gate.mjs"), "utf8");

describe("test shards", () => {
  it("runs the suite as three shards instead of one leg", () => {
    for (const shard of [1, 2, 3]) {
      expect(workflow).toContain(`- name: test (shard ${shard}/3)`);
      expect(workflow).toContain(`npx vitest run --shard=${shard}/3`);
    }
    // The single-leg command is gone from the matrix.
    expect(workflow).not.toContain("NODE_ENV=test KV_REST_API_URL= KV_REST_API_TOKEN= npm run test");
  });

  it("keeps the required gate on every matrix leg", () => {
    expect(workflow).toContain("needs: [preflight, checks]");
    expect(workflow).toContain("needs.checks.result == 'success'");
  });
});

describe("LCP sampling on pull requests", () => {
  it("samples the paint budget five times on every run", () => {
    expect(workflow).toContain("LCP_RUNS: 5");
    // The three-run pull-request sample is gone: p75 of three is the maximum.
    expect(workflow).not.toContain("github.event_name == 'pull_request' && 3 || 5");
  });

  it("keeps the script's five-run default and budget", () => {
    expect(lcp).toMatch(/LCP_RUNS \?\? 5/);
    expect(lcp).toMatch(/LCP_BUDGET_MS \?\? 2000/);
  });
});

describe("Next build cache", () => {
  it("caches .next/cache for the lcp and page-weight builds", () => {
    expect(workflow).toContain("name: Cache Next build output");
    expect(workflow).toContain("if: matrix.name == 'lcp' || matrix.name == 'page-weight'");
    expect(workflow).toContain("path: .next/cache");
    expect(workflow).toContain("hashFiles('package-lock.json')");
    expect(workflow).toContain("hashFiles('src/**', 'public/**', 'next.config.ts', 'postcss.config.mjs')");
    // Pinned action, like every other action in the repo.
    expect(workflow).toMatch(/actions\/cache@[0-9a-f]{40}/);
  });
});
