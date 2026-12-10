import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * REEA-1896 — the page-weight and LCP gates must measure the pages as served,
 * against a seeded catalog, and the published budgets must match what they
 * measure. The old gates ran with no database and measured the empty catalog's
 * states, so the real home was 222 KB against a 120 KB budget with nothing red.
 */
const workflow = readFileSync(join(process.cwd(), ".github/workflows/deploy-selfhosted.yml"), "utf8");
const pageWeight = readFileSync(join(process.cwd(), "scripts/page-weight-gate.mjs"), "utf8");
const lcp = readFileSync(join(process.cwd(), "scripts/lcp-gate.mjs"), "utf8");
const seed = readFileSync(join(process.cwd(), "scripts/gate-catalog.mjs"), "utf8");
const readme = readFileSync(join(process.cwd(), "README.md"), "utf8");
const fixture = readFileSync(join(process.cwd(), "scripts/fixtures/gate-catalog.sql.gz"));

describe("seeded page budgets", () => {
  it("ships a gzipped catalog fixture", () => {
    // gzip magic bytes.
    expect(fixture[0]).toBe(0x1f);
    expect(fixture[1]).toBe(0x8b);
    expect(fixture.length).toBeGreaterThan(100_000);
  });

  it("restores the fixture into a disposable Postgres before the gates", () => {
    expect(workflow).toContain("services:");
    expect(workflow).toContain("image: postgres:17");
    expect(workflow).toContain('GATE_DATABASE_URL: postgres://postgres:postgres@127.0.0.1:5432/reemco_gate');
    expect(workflow).toContain('DATABASE_URL="$GATE_DATABASE_URL" node scripts/gate-catalog.mjs');
    expect(workflow).toContain('DATABASE_URL="$GATE_DATABASE_URL" npm run page-weight');
    expect(workflow).toContain('DATABASE_URL="$GATE_DATABASE_URL" npm run lcp');
    expect(seed).toContain("drop schema if exists public cascade");
    expect(seed).toContain("gunzipSync");
  });

  it("measures five real surfaces, resolving the product from the catalog", () => {
    for (const script of [pageWeight, lcp]) {
      expect(script).toContain('name: "home"');
      expect(script).toContain('name: "department"');
      expect(script).toContain('name: "category"');
      expect(script).toContain('name: "results"');
      expect(script).toContain('name: "product"');
      expect(script).toContain("from public.products");
    }
    // The product route is resolved from the seeded catalog, not a fixture slug.
    expect(pageWeight).toContain("surfacesForRun");
    expect(lcp).toContain("productPathFromCatalog");
  });

  it("publishes the measured sizes and the honest budgets", () => {
    // Re-based 2026-12-10 when the department page started painting product
    // cards and the product page gained the photo-first gallery (plan D3.3).
    expect(readme).toContain("233,022");
    expect(readme).toContain("244,000 bytes");
    expect(readme).toContain("106,000 bytes");
    expect(readme).toContain("176,000 bytes");
    expect(readme).toContain("115,000 bytes");
    expect(readme).toContain("1,684 / 1,004 ms");
    expect(pageWeight).toContain("244_000");
    expect(pageWeight).toContain("106_000");
    expect(pageWeight).toContain("176_000");
    expect(pageWeight).toContain("115_000");
    expect(lcp).toContain("LCP_PRODUCT_MS ?? BUDGET_MS");
  });
});
