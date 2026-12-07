/**
 * Price history read for the PDP chart (plan §5.3 item 3, 30/90/365 days).
 *
 * Every point is an observation Reemco made itself. The series is the lowest
 * price we observed at each observation event, built as-of that event: an
 * offer contributes its last observed price and drops out when it was observed
 * out of stock. Nothing is interpolated and no trend is invented.
 *
 * The guidance verdict is deterministic and stated in the docs so the chart
 * and the sentence can never disagree: it compares the current lowest fresh
 * listed price with the observed 90-day minimum and median.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { filsToKwd3, kwd3ToFils } from "@/lib/catalog/kwd";
import { HISTORY_COLLECTING_DAYS, type CatalogHistorySummary } from "@/lib/catalog/product-read";

export const HISTORY_WINDOWS = [30, 90, 365] as const;
export type HistoryWindowDays = (typeof HISTORY_WINDOWS)[number];

export type BuyGuidance = "good" | "fair" | "high" | "unknown";

export interface HistoryPoint {
  observedAt: string;
  priceKwd: string;
  retailerSlug: string;
  retailerName: string;
}

export interface HistoryWindow {
  days: HistoryWindowDays;
  points: HistoryPoint[];
  minKwd: string | null;
  maxKwd: string | null;
  /** Mean of the plotted points (the chart's average line). */
  averageKwd: string | null;
}

export interface PriceHistoryRead {
  productId: string;
  /** Lowest listed price among fresh, in-stock offers right now. */
  currentLowestKwd: string | null;
  windows: HistoryWindow[];
  summary: CatalogHistorySummary;
  guidance: {
    verdict: BuyGuidance;
    /** Percent the current price sits above the observed 90-day minimum. */
    currentVsMinPercent: number | null;
    /** Percent the current price sits above the observed 90-day median. */
    currentVsMedianPercent: number | null;
  };
}

interface ObservationRow {
  offer_id: string;
  retailer_slug: string;
  retailer_name: string;
  price_kwd: string;
  in_stock: boolean;
  observed_at: Date | string;
}

function isoOf(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round((sorted[middle - 1] + sorted[middle]) / 2)
    : sorted[middle];
}

/**
 * Build the product-level lowest-price series for one window from the
 * observations in it: replay the events in time order, keep each offer's last
 * observed state, and record the lowest in-stock price whenever it changes.
 */
function buildSeries(observations: ObservationRow[], windowStart: number): HistoryPoint[] {
  const state = new Map<string, { priceFils: number; inStock: boolean; slug: string; name: string }>();
  const points: HistoryPoint[] = [];
  let lastValue: number | null = null;

  const ordered = [...observations].sort((a, b) => isoOf(a.observed_at).localeCompare(isoOf(b.observed_at)));
  for (const observation of ordered) {
    const observedAt = isoOf(observation.observed_at);
    if (new Date(observedAt).getTime() < windowStart) continue;
    state.set(observation.offer_id, {
      priceFils: kwd3ToFils(observation.price_kwd),
      inStock: observation.in_stock,
      slug: observation.retailer_slug,
      name: observation.retailer_name,
    });
    let lowest: { fils: number; slug: string; name: string } | null = null;
    for (const offer of state.values()) {
      if (!offer.inStock) continue;
      if (!lowest || offer.priceFils < lowest.fils) {
        lowest = { fils: offer.priceFils, slug: offer.slug, name: offer.name };
      }
    }
    if (!lowest) continue;
    if (lowest.fils === lastValue) continue;
    lastValue = lowest.fils;
    points.push({
      observedAt,
      priceKwd: filsToKwd3(lowest.fils),
      retailerSlug: lowest.slug,
      retailerName: lowest.name,
    });
  }
  return points;
}

function windowOf(points: HistoryPoint[], days: HistoryWindowDays): HistoryWindow {
  const fils = points.map((point) => kwd3ToFils(point.priceKwd));
  if (fils.length === 0) {
    return { days, points, minKwd: null, maxKwd: null, averageKwd: null };
  }
  const average = Math.round(fils.reduce((sum, value) => sum + value, 0) / fils.length);
  return {
    days,
    points,
    minKwd: filsToKwd3(Math.min(...fils)),
    maxKwd: filsToKwd3(Math.max(...fils)),
    averageKwd: filsToKwd3(average),
  };
}

/** Read the chart data and the buy guidance for one product. */
export async function readPriceHistory(
  db: CatalogDb,
  productId: string,
  options: { now: Date },
): Promise<PriceHistoryRead> {
  const longest = HISTORY_WINDOWS[HISTORY_WINDOWS.length - 1];
  const { rows } = await db.query<ObservationRow>(
    `select ph.offer_id, r.slug as retailer_slug, r.name as retailer_name,
            ph.price_kwd::text as price_kwd, ph.in_stock, ph.observed_at
       from price_history ph
       join retailers r on r.id = ph.retailer_id
        and r.enabled and r.country = 'KW' and r.currency = 'KWD'
      where ph.product_id = $1
        and ph.price_available
        and ph.observed_at <= $2::timestamptz
        and ph.observed_at > $2::timestamptz - make_interval(days => $3::int)
      order by ph.observed_at asc`,
    [productId, options.now.toISOString(), longest],
  );

  const summary = await db.query<{
    first_observed_at: Date | string | null;
    last_observed_at: Date | string | null;
    observation_count: number;
  }>(
    `select min(ph.observed_at) as first_observed_at,
            max(ph.observed_at) as last_observed_at,
            count(*)::int as observation_count
       from price_history ph
       join retailers r on r.id = ph.retailer_id
        and r.enabled and r.country = 'KW' and r.currency = 'KWD'
      where ph.product_id = $1
        and ph.price_available`,
    [productId],
  );
  const summaryRow = summary.rows[0];
  const firstObservedAt = summaryRow?.first_observed_at ? isoOf(summaryRow.first_observed_at) : null;
  const historyDays =
    firstObservedAt == null
      ? null
      : Math.floor((options.now.getTime() - new Date(firstObservedAt).getTime()) / (24 * 60 * 60 * 1000));
  const history: CatalogHistorySummary = {
    firstObservedAt,
    lastObservedAt: summaryRow?.last_observed_at ? isoOf(summaryRow.last_observed_at) : null,
    observationCount: summaryRow?.observation_count ?? 0,
    days: historyDays,
    collecting: historyDays == null || historyDays < HISTORY_COLLECTING_DAYS,
  };

  const windows = HISTORY_WINDOWS.map((days) =>
    windowOf(
      buildSeries(rows, options.now.getTime() - days * 24 * 60 * 60 * 1000),
      days,
    ),
  );

  const current = await db.query<{ lowest: string | null }>(
    `select min(o.price_kwd)::text as lowest
       from offers o
       join retailers r on r.id = o.retailer_id
        and r.enabled and r.country = 'KW' and r.currency = 'KWD'
      where o.product_id = $1
        and o.in_stock
        and o.price_available
        and o.fetched_at > $2::timestamptz - make_interval(hours => 48)`,
    [productId, options.now.toISOString()],
  );
  const currentLowestKwd = current.rows[0]?.lowest ?? null;

  return {
    productId,
    currentLowestKwd,
    windows,
    summary: history,
    guidance: guidanceOf(currentLowestKwd, windows.find((window) => window.days === 90) ?? null, history),
  };
}

/**
 * The one guidance formula. `good` means the current price is within 2 % of
 * the lowest price we observed in 90 days; `fair` means at or below the
 * observed median; `high` means above it. No verdict until there are 14 days
 * of history.
 */
function guidanceOf(
  currentKwd: string | null,
  ninetyDay: HistoryWindow | null,
  history: CatalogHistorySummary,
): PriceHistoryRead["guidance"] {
  if (history.collecting || currentKwd == null || ninetyDay?.minKwd == null || ninetyDay.averageKwd == null) {
    return { verdict: "unknown", currentVsMinPercent: null, currentVsMedianPercent: null };
  }
  const currentFils = kwd3ToFils(currentKwd);
  const minFils = kwd3ToFils(ninetyDay.minKwd);
  const pointsFils = ninetyDay.points.map((point) => kwd3ToFils(point.priceKwd));
  const medianFils = medianOf(pointsFils);
  const vsMin = minFils > 0 ? Math.round(((currentFils - minFils) / minFils) * 100) : null;
  const vsMedian =
    medianFils != null && medianFils > 0
      ? Math.round(((currentFils - medianFils) / medianFils) * 100)
      : null;

  const verdict: BuyGuidance =
    currentFils <= minFils * 1.02 ? "good" : medianFils != null && currentFils <= medianFils ? "fair" : "high";
  return { verdict, currentVsMinPercent: vsMin, currentVsMedianPercent: vsMedian };
}
