/**
 * REEA-1623 — counter coverage metadata (REEA-1621 counter-coverage rule).
 *
 * Pins the binding acceptance criteria:
 *  - every counter a gate line may read publishes `counter_shipped_at`,
 *    `coverage_window` and an explicit `partial` + `partial_reason` on the
 *    served `/api/metrics/weekly` payload;
 *  - an in-progress ISO week is `partial: true` with `week_closed: false`, so
 *    W50 cannot read complete on 2026-12-07;
 *  - a week that includes a pre-ship day (or the ship day itself) is
 *    `partial: true`;
 *  - `/api/lane-health` `lanes[].basis.attempt` (the scored basis) carries the
 *    same explicit partial flag when the seven-day window is not fully
 *    covered, instead of leaving the reader to join `window.covered_days` /
 *    `missing_days` / `reset_at` by hand;
 *  - additive only: every pre-existing metric value is unchanged.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyWeek, type WeekCountersMap } from "@/lib/metrics";
import { weeklyResponse } from "@/app/api/metrics/weekly/route";
import {
  COVERAGE_COUNTERS_SHIPPED_AT,
  SHOPPER_CTR_BASIS_SHIPPED_AT,
  SHOPPER_TTV_COUNTER_SHIPPED_AT,
  ZERO_OFFER_COUNTER_SHIPPED_AT,
  counterCoverageMetadata,
} from "@/lib/coverage-window";
import {
  emptyLaneHealthState,
  utcDayOf,
  type LaneHealthState,
} from "@/lib/collect/lane-health";
import {
  laneHealthTable,
  laneQuarantineWindow,
  laneTodayTable,
} from "@/lib/collect/lane-quarantine";

const SERVED_AT = Date.parse("2026-12-03T19:15:00.000Z");
const W49 = "2026-W49";
const W50 = "2026-W50";
const W48 = "2026-W48";
const W37 = "2026-W37";

type WeekPayload = Record<string, Record<string, unknown>>;

function weekFixture(week: string): WeekCountersMap {
  const counters = emptyWeek();
  counters.searches = 100;
  counters.bot_serves = 10;
  counters.comparison_cards_total = 10;
  counters.comparison_cards_multi_retailer = 2;
  counters.comparison_cards_cross_market = 3;
  counters.coupon_cards_total = 10;
  counters.comparison_cards_with_coupon = 1;
  counters.kuwait_answer_serves = 4;
  counters.kuwait_answer_denominator = 10;
  counters.ttv_band_1500_1750 = 2;
  return { [week]: counters };
}

async function payloadFor(week: string): Promise<WeekPayload> {
  const res = weeklyResponse(
    { weeks: weekFixture(week), source: "local", kvReadFailed: false },
    {},
    8,
  );
  const body = (await res.json()) as { weeks: WeekPayload };
  return body.weeks;
}

function withClock<T>(nowMs: number, run: () => T): T {
  vi.useFakeTimers();
  vi.setSystemTime(nowMs);
  try {
    return run();
  } finally {
    vi.useRealTimers();
  }
}

interface CounterCase {
  name: string;
  shippedAt: string;
  preShipWeek: string;
  /** Returns the basis block that carries the coverage metadata. */
  block: (week: Record<string, unknown>) => Record<string, unknown> | undefined;
}

const COUNTERS: CounterCase[] = [
  {
    name: "comparison_depth",
    shippedAt: COVERAGE_COUNTERS_SHIPPED_AT,
    preShipWeek: W48,
    block: (week) =>
      (week.comparison_depth as { basis?: Record<string, unknown> } | undefined)?.basis,
  },
  {
    name: "foreign_only_card_share",
    shippedAt: COVERAGE_COUNTERS_SHIPPED_AT,
    preShipWeek: W48,
    block: (week) =>
      (week.foreign_only_card_share as { basis?: Record<string, unknown> } | undefined)?.basis,
  },
  {
    name: "shopper_ttv",
    shippedAt: SHOPPER_TTV_COUNTER_SHIPPED_AT,
    preShipWeek: W48,
    block: (week) =>
      (week.shopper_ttv as { basis?: Record<string, unknown> } | undefined)?.basis,
  },
  {
    name: "zero_offer_searches",
    shippedAt: ZERO_OFFER_COUNTER_SHIPPED_AT,
    preShipWeek: W37,
    block: (week) => week.zero_offer_searches_basis as Record<string, unknown> | undefined,
  },
  {
    name: "offer_link_ctr_shopper",
    shippedAt: SHOPPER_CTR_BASIS_SHIPPED_AT,
    preShipWeek: W48,
    block: (week) =>
      week.offer_link_ctr_shopper_basis as Record<string, unknown> | undefined,
  },
  {
    name: "kuwait_answer_rate",
    shippedAt: COVERAGE_COUNTERS_SHIPPED_AT,
    preShipWeek: W48,
    block: (week) =>
      (week.kuwait_answer_rate as { basis?: Record<string, unknown> } | undefined)?.basis,
  },
  {
    name: "coupon_coverage",
    shippedAt: COVERAGE_COUNTERS_SHIPPED_AT,
    preShipWeek: W48,
    block: (week) =>
      (week.coupon_coverage as { basis?: Record<string, unknown> } | undefined)?.basis,
  },
];

function expectCoverageMetadata(
  block: Record<string, unknown> | undefined,
  shippedAt: string,
): void {
  expect(block).toBeTruthy();
  expect(block!.counter_shipped_at).toBe(shippedAt);
  const window = block!.coverage_window as Record<string, unknown> | undefined;
  expect(window).toBeTruthy();
  expect(typeof window!.start).toBe("string");
  expect(typeof window!.end).toBe("string");
  expect(typeof window!.days_covered).toBe("number");
  expect(typeof window!.days_missing).toBe("number");
  expect(typeof block!.week_closed).toBe("boolean");
  expect(typeof block!.partial).toBe("boolean");
  expect(block).toHaveProperty("partial_reason");
}

afterEach(() => {
  vi.useRealTimers();
});

describe("REEA-1623 — coverage metadata on every gate-read counter", () => {
  it("pins the one-time ship dates and the comparison-depth date constant", async () => {
    expect(COVERAGE_COUNTERS_SHIPPED_AT).toBe("2026-11-30");
    expect(SHOPPER_TTV_COUNTER_SHIPPED_AT).toBe("2026-11-28");
    expect(SHOPPER_CTR_BASIS_SHIPPED_AT).toBe("2026-11-29");
    expect(ZERO_OFFER_COUNTER_SHIPPED_AT).toBe("2026-09-12");
    const route = await import("@/app/api/metrics/weekly/route");
    expect(COVERAGE_COUNTERS_SHIPPED_AT).toBe(
      new Date(route.COVERAGE_COUNTERS_SHIPPED_AT_MS).toISOString().slice(0, 10),
    );
  });

  it.each(COUNTERS)(
    "$name publishes counter_shipped_at, coverage_window, week_closed, partial and partial_reason on the served-stamp read",
    async (counter) => {
      const weeks = await withClock(SERVED_AT, () => payloadFor(W49));
      const block = counter.block(weeks[W49]);
      expectCoverageMetadata(block, counter.shippedAt);
      // 2026-12-03 is Thursday of W49: the week is in progress, so the read
      // must be partial even though the ship date is on/before the week.
      expect(block!.week_closed).toBe(false);
      expect(block!.partial).toBe(true);
      expect(String(block!.partial_reason)).toContain("in progress");
      const window = block!.coverage_window as {
        start: string;
        end: string;
        days_covered: number;
        days_missing: number;
      };
      expect(window.start).toBe("2026-11-30");
      expect(window.end).toBe("2026-12-06");
      expect(window.days_covered).toBe(4);
      expect(window.days_missing).toBe(3);
    },
  );

  it.each(COUNTERS)(
    "$name marks an in-progress W50 partial on 2026-12-07",
    async (counter) => {
      const weeks = await withClock(Date.parse("2026-12-07T12:00:00.000Z"), () =>
        payloadFor(W50),
      );
      const block = counter.block(weeks[W50]);
      expectCoverageMetadata(block, counter.shippedAt);
      expect(block!.week_closed).toBe(false);
      expect(block!.partial).toBe(true);
      expect(String(block!.partial_reason)).toContain("in progress");
      const window = block!.coverage_window as {
        days_covered: number;
        days_missing: number;
      };
      expect(window.days_covered).toBe(1);
      expect(window.days_missing).toBe(6);
    },
  );

  it.each(COUNTERS)(
    "$name marks a pre-ship week partial",
    async (counter) => {
      const weeks = await withClock(SERVED_AT, () => payloadFor(counter.preShipWeek));
      const block = counter.block(weeks[counter.preShipWeek]);
      expectCoverageMetadata(block, counter.shippedAt);
      expect(block!.partial).toBe(true);
      expect(String(block!.partial_reason)).toContain(counter.shippedAt);
      const window = block!.coverage_window as {
        days_covered: number;
        days_missing: number;
      };
      // The pre-ship fixture is either wholly before the ship date or has the
      // ship day inside the week; either way it cannot be a complete read.
      expect(window.days_missing).toBeGreaterThan(0);
    },
  );

  it.each(COUNTERS)(
    "$name reports a completed post-ship W50 as a complete read (partial false, week_closed true)",
    async (counter) => {
      const weeks = await withClock(Date.parse("2026-12-14T12:00:00.000Z"), () =>
        payloadFor(W50),
      );
      const block = counter.block(weeks[W50]);
      expectCoverageMetadata(block, counter.shippedAt);
      expect(block!.week_closed).toBe(true);
      expect(block!.partial).toBe(false);
      expect(block!.partial_reason).toBeNull();
      const window = block!.coverage_window as {
        days_covered: number;
        days_missing: number;
      };
      expect(window.days_covered).toBe(7);
      expect(window.days_missing).toBe(0);
    },
  );

  it("keeps every pre-existing W49 metric value unchanged (additive only)", async () => {
    const weeks = await withClock(SERVED_AT, () => payloadFor(W49));
    const week = weeks[W49];
    expect(week.searches).toBe(100);
    expect(week.bot_serves).toBe(10);
    expect((week.comparison_depth as { ratio: number }).ratio).toBe(0.2);
    expect((week.comparison_depth as { basis: { partial_week: boolean } }).basis.partial_week).toBe(
      true,
    );
    expect((week.kuwait_answer_rate as { ratio: number | null }).ratio).toBe(0.4);
    expect((week.coupon_coverage as { ratio: number | null }).ratio).toBe(0.1);
    // The legacy `partial_week` field is left untouched; `partial` is the new
    // scored-coverage gate.
    expect((week.comparison_depth as { basis: Record<string, unknown> }).basis).toHaveProperty(
      "partial_week",
    );
  });
});

describe("REEA-1623 — the pure coverage-window builder", () => {
  it("never reports an in-progress week complete, even on its first day", () => {
    const meta = counterCoverageMetadata({
      week: W50,
      shippedAt: SHOPPER_TTV_COUNTER_SHIPPED_AT,
      nowMs: Date.parse("2026-12-07T00:00:00.000Z"),
    });
    expect(meta.week_closed).toBe(false);
    expect(meta.partial).toBe(true);
    expect(meta.coverage_window.days_covered).toBe(1);
    expect(meta.coverage_window.days_missing).toBe(6);
  });

  it("closes the week only after its last UTC day has closed", () => {
    const beforeClose = counterCoverageMetadata({
      week: W50,
      shippedAt: SHOPPER_TTV_COUNTER_SHIPPED_AT,
      nowMs: Date.parse("2026-12-13T23:59:59.000Z"),
    });
    expect(beforeClose.week_closed).toBe(false);
    expect(beforeClose.partial).toBe(true);

    const afterClose = counterCoverageMetadata({
      week: W50,
      shippedAt: SHOPPER_TTV_COUNTER_SHIPPED_AT,
      nowMs: Date.parse("2026-12-14T00:00:00.000Z"),
    });
    expect(afterClose.week_closed).toBe(true);
    expect(afterClose.partial).toBe(false);
    expect(afterClose.partial_reason).toBeNull();
  });
});

describe("REEA-1623 — /api/lane-health scored attempt basis", () => {
  const NOW = Date.parse("2026-12-03T12:00:00.000Z");

  function laneStateWithDays(days: string[], attempts = 10, failures = 2): LaneHealthState {
    return {
      version: 1,
      lanes: {
        Xcite: {
          days: days.map((day) => ({ day, attempts, failures })),
          canaryStreak: 0,
        },
      },
    };
  }

  it("flags a 3/7-covered scored window partial with the missing days and reset marker", () => {
    const window = laneQuarantineWindow(NOW);
    const covered = window.days.slice(-3);
    const state = laneStateWithDays(covered);
    const rows = laneHealthTable(state, NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0].basis.attempt.partial).toBe(true);
    const reason = rows[0].basis.attempt.partial_reason ?? "";
    expect(reason).toContain("3/7");
    for (const missing of window.days.slice(0, 4)) {
      expect(reason).toContain(missing);
    }
  });

  it("does not flag a fully covered seven-day scored window", () => {
    const window = laneQuarantineWindow(NOW);
    const state = laneStateWithDays(window.days);
    const rows = laneHealthTable(state, NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0].basis.attempt.partial).toBe(false);
    expect(rows[0].basis.attempt.partial_reason).toBeNull();
  });

  it("flags today's in-progress bucket partial on the today table", () => {
    const today = utcDayOf(NOW);
    const state = laneStateWithDays([today]);
    const rows = laneTodayTable(state, NOW);
    expect(rows).toHaveLength(1);
    expect(rows[0].basis.attempt.partial).toBe(true);
    expect(String(rows[0].basis.attempt.partial_reason)).toContain("in-progress");
  });

  it("keeps the empty-state helper shape compatible", () => {
    expect(emptyLaneHealthState().lanes).toEqual({});
  });
});
