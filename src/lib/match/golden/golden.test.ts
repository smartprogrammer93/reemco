/**
 * REEA-1785 — guardrails for the matcher golden set.
 *
 * These tests pin the answer key's integrity (504 labelled pairs, the known
 * bad case present, Arabic coverage, the board's 2026-12-06 live-data cases)
 * and a floor on the precision the current catalog gate scores against it.
 * They do NOT pin the exact score: a matcher improvement must be allowed to
 * raise it, a regression below the floor must fail CI.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { isVariantOf, matchAttributes } from "@/lib/match/attributes";
import { decideMerge, judgeCard, scoreGolden, scoreSample, type GoldenPair, type SampledCard } from "./score";

const GOLDEN = path.join(__dirname, "pairs.jsonl");

function readPairs(): GoldenPair[] {
  return fs
    .readFileSync(GOLDEN, "utf8")
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as GoldenPair);
}

describe("golden set integrity", () => {
  const pairs = readPairs();

  it("holds the committed pair count with unique ids", () => {
    expect(pairs).toHaveLength(504);
    expect(new Set(pairs.map((p) => p.id)).size).toBe(504);
  });

  it("has the committed label distribution", () => {
    const counts = { same: 0, variant: 0, different: 0 };
    for (const p of pairs) counts[p.label] += 1;
    expect(counts).toEqual({ same: 181, variant: 172, different: 151 });
  });

  it("every pair is two real titled listings with provenance", () => {
    for (const p of pairs) {
      expect(p.a.title.trim().length, p.id).toBeGreaterThan(2);
      expect(p.b.title.trim().length, p.id).toBeGreaterThan(2);
      expect(p.a.merchant.length, p.id).toBeGreaterThan(0);
      expect(p.b.merchant.length, p.id).toBeGreaterThan(0);
      expect(p.note.length, p.id).toBeGreaterThan(10);
      expect(p.captured_at).toBe("2026-12-06");
      expect(p.a.title).not.toBe(p.b.title);
    }
  });

  it("keeps the known bad case: Maggi seasoning vs Black+Decker AF3500", () => {
    const bad = pairs.find(
      (p) => /maggi/i.test(p.a.title + p.b.title) && /af3500|black decker/i.test(p.a.title + p.b.title),
    );
    expect(bad, "Maggi vs Black+Decker AF3500 pair must stay in the set").toBeTruthy();
    expect(bad!.label).toBe("different");
  });

  it("covers Arabic titles as well as English", () => {
    const arabic = pairs.filter((p) => /[\u0600-\u06FF]/.test(p.a.title + p.b.title));
    expect(arabic.length).toBeGreaterThan(0);
  });

  it("covers more than one category", () => {
    const cats = new Set(pairs.map((p) => p.category));
    expect(cats.size).toBeGreaterThan(8);
  });
});

describe("current merge gate against the answer key", () => {
  const score = scoreGolden(readPairs());

  it("publishes a basis with every rate", () => {
    expect(score.total).toBe(504);
    expect(score.merges).toBeGreaterThan(0);
    expect(score.strict_precision).not.toBeNull();
    expect(score.family_precision).not.toBeNull();
    expect(score.same_recall).not.toBeNull();
  });

  it("stays at or above the committed precision floor", () => {
    // The floor is the guardrail, not the target: raising it is a matcher
    // improvement, dropping below it is a regression the ticket exists to catch.
    // Matcher v2's acceptance is family precision >= 95%; the golden set now
    // scores 100% family precision and 0 false merges, so 95% is the floor
    // that keeps the Maggi/air-fryer class out.
    expect(score.family_precision!).toBeGreaterThanOrEqual(0.95);
    expect(score.strict_precision!).toBeGreaterThanOrEqual(0.55);
    expect(score.same_recall!).toBeGreaterThanOrEqual(0.5);
  });
});

describe("weekly sample judgement", () => {
  it("calls a card wrong when an offer states a different model code", () => {
    const card: SampledCard = {
      product_id: "x",
      title: "Samsung Galaxy S26 Ultra 512GB",
      query: "galaxy s26 ultra",
      offers: [{ merchant: "Xcite", label: "Samsung Galaxy S26 Ultra 256GB" }],
    };
    // No model number in either title: the class agrees, so no evidence of a
    // wrong merge -> correct.
    expect(judgeCard(card).judgement).toBe("correct");
    const coded: SampledCard = {
      product_id: "y",
      title: "Samsung 65 Inch Neo QLED QA65QN70HAU",
      query: "tv",
      offers: [{ merchant: "Zayoom", label: "Samsung 75 Inch Neo QLED QA75QN70HAU" }],
    };
    expect(judgeCard(coded).judgement).toBe("wrong");
    expect(judgeCard(coded).reason.toLowerCase()).toContain("qa75qn70hau");
  });

  it("never counts an unjudgeable card as correct", () => {
    const sample = scoreSample([
      { product_id: "a", title: "A", query: "q", offers: [], judgement: "correct" },
      { product_id: "b", title: "B", query: "q", offers: [], judgement: null },
    ]);
    expect(sample.sampled).toBe(2);
    expect(sample.judged).toBe(1);
    expect(sample.precision).toBe(1);
    expect(sample.unknown).toBe(1);
    expect(sample.basis).toContain("never counted as correct");
  });
});

describe("decideMerge", () => {
  it("separates an accessory from the device it fits", () => {
    expect(decideMerge("Apple iPhone 18 Pro 256GB", "iPhone 18 Pro Silicone Case")).toBe("separate");
  });
});

describe("REEA-1771 — the Maggi/air-fryer class stays on separate cards", () => {
  it("separates the Black+Decker AF3500 air fryer from the Maggi seasoning sachet", () => {
    expect(
      decideMerge("Black+Decker AF3500 Air Fryer", "Maggi Air Fryer Hot Buffalo Mix 65 g"),
    ).toBe("separate");
  });

  it("keeps two Black+Decker models apart instead of folding them onto one 'black' key", () => {
    expect(
      decideMerge("Black+Decker AF3500 Air Fryer", "Black+Decker AF7010 Air Fryer"),
    ).toBe("separate");
  });

  it("scores the answer key's known-bad pair g0001 as separate", () => {
    const score = scoreGolden(readPairs());
    expect(score.outcomes.find((o) => o.id === "g0001")?.decision).toBe("separate");
    // Matcher v2's guards took family precision to 100% and false merges to 0
    // (from 92.1% / 16 at the baseline); this floor catches a regression, not
    // the exact number.
    expect(score.false_merges).toBeLessThanOrEqual(1);
  });
});

describe("board live-data cases (2026-12-06)", () => {
  it("treats a Silver and a Cosmic Orange iPhone 17 Pro as two variants, not one SKU", () => {
    const a = "apple iphone 17 pro 256gb silver";
    const b = "apple iphone 17 pro 256gb cosmic orange";
    expect(decideMerge(a, b)).toBe("separate");
    expect(isVariantOf(matchAttributes(a), matchAttributes(b))).toBe(true);
  });

  it("treats the DualSense colourways as variants of one family", () => {
    const a = "sony ps5 dualsense wireless controller galactic purple";
    const b = "sony ps5 dualsense wireless controller volcanic red";
    expect(decideMerge(a, b)).toBe("separate");
    expect(isVariantOf(matchAttributes(a), matchAttributes(b))).toBe(true);
  });

  it("keeps two model codes apart even when one title omits its code", () => {
    expect(
      decideMerge(
        "Samsung 55 Inch Mini LED 4K Vision AI TV 2026 UA55M70HAUXZN",
        "Samsung 55 Inch Mini LED 4K Vision AI TV 2026 UA55M80HAUXZN",
      ),
    ).toBe("separate");
    // A bare model code vs the other model: two models, no family fold.
    expect(decideMerge("UA55M70HAUXZN", "Samsung Mini Led M80H 4K")).toBe("separate");
  });

  it("never merges a single jar across a pack multiplier", () => {
    expect(decideMerge("nivea soft moisturising cream jar 200 ml", "nivea soft cream 2 x 200 ml")).toBe("separate");
    expect(decideMerge("nivea soft cream 2 x 200 ml", "nivea soft cream 3 x 200 ml")).toBe("separate");
  });

  it("resolves the old slug phrase to the retailer's real title as one product", () => {
    expect(decideMerge("Samsung Crystal Uhdu8000f 4k", "samsung crystal uhd u8000f 4k 55 inch")).toBe("merge");
  });

  it("keeps the board cases in the answer key with the right labels", () => {
    const byId = new Map(readPairs().map((p) => [p.id, p]));
    expect(byId.get("g0501")?.label).toBe("variant");
    expect(byId.get("g0502")?.label).toBe("variant");
    expect(byId.get("g0503")?.label).toBe("different");
    expect(byId.get("g0504")?.label).toBe("same");
    for (const id of ["g0166", "g0182", "g0310", "g0340", "g0348", "g0189", "g0226"]) {
      expect(byId.get(id)?.label, id).toBe("variant");
    }
  });
});
