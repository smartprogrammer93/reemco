/**
 * REEA-1713 — the human-probe population (`probe=human`).
 *
 * The smallest proving checks for the REEA-1708 day-14 gate instrumentation:
 *  - the explicit label is a taxonomy: `human` is disjoint from the synthetic
 *    `1`, and the human label beats the bot-UA predicate while the synthetic
 *    label keeps bot precedence;
 *  - the REEA-1713 amendment: `human_probe.n`/`sessions_by_day` are
 *    browser-executed `page_view` beacons carrying the label (the same basis
 *    as `shopper_serves`), so a tagged serve that never rendered counts no
 *    session, and the serve-level tables name their own population;
 *  - a labelled serve increments the serve-level counters, and a tagged serve
 *    on a bot-ish UA is never counted as `bot_serves`;
 *  - the stored state is aggregate integers only — one day/metric map, no
 *    session id, no cookie, no per-serve row;
 *  - `/api/metrics/weekly` publishes the exact AC2 `human_probe` block, with
 *    nulls (never 0) for pre-ship/absent-basis days and rates, plus the
 *    explicit `probe_label: "synthetic"` on the QA probe population;
 *  - `human_probe.n ≤ shopper_serves` holds in the payload.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  HUMAN_PROBE_LABEL,
  PROBE_HEADER,
  PROBE_QUERY_PARAM,
  isHumanProbeLabel,
  isHumanProbeRequest,
  isProbeLabel,
  probeLabelOf,
} from "@/lib/probe";
import {
  applyHumanProbePdpSample,
  applySearchOutcome,
  emptyWeek,
  humanProbeServesOfWeek,
  isoWeekKey,
  readWeeklyCountersDetailed,
  recordHumanProbe5xx,
  recordHumanProbePdpSample,
  recordSearchOutcome,
  type WeekCountersMap,
} from "@/lib/metrics";
import type { SharedKv } from "@/lib/collect/kv";
import {
  HUMAN_PROBE_COUNTER_SHIPPED_AT,
  HUMAN_PROBE_WINDOW_END,
  HUMAN_PROBE_WINDOW_START,
  buildHumanProbeWindow,
  humanProbePageViewsByDay,
} from "@/lib/human-probe";
import { validateEvent } from "@/lib/events";
import { weeklyResponse } from "@/app/api/metrics/weekly/route";

const WEEK_MS = Date.UTC(2026, 11, 4, 12); // Friday 2026-12-04, ISO 2026-W49
const WEEK = isoWeekKey(WEEK_MS);
const DAY = "2026-12-04";

function headers(map: Record<string, string>): Pick<Headers, "get"> {
  return {
    get(name: string) {
      return map[name.toLowerCase()] ?? null;
    },
  };
}

function cleanDir(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch {
    // best-effort
  }
}

/** An atomic-counter fake: incrBy creates/updates keys, keys/mget read them. */
function incrKv(): SharedKv & { store: Map<string, number> } {
  const store = new Map<string, number>();
  return {
    store,
    async get(key) {
      const v = store.get(key);
      return v === undefined ? null : String(v);
    },
    async set(key, value) {
      store.set(key, Number.parseInt(value, 10));
      return true;
    },
    async incr(key) {
      const next = (store.get(key) ?? 0) + 1;
      store.set(key, next);
      return next;
    },
    async incrBy(key, by) {
      const next = (store.get(key) ?? 0) + by;
      store.set(key, next);
      return next;
    },
    async keys(pattern) {
      const prefix = pattern.endsWith("*") ? pattern.slice(0, -1) : pattern;
      return [...store.keys()].filter((k) => k.startsWith(prefix));
    },
    async mget(keys) {
      return keys.map((k) => {
        const v = store.get(k);
        return v === undefined ? null : String(v);
      });
    },
  };
}

describe("REEA-1713 — the explicit label taxonomy is disjoint", () => {
  it("classifies human separately from the synthetic probe values", () => {
    expect(isProbeLabel("human")).toBe(false);
    expect(isHumanProbeLabel("human")).toBe(true);
    expect(isHumanProbeLabel(" HUMAN ")).toBe(true);
    expect(isHumanProbeLabel("1")).toBe(false);
    expect(HUMAN_PROBE_LABEL).toBe("human");
    expect(PROBE_QUERY_PARAM).toBe("probe");
    expect(probeLabelOf("human", null)).toBe("human");
    expect(probeLabelOf(null, "human")).toBe("human");
    expect(probeLabelOf(null, ["human"])).toBe("human");
    expect(probeLabelOf("1", null)).toBe("synthetic");
    expect(probeLabelOf(null, "1")).toBe("synthetic");
    expect(probeLabelOf(null, null)).toBe(null);
    // Human wins when both places carry a label: the explicit human fact is
    // the stronger one and must not be lost to a second, weaker label.
    expect(probeLabelOf("1", "human")).toBe("human");
    expect(probeLabelOf("human", "1")).toBe("human");
    expect(isHumanProbeRequest(headers({ [PROBE_HEADER]: "human" }))).toBe(true);
    expect(isHumanProbeRequest(headers({}), "human")).toBe(true);
    expect(isHumanProbeRequest(headers({ "user-agent": "Mozilla/5.0" }))).toBe(false);
  });
});

describe("REEA-1713 — a human probe is a shopper serve, never a bot or synthetic probe", () => {
  it("folds the human serve into the shopper sub-population and beats the bot-UA predicate", () => {
    const weeks: WeekCountersMap = {};
    applySearchOutcome(
      weeks,
      WEEK,
      {
        zeroOffers: true,
        offersByRetailer: { Xcite: 1 },
        serveOutcome: "full",
        serveLatencyMs: 1_200,
        firstCardFlushMs: 900,
        // The explicit human label beats the UA guess: the page passes
        // humanProbe and a botServe would have been cleared; belt-and-braces
        // here proves the fold cannot regress into bot_serves.
        botServe: true,
        // The page clears probeServe when the label is human (the taxonomy is
        // disjoint); botServe is left set to prove the human label wins.
        probeServe: false,
        humanProbe: true,
        locale: "ar",
      },
      WEEK_MS,
    );
    const w = weeks[WEEK];
    expect(w.searches).toBe(1);
    expect(w.bot_serves).toBe(0);
    expect(w.probe_serves).toBe(0);
    // A real shopper's zero-offer serve is a real dead end.
    expect(w.zero_offer_searches).toBe(1);
    // `:serve` is the serve-level labelled population; `n` is the page-view
    // session count read from the beacon store (not folded here).
    expect(w.human_probe_days[`${DAY}:serve`]).toBe(1);
    expect(w.human_probe_days[`${DAY}:serves`]).toBeUndefined();
    expect(w.human_probe_days[`${DAY}:zero`]).toBe(1);
    expect(w.human_probe_days[`${DAY}:loc_ar`]).toBe(1);
    expect(w.human_probe_days[`${DAY}:loc_en`]).toBeUndefined();
    expect(w.human_probe_days[`${DAY}:ttv:results:ttv_band_500_1000`]).toBe(1);
    expect(humanProbeServesOfWeek(w)).toBe(1);
  });

  it("keeps the synthetic probe's bot precedence unchanged", () => {
    const weeks: WeekCountersMap = {};
    applySearchOutcome(
      weeks,
      WEEK,
      {
        zeroOffers: true,
        offersByRetailer: {},
        serveOutcome: "full",
        serveLatencyMs: 900,
        botServe: true,
        probeServe: true,
      },
      WEEK_MS,
    );
    const w = weeks[WEEK];
    expect(w.bot_serves).toBe(1);
    expect(w.probe_serves).toBe(0);
    expect(humanProbeServesOfWeek(w)).toBe(0);
  });

  it("folds a product-surface human-probe sample into the same day map", () => {
    const weeks: WeekCountersMap = {};
    applyHumanProbePdpSample(weeks, WEEK, 700, WEEK_MS);
    expect(weeks[WEEK].human_probe_days[`${DAY}:ttv:product:ttv_band_500_1000`]).toBe(1);
  });

  it("stores only aggregate integers: the day map is the only new state", () => {
    const w = emptyWeek();
    expect(w.human_probe_days).toEqual({});
    expect(Object.keys(w).sort()).toContain("human_probe_days");
    // No session/user/query identifier anywhere in the new state.
    const weeks: WeekCountersMap = {};
    applySearchOutcome(
      weeks,
      WEEK,
      { zeroOffers: false, offersByRetailer: {}, serveOutcome: "full", serveLatencyMs: 800, humanProbe: true, locale: "en" },
      WEEK_MS,
    );
    for (const [key, value] of Object.entries(weeks[WEEK].human_probe_days)) {
      expect(key).toMatch(/^\d{4}-\d{2}-\d{2}:[\w:]+$/);
      expect(Number.isInteger(value)).toBe(true);
    }
  });
});

describe("REEA-1713 — the atomic store persists the human-probe day map", () => {
  it("writes one v2 counter per day/metric and reads the same aggregate back", async () => {
    const kv = incrKv();
    await recordSearchOutcome(
      { zeroOffers: false, offersByRetailer: {}, serveOutcome: "full", serveLatencyMs: 900, humanProbe: true, locale: "en" },
      { kv, now: WEEK_MS },
    );
    const dayKey = `metrics:weekly:v2:${WEEK}:hpd:${DAY}:serve`;
    expect(kv.store.get(dayKey)).toBe(1);
    const read = await readWeeklyCountersDetailed({ kv });
    expect(read.weeks[WEEK]?.human_probe_days[`${DAY}:serve`]).toBe(1);
    expect(read.weeks[WEEK]?.human_probe_days[`${DAY}:loc_en`]).toBe(1);
    expect(humanProbeServesOfWeek(read.weeks[WEEK])).toBe(1);
  });

  it("persists the 5xx and product-sample counters the same way", async () => {
    const kv = incrKv();
    await recordHumanProbe5xx({ kv, now: WEEK_MS });
    await recordHumanProbePdpSample(1_500, { kv, now: WEEK_MS });
    const read = await readWeeklyCountersDetailed({ kv });
    expect(read.weeks[WEEK]?.human_probe_days[`${DAY}:5xx`]).toBe(1);
    expect(
      read.weeks[WEEK]?.human_probe_days[`${DAY}:ttv:product:ttv_band_1500_1750`],
    ).toBe(1);
  });
});

describe("REEA-1713 — the human_probe window block publishes the AC2 shape", () => {
  it("publishes exactly the AC2 fields with the fixed 14-day window and honest nulls", () => {
    const block = buildHumanProbeWindow({
      weeks: {},
      nowMs: WEEK_MS,
      servedStamp: "abc1234",
      pageViewsByDay: {},
    });
    expect(Object.keys(block).sort()).toEqual([
      "basis",
      "by_surface",
      "http_5xx",
      "locale_split",
      "n",
      "probe_label",
      "sessions_by_day",
      "window",
      "zero_offer_rate",
    ]);
    expect(block.probe_label).toBe("human");
    expect(block.window).toEqual({
      start: HUMAN_PROBE_WINDOW_START,
      end: HUMAN_PROBE_WINDOW_END,
    });
    expect(HUMAN_PROBE_WINDOW_START).toBe("2026-12-04");
    expect(HUMAN_PROBE_WINDOW_END).toBe("2026-12-17");
    expect(block.n).toBe(0);
    // Covered today = 0 (a real zero), every future day = null, never 0.
    expect(block.sessions_by_day[HUMAN_PROBE_WINDOW_START]).toBe(0);
    expect(block.sessions_by_day["2026-12-17"]).toBe(null);
    // Zero denominators publish null WITH a reason, never 0 as a rate.
    expect(block.zero_offer_rate).toEqual({
      numerator: 0,
      denominator: 0,
      rate: null,
      null_reason: expect.stringContaining("never 0%"),
    });
    expect(block.http_5xx.serves_5xx).toBe(0);
    expect(block.http_5xx.serves_total).toBe(0);
    expect(block.http_5xx.incidence).toBe(null);
    expect(block.http_5xx.null_reason).toContain("never 0%");
    expect(block.locale_split).toEqual({ en: 0, ar: 0 });
    expect(block.by_surface.results).toEqual({
      first_card_p50_ms: null,
      first_card_p75_ms: null,
      samples: 0,
    });
    expect(block.by_surface.product.samples).toBe(0);
    expect(block.basis.served_stamp).toBe("abc1234");
    expect(block.basis.counter_shipped_at).toBe(HUMAN_PROBE_COUNTER_SHIPPED_AT);
    expect(block.basis.coverage_window).toEqual({
      start: "2026-12-04",
      end: "2026-12-17",
      days_covered: 1,
      days_missing: 13,
    });
    expect(block.basis.partial).toBe(true);
    expect(block.basis.partial_reason).toContain("counter shipped after this UTC day");
  });

  it("publishes null (with the stated reason) for a UTC day before the counter shipped, never 0", () => {
    const block = buildHumanProbeWindow({
      weeks: {},
      nowMs: Date.UTC(2026, 11, 10, 12),
      servedStamp: "abc1234",
      counterShippedAt: "2026-12-06",
    });
    expect(block.sessions_by_day["2026-12-04"]).toBe(null);
    expect(block.sessions_by_day["2026-12-05"]).toBe(null);
    expect(block.sessions_by_day["2026-12-06"]).toBe(0);
    expect(block.basis.counter_shipped_at).toBe("2026-12-06");
    expect(block.basis.partial_reason).toContain(
      'null_reason "counter shipped after this UTC day"',
    );
    expect(block.basis.coverage_window.days_covered).toBe(5);
    expect(block.basis.coverage_window.days_missing).toBe(9);
  });

  it("aggregates the recorded day/metric integers into the five tables", () => {
    const weeks: WeekCountersMap = {};
    applySearchOutcome(
      weeks,
      WEEK,
      {
        zeroOffers: true,
        offersByRetailer: {},
        serveOutcome: "full",
        serveLatencyMs: 1_000,
        firstCardFlushMs: 800,
        humanProbe: true,
        locale: "en",
      },
      Date.UTC(2026, 11, 4, 10),
    );
    applySearchOutcome(
      weeks,
      WEEK,
      {
        zeroOffers: false,
        offersByRetailer: {},
        serveOutcome: "full",
        serveLatencyMs: 1_000,
        firstCardFlushMs: 1_600,
        humanProbe: true,
        locale: "ar",
      },
      Date.UTC(2026, 11, 4, 11),
    );
    applyHumanProbePdpSample(weeks, WEEK, 900, Date.UTC(2026, 11, 4, 12));
    const block = buildHumanProbeWindow({
      weeks,
      nowMs: Date.UTC(2026, 11, 6, 12),
      servedStamp: "abc1234",
      // Browser-executed sessions: the same beacon basis as shopper_serves.
      pageViewsByDay: { "2026-12-04": 2 },
    });
    expect(block.n).toBe(2);
    expect(block.sessions_by_day["2026-12-04"]).toBe(2);
    expect(block.sessions_by_day["2026-12-05"]).toBe(0);
    expect(block.zero_offer_rate).toEqual({
      numerator: 1,
      denominator: 2,
      rate: 0.5,
      null_reason: null,
    });
    expect(block.basis.population).toContain("page_view");
    expect(block.basis.population).toContain("serve-level");
    expect(block.locale_split).toEqual({ en: 1, ar: 1 });
    expect(block.by_surface.results.samples).toBe(2);
    expect(block.by_surface.results.first_card_p50_ms).not.toBe(null);
    expect(block.by_surface.results.first_card_p75_ms).not.toBe(null);
    expect(block.by_surface.product.samples).toBe(1);
    expect(block.by_surface.product.first_card_p50_ms).toBe(1000);
    expect(block.basis.coverage_window.days_covered).toBe(3);
  });
});

describe("REEA-1713 amendment — sessions are page views, not serves", () => {
  it("keeps the explicit human label on the page_view row and strips everything else", () => {
    const human = validateEvent({ type: "page_view", probe: "human" });
    expect(human.ok).toBe(true);
    if (human.ok) expect(human.event).toEqual({ type: "page_view", probe: "human" });
    const plain = validateEvent({ type: "page_view", query: "sony", probe: undefined });
    expect(plain.ok).toBe(true);
    if (plain.ok) expect(plain.event).toEqual({ type: "page_view" });
  });

  it("groups human-labelled page views by UTC day", () => {
    const events = [
      { id: "1", ts: "2026-12-04T10:00:00.000Z", type: "page_view", probe: "human" },
      { id: "2", ts: "2026-12-04T23:30:00.000Z", type: "page_view", probe: "human" },
      { id: "3", ts: "2026-12-05T01:00:00.000Z", type: "page_view" },
      { id: "4", ts: "2026-12-05T02:00:00.000Z", type: "page_view", probe: "human" },
    ] as const;
    expect(humanProbePageViewsByDay([...events])).toEqual({
      "2026-12-04": 2,
      "2026-12-05": 1,
    });
  });

  it("counts sessions from page views while the serve tables keep the labelled-serve denominator", () => {
    const weeks: WeekCountersMap = {};
    for (let i = 0; i < 3; i += 1) {
      applySearchOutcome(
        weeks,
        WEEK,
        {
          zeroOffers: i === 0,
          offersByRetailer: {},
          serveOutcome: "full",
          serveLatencyMs: 900,
          firstCardFlushMs: 900,
          humanProbe: true,
          locale: "en",
        },
        Date.UTC(2026, 11, 4, 10 + i),
      );
    }
    // Three labelled serves, but only two browsers executed the page.
    const block = buildHumanProbeWindow({
      weeks,
      nowMs: Date.UTC(2026, 11, 6, 12),
      servedStamp: "abc1234",
      pageViewsByDay: { "2026-12-04": 2 },
    });
    expect(block.n).toBe(2);
    expect(block.sessions_by_day["2026-12-04"]).toBe(2);
    // The serve-level zero-offer table names its own population.
    expect(block.zero_offer_rate).toEqual({
      numerator: 1,
      denominator: 3,
      rate: 1 / 3,
      null_reason: null,
    });
    expect(block.locale_split).toEqual({ en: 3, ar: 0 });
    expect(block.by_surface.results.samples).toBe(3);
  });
});

describe("REEA-1713 — the served payload labels the QA probe and keeps the sub-population invariant", () => {
  it("includes human-probe serves in shopper_serves and labels probe_serves synthetic", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reemco-reea1713-"));
    try {
      const weeks: WeekCountersMap = {};
      // One human-probe serve + one ordinary serve in the same week.
      applySearchOutcome(
        weeks,
        WEEK,
        { zeroOffers: false, offersByRetailer: {}, serveOutcome: "full", serveLatencyMs: 800, humanProbe: true, locale: "en" },
        WEEK_MS,
      );
      applySearchOutcome(
        weeks,
        WEEK,
        { zeroOffers: false, offersByRetailer: {}, serveOutcome: "full", serveLatencyMs: 800 },
        WEEK_MS,
      );
      const res = weeklyResponse(
        {
          weeks: { [WEEK]: weeks[WEEK] },
          source: "local",
          kvReadFailed: false,
          mirrorWeeks: 0,
          mirrorEnabled: false,
        },
        {},
        4,
        // One shopper page-view beacon; the human-probe session is one of the
        // SAME page_view events, so shopper_serves includes it.
        { [WEEK]: 1 },
        {},
        {},
        {},
        null,
        // Deterministic clock: the human-probe day 2026-12-04 is covered and
        // inside the fixed window, so the block is a real read.
        Date.UTC(2026, 11, 6, 12),
        { "2026-12-04": 1 },
      );
      const body = (await res.json()) as {
        weeks: Record<string, Record<string, unknown>>;
        human_probe: Record<string, unknown>;
      };
      const week = body.weeks[WEEK];
      // One page-view beacon: the human-probe session is a subset of the same
      // beacon count, never an extra server-side serve.
      expect(week.shopper_serves).toBe(1);
      const recon = week.traffic_reconciliation as Record<string, number>;
      expect(recon.shopper_serves).toBe(1);
      const probeBasis = week.probe_serves_basis as Record<string, unknown>;
      expect(probeBasis.probe_label).toBe("synthetic");
      // The human probe is not the synthetic probe.
      expect(week.probe_serves).toBe(0);
      // AC4 — the sub-population invariant holds in the payload.
      expect(body.human_probe.n as number).toBeLessThanOrEqual(week.shopper_serves as number);
      expect(body.human_probe.n).toBe(1);
      expect(body.human_probe.probe_label).toBe("human");
    } finally {
      cleanDir(dir);
    }
  });
});
