import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// REEA-1802 — the Phase-2 performance contract: the new grid gets its own
// document budget and a blocking mobile-LCP gate at 375 px, and the catalog
// surfaces keep the plan §5.1 cache policy. A dropped gate step, an
// undocumented budget bump or a cache header that quietly reverts is invisible
// until a shopper feels it, so pin the contract here.
describe("REEA-1802 mobile LCP and catalog cache gates", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const workflow = readFileSync(path.join(repoRoot, ".github", "workflows", "deploy-selfhosted.yml"), "utf8");
  const readme = readFileSync(path.join(repoRoot, "README.md"), "utf8");
  const lcp = readFileSync(path.join(repoRoot, "scripts", "lcp-gate.mjs"), "utf8");
  const smoke = readFileSync(path.join(repoRoot, "scripts", "smoke-check.mjs"), "utf8");
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));

  it("runs a blocking mobile-LCP gate in the pre-deploy checks matrix", () => {
    const checksAt = workflow.indexOf("  checks:");
    const deployAt = workflow.indexOf("  deploy:");
    expect(checksAt).toBeGreaterThan(-1);
    expect(deployAt).toBeGreaterThan(checksAt);
    const gate = workflow.slice(checksAt, deployAt);
    expect(gate).toContain("- name: lcp");
    expect(gate).toContain("run: npm run lcp");
    // The deploy job needs the whole matrix green, so a red LCP leg never
    // reaches the box.
    expect(workflow).toContain("needs.checks.result == 'success'");
  });

  it("keeps the LCP budget, method and surfaces in the script", () => {
    expect(lcp).toMatch(/LCP_BUDGET_MS \?\? 2500/);
    expect(lcp).toMatch(/LCP_RUNS \?\? 5/);
    expect(lcp).toContain('name: "home", path: "/"');
    expect(lcp).toContain('name: "results"');
    expect(lcp).toContain('name: "product"');
    // Fast 4G + 4x CPU, the scoreboard's method.
    expect(lcp).toContain("1.6 * 1024 * 1024");
    expect(lcp).toContain("750 * 1024");
    expect(lcp).toContain("latency: 150");
    expect(lcp).toMatch(/LCP_CPU_THROTTLE \?\? 4/);
    expect(lcp).toContain("width: 375");
    expect(lcp).toContain("height: 812");
    expect(lcp).toContain("largest-contentful-paint");
    // The gate must fail red, not green, when it cannot measure.
    expect(lcp).toContain("could not measure");
    expect(lcp).toContain("LCP:");
    // Deterministic offline build, like the page-weight gate.
    expect(lcp).toMatch(/REEMCO_XCITE_H2:\s*"off"/);
    expect(lcp).toContain("page-weight-fixture.cjs");
  });

  it("publishes the LCP budget, method and live measurement command in README", () => {
    expect(readme).toContain("npm run lcp");
    expect(readme).toContain("2,500 ms");
    expect(readme).toContain("375×812");
    expect(readme).toContain("Fast 4G");
    expect(readme).toContain("4× CPU");
    expect(readme).toContain("scripts/lcp-gate.mjs --base");
  });

  it("exposes both performance gates as npm scripts", () => {
    expect(pkg.scripts["page-weight"]).toContain("page-weight-gate.mjs");
    expect(pkg.scripts.lcp).toContain("lcp-gate.mjs");
  });

  it("gates the catalog cache policy on the served surface", () => {
    // Step 7 reuses the step 1/2/4 responses; no extra fan-out.
    expect(smoke).toContain('check(7, "catalog cache headers"');
    expect(smoke).toContain("s-maxage=60");
    expect(smoke).toContain("stale-while-revalidate=60");
    expect(smoke).toContain("Accept-Language");
    expect(smoke).toContain("homeHeaders");
    expect(smoke).toContain("resultsHeaders");
    expect(smoke).toContain("productHeaders");
  });

  it("ignores the generated LCP result file", () => {
    const ignore = readFileSync(path.join(repoRoot, ".gitignore"), "utf8");
    expect(ignore).toContain("/lcp-result.json");
  });

  it("ships the chromium binary dependency the gate launches", () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    expect(pkg.dependencies["@sparticuz/chromium"]).toBeTruthy();
    expect(pkg.dependencies["playwright-core"]).toBeTruthy();
    expect(existsSync(path.join(repoRoot, "scripts", "lcp-gate.mjs"))).toBe(true);
  });
});
