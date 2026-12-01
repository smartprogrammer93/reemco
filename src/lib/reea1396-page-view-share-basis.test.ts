/**
 * REEA-1396 — measurement integrity: reconcile the page_view and share
 * counters and publish a basis-labelled CTR.
 *
 * W48 read `share_whatsapp` 170 against `shopper_serves` 24 while a share
 * click cannot happen without a page. The mechanism was a surface-coverage
 * defect: the page-view beacon was mounted on the results surface only, while
 * the share affordance is rendered on the product-detail page too, so every
 * PDP share click was a numerator-only increment; a bot-gate asymmetry (view
 * dropped, click kept) compounded it.
 *
 * Pins:
 * - AC-1: `product_view` is a type-only CTR event that stores no identifier,
 *   and it counts per ISO week as the product-detail half of the denominator.
 * - AC-2: `ctr_denominator_shopper` is the SUM of the two shopper page
 *   populations, and `offer_link_ctr_shopper` divides the clicks by it.
 * - AC-3: every week carries an explicit basis label naming the numerator, the
 *   denominator, the week and the served stamp, plus the 100-serve floor.
 * - AC-4: a null week states why it is null (below floor / no basis /
 *   straddling ship), and W48 carries the written reconciliation.
 */
import { describe, expect, it } from "vitest";
import { validateEvent } from "@/lib/events";
import type { FunnelEvent } from "@/lib/events";
import { emptyWeek, isoWeekKey, type WeekCountersMap } from "@/lib/metrics";
import {
  PRODUCT_VIEW_BEACON_SHIPPED_AT_MS,
  SHOPPER_CTR_DENOMINATOR_FLOOR,
  W48_BASIS_RECONCILIATION,
  ctrBasisCompleteForWeek,
  productViewsByWeek,
  weeklyResponse,
} from "@/app/api/metrics/weekly/route";

// A week that begins after BOTH page-view beacons shipped (page_view
// 2026-11-27, product_view 2026-11-29): 2026-W49 starts Monday 2026-11-30.
const WEEK_MS = Date.UTC(2026, 11, 2);
const WEEK = isoWeekKey(WEEK_MS);
const STRADDLING_WEEK = "2026-W48";

function pdpView(ts: string): FunnelEvent {
  return { id: `pv-${ts}-${Math.random()}`, ts, type: "product_view" };
}

function build(
  clicks: Record<string, number>,
  views: Record<string, number>,
  pdpViews: Record<string, number> = {},
  shares: Record<string, number> = {},
): Promise<Record<string, Record<string, unknown>>> {
  const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
  weeks[WEEK].searches = 4_000;
  return weeklyResponse(
    { weeks, source: "local", kvReadFailed: false },
    clicks,
    8,
    views,
    {},
    shares,
    pdpViews,
  )
    .json()
    .then((body) => (body as { weeks: Record<string, Record<string, unknown>> }).weeks);
}

describe("REEA-1396 AC-1 — product_view is a type-only CTR event", () => {
  it("accepts a bare product_view and stores only the type", () => {
    const res = validateEvent({ type: "product_view" });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.event).toEqual({ type: "product_view" });
  });

  it("strips every client-supplied property (no query, no id, no session)", () => {
    const res = validateEvent({
      type: "product_view",
      query: "iphone 15",
      queryId: "per-serve-random",
      item_id: "apple-iphone15",
      retailer: "Xcite",
    });
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.event).toEqual({ type: "product_view" });
  });

  it("counts product_view beacons per ISO week and nothing else", () => {
    const events: FunnelEvent[] = [
      pdpView(new Date(WEEK_MS).toISOString()),
      pdpView(new Date(WEEK_MS + 3_600_000).toISOString()),
      { id: "p1", ts: new Date(WEEK_MS).toISOString(), type: "page_view" },
      { id: "s1", ts: new Date(WEEK_MS).toISOString(), type: "share_whatsapp" },
      pdpView("not-a-date"),
    ];
    expect(productViewsByWeek(events)).toEqual({ [WEEK]: 2 });
  });

  it("knows the product-detail beacon's ship day", () => {
    expect(PRODUCT_VIEW_BEACON_SHIPPED_AT_MS).toBe(Date.UTC(2026, 10, 29));
    // W49 starts after both beacons shipped; W48 straddles them.
    expect(ctrBasisCompleteForWeek("2026-W49")).toBe(true);
    expect(ctrBasisCompleteForWeek(STRADDLING_WEEK)).toBe(false);
    expect(ctrBasisCompleteForWeek("not-a-week")).toBe(false);
  });
});

describe("REEA-1396 AC-2/AC-3 — the CTR denominator spans both surfaces and carries a basis label", () => {
  it("publishes the sum of the results and product-detail shopper pages as the denominator", async () => {
    const weeks = await build({ [WEEK]: 8 }, { [WEEK]: 120 }, { [WEEK]: 200 }, { [WEEK]: 30 });
    const w = weeks[WEEK];
    expect(w.shopper_serves).toBe(120);
    expect(w.shopper_pdp_views).toBe(200);
    expect(w.ctr_denominator_shopper).toBe(320);
    // AC-2/AC-4 — reproducible from the payload alone: clicks ÷ denominator.
    expect(w.offer_link_ctr_shopper).toBe(8 / 320);
    // The share counter is bounded by the same page population it now shares.
    expect(w.share_whatsapp).toBe(30);
    expect(w.share_whatsapp as number).toBeLessThan(w.ctr_denominator_shopper as number);
    const basis = w.offer_link_ctr_shopper_basis as Record<string, unknown>;
    expect(basis.week).toBe(WEEK);
    expect(basis.floor).toBe(SHOPPER_CTR_DENOMINATOR_FLOOR);
    expect(basis.published).toBe(true);
    expect(typeof basis.served_stamp).toBe("string");
    expect(basis.numerator as string).toContain("offer_link_clicks");
    expect(basis.numerator as string).toContain("item_clicked");
    expect(basis.denominator as string).toContain("page_view");
    expect(basis.denominator as string).toContain("product_view");
    expect(basis.population as string).toContain("page-view-ack");
    expect(w.offer_link_ctr_shopper_null_reason).toBeNull();
  });

  it("keeps the 100-serve floor: below it the ratio is null with the reason stated", async () => {
    const weeks = await build({ [WEEK]: 4 }, { [WEEK]: 40 }, { [WEEK]: 50 });
    const w = weeks[WEEK];
    expect(w.ctr_denominator_shopper).toBe(90);
    expect(w.offer_link_ctr_shopper).toBeNull();
    expect(w.offer_link_ctr_shopper_null_reason as string).toContain("below the 100-serve floor");
    expect((w.offer_link_ctr_shopper_basis as Record<string, unknown>).published).toBe(false);
  });

  it("is null, never 0%, when the week has no shopper page at all", async () => {
    const weeks = await build({ [WEEK]: 3 }, {}, {});
    const w = weeks[WEEK];
    expect(w.shopper_serves).toBe(0);
    expect(w.shopper_pdp_views).toBe(0);
    expect(w.ctr_denominator_shopper).toBe(0);
    expect(w.offer_link_ctr_shopper).toBeNull();
    expect(w.offer_link_ctr_shopper_null_reason as string).toContain("no shopper page counted");
  });

  it("never divides a full-week numerator by a partial-week denominator", async () => {
    const weeks: WeekCountersMap = { [STRADDLING_WEEK]: emptyWeek() };
    weeks[STRADDLING_WEEK].searches = 2_000;
    const body = (await weeklyResponse(
      { weeks, source: "local", kvReadFailed: false },
      { [STRADDLING_WEEK]: 170 },
      8,
      { [STRADDLING_WEEK]: 24 },
      {},
      { [STRADDLING_WEEK]: 400 },
      { [STRADDLING_WEEK]: 1_000 },
    ).json()) as { weeks: Record<string, Record<string, unknown>> };
    const w = body.weeks[STRADDLING_WEEK];
    expect(w.ctr_denominator_shopper).toBe(1_024);
    expect(w.offer_link_ctr_shopper).toBeNull();
    expect(w.offer_link_ctr_shopper_null_reason as string).toContain("partial basis");
  });
});

describe("REEA-1396 AC-4 — W48 is annotated, not silently dropped", () => {
  it("attaches the written reconciliation to the W48 basis label with the measured numbers", async () => {
    const weeks: WeekCountersMap = { [STRADDLING_WEEK]: emptyWeek() };
    weeks[STRADDLING_WEEK].searches = 60_529;
    const body = (await weeklyResponse(
      { weeks, source: "local", kvReadFailed: false },
      { [STRADDLING_WEEK]: 5 },
      8,
      { [STRADDLING_WEEK]: 24 },
      {},
      { [STRADDLING_WEEK]: 170 },
      {},
    ).json()) as {
      weeks: Record<string, Record<string, unknown>>;
      methodology: Record<string, string>;
    };
    const w = body.weeks[STRADDLING_WEEK];
    const basis = w.offer_link_ctr_shopper_basis as Record<string, unknown>;
    expect(basis.note).toBe(W48_BASIS_RECONCILIATION);
    const note = basis.note as string;
    // The numbers the ticket asks for, on the wire.
    expect(note).toContain("share_whatsapp 170");
    expect(note).toContain("shopper_serves 24");
    expect(note).toContain("offer_link_clicks 5");
    // The named mechanism, not a guess.
    expect(note).toContain("results surface only");
    expect(note).toContain("product-detail page");
    // And it states the fix + why W48 stays null.
    expect(note).toContain("gated on a counted page view");
    expect(note).toContain("W48 stays null");
    // The payload-level methodology carries the same reconciliation.
    expect(body.methodology.ctr_basis_reconciliation).toBe(W48_BASIS_RECONCILIATION);
    expect(body.methodology.ctr_shopper).toContain("product_view");
    expect(body.methodology.ctr_shopper).toContain("page-view-ack");
    expect(body.methodology.share_whatsapp).toContain("COUNTED ONLY ON A COUNTED PAGE VIEW");
  });

  it("only stamps the W48 note on the W48 week", async () => {
    const weeks = await build({ [WEEK]: 1 }, { [WEEK]: 150 });
    const basis = weeks[WEEK].offer_link_ctr_shopper_basis as Record<string, unknown>;
    expect(basis.note).toBeNull();
  });
});

/**
 * REEA-1396 — the PM sign-off condition: W48 must appear as an explicit null
 * row in `.weeks`, not only as methodology text. The served counter store has
 * no W48 record, so the row is built from the CTR basis alone and must say so
 * (`counters_recorded: false`), never present absent counters as zeros.
 */
describe("REEA-1396 AC-4 — W48 is an explicit null row in .weeks", () => {
  async function body(
    stored: WeekCountersMap,
    windowWeeks: number,
    clicks: Record<string, number> = {},
    views: Record<string, number> = {},
    shares: Record<string, number> = {},
    pdpViews: Record<string, number> = {},
  ): Promise<{ weeks: Record<string, Record<string, unknown>> }> {
    return (await weeklyResponse(
      { weeks: stored, source: "local", kvReadFailed: false },
      clicks,
      windowWeeks,
      views,
      {},
      shares,
      pdpViews,
    ).json()) as { weeks: Record<string, Record<string, unknown>> };
  }

  function w49Only(): WeekCountersMap {
    const stored: WeekCountersMap = { [WEEK]: emptyWeek() };
    stored[WEEK].searches = 4_000;
    return stored;
  }

  it("publishes the reconciliation row when the counter store holds no W48 record", async () => {
    const payload = await body(
      w49Only(),
      2,
      { [STRADDLING_WEEK]: 5 },
      { [STRADDLING_WEEK]: 24 },
      { [STRADDLING_WEEK]: 170 },
    );
    const w = payload.weeks[STRADDLING_WEEK];
    expect(w).toBeTruthy();
    // The row exists for the reconciliation, not because counters were recorded.
    expect(w.counters_recorded).toBe(false);
    expect(w.note as string).toContain("ABSENT rather than zero");
    // The ticket's measured numbers, reproducible from the payload.
    expect(w.offer_link_clicks).toBe(5);
    expect(w.shopper_serves).toBe(24);
    // The event store retained no W48 product_view row: null, never a fake 0.
    expect(w.shopper_pdp_views).toBeNull();
    expect(w.ctr_denominator_shopper).toBe(24);
    expect(w.share_whatsapp).toBe(170);
    // Straddling both beacon ship days: the ratio stays null, with the reason.
    expect(w.offer_link_ctr_shopper).toBeNull();
    expect(w.offer_link_ctr_shopper_null_reason as string).toContain("partial basis");
    const basis = w.offer_link_ctr_shopper_basis as Record<string, unknown>;
    expect(basis.note).toBe(W48_BASIS_RECONCILIATION);
    expect(basis.published).toBe(false);
    expect(basis.floor).toBe(SHOPPER_CTR_DENOMINATOR_FLOOR);
    expect(typeof basis.served_stamp).toBe("string");
  });

  it("does not fabricate basis integers the event store does not retain", async () => {
    // No W48 event rows at all: the integers are null (not recorded), never 0.
    const payload = await body(w49Only(), 2);
    const w = payload.weeks[STRADDLING_WEEK];
    expect(w.offer_link_clicks).toBeNull();
    expect(w.shopper_serves).toBeNull();
    expect(w.shopper_pdp_views).toBeNull();
    expect(w.ctr_denominator_shopper).toBeNull();
    expect(w.share_whatsapp).toBeNull();
    expect(w.offer_link_ctr_shopper).toBeNull();
    expect(w.offer_link_ctr_shopper_null_reason as string).toContain("partial basis");
    expect((w.offer_link_ctr_shopper_basis as Record<string, unknown>).note).toBe(
      W48_BASIS_RECONCILIATION,
    );
  });

  it("omits the row when the claimed window starts after W48", async () => {
    const payload = await body(w49Only(), 1);
    expect(payload.weeks[STRADDLING_WEEK]).toBeUndefined();
    expect(Object.keys(payload.weeks)).toEqual([WEEK]);
  });

  it("does not duplicate the row when the store already holds W48", async () => {
    const stored: WeekCountersMap = { [STRADDLING_WEEK]: emptyWeek(), [WEEK]: emptyWeek() };
    stored[STRADDLING_WEEK].searches = 60_529;
    stored[WEEK].searches = 4_000;
    const payload = await body(stored, 2);
    expect(payload.weeks[STRADDLING_WEEK].counters_recorded).toBeUndefined();
    expect(payload.weeks[STRADDLING_WEEK].searches).toBe(60_529);
  });

  it("keeps an empty store empty (REEA-996/REEA-807 contract)", async () => {
    const payload = await body({}, 8);
    expect(payload.weeks).toEqual({});
  });

  it("lists the window in ISO-week order", async () => {
    const payload = await body(w49Only(), 2);
    expect(Object.keys(payload.weeks)).toEqual([STRADDLING_WEEK, WEEK]);
  });
});
