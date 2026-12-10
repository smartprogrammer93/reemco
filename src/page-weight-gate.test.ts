import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// REEA-1303 — the served-document weight gate must stay in the deploy pipeline
// and keep the published number honest. A dropped step or an undocumented
// budget bump is invisible until a too-heavy document ships, which is exactly
// the class this ticket exists to stop.
describe("REEA-1303 page-weight budget gate", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const workflow = readFileSync(
    path.join(repoRoot, ".github", "workflows", "deploy-selfhosted.yml"),
    "utf8",
  );
  const readme = readFileSync(path.join(repoRoot, "README.md"), "utf8");
  const script = readFileSync(path.join(repoRoot, "scripts", "page-weight-gate.mjs"), "utf8");

  it("runs a blocking page-weight gate in the pre-deploy checks matrix", () => {
    // The gate is one leg of the checks matrix. The image build now runs beside
    // the matrix, so a red page-weight leg still never deploys: deploy needs the
    // matrix green (or a preflight-proven tree) plus a successful build.
    const checksAt = workflow.indexOf("  checks:");
    const deployAt = workflow.indexOf("  deploy:");
    const dockerBuild = workflow.indexOf("docker build -f infra/Dockerfile");
    expect(checksAt).toBeGreaterThan(-1);
    expect(deployAt).toBeGreaterThan(checksAt);
    expect(dockerBuild).toBeGreaterThan(-1);
    const gate = workflow.slice(checksAt, deployAt);
    expect(gate).toContain("- name: page-weight");
    expect(gate).toContain("npm run page-weight");
    expect(gate).toContain("cache: npm");
    expect(workflow).toContain("needs.checks.result == 'success'");
    expect(workflow).toContain("needs.build.result == 'success'");
    // Skipped only for an explicit rollback, which redeploys an already
    // verified artifact (same posture as the lint/test gates).
    expect(workflow).toContain("if: github.event_name == 'push' || inputs.rollback_sha == ''");
  });

  it("publishes the per-surface budgets and the check command in README", () => {
    expect(readme).toContain("npm run page-weight");
    // REEA-1802 — the new grid carries its own budgets, not the retired
    // 640,000 B ceiling of the 800 px shelf.
    expect(readme).toContain("244,000 bytes");
    expect(readme).toContain("106,000 bytes");
    expect(readme).toContain("116,000 bytes");
    expect(readme).toContain("176,000 bytes");
    expect(readme).toContain("115,000 bytes");
    expect(readme).toContain("deterministic and offline");
  });

  it("keeps the script defaults in sync with the published budgets", () => {
    expect(script).toMatch(/PAGE_WEIGHT_HOME_BYTES \?\? 244_000/);
    expect(script).toMatch(/PAGE_WEIGHT_DEPARTMENT_BYTES \?\? 106_000/);
    expect(script).toMatch(/PAGE_WEIGHT_CATEGORY_BYTES \?\? 116_000/);
    expect(script).toMatch(/PAGE_WEIGHT_RESULTS_BYTES \?\? 176_000/);
    expect(script).toMatch(/PAGE_WEIGHT_PRODUCT_BYTES \?\? 115_000/);
    expect(script).toMatch(/PAGE_WEIGHT_MAX_COPIES \?\? 3/);
    // The gate must be able to prove itself red (the negative control).
    expect(script).toContain("--simulate-dup");
    expect(script).toContain("PAGE_WEIGHT:");
    // The three new-UI surfaces are measured, not one legacy route.
    expect(script).toContain('name: "home", path: "/"');
    expect(script).toContain('name: "department"');
    expect(script).toContain('name: "category"');
    expect(script).toContain('name: "results"');
    expect(script).toContain('name: "product"');
  });

  // REEA-1395 — the sheet is a hashed external <link> now. The gate must accept
  // that shape (or it would report an unstyled serve on every document) and
  // still catch a duplicate reference or a re-inlined body.
  it("accepts external stylesheet delivery and still catches duplicates", () => {
    expect(script).toContain("stylesheetLinksOf");
    expect(script).toContain("delivery");
    expect(script).toContain("duplicateLink");
    expect(script).toContain("no stylesheet referenced in the document (unstyled serve)");
    expect(readme).toContain("immutable");
  });

  // REEA-1475 — a lane transport that bypasses `globalThis.fetch` (the Xcite
  // HTTP/2 hop) must not put live offers into the deterministic measurement:
  // the gate's server env has to disable it.
  it("disables the live Xcite HTTP/2 hop in the measured server", () => {
    expect(script).toMatch(/REEMCO_XCITE_H2:\s*"off"/);
  });

  it("ships the offline retailer fixture next to the gate", () => {
    const fixture = path.join(repoRoot, "scripts", "page-weight-fixture.cjs");
    expect(existsSync(fixture)).toBe(true);
    const body = readFileSync(fixture, "utf8");
    expect(body).toContain("globalThis.fetch");
    expect(body).toContain("127\\.0\\.0\\.1");
  });
});
