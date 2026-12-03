/**
 * REEA-1307 — shopper-visible time-to-value, shopper-basis reconciliation and
 * the CTR denominator floor.
 *
 * The W48 read published a convergence p90 (7,950 ms) while the 2.0 s
 * first-card budget was being judged on a different clock, and the shopper
 * funnel was 8 page-view beacons against 47,784 server serves. This ticket
 * adds a NEW first-offer-flush clock (never a redefinition of
 * `latency_p90_ms`), one reconciliation line, and a denominator floor for the
 * shopper CTR.
 *
 * Pins:
 * - AC-1: `shopper_ttv` exposes p50/p75/p90/samples, derived from band counts.
 * - AC-3: `bot_serves + shopper_serves + unexplained = searches`, clamped.
 * - AC-4: `offer_link_ctr_shopper` is null below 100 shopper serves, never 0%.
 * - AC-5: methodology names every new field; no existing field is redefined.
 * - Data minimisation: only band integers, no raw per-serve value, no query.
 */
import { describe, expect, it } from "vitest";
import {
  applySearchOutcome,
  COLD_RECORDING_CAP_MS,
  emptyWeek,
  LATENCY_BAND_EDGES_MS,
  isoWeekKey,
  readWeeklyCounters,
  recordSearchOutcome,
  TTV_BAND_NAMES,
  ttvBandOf,
  ttvPercentiles,
  type SearchOutcome,
  type WeekCountersMap,
} from "@/lib/metrics";
import {
  SHOPPER_CTR_DENOMINATOR_FLOOR,
  trafficReconciliation,
  weeklyResponse,
} from "@/app/api/metrics/weekly/route";
import type { SharedKv } from "@/lib/collect/kv";

// 2026-W49 starts Monday 2026-11-30, after the page-view beacon ship day
// (2026-11-27), so its shopper basis is complete.
const WEEK_MS = Date.UTC(2026, 11, 2);
const WEEK = isoWeekKey(WEEK_MS);
const PRE_SHIP_WEEK = "2026-W48";

function outcome(over: Partial<SearchOutcome> = {}): SearchOutcome {
  return {
    zeroOffers: false,
    offersByRetailer: {},
    serveOutcome: "full",
    serveLatencyMs: 4_000,
    ...over,
  };
}

function fakeKv() {
  const entries = new Map<string, string>();
  const store = {
    entries,
    async get(key: string) {
      return entries.get(key) ?? null;
    },
    async getChecked(key: string) {
      return { reachable: true, value: entries.get(key) ?? null };
    },
    async set(key: string, value: string) {
      entries.set(key, value);
      return true;
    },
    async incr(key: string) {
      const next = (Number.parseInt(entries.get(key) ?? "", 10) || 0) + 1;
      entries.set(key, String(next));
      return next;
    },
    async incrBy(key: string, by: number) {
      const next = (Number.parseInt(entries.get(key) ?? "", 10) || 0) + Math.max(1, Math.floor(by));
      entries.set(key, String(next));
      return next;
    },
    async keys(pattern: string) {
      const prefix = pattern.replace(/\*$/, "");
      return [...entries.keys()].filter((k) => k.startsWith(prefix)).sort();
    },
    async mget(keys: string[]) {
      return keys.map((k) => entries.get(k) ?? null);
    },
  };
  return store satisfies SharedKv & typeof store;
}

describe("REEA-1307 — the first-offer-flush band edges", () => {
  it("maps a latency to exactly one band, including the 2.0 s budget boundary", () => {
    expect(ttvBandOf(0)).toBe("ttv_band_lt_500");
    expect(ttvBandOf(499)).toBe("ttv_band_lt_500");
    expect(ttvBandOf(500)).toBe("ttv_band_500_1000");
    expect(ttvBandOf(1_000)).toBe("ttv_band_1000_1250");
    expect(ttvBandOf(1_999)).toBe("ttv_band_1750_2000");
    expect(ttvBandOf(2_000)).toBe("ttv_band_2000_2250");
    expect(ttvBandOf(4_999)).toBe("ttv_band_4000_5000");
    expect(ttvBandOf(5_000)).toBe("ttv_band_gt_5000");
    // hostile inputs never fall outside the band set
    expect(ttvBandOf(Number.NaN)).toBe("ttv_band_lt_500");
    expect(ttvBandOf(-10)).toBe("ttv_band_lt_500");
  });
});

describe("REEA-1307 — derived TTV percentiles", () => {
  it("answers null, never 0 ms, for a week with no sample", () => {
    const ttv = ttvPercentiles(emptyWeek());
    expect(ttv).toEqual({ p50_ms: null, p75_ms: null, p90_ms: null, samples: 0 });
  });

  it("derives ordered p50/p75/p90 from the band counts", () => {
    const w = emptyWeek();
    w.ttv_band_1000_1250 = 10;
    w.ttv_band_1500_1750 = 10;
    w.ttv_band_2000_2250 = 10;
    const ttv = ttvPercentiles(w);
    expect(ttv.samples).toBe(30);
    expect(ttv.p50_ms).not.toBeNull();
    expect(ttv.p75_ms).not.toBeNull();
    expect(ttv.p90_ms).not.toBeNull();
    expect(ttv.p50_ms as number).toBeLessThanOrEqual(ttv.p75_ms as number);
    expect(ttv.p75_ms as number).toBeLessThanOrEqual(ttv.p90_ms as number);
    expect(ttv.p50_ms as number).toBeGreaterThanOrEqual(1_000);
    expect(ttv.p90_ms as number).toBeLessThanOrEqual(2_250);
  });
});

describe("REEA-1307 — the serve fold records the new clock only where it exists", () => {
  it("records one TTV band for a cold serve with a first-card flush", () => {
    const weeks: WeekCountersMap = {};
    applySearchOutcome(weeks, WEEK, outcome({ firstCardFlushMs: 1_600 }));
    expect(weeks[WEEK].ttv_band_1500_1750).toBe(1);
    expect(ttvPercentiles(weeks[WEEK]).samples).toBe(1);
  });

  it("does not record a TTV band for a warm memo hit (a cache read is not the collection path)", () => {
    const weeks: WeekCountersMap = {};
    applySearchOutcome(weeks, WEEK, outcome({ serveKind: "warm", serveLatencyMs: 300, firstCardFlushMs: 300 }));
    expect(TTV_BAND_NAMES.reduce((n, b) => n + weeks[WEEK][b], 0)).toBe(0);
    expect(weeks[WEEK].latency_warm_band_lt_1s).toBe(1);
  });

  it("does not fabricate a sample when the served document carried no card", () => {
    const weeks: WeekCountersMap = {};
    applySearchOutcome(weeks, WEEK, outcome({ firstCardFlushMs: undefined }));
    expect(TTV_BAND_NAMES.reduce((n, b) => n + weeks[WEEK][b], 0)).toBe(0);
    expect(weeks[WEEK].searches).toBe(1);
  });

  it("persists the band through the REEA-1035 atomic KV layout", async () => {
    const kv = fakeKv();
    await recordSearchOutcome(outcome({ firstCardFlushMs: 1_600 }), { kv, now: WEEK_MS });
    const read = await readWeeklyCounters({ kv });
    expect(read[WEEK].ttv_band_1500_1750).toBe(1);
    expect(ttvPercentiles(read[WEEK]).samples).toBe(1);
  });
});

describe("REEA-1307 — the shopper-basis reconciliation", () => {
  it("keeps bot_serves + shopper_serves + unexplained == searches", () => {
    const rec = trafficReconciliation(1_000, 300, 120);
    expect(rec.searches).toBe(1_000);
    expect(rec.bot_serves).toBe(300);
    expect(rec.shopper_serves).toBe(120);
    expect(rec.unexplained).toBe(580);
    expect(rec.bot_serves + rec.shopper_serves + rec.unexplained).toBe(rec.searches);
  });

  it("clamps a hostile blob so the equation can never invert", () => {
    const rec = trafficReconciliation(10, 20, 30);
    expect(rec.bot_serves).toBe(10);
    expect(rec.shopper_serves).toBe(0);
    expect(rec.unexplained).toBe(0);
    expect(rec.bot_serves + rec.shopper_serves + rec.unexplained).toBe(rec.searches);
  });

  it("never publishes a negative or NaN term", () => {
    const rec = trafficReconciliation(Number.NaN, -5, Number.NaN);
    expect(rec).toMatchObject({ searches: 0, bot_serves: 0, shopper_serves: 0, unexplained: 0 });
  });
});

describe("REEA-1307 — the weekly payload", () => {
  async function payload(weeks: WeekCountersMap, clicks: Record<string, number>, views: Record<string, number>) {
    const res = weeklyResponse({ weeks, source: "local", kvReadFailed: false }, clicks, 8, views);
    return (await res.json()) as {
      weeks: Record<string, Record<string, unknown>>;
      methodology: Record<string, string>;
    };
  }

  it("publishes shopper_ttv with p50/p75/p90/samples for a week with samples", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    weeks[WEEK].searches = 1_000;
    weeks[WEEK].bot_serves = 300;
    // The convergence clock keeps its own bands (the TTV bands are separate).
    weeks[WEEK].latency_band_3_10s = 1_000;
    weeks[WEEK].ttv_band_1500_1750 = 20;
    weeks[WEEK].ttv_band_1750_2000 = 10;
    const body = await payload(weeks, { [WEEK]: 6 }, { [WEEK]: 120 });
    const w = body.weeks[WEEK];
    const ttv = w.shopper_ttv as Record<string, number>;
    expect(ttv.samples).toBe(30);
    expect(typeof ttv.p50_ms).toBe("number");
    expect(typeof ttv.p75_ms).toBe("number");
    expect(typeof ttv.p90_ms).toBe("number");
    // AC-1 — the new field is NOT a redefinition of the convergence p90: the
    // convergence clock still interpolates its own 3–10 s band, while
    // shopper_ttv reports the first-offer clock. REEA-1516 — the band upper
    // edge is the derived recording cap, so compute it from the constant.
    const convergenceP90 = Math.round(
      LATENCY_BAND_EDGES_MS.mid +
        0.9 *
          (Math.min(LATENCY_BAND_EDGES_MS.top, COLD_RECORDING_CAP_MS) -
            LATENCY_BAND_EDGES_MS.mid),
    );
    expect(w.latency_p90_ms).toBe(convergenceP90);
    expect(w.latency_p90_ms).not.toBe(ttv.p90_ms);
    // AC-3 — the reconciliation line is reproducible from the payload.
    const rec = w.traffic_reconciliation as Record<string, number | string>;
    expect(rec.searches).toBe(1_000);
    expect(rec.bot_serves).toBe(300);
    expect(rec.shopper_serves).toBe(120);
    expect(rec.unexplained).toBe(580);
    expect((rec.bot_serves as number) + (rec.shopper_serves as number) + (rec.unexplained as number)).toBe(
      rec.searches,
    );
    // AC-4 — at/above the floor the ratio is published.
    expect(w.offer_link_ctr_shopper).toBe(6 / 120);
    // AC-5 — every new field is named in the methodology.
    expect(body.methodology.shopper_ttv).toContain("first-offer flush");
    expect(body.methodology.shopper_ttv).toContain("latency_p90_ms");
    expect(body.methodology.traffic_reconciliation).toContain("unexplained");
    expect(body.methodology.ctr_shopper).toContain(String(SHOPPER_CTR_DENOMINATOR_FLOOR));
  });

  it("publishes null TTV percentiles and a zero reconciliation for a week with no sample", async () => {
    const body = await payload({ [WEEK]: emptyWeek() }, {}, {});
    const w = body.weeks[WEEK];
    // REEA-1623 — the TTV block now also carries its additive coverage basis;
    // the four percentile/sample keys keep their exact values.
    expect(w.shopper_ttv).toMatchObject({
      p50_ms: null,
      p75_ms: null,
      p90_ms: null,
      samples: 0,
    });
    expect(
      (w.shopper_ttv as { basis: Record<string, unknown> }).basis,
    ).toMatchObject({ counter_shipped_at: "2026-11-28" });
    expect(w.traffic_reconciliation).toMatchObject({
      searches: 0,
      bot_serves: 0,
      shopper_serves: 0,
      unexplained: 0,
    });
  });

  it("keeps the CTR null below the 100-serve floor, never 0%", async () => {
    const body = await payload({ [WEEK]: emptyWeek() }, { [WEEK]: 5 }, { [WEEK]: 99 });
    expect(body.weeks[WEEK].offer_link_ctr_shopper).toBeNull();
  });

  it("publishes the CTR at exactly the floor", async () => {
    const body = await payload({ [WEEK]: emptyWeek() }, { [WEEK]: 5 }, { [WEEK]: 100 });
    expect(body.weeks[WEEK].offer_link_ctr_shopper).toBe(0.05);
  });

  it("keeps the straddling pre-ship week null even above the floor", async () => {
    const body = await payload({ [PRE_SHIP_WEEK]: emptyWeek() }, { [PRE_SHIP_WEEK]: 5 }, { [PRE_SHIP_WEEK]: 120 });
    expect(body.weeks[PRE_SHIP_WEEK].offer_link_ctr_shopper).toBeNull();
  });

  it("is aggregate-only: no query text, no id, no raw per-serve latency in the week", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    weeks[WEEK].ttv_band_1500_1750 = 1;
    const body = await payload(weeks, {}, {});
    const serialized = JSON.stringify(body.weeks[WEEK]);
    expect(serialized).not.toContain("sony");
    expect(serialized).not.toMatch(/"queryId"/);
    // The raw 1,600 ms value never appears — only the band it landed in.
    expect(serialized).not.toContain("1600");
    expect((body.weeks[WEEK].shopper_ttv as Record<string, number>).samples).toBe(1);
  });
});
