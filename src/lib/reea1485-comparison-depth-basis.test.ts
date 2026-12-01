/**
 * REEA-1485 — comparison_depth basis labelling (REEA-1482 `metric` v1.0 §8).
 *
 * Pins the binding acceptance criteria:
 * - AC-1: `comparison_depth.basis` carries week, numerator, denominator,
 *   exclusions, window, served_stamp, counter_shipped_at, partial_week and
 *   note; W49 is partial (the counters shipped 2026-11-30).
 * - AC-2: `comparison_depth.null_reason` is null when populated and a plain
 *   reason string when cards_total = 0; `ratio` keeps its historical
 *   0-when-empty value (not redefined to null).
 * - AC-3: `methodology.comparison_depth` carries the contract definition,
 *   basis and §5 "what this does not measure" line.
 * - AC-4: additive only — every pre-existing key keeps its value and meaning.
 * - AC-5: `basis.served_stamp` is the served build stamp and
 *   `ratio == cards_multi_retailer / cards_total` to 6 decimals.
 */
import { describe, expect, it } from "vitest";
import { emptyWeek, isoWeekKey, type WeekCountersMap } from "@/lib/metrics";
import { resolveBuildStamp } from "@/lib/build-stamp";
import { weeklyResponse } from "@/app/api/metrics/weekly/route";

const WEEK_MS = Date.UTC(2026, 11, 2); // 2026-W49 (Mon 2026-11-30) — ship week
const WEEK = isoWeekKey(WEEK_MS);
const COMPLETE_WEEK = "2026-W50"; // Mon 2026-12-07 — first complete week
const EMPTY_WEEK = "2026-W48";

interface Basis {
  week: string;
  numerator: string;
  denominator: string;
  exclusions: string;
  window: string;
  served_stamp: string;
  counter_shipped_at: string;
  partial_week: boolean;
  note: string | null;
}

interface DepthBlock {
  cards_total: number;
  cards_multi_retailer: number;
  cross_market_cards: number;
  ratio: number;
  pre_change_reference: { ratio: number; basis: string };
  duplicate_cards: number;
  dedupe_ratio: number;
  basis: Basis;
  null_reason: string | null;
}

interface Payload {
  weeks: Record<string, { comparison_depth: DepthBlock; [key: string]: unknown }>;
  methodology: Record<string, string>;
}

function payload(weeks: WeekCountersMap): Promise<Payload> {
  return weeklyResponse({ weeks, source: "local", kvReadFailed: false }, {}, 8).json() as Promise<Payload>;
}

describe("REEA-1485 — comparison_depth basis (AC-1/AC-5)", () => {
  it("AC-1: carries the nine basis fields and marks W49 partial", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    const w = weeks[WEEK];
    w.searches = 900;
    w.bot_serves = 300;
    w.comparison_cards_total = 10_411;
    w.comparison_cards_multi_retailer = 926;
    w.comparison_cards_cross_market = 5_500;
    w.duplicate_cards = 0;

    const body = await payload(weeks);
    const depth = body.weeks[WEEK].comparison_depth;

    expect(depth.basis).toBeTruthy();
    for (const key of [
      "week",
      "numerator",
      "denominator",
      "exclusions",
      "window",
      "served_stamp",
      "counter_shipped_at",
      "partial_week",
      "note",
    ]) {
      expect(depth.basis).toHaveProperty(key);
    }
    expect(depth.basis.week).toBe(WEEK);
    expect(depth.basis.window).toBe(WEEK);
    expect(depth.basis.counter_shipped_at).toBe("2026-11-30");
    expect(depth.basis.partial_week).toBe(true);
    expect(typeof depth.basis.note).toBe("string");
    expect(depth.basis.note).toContain("partial week");
    expect(depth.basis.exclusions).toContain("INCLUDED");
    expect(depth.basis.exclusions).toContain("EN and AR pooled");
    expect(depth.basis.denominator).toContain("cards_total");
    expect(depth.basis.numerator).toContain("cards_multi_retailer");
  });

  it("AC-5: served_stamp is the served build stamp, not a per-request time", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    weeks[WEEK].comparison_cards_total = 10;
    weeks[WEEK].comparison_cards_multi_retailer = 2;
    const body = await payload(weeks);
    expect(body.weeks[WEEK].comparison_depth.basis.served_stamp).toBe(resolveBuildStamp());
  });

  it("a complete week (W50) is not marked partial and carries no partial note", async () => {
    const weeks: WeekCountersMap = { [COMPLETE_WEEK]: emptyWeek() };
    weeks[COMPLETE_WEEK].comparison_cards_total = 10;
    weeks[COMPLETE_WEEK].comparison_cards_multi_retailer = 1;
    const body = await payload(weeks);
    const depth = body.weeks[COMPLETE_WEEK].comparison_depth;
    expect(depth.basis.partial_week).toBe(false);
    expect(depth.basis.note).toBeNull();
  });
});

describe("REEA-1485 — comparison_depth null path (AC-2)", () => {
  it("null_reason is null when the denominator is populated", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    weeks[WEEK].comparison_cards_total = 7;
    weeks[WEEK].comparison_cards_multi_retailer = 2;
    const body = await payload(weeks);
    expect(body.weeks[WEEK].comparison_depth.null_reason).toBeNull();
  });

  it("null_reason explains an empty week while ratio keeps its historical 0", async () => {
    const weeks: WeekCountersMap = { [EMPTY_WEEK]: emptyWeek() };
    const body = await payload(weeks);
    const depth = body.weeks[EMPTY_WEEK].comparison_depth;
    expect(depth.cards_total).toBe(0);
    expect(depth.ratio).toBe(0);
    expect(typeof depth.null_reason).toBe("string");
    expect(depth.null_reason).toContain("cards_total 0");
  });
});

describe("REEA-1485 — methodology contract text (AC-3)", () => {
  it("carries the definition, basis and the §5 'what this does not measure' line", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    weeks[WEEK].comparison_cards_total = 10;
    weeks[WEEK].comparison_cards_multi_retailer = 1;
    const body = await payload(weeks);
    const text = body.methodology.comparison_depth;
    expect(typeof text).toBe("string");
    expect(text).toContain("cards_multi_retailer ÷ cards_total");
    expect(text).toContain("≥2 distinct in-market Kuwait retailers");
    expect(text).toContain("deduped by productId");
    expect(text).toContain("WHAT THIS DOES NOT MEASURE");
    expect(text).toContain("same price");
    expect(text).toContain("out of stock");
    expect(text).toContain("foreign-only");
    expect(text).toContain("REEA-1482");
  });
});

describe("REEA-1485 — additive only (AC-4)", () => {
  it("keeps every pre-existing depth key at its current value and meaning", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    const w = weeks[WEEK];
    w.comparison_cards_total = 7;
    w.comparison_cards_multi_retailer = 2;
    w.comparison_cards_cross_market = 3;
    w.duplicate_cards = 1;

    const body = await payload(weeks);
    const depth = body.weeks[WEEK].comparison_depth;

    expect(depth.cards_total).toBe(7);
    expect(depth.cards_multi_retailer).toBe(2);
    expect(depth.cross_market_cards).toBe(3);
    expect(depth.duplicate_cards).toBe(1);
    expect(depth.pre_change_reference.ratio).toBe(0.1713);
    expect(depth.pre_change_reference.basis).toContain("REEA-1178");
    // The historical ratio and dedupe arithmetic are untouched.
    expect(Number(depth.ratio.toFixed(6))).toBe(Number((2 / 7).toFixed(6)));
    expect(Number(depth.dedupe_ratio.toFixed(6))).toBe(Number((6 / 7).toFixed(6)));
    // AC-5 arithmetic: reproducible from the payload alone to 6 decimals.
    expect(Number(depth.ratio.toFixed(6))).toBe(
      Number((depth.cards_multi_retailer / depth.cards_total).toFixed(6)),
    );
    // The additions are exactly the two new labelled fields.
    expect(Object.keys(depth)).toEqual(
      expect.arrayContaining(["basis", "null_reason"]),
    );
  });
});
