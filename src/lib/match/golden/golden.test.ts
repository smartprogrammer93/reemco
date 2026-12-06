/**
 * REEA-1785 — guardrails for the matcher golden set.
 *
 * These tests pin the answer key's integrity (500 real labelled pairs, the
 * known bad case present, Arabic coverage) and a floor on the precision the
 * current merge gate scores against it. They do NOT pin the exact score: a
 * matcher improvement must be allowed to raise it, a regression below the
 * floor must fail CI.
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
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

  it("holds exactly 500 pairs with unique ids", () => {
    expect(pairs).toHaveLength(500);
    expect(new Set(pairs.map((p) => p.id)).size).toBe(500);
  });

  it("has the committed label distribution", () => {
    const counts = { same: 0, variant: 0, different: 0 };
    for (const p of pairs) counts[p.label] += 1;
    expect(counts).toEqual({ same: 200, variant: 150, different: 150 });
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
    expect(score.total).toBe(500);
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
