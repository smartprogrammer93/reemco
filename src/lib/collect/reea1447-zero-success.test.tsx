/**
 * REEA-1447 — retire the dead Alghanim lane and breach any lane at 0% success.
 *
 * Pins:
 *  1. ZERO-SUCCESS RULE (AC-1): every lane at literal zero with attempts at or
 *     above the scaled day guard (REEA-1441 R5(b)) in the trailing-24h bucket
 *     is a breach, must-carry or not, with merchant / attempts / failures /
 *     window. No dependence on the rolling-week window (REEA-1441 owns that).
 *  2. SERVED ROUTE: `/api/lane-health.breaches` names Xcite and Alghanim with
 *     their trailing-24h numbers; `today.breaches` carries the zero-success
 *     flag the shelf-integrity monitor files from; `policy.zero_success` and
 *     `policy.retired_lanes` are published.
 *  3. RETIREMENT + STORE-COUNT PARITY (AC-3): Alghanim leaves the dispatch set
 *     and the advertised store count, while the adapter stays declared in
 *     COLLECTORS / COVERAGE_ORDER (reversible via the canary). The pinned
 *     loading total equals COVERAGE_ORDER minus DEFAULT_RETIRED_LANES.
 *  4. SHELF MISS (AC-2): a serve whose must-carry / zero-success lane answered
 *     nothing names the miss above the ledger, excludes it from the store-count
 *     claim, and keeps the EN/AR strings in parity.
 */
import "./test-cache-dir";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import CollectionStrip, { MustCarryMissLine } from "@/components/CollectionStrip";
import { DEFAULT_LANE_TOTAL } from "@/components/ResultsStateLibrary";
import { COLLECTORS } from "@/lib/collect/live-search";
import { COVERAGE_ORDER, coverageLine, type LiveSearchResult } from "@/lib/collect/coverage";
import { DEFAULT_RETIRED_LANES, type LaneHealthState } from "@/lib/collect/lane-health";
import {
  LANE_ZERO_SUCCESS_MIN_ATTEMPTS,
  laneBreaches,
  laneQuarantineWindow,
  laneTodayBreaches,
  laneTodayMinAttempts,
  zeroSuccessBreaches,
} from "@/lib/collect/lane-quarantine";

const NOW = Date.parse("2026-11-30T17:39:00.000Z");
const TODAY = new Date(NOW).toISOString().slice(0, 10);
const COLLECTED = "2026-11-30T17:39:00.000Z";

function lane(days: Array<[string, number, number]>) {
  return {
    days: days.map(([day, attempts, failures]) => ({ day, attempts, failures })),
    canaryStreak: 0,
  };
}

function state(lanes: Record<string, ReturnType<typeof lane>>): LaneHealthState {
  return { version: 1, lanes };
}

describe("REEA-1447 AC-1 — the zero-success rule", () => {
  it("names every lane at literal zero over the sample guard", () => {
    const breaches = zeroSuccessBreaches(
      state({
        Xcite: lane([[TODAY, 4176, 4176]]),
        "Alghanim Electronics": lane([[TODAY, 4176, 4176]]),
        Blink: lane([[TODAY, 500, 40]]),
        // A quiet lane under the scaled guard (R5(b)) is not evidence.
        Jarir: lane([[TODAY, laneTodayMinAttempts(NOW) - 1, laneTodayMinAttempts(NOW) - 1]]),
        // Evidence from yesterday only: not today's bucket.
        Eureka: lane([["2026-11-29", 900, 900]]),
      }),
      NOW,
    );
    expect(breaches.map((b) => b.merchant).sort()).toEqual([
      "Alghanim Electronics",
      "Xcite",
    ]);
    const alghanim = breaches.find((b) => b.merchant === "Alghanim Electronics")!;
    expect(alghanim).toMatchObject({
      attempts: 4176,
      failures: 4176,
      successRate: 0,
      zeroSuccess: true,
    });
    expect(alghanim.window).toEqual({ kind: "trailing_24h", day: TODAY, partial: true });
    expect(alghanim.requiredCoverage).toBeUndefined();
    expect(alghanim.reason).toMatch(/zero-success rule/i);
    // Xcite is both required and at literal zero: the rule still names it.
    expect(breaches.find((b) => b.merchant === "Xcite")?.requiredCoverage).toBe(true);
  });

  it("merges into the served breach list without depending on the weekly window", () => {
    const merged = laneBreaches(
      state({
        Xcite: lane([[TODAY, 4176, 4176]]),
        "Alghanim Electronics": lane([[TODAY, 4176, 4176]]),
      }),
      NOW,
    );
    expect(merged.map((b) => b.merchant).sort()).toEqual([
      "Alghanim Electronics",
      "Xcite",
    ]);
    for (const b of merged) {
      expect(b.zeroSuccess).toBe(true);
      expect(b.window.kind).toBe("trailing_24h");
      expect(b.attempts).toBe(4176);
      expect(b.failures).toBe(4176);
    }
  });

  it("keeps a weekly-only must-carry breach on the rolling-week framing", () => {
    const days = laneQuarantineWindow(NOW).days;
    const merged = laneBreaches(
      state({ Xcite: lane(days.map((d) => [d, 38_249, 12_938] as [string, number, number])) }),
      NOW,
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({ merchant: "Xcite", zeroSuccess: false });
    expect(merged[0]?.window.kind).toBe("rolling_7d");
    expect(merged[0]?.successFloor).toBe(0.95);
    expect(merged[0]?.reason).toMatch(/must-carry/i);
  });

  it("files the today bucket with the zero-success flag and one entry per lane", () => {
    const today = laneTodayBreaches(
      state({
        Xcite: lane([[TODAY, 4176, 4176]]),
        "Alghanim Electronics": lane([[TODAY, 4176, 4176]]),
        Blink: lane([[TODAY, 1000, 600]]),
      }),
      NOW,
    );
    expect(today.map((b) => b.merchant).sort()).toEqual([
      "Alghanim Electronics",
      "Xcite",
    ]);
    const xcite = today.find((b) => b.merchant === "Xcite")!;
    expect(xcite.zeroSuccess).toBe(true);
    expect(xcite.requiredCoverage).toBe(true);
  });
});

describe("REEA-1447 AC-1 — the served route publishes the rule", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.spyOn(Date, "now").mockReturnValue(NOW);
  });
  afterEach(() => {
    vi.doUnmock("@/lib/collect/lane-health");
    vi.restoreAllMocks();
  });

  it("answers breaches with Xcite and Alghanim trailing-24h numbers", async () => {
    const fixture: LaneHealthState = state({
      Xcite: lane([[TODAY, 4176, 4176]]),
      "Alghanim Electronics": lane([[TODAY, 4176, 4176]]),
      Blink: lane([[TODAY, 500, 40]]),
    });
    vi.doMock("@/lib/collect/lane-health", async (importOriginal) => {
      const actual = await importOriginal<typeof import("@/lib/collect/lane-health")>();
      return { ...actual, readLaneHealth: async () => ({ reachable: true, state: fixture }) };
    });
    const { GET } = await import("@/app/api/lane-health/route");
    const res = await GET();
    const body = (await res.json()) as {
      policy: {
        zero_success: { min_attempts: number; window: string };
        retired_lanes: string[];
      };
      breaches: Array<{
        merchant: string;
        attempts: number;
        failures: number;
        successRate: number;
        zeroSuccess: boolean;
        window: { kind: string; day?: string };
      }>;
      today: {
        breaches: Array<{ merchant: string; zeroSuccess: boolean; window: { kind: string } }>;
      };
    };
    const names = body.breaches.map((b) => b.merchant).sort();
    expect(names).toEqual(["Alghanim Electronics", "Xcite"]);
    for (const b of body.breaches) {
      expect(b.attempts).toBe(4176);
      expect(b.failures).toBe(4176);
      expect(b.successRate).toBe(0);
      expect(b.zeroSuccess).toBe(true);
      expect(b.window).toMatchObject({ kind: "trailing_24h", day: TODAY });
    }
    expect(body.policy.zero_success).toMatchObject({
      min_attempts: LANE_ZERO_SUCCESS_MIN_ATTEMPTS,
      window: "trailing_24h",
    });
    expect(body.policy.retired_lanes).toContain("Alghanim Electronics");
    const alghanimToday = body.today.breaches.find((b) => b.merchant === "Alghanim Electronics");
    expect(alghanimToday?.zeroSuccess).toBe(true);
    expect(alghanimToday?.window.kind).toBe("trailing_24h");
  });
});

describe("REEA-1447 AC-3 — retirement and store-count parity", () => {
  it("retires Alghanim from dispatch while the adapter stays declared", () => {
    expect(DEFAULT_RETIRED_LANES).toContain("Alghanim Electronics");
    // Adapter and parser stay declared/tested; re-admission is a canary away.
    expect(COLLECTORS.map((c) => c.merchant)).toContain("Alghanim Electronics");
    expect(COVERAGE_ORDER).toContain("Alghanim Electronics");
    const dispatched = COVERAGE_ORDER.filter((m) => !DEFAULT_RETIRED_LANES.includes(m));
    expect(dispatched).not.toContain("Alghanim Electronics");
    expect(dispatched).toHaveLength(20);
    // The loading strip's pinned denominator must equal the configured set.
    expect(DEFAULT_LANE_TOTAL).toBe(dispatched.length);
  });
});

describe("REEA-1447 AC-2 — the shelf names the miss and drops it from the count", () => {
  function snapshot(): LiveSearchResult {
    const notes = [
      { merchant: "Xcite", hits: 0, coupons: 0, error: "fetch failed" },
      ...COVERAGE_ORDER.filter((m) => m !== "Xcite" && m !== "Alghanim Electronics")
        .slice(0, 19)
        .map((m) => ({ merchant: m, hits: 1, coupons: 0 })),
    ];
    return {
      products: [],
      notes,
      collectedAt: COLLECTED,
      settled: true,
    } as LiveSearchResult;
  }

  it("renders the EN miss line above the ledger and excludes the lane from CHECKED", () => {
    const html = renderToStaticMarkup(
      <CollectionStrip snapshot={snapshot()} laneTotal={20} missedLanes={["Xcite"]} locale="en" />,
    );
    expect(html).toContain('data-must-carry-miss="true"');
    expect(html).toContain("Xcite");
    expect(html).toContain("didn&#x27;t answer");
    expect(html).toContain("19 CHECKED");
    expect(html).not.toContain("20 CHECKED");
    expect(html).toContain("1 MISSING");
  });

  it("renders the AR miss line with the same exclusion", () => {
    const html = renderToStaticMarkup(
      <CollectionStrip snapshot={snapshot()} laneTotal={20} missedLanes={["Xcite"]} locale="ar" />,
    );
    expect(html).toContain('data-must-carry-miss="true"');
    expect(html).toContain("Xcite");
    expect(html).toContain("لم يستجب");
    expect(html).toContain("19 تم التحقق");
    expect(html).toContain("1 لم يرد");
  });

  it("names at most two lanes and folds the rest into 'N more'", () => {
    const html = renderToStaticMarkup(
      <MustCarryMissLine names={["Xcite", "Jarir", "Eureka"]} locale="en" />,
    );
    expect(html).toContain("Xcite");
    expect(html).toContain("Jarir");
    expect(html).not.toContain("Eureka");
    expect(html).toContain("1 more");
  });

  it("excludes the missed lane from the coverage sentence's store count", () => {
    const snap = snapshot();
    const rendered = snap.notes
      .filter((n) => !n.error)
      .map((n) => ({
        productId: n.merchant,
        title: n.merchant,
        brand: n.merchant,
        scrapedAt: COLLECTED,
        offers: [
          {
            merchant: n.merchant,
            price: 10,
            currency: "KWD",
            url: `https://example.test/${n.merchant}`,
            inStock: true,
          },
        ],
      }));
    const line = coverageLine(
      snap.notes,
      "en",
      rendered as never,
      [],
      "washing machine",
      false,
      undefined,
      undefined,
      undefined,
      ["Xcite"],
    );
    expect(line).toContain("19 stores checked");
    expect(line).not.toContain("20 stores checked");
    expect(line).toContain("1 temporarily unavailable");
  });
});
