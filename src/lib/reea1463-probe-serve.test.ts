/**
 * REEA-1463 — probe-serve pollution: the weekly query Pareto and the
 * zero-offer numerator are shopper reads, and a labelled probe is not demand.
 *
 * This is the smallest proving check for the change:
 *  - the explicit label predicate reads the documented header/param only;
 *  - a probe serve increments `probe_serves`, not `zero_offer_searches`, and
 *    bot precedence keeps the two counters disjoint;
 *  - the legacy pre-label probe shape is removed from the published Pareto
 *    without rewriting the stored map;
 *  - the weekly payload publishes `probe_serves` / `probe_serves_pct` and a
 *    reconciliation that includes it, plus the corrected Pareto basis;
 *  - the methodology states the identification contract on the wire.
 */
import { describe, expect, it } from "vitest";
import {
  PROBE_HEADER,
  PROBE_QUERY_PARAM,
  isProbeLabel,
  isProbeRequest,
} from "@/lib/probe";
import {
  applySearchOutcome,
  emptyWeek,
  isoWeekKey,
  normalizeWeek,
  type WeekCountersMap,
} from "@/lib/metrics";
import {
  filterLegacyProbeTerms,
  foldQueryTerm,
  type QueryTermsMap,
  type WeekQueryTerms,
} from "@/lib/query-terms";
import {
  trafficReconciliation,
  weeklyResponse,
} from "@/app/api/metrics/weekly/route";

const WEEK_MS = Date.UTC(2026, 11, 2); // 2026-W49
const WEEK = isoWeekKey(WEEK_MS);

function headers(map: Record<string, string>): Pick<Headers, "get"> {
  return {
    get(name: string) {
      return map[name.toLowerCase()] ?? null;
    },
  };
}

describe("REEA-1463 — probe identification is explicit, never a UA guess", () => {
  it("accepts the documented header values and the reserved query parameter", () => {
    expect(isProbeLabel("1")).toBe(true);
    expect(isProbeLabel("true")).toBe(true);
    expect(isProbeLabel(" YES ")).toBe(true);
    expect(isProbeLabel("0")).toBe(false);
    expect(isProbeLabel("")).toBe(false);
    expect(isProbeLabel(null)).toBe(false);
    expect(isProbeRequest(headers({ [PROBE_HEADER]: "1" }))).toBe(true);
    expect(isProbeRequest(headers({}), "1")).toBe(true);
    expect(isProbeRequest(headers({}), ["1"])).toBe(true);
    expect(isProbeRequest(headers({ "user-agent": "Mozilla/5.0" }))).toBe(false);
    // The reserved parameter name is the one the page reads.
    expect(PROBE_QUERY_PARAM).toBe("probe");
  });
});

describe("REEA-1463 — probe serves are folded out of shopper demand", () => {
  it("a labelled probe increments probe_serves, not the zero-offer numerator", () => {
    const weeks: WeekCountersMap = {};
    applySearchOutcome(weeks, WEEK, {
      zeroOffers: true,
      offersByRetailer: {},
      serveOutcome: "full",
      serveLatencyMs: 900,
      probeServe: true,
    });
    const w = weeks[WEEK];
    expect(w.searches).toBe(1);
    expect(w.probe_serves).toBe(1);
    expect(w.bot_serves).toBe(0);
    expect(w.zero_offer_searches).toBe(0);
  });

  it("bot precedence keeps the counters disjoint when a probe also has a bot UA", () => {
    const weeks: WeekCountersMap = {};
    applySearchOutcome(weeks, WEEK, {
      zeroOffers: true,
      offersByRetailer: {},
      serveOutcome: "full",
      serveLatencyMs: 900,
      botServe: true,
      probeServe: true,
    });
    const w = weeks[WEEK];
    expect(w.bot_serves).toBe(1);
    expect(w.probe_serves).toBe(0);
    expect(w.zero_offer_searches).toBe(0);
  });

  it("a normal shopper zero-offer serve still increments the numerator", () => {
    const weeks: WeekCountersMap = {};
    applySearchOutcome(weeks, WEEK, {
      zeroOffers: true,
      offersByRetailer: {},
      serveOutcome: "full",
      serveLatencyMs: 900,
    });
    expect(weeks[WEEK].zero_offer_searches).toBe(1);
    expect(weeks[WEEK].probe_serves).toBe(0);
  });

  it("normalizeWeek clamps a hostile probe count to the non-bot population", () => {
    const w = emptyWeek();
    w.searches = 10;
    w.bot_serves = 6;
    w.probe_serves = 99;
    normalizeWeek(w);
    expect(w.probe_serves).toBe(4);
  });
});

describe("REEA-1463 — legacy probe terms are excluded at read time", () => {
  it("removes the documented pre-label shape and reports the audit totals", () => {
    const map: WeekQueryTerms = {};
    foldQueryTerm(map, "sony", { zeroOffer: true });
    foldQueryTerm(map, "f1796002588522-2", { zeroOffer: true });
    foldQueryTerm(map, "g1796002651744-3", { zeroOffer: true });
    const filtered = filterLegacyProbeTerms(map);
    expect(Object.keys(filtered.terms)).toEqual(["sony"]);
    expect(filtered.excludedRows).toBe(2);
    expect(filtered.excludedServes).toBe(2);
    expect(filtered.excludedZeroOffers).toBe(2);
    // The stored map is not mutated.
    expect(Object.keys(map)).toHaveLength(3);
  });

  it("does not remove a real term that merely contains digits", () => {
    const map: WeekQueryTerms = {};
    foldQueryTerm(map, "iphone 15");
    foldQueryTerm(map, "sony wf-1000xm5");
    const filtered = filterLegacyProbeTerms(map);
    expect(Object.keys(filtered.terms).sort()).toEqual(["iphone 15", "sony wf-1000xm5"]);
    expect(filtered.excludedRows).toBe(0);
  });
});

describe("REEA-1463 — the weekly payload is auditable and corrected", () => {
  it("publishes probe_serves beside bot/shopper, reconciles, and filters the Pareto", async () => {
    const weeks: WeekCountersMap = { [WEEK]: emptyWeek() };
    weeks[WEEK].searches = 100;
    weeks[WEEK].bot_serves = 40;
    weeks[WEEK].probe_serves = 5;
    weeks[WEEK].zero_offer_searches = 3;
    const terms: QueryTermsMap = {
      [WEEK]: {
        sony: { count: 20, zero_offer: 2, filtered_empty: 0 },
        "f1796002588522-2": { count: 10, zero_offer: 10, filtered_empty: 0 },
      },
    };
    const res = weeklyResponse(
      { weeks, source: "local", kvReadFailed: false },
      {},
      8,
      { [WEEK]: 10 },
      terms,
    );
    const body = (await res.json()) as {
      weeks: Record<string, Record<string, unknown>>;
      methodology: Record<string, string>;
    };
    const w = body.weeks[WEEK];
    // 5 stored labelled probes + 10 legacy Pareto probes removed at read time.
    expect(w.probe_serves).toBe(15);
    expect(w.probe_serves_pct).toBe(15);
    const basis = w.probe_serves_basis as Record<string, unknown>;
    expect(basis.stored_counter).toBe(5);
    expect(basis.legacy_probe_serves_excluded).toBe(10);
    expect(basis.legacy_probe_rows_excluded).toBe(1);
    expect(basis.total).toBe(15);
    // Reconciliation includes the probe term and stays arithmetic.
    const rec = w.traffic_reconciliation as Record<string, number | string>;
    expect(rec.bot_serves).toBe(40);
    expect(rec.probe_serves).toBe(15);
    expect(rec.shopper_serves).toBe(10);
    expect(rec.unexplained).toBe(35);
    expect((rec.bot_serves as number) + (rec.probe_serves as number) + (rec.shopper_serves as number) + (rec.unexplained as number)).toBe(
      rec.searches,
    );
    expect(rec.formula).toContain("probe_serves");
    // The published Pareto has no legacy probe row and states its basis.
    const rows = w.top_queries as { term: string; count: number; zero_offer: number }[];
    expect(rows.map((r) => r.term)).toEqual(["sony"]);
    const pareto = w.top_queries_basis as Record<string, unknown>;
    expect(pareto.rows).toBe(1);
    expect(pareto.serves).toBe(20);
    expect(pareto.zero_offer_serves).toBe(2);
    expect(pareto.zero_offer_rate).toBe(0.1);
    expect(pareto.legacy_probe_rows_excluded).toBe(1);
    expect(pareto.legacy_probe_serves_excluded).toBe(10);
    // The zero-offer field states the corrected basis.
    const zeroBasis = w.zero_offer_searches_basis as Record<string, unknown>;
    expect(zeroBasis.excluded_probe_serves).toBe(15);
    expect(zeroBasis.pareto_zero_offer_serves).toBe(2);
    // Methodology names the explicit contract and the legacy filter.
    expect(body.methodology.probe_identification).toContain("X-Reemco-Probe: 1");
    expect(body.methodology.probe_identification).toContain("NEVER A UA GUESS");
    expect(body.methodology.top_queries).toContain("explicit probe serves");
    expect(body.methodology.traffic_reconciliation).toContain("probe_serves");
  });

  it("clamps a hostile blob so probe + bot + shopper + unexplained cannot invert", () => {
    const rec = trafficReconciliation(10, 20, 30, 40);
    expect(rec.bot_serves).toBe(10);
    expect(rec.probe_serves).toBe(0);
    expect(rec.shopper_serves).toBe(0);
    expect(rec.unexplained).toBe(0);
    expect(
      rec.bot_serves + rec.probe_serves + rec.shopper_serves + rec.unexplained,
    ).toBe(rec.searches);
  });
});
