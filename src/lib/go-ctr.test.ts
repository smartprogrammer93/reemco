import { describe, expect, it } from "vitest";
import type { FunnelEvent } from "@/lib/events";
import { goClicksByWeek, retailerCtrBlock } from "@/lib/go-ctr";

function click(ts: string, retailer: string): FunnelEvent {
  return { id: `${retailer}-${ts}`, ts, type: "offer_click", retailer };
}

describe("per-retailer click-out CTR (Recovery Plan §5.4)", () => {
  it("folds server-logged click-outs into ISO weeks and retailers", () => {
    const events = [
      click("2026-12-01T10:00:00Z", "Xcite"),
      click("2026-12-01T11:00:00Z", "Xcite"),
      click("2026-12-02T09:00:00Z", "Wibi"),
      { id: "p", ts: "2026-12-01T10:00:00Z", type: "page_view" as const },
      { id: "i", ts: "2026-12-01T10:00:00Z", type: "item_clicked" as const, rank: 0, item_id: "x", outbound_url: "https://www.xcite.com/p" },
    ];
    const byWeek = goClicksByWeek(events);
    expect(Object.keys(byWeek)).toEqual(["2026-W49"]);
    expect(byWeek["2026-W49"]).toEqual({ Xcite: 2, Wibi: 1 });
  });

  it("publishes clicks ÷ offers per retailer, null on a zero denominator", () => {
    const block = retailerCtrBlock(
      "2026-W49",
      { Xcite: 1000, Wibi: 500, Eureka: 0 },
      { Xcite: 4, Wibi: 1, Nest: 2 },
      "abc1234",
      Date.parse("2026-12-02T00:00:00Z"),
    );
    expect(block.week).toBe("2026-W49");
    expect(block.partial_week).toBe(true);
    expect(block.served_stamp).toBe("abc1234");
    expect(block.rows.map((r) => r.retailer)).toEqual(["Xcite", "Wibi", "Nest"]);
    expect(block.rows[0]).toMatchObject({ clicks: 4, offers: 1000, ctr: 0.004 });
    // A retailer with clicks but no recorded offers is visible with a null rate.
    expect(block.rows.find((r) => r.retailer === "Nest")?.ctr).toBeNull();
    expect(block.basis.sample).toEqual({ retailers: 3, clicks: 7, offers: 1500 });
    expect(block.basis.numerator).toContain("/go/<offer>");
    expect(block.basis.exclusions).toContain("probe=1");
  });

  it("marks a closed week as not partial", () => {
    const block = retailerCtrBlock(
      "2026-W48",
      { Xcite: 10 },
      {},
      "abc1234",
      Date.parse("2026-12-02T00:00:00Z"),
    );
    expect(block.partial_week).toBe(false);
    expect(block.rows[0].ctr).toBe(0);
  });
});
