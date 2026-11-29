/**
 * REEA-1312 — lane health SLO + quarantine.
 *
 * The policy under test (PM report §6.3, verbatim intent): a lane below 50%
 * weekly success is named, excluded from the "carry this" denominator, and
 * given an owner + re-check date.
 *
 * These pins cover the two halves the ACs name:
 *  1. the DERIVATION is a function of measured lane success, not a hardcoded
 *     list — the same function flips a lane in and out when the window's data
 *     changes, and the owner/re-check date ride every entry (AC-2, AC-5);
 *  2. the COVERAGE accounting removes a quarantined lane from the shopper's
 *     "N stores checked" denominator and "N failed" line, names it in the
 *     honest "Temporarily unavailable" bucket with its re-check date, and
 *     never hides a lane that answered this run (AC-1, AC-2).
 */
import { describe, expect, it } from "vitest";
import type { NormalizedProduct } from "@/types/product";
import type { LaneHealthState } from "@/lib/collect/lane-health";
import { coverageLine, type LaneQuarantine } from "@/lib/collect/coverage";
import {
  LANE_QUARANTINE_MIN_ATTEMPTS,
  LANE_QUARANTINE_OWNER,
  computeLaneQuarantine,
  laneHealthTable,
  laneQuarantineWindow,
  quarantineForNotes,
} from "@/lib/collect/lane-quarantine";

const DAY = 86_400_000;
/** Fixed "now" — Saturday 2026-11-28 12:00 UTC (W48, mid-week). */
const NOW = Date.parse("2026-11-28T12:00:00.000Z");

/** Build one lane's daily evidence from [day, attempts, failures] rows. */
function lane(days: Array<[string, number, number]>) {
  return {
    days: days.map(([day, attempts, failures]) => ({ day, attempts, failures })),
    canaryStreak: 0,
  };
}

/** Fill the whole rolling window with one attempts/failures pair. */
function windowLane(attempts: number, failures: number, now = NOW) {
  const window = laneQuarantineWindow(now);
  return lane(window.days.map((day) => [day, attempts, failures] as [string, number, number]));
}

function state(lanes: Record<string, ReturnType<typeof lane>>): LaneHealthState {
  return { version: 1, lanes };
}

/** A shelf card carrying one retailer's offer (the rendered set). */
function product(merchants: string[]): NormalizedProduct {
  return {
    productId: "p-1",
    title: "Sony WH-1000XM6",
    brand: "Sony",
    offers: merchants.map((merchant, i) => ({
      merchant,
      price: 90 + i,
      currency: "KWD",
      url: `https://example.test/${merchant}/${i}`,
      inStock: true,
    })),
    coupons: [],
    variations: [],
    alternatives: [],
  } as NormalizedProduct;
}

function quarantineOf(merchants: string[], recheckAt = "2026-12-05"): LaneQuarantine {
  return {
    lanes: merchants.map((merchant) => ({
      merchant,
      attempts: 1000,
      failures: 800,
      successRate: 0.2,
      owner: LANE_QUARANTINE_OWNER,
      recheckAt,
    })),
    windowStart: "2026-11-21",
    windowEnd: "2026-11-27",
    recheckAt,
  };
}

describe("computeLaneQuarantine — derived from measured lane success (AC-2)", () => {
  it("quarantines the lanes below the 50% floor with owner + re-check date", () => {
    const q = computeLaneQuarantine(
      state({
        "Next Store": windowLane(1000, 800), // 20% success
        "Lulu Hypermarket": windowLane(1000, 690), // 31%
        "Amazon.eg": windowLane(1000, 580), // 42%
        Xcite: windowLane(1000, 40), // 96% — clears its REEA-1407 95% floor
        Eureka: windowLane(1000, 0), // 100% — healthy
      }),
      NOW,
    );
    expect(q.lanes.map((l) => l.merchant)).toEqual([
      "Next Store",
      "Lulu Hypermarket",
      "Amazon.eg",
    ]);
    for (const l of q.lanes) {
      expect(l.successRate).toBeLessThan(0.5);
      expect(l.owner).toBe(LANE_QUARANTINE_OWNER);
      expect(l.recheckAt).toBe(q.recheckAt);
      expect(l.recheckAt).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    // The measured window is the last seven COMPLETE UTC days (today's partial
    // bucket excluded), and the re-check is a concrete date.
    expect(q.windowStart).toBe("2026-11-21");
    expect(q.windowEnd).toBe("2026-11-27");
    expect(q.recheckAt).toBe("2026-12-05");
  });

  it("flips a lane OUT when the window's data clears the floor — same function, opposite data", () => {
    const failing = computeLaneQuarantine(
      state({ "Next Store": windowLane(1000, 800) }),
      NOW,
    );
    expect(failing.lanes.map((l) => l.merchant)).toEqual(["Next Store"]);

    const healthy = computeLaneQuarantine(
      state({ "Next Store": windowLane(1000, 400) }), // 60% success
      NOW,
    );
    expect(healthy.lanes).toEqual([]);
  });

  it("flips a lane IN when the same lane's failures rise (no list to edit)", () => {
    const healthy = computeLaneQuarantine(
      state({ "Next Store": windowLane(1000, 400) }),
      NOW,
    );
    expect(healthy.lanes).toEqual([]);
    const failing = computeLaneQuarantine(
      state({ "Next Store": windowLane(1000, 600) }), // 40%
      NOW,
    );
    expect(failing.lanes.map((l) => l.merchant)).toEqual(["Next Store"]);
  });

  it("auto-releases when the failing week ages out of the rolling window", () => {
    const failedWeek = windowLane(1000, 900);
    // Seven days later the same stored evidence is entirely outside the new
    // window; with no new evidence the lane is not quarantined (fail open).
    const later = computeLaneQuarantine(
      state({ "Next Store": failedWeek }),
      NOW + 7 * DAY,
    );
    expect(later.lanes).toEqual([]);
  });

  it("releases a lane once a healthy week replaces the failing week", () => {
    const oldFailing = windowLane(1000, 900);
    const healthyDays = laneQuarantineWindow(NOW + 7 * DAY).days.map(
      (day) => [day, 1000, 100] as [string, number, number],
    );
    const q = computeLaneQuarantine(
      state({ "Next Store": { ...oldFailing, days: [...oldFailing.days, ...lane(healthyDays).days] } }),
      NOW + 7 * DAY,
    );
    expect(q.lanes).toEqual([]);
  });

  it("never quarantines a lane on too little evidence", () => {
    const sparse = computeLaneQuarantine(
      // 14 attempts/day x 7 days = 98, just under the window floor.
      state({ "Next Store": windowLane(14, 14) }),
      NOW,
    );
    expect(sparse.lanes).toEqual([]);
  });

  it("does not count today's partial bucket", () => {
    const days = laneQuarantineWindow(NOW).days;
    const q = computeLaneQuarantine(
      state({
        // Six healthy days, then a catastrophic partial today (outside window).
        "Next Store": lane([
          ...days.slice(0, 6).map((d) => [d, 1000, 0] as [string, number, number]),
          ["2026-11-28", 1000, 1000],
        ]),
      }),
      NOW,
    );
    expect(q.lanes).toEqual([]);
  });

  it("exposes the lane-health table with owner/re-check on every row (AC-5)", () => {
    const rows = laneHealthTable(
      state({
        "Next Store": windowLane(1000, 800),
        Xcite: windowLane(1000, 0),
      }),
      NOW,
    );
    expect(rows.map((r) => r.merchant)).toEqual(["Next Store", "Xcite"]);
    const next = rows.find((r) => r.merchant === "Next Store")!;
    expect(next.quarantined).toBe(true);
    expect(next.owner).toBe(LANE_QUARANTINE_OWNER);
    expect(next.recheckAt).toBe("2026-12-05");
    const xcite = rows.find((r) => r.merchant === "Xcite")!;
    expect(xcite.quarantined).toBe(false);
  });
});

describe("quarantineForNotes — live evidence wins (AC-2)", () => {
  it("excludes only lanes that also failed this run", () => {
    const q = quarantineOf(["Next Store", "Lulu Hypermarket", "Amazon.eg"]);
    expect(
      quarantineForNotes(
        q,
        [
          { merchant: "Next Store", hits: 0, error: "blocked: no payload" },
          { merchant: "Lulu Hypermarket", hits: 0, error: "HTTP 403" },
          { merchant: "Amazon.eg", hits: 4 }, // answered this run
          { merchant: "Xcite", hits: 2 },
        ],
        new Set(["Xcite"]),
      ),
    ).toEqual(["Next Store", "Lulu Hypermarket"]);
  });

  it("does not exclude a quarantined lane whose rows still painted", () => {
    const q = quarantineOf(["Next Store"]);
    expect(
      quarantineForNotes(
        q,
        [{ merchant: "Next Store", hits: 0, error: "budget miss" }],
        new Set(["Next Store"]),
      ),
    ).toEqual([]);
  });
});

describe("coverage accounting — quarantined lanes leave the comparison population (AC-1)", () => {
  const notes = [
    { merchant: "Xcite", hits: 2, coupons: 0 },
    { merchant: "Blink", hits: 0 },
    { merchant: "Eureka", hits: 0, error: "HTTP 500" },
    { merchant: "Amazon.eg", hits: 0, error: "blocked: no payload" },
    { merchant: "Next Store", hits: 0, error: "blocked: no payload" },
    { merchant: "Lulu Hypermarket", hits: 0, error: "HTTP 403" },
  ];
  const rendered = [product(["Xcite"])];

  it("names the quarantined lanes, drops them from checked and failed, and states the re-check date", () => {
    const line = coverageLine(
      notes,
      "en",
      rendered,
      [],
      "sony wh-1000xm6",
      false,
      undefined,
      quarantineOf(["Next Store", "Lulu Hypermarket", "Amazon.eg"]),
    );
    // 6 notes - 3 quarantined = 3 stores checked; the remaining failure is Eureka.
    expect(line).toContain("3 stores checked");
    expect(line).toContain("1 carries this");
    expect(line).toContain("1 failed");
    expect(line).not.toContain("4 failed");
    expect(line).toContain("3 temporarily unavailable");
    // Named in the same fixed adapter order every other coverage sentence uses.
    expect(line).toContain(
      "Temporarily unavailable: Amazon.eg, Next Store and Lulu Hypermarket (re-check 2026-12-05).",
    );
    // One statement per lane: quarantined lanes are not also "No response".
    expect(line).toContain("No response from Eureka.");
    expect(line).not.toMatch(/No response from[^.]*(Next Store|Lulu Hypermarket|Amazon\.eg)/);
  });

  it("keeps the aggregate failed count equal to the names in the failed sentence (REEA-1294 invariant)", () => {
    const line = coverageLine(
      notes,
      "en",
      rendered,
      [],
      "sony wh-1000xm6",
      false,
      undefined,
      quarantineOf(["Next Store", "Lulu Hypermarket", "Amazon.eg"]),
    );
    const failedCount = Number(line.match(/(\d+) failed/)?.[1] ?? "0");
    const named = line.match(/No response from ([^.]+)\./)?.[1] ?? "";
    const namedCount = named ? named.split(/,| and /).filter(Boolean).length : 0;
    expect(failedCount).toBe(namedCount);
  });

  it("never hides a lane that answered this run, even when its week is below the floor", () => {
    const answered = [
      ...notes.filter((n) => n.merchant !== "Next Store"),
      { merchant: "Next Store", hits: 3, coupons: 0 },
    ];
    const line = coverageLine(
      answered,
      "en",
      [product(["Xcite", "Next Store"])],
      [],
      "sony wh-1000xm6",
      false,
      undefined,
      quarantineOf(["Next Store", "Lulu Hypermarket", "Amazon.eg"]),
    );
    expect(line).toContain("4 stores checked"); // Next Store stays in
    expect(line).toContain("2 carry this");
    expect(line).not.toMatch(/Temporarily unavailable:[^.]*Next Store/);
    expect(line).toContain("Prices from Xcite and Next Store.");
  });

  it("renders the honest bucket in Arabic with the same exclusion", () => {
    const line = coverageLine(
      notes,
      "ar",
      rendered,
      [],
      "sony wh-1000xm6",
      false,
      undefined,
      quarantineOf(["Next Store", "Lulu Hypermarket", "Amazon.eg"]),
    );
    expect(line).toContain("تم فحص 3 متاجر");
    expect(line).toContain("3 متاجر غير متاحة مؤقتًا");
    expect(line).toContain("غير متاح مؤقتًا: Amazon.eg وNext Store وLulu Hypermarket (إعادة الفحص 2026-12-05).");
  });

  it("is byte-for-byte the pre-change sentence when no quarantine is supplied", () => {
    const line = coverageLine(notes, "en", rendered, [], "sony wh-1000xm6", false, undefined);
    expect(line).toBe(
      "6 stores checked · 1 carries this · 4 failed · 1 empty. Unreachable: Amazon.eg and Next Store. No response from Eureka and Lulu Hypermarket. Prices from Xcite.",
    );
    expect(line).not.toContain("temporarily unavailable");
  });

  it("does not count a quarantined lane in the carry denominator on a zero shelf", () => {
    const line = coverageLine(
      notes,
      "en",
      [],
      [],
      "sony wh-1000xm6",
      true,
      undefined,
      quarantineOf(["Next Store", "Lulu Hypermarket", "Amazon.eg"]),
    );
    expect(line).toContain("3 stores checked");
    expect(line).toContain("none carry this");
    expect(line).toContain("3 temporarily unavailable");
    expect(line).toContain("Temporarily unavailable:");
  });
});
