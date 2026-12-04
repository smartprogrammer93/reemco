/**
 * REEA-1674 — the fixed 20-term grocery/pharmacy panel, measured on the LOCAL
 * live pipeline (one real fan-out per term). This is the pre-push estimate of
 * the AC-3 share; the authoritative read is the served page measured by
 * `scripts/reea1674-panel.mjs` on the deployed stamp.
 *
 * Skipped by default (network + ~1 minute); run with:
 *   LIVE_PANEL=1 npx vitest run src/lib/reea1674-live-panel.test.ts
 */
import { describe, expect, it } from "vitest";
import { collectLiveResults } from "@/lib/collect/live-search";

const PANEL = [
  "panadol",
  "nurofen",
  "vitamin c",
  "sunscreen",
  "shampoo",
  "toothpaste",
  "soap",
  "hand sanitizer",
  "rice",
  "diapers",
  "coffee",
  "tea",
  "milk",
  "olive oil",
  "detergent",
  "sugar",
  "flour",
  "dates",
  "eggs",
  "baby formula",
];

const run = process.env.LIVE_PANEL === "1" ? describe : describe.skip;

run("REEA-1674 — live 20-term panel (pipeline estimate)", () => {
  it(
    "measures the ≥2-Kuwait-serving-lane primary card share",
    async () => {
      let cards = 0;
      let comparisons = 0;
      const perTerm: string[] = [];
      for (const term of PANEL) {
        const snap = await collectLiveResults(term);
        const primary = snap.products.filter(
          (p) => p.productScope === "primary" || p.productScope === "variant",
        );
        const depth = primary.filter((p) => (p.kwServingRetailers ?? 0) >= 2).length;
        cards += primary.length;
        comparisons += depth;
        perTerm.push(`${term}:${depth}/${primary.length}`);
        // Politeness: a breath between fan-outs.
        await new Promise((r) => setTimeout(r, 1500));
      }
      console.log(
        `[REEA-1674] primary=${cards} kw2=${comparisons} share=${(comparisons / cards).toFixed(4)}`,
      );
      console.log(`[REEA-1674] ${perTerm.join("  ")}`);
      expect(cards).toBeGreaterThan(0);
    },
    600_000,
  );
});
