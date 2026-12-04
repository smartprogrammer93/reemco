/**
 * REEA-1670 — the surfacing gap: a quarantined lane below the 0.50 floor must
 * produce an owner ticket, must-carry or not.
 *
 * The board's read on `f5555650` at 2026-12-04T04:02Z: `/api/lane-health`
 * named Next Store (14.8%) and Amazon.eg (38.4%) in `quarantined`, but
 * `breaches` held only Xcite, so neither lane had an owner ticket — Amazon.eg
 * had none for the whole window. This half pins the monitor: the ticket set
 * derived from the served head covers every sub-floor lane with a STABLE title
 * (no rate in it, so a standing breach re-files nothing), and the lifecycle
 * planner closes a ticket when its lane clears or when the condition changed.
 */
import { describe, expect, it } from "vitest";
import {
  LANE_TICKET_PREFIX,
  deriveLaneSurfacing,
  findOpenLaneTicket,
  laneTicketMerchant,
  laneTicketTitle,
  planTicketLifecycle,
} from "../../../scripts/lane-surfacing.mjs";
/* --------------------------------------------------- the monitor's half ---- */

const TODAY = "2026-12-04";

/** A served payload shaped like the real `/api/lane-health` answer. */
function servedPayload(): Record<string, unknown> {
  return {
    generated_at: "2026-12-04T04:02:00.000Z",
    window: { start: "2026-11-27", end: "2026-12-03", days: 7, covered_days: ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"], missing_days: ["2026-11-27", "2026-11-28", "2026-11-29"] },
    basis: { attempt: { partial: true } },
    policy: { success_floor: 0.5, min_attempts: 100, owner: "Fullstack Coder", scored_population: "non_synthetic" },
    quarantined: [
      {
        merchant: "Next Store",
        attempts: 22_870,
        failures: 19_488,
        successRate: 0.1479,
        owner: "Fullstack Coder",
        recheckAt: "2026-12-11",
        successFloor: 0.5,
        scoredPopulation: "non_synthetic",
        excludedDays: ["2026-11-30", "2026-12-01"],
      },
      {
        merchant: "Amazon.eg",
        attempts: 22_870,
        failures: 14_088,
        successRate: 0.384,
        owner: "Fullstack Coder",
        recheckAt: "2026-12-11",
        successFloor: 0.5,
        scoredPopulation: "non_synthetic",
        excludedDays: ["2026-11-30", "2026-12-01"],
      },
      {
        merchant: "Xcite",
        attempts: 22_871,
        failures: 7_022,
        successRate: 0.693,
        owner: "Fullstack Coder",
        recheckAt: "2026-12-11",
        successFloor: 0.95,
        requiredCoverage: true,
      },
    ],
    breaches: [],
    lanes: [
      { merchant: "Next Store", attempts: 22_870, successRate: 0.1479, successFloor: 0.5, meetsFloor: false, quarantined: true, requiredCoverage: false },
      { merchant: "Amazon.eg", attempts: 22_870, successRate: 0.384, successFloor: 0.5, meetsFloor: false, quarantined: true, requiredCoverage: false },
      { merchant: "Xcite", attempts: 22_871, successRate: 0.693, successFloor: 0.95, meetsFloor: false, quarantined: true, requiredCoverage: true },
      { merchant: "Eureka", attempts: 22_870, successRate: 0.989, successFloor: 0.5, meetsFloor: true, quarantined: false, requiredCoverage: false },
    ],
    today: { day: TODAY, partial: true, breaches: [] },
  };
}

describe("REEA-1670 AC-1/AC-2 — the monitor derives one ticket per lane", () => {
  it("covers Xcite, Next Store and Amazon.eg, no duplicate lane", () => {
    const { tickets } = deriveLaneSurfacing(servedPayload());
    expect(tickets.map((t) => t.merchant)).toEqual(["Next Store", "Amazon.eg", "Xcite"]);
    const merchants = new Set(tickets.map((t) => t.merchant));
    expect(merchants.size).toBe(tickets.length);
    const xcite = tickets.find((t) => t.merchant === "Xcite")!;
    expect(xcite.severity).toBe("critical");
    expect(xcite.lane).toMatchObject({
      attempts: 22_871,
      successFloor: 0.95,
      owner: "Fullstack Coder",
      recheckAt: "2026-12-11",
      requiredCoverage: true,
    });
    const amazon = tickets.find((t) => t.merchant === "Amazon.eg")!;
    expect(amazon.severity).toBe("high");
    expect(amazon.lane).toMatchObject({
      attempts: 22_870,
      successFloor: 0.5,
      owner: "Fullstack Coder",
      recheckAt: "2026-12-11",
      requiredCoverage: false,
    });
    expect(amazon.lane.successRate).toBeCloseTo(0.384, 3);
    // REEA-1676/1677 — the ticket carries the basis it was measured on.
    const amazonLane = amazon.lane as {
      scoredPopulation: string;
      excludedDays: string[];
      window: { partial: boolean; coveredDays: string[]; missingDays: string[]; partialReason: string };
    };
    expect(amazonLane.scoredPopulation).toBe("non_synthetic");
    expect(amazonLane.excludedDays).toEqual(["2026-11-30", "2026-12-01"]);
    expect(amazonLane.window).toMatchObject({ partial: true, coveredDays: ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03"] });
    expect(amazonLane.window.missingDays).toEqual(["2026-11-27", "2026-11-28", "2026-11-29"]);
    expect(amazonLane.window.partialReason).toMatch(/4\/7 UTC days/);
  });

  it("keeps a stable title: a rate change re-files nothing", () => {
    const before = deriveLaneSurfacing(servedPayload()).tickets;
    const payload = servedPayload() as { quarantined: Array<{ merchant: string; successRate: number; failures: number }> };
    const amazon = payload.quarantined.find((q) => q.merchant === "Amazon.eg")!;
    // Next run: the lane improved to 41.2% but is still below the floor.
    amazon.successRate = 0.412;
    amazon.failures = Math.round(22_870 * (1 - 0.412));
    const after = deriveLaneSurfacing(payload).tickets;
    expect(after.find((t) => t.merchant === "Amazon.eg")!.title).toBe(
      before.find((t) => t.merchant === "Amazon.eg")!.title,
    );
    expect(laneTicketTitle("Amazon.eg", 0.5)).toBe(
      `${LANE_TICKET_PREFIX}Amazon.eg — below its 50% weekly success floor`,
    );
    expect(laneTicketTitle("Amazon.eg", 0.5)).not.toMatch(/38\.4|41\.2/);
    expect(laneTicketMerchant(laneTicketTitle("Next Store", 0.5))).toBe("Next Store");
    expect(laneTicketMerchant("Shelf integrity breach — panadol en — coverage overstatement")).toBeNull();
    expect(laneTicketMerchant("CRITICAL: Xcite lane fails 1 in 3 fetches")).toBeNull();
  });

  it("files a today zero-success lane that has no weekly ticket yet", () => {
    const payload = servedPayload();
    (payload as { today: { breaches: unknown[] } }).today.breaches = [
      { merchant: "Alghanim Electronics", attempts: 4_176, failures: 4_176, zeroSuccess: true, successFloor: 0.5, day: TODAY },
    ];
    const { tickets } = deriveLaneSurfacing(payload);
    const alghanim = tickets.find((t) => t.merchant === "Alghanim Electronics")!;
    expect(alghanim.title).toBe(
      `${LANE_TICKET_PREFIX}Alghanim Electronics — 0% success in the trailing 24h`,
    );
    expect(alghanim.lane).toMatchObject({ today: true, zeroSuccess: true, attempts: 4_176 });
  });

  it("does not file a non-must-carry lane below 0.5 on today's partial bucket", () => {
    const payload = servedPayload();
    (payload as { today: { breaches: unknown[] } }).today.breaches = [
      { merchant: "Blink", attempts: 1_000, failures: 600, zeroSuccess: false, successFloor: 0.5, requiredCoverage: false, day: TODAY },
    ];
    const { tickets } = deriveLaneSurfacing(payload);
    expect(tickets.map((t) => t.merchant)).toEqual(["Next Store", "Amazon.eg", "Xcite"]);
  });
});

describe("REEA-1670 AC-3 — no zombie tickets", () => {
  it("closes a ticket whose lane cleared its floor", () => {
    const payload = servedPayload() as {
      quarantined: Array<{ merchant: string }>;
      lanes: Array<{ merchant: string; successRate: number; meetsFloor: boolean }>;
    };
    payload.quarantined = payload.quarantined.filter((q) => q.merchant !== "Amazon.eg");
    const amazon = payload.lanes.find((l) => l.merchant === "Amazon.eg")!;
    amazon.successRate = 0.61;
    amazon.meetsFloor = true;
    const { tickets, laneStates } = deriveLaneSurfacing(payload);
    expect(tickets.map((t) => t.merchant)).toEqual(["Next Store", "Xcite"]);
    const closes = planTicketLifecycle(
      [
        { id: "i1", identifier: "REEA-1465", title: laneTicketTitle("Amazon.eg", 0.5) },
        { id: "i2", identifier: "REEA-1431", title: laneTicketTitle("Next Store", 0.5) },
      ],
      tickets.map((t) => ({ ...t, identifier: `REEA-${t.merchant === "Xcite" ? 1701 : 1702}` })),
      laneStates,
    );
    expect(closes).toHaveLength(1);
    expect(closes[0]).toMatchObject({ identifier: "REEA-1465", merchant: "Amazon.eg", reason: "cleared" });
    expect(closes[0]?.detail).toMatch(/61% vs 50%/);
  });

  it("supersedes an older ticket when the lane's condition changed", () => {
    const payload = servedPayload();
    const { tickets, laneStates } = deriveLaneSurfacing(payload);
    const current = tickets.map((t) => ({ ...t, identifier: `REEA-${t.merchant}` }));
    const closes = planTicketLifecycle(
      [
        {
          id: "i9",
          identifier: "REEA-1431",
          title: `${LANE_TICKET_PREFIX}Xcite — below its 95% floor today`,
        },
        // The reused ticket: its title IS the canonical weekly title.
        { id: "i10", identifier: "REEA-1700", title: laneTicketTitle("Next Store", 0.5) },
      ],
      current,
      laneStates,
    );
    expect(closes).toHaveLength(1);
    expect(closes[0]).toMatchObject({ identifier: "REEA-1431", reason: "superseded" });
    expect(closes[0]?.supersededBy).toBe("REEA-Xcite");
  });

  it("closes a ticket for a lane that left the served window", () => {
    const { tickets, laneStates } = deriveLaneSurfacing(servedPayload());
    const closes = planTicketLifecycle(
      [{ id: "i3", identifier: "REEA-1500", title: laneTicketTitle("Bomai", 0.5) }],
      tickets.map((t) => ({ ...t, identifier: "REEA-1" })),
      laneStates,
    );
    expect(closes).toHaveLength(1);
    expect(closes[0]).toMatchObject({ identifier: "REEA-1500", reason: "no_evidence" });
  });


  it("never closes the reused ticket, even when its title was not normalised", () => {
    const { tickets, laneStates } = deriveLaneSurfacing(servedPayload());
    const current = tickets.map((t) => ({ ...t, id: `id-${t.merchant}`, identifier: `REEA-${t.merchant}` }));
    const closes = planTicketLifecycle(
      [
        {
          id: "id-Xcite",
          identifier: "REEA-Xcite",
          title: `${LANE_TICKET_PREFIX}Xcite — below its 95% floor today`,
        },
      ],
      current,
      laneStates,
    );
    expect(closes).toEqual([]);
  });

  it("finds a lane's open ticket whatever its condition wording", () => {
    const open = [
      { id: "a", identifier: "REEA-1431", title: `${LANE_TICKET_PREFIX}Xcite — below its 95% floor today` },
      { id: "b", identifier: "REEA-1677", title: laneTicketTitle("Next Store", 0.5) },
    ];
    expect(findOpenLaneTicket(open, "Xcite")?.identifier).toBe("REEA-1431");
    expect(findOpenLaneTicket(open, "Amazon.eg")).toBeNull();
  });

  it("leaves coverage/depth tickets alone", () => {
    const { tickets, laneStates } = deriveLaneSurfacing(servedPayload());
    const closes = planTicketLifecycle(
      [
        { id: "i4", identifier: "REEA-1600", title: "Shelf integrity breach — panadol en — coverage overstatement" },
        { id: "i5", identifier: "REEA-1601", title: "Shelf integrity breach — comparison_depth 2026-W48 — below 20%" },
      ],
      tickets.map((t) => ({ ...t, identifier: "REEA-1" })),
      laneStates,
    );
    // Those titles do not carry the lane prefix; only lane tickets are managed.
    expect(closes.map((c) => c.identifier)).toEqual([]);
  });
});
