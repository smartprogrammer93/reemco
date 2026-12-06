/**
 * Recovery Plan §5.4 — CTR per retailer from the `/go/<offer>` click-out log.
 *
 * Numerator: server-logged `offer_click` rows (lib/events.ts) written by the
 * redirect route. Denominator: `offers_by_retailer` for the SAME ISO week —
 * the offers the retailer's lane returned on cold-collection serves (the
 * build's own counter). Both are aggregate integers: no shopper, session or
 * query id is involved, and no new counter is introduced.
 *
 * What the ratio is, precisely: click-outs per offer the retailer returned in
 * that week — an offer-level CTR, NOT the page-view-basis shopper CTR the
 * weekly payload publishes separately. A warm memo serve reuses a snapshot
 * and does not re-count `offers_by_retailer`, so the denominator is the
 * cold-serve offer population; the block says so.
 *
 * A null rate (zero denominator) is reported as null, never 0%.
 */
import type { FunnelEvent } from "@/lib/events";
import { isoWeekKey } from "@/lib/metrics";

export const MAX_CTR_ROWS = 48;

export interface RetailerCtrRow {
  retailer: string;
  clicks: number;
  offers: number;
  /** clicks ÷ offers; null when the retailer served zero offers that week. */
  ctr: number | null;
}

export interface RetailerCtrBlock {
  week: string;
  partial_week: boolean;
  served_stamp: string;
  basis: {
    numerator: string;
    denominator: string;
    exclusions: string;
    sample: { retailers: number; clicks: number; offers: number };
    note: string;
  };
  rows: RetailerCtrRow[];
}

/** Click-out counts per ISO week and retailer from the anonymous event store. */
export function goClicksByWeek(
  events: readonly FunnelEvent[],
): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {};
  for (const event of events) {
    if (event.type !== "offer_click") continue;
    const retailer = typeof event.retailer === "string" ? event.retailer.trim() : "";
    if (retailer === "") continue;
    const ms = Date.parse(event.ts);
    if (!Number.isFinite(ms)) continue;
    const week = isoWeekKey(ms);
    const byRetailer = (out[week] ??= {});
    byRetailer[retailer] = (byRetailer[retailer] ?? 0) + 1;
  }
  return out;
}

/**
 * One week's per-retailer CTR block. `offersByRetailer` is the week record's
 * counter; `clicks` is that week's `offer_click` fold. `nowMs` decides the
 * partial-week flag (the current ISO week has not closed).
 */
export function retailerCtrBlock(
  week: string,
  offersByRetailer: Readonly<Record<string, number>>,
  clicks: Readonly<Record<string, number>>,
  servedStamp: string,
  nowMs: number,
): RetailerCtrBlock {
  const retailers = new Set<string>([
    ...Object.keys(offersByRetailer ?? {}),
    ...Object.keys(clicks ?? {}),
  ]);
  const rows: RetailerCtrRow[] = [];
  let totalClicks = 0;
  let totalOffers = 0;
  for (const retailer of retailers) {
    const c = Math.max(0, Math.trunc(Number(clicks?.[retailer] ?? 0)));
    const o = Math.max(0, Math.trunc(Number(offersByRetailer?.[retailer] ?? 0)));
    if (c === 0 && o === 0) continue;
    totalClicks += c;
    totalOffers += o;
    rows.push({ retailer, clicks: c, offers: o, ctr: o > 0 ? c / o : null });
  }
  rows.sort((a, b) => b.offers - a.offers || a.retailer.localeCompare(b.retailer));
  return {
    week,
    partial_week: isoWeekKey(nowMs) === week,
    served_stamp: servedStamp,
    basis: {
      numerator:
        "server-logged /go/<offer> click-outs (anonymous `offer_click` rows: retailer only, no URL/query/id stored)",
      denominator:
        "offers_by_retailer[retailer] for the same ISO week — offers the retailer's lane returned on cold-collection serves; a warm memo serve reuses a snapshot and does not re-count, so this is the cold-serve offer population",
      exclusions:
        "bot User-Agents and explicit synthetic probes (`X-Reemco-Probe: 1` / `?probe=1`) redirect but are not logged; `?probe=human` is a real person and counts",
      sample: {
        retailers: rows.length,
        clicks: totalClicks,
        offers: totalOffers,
      },
      note:
        "ctr = clicks ÷ offers. A null rate means the retailer served zero offers that week (0/0 is unknown, never 0%). This is click-through per returned offer, not the page-view-basis shopper CTR the payload publishes separately.",
    },
    rows: rows.slice(0, MAX_CTR_ROWS),
  };
}
