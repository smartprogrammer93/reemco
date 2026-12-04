/**
 * REEA-1623 — the counter-coverage contract from REEA-1621: any counter a
 * release AC may read must publish, on the wire, the UTC day the counter
 * shipped, the coverage window it was measured over, and an explicit
 * `partial` flag (with a reason). A reader must never have to infer a complete
 * read from the absence of a warning.
 *
 * This module is pure (no I/O, no React, no node built-ins) so both the
 * weekly-metrics route and the tests can build the same coverage metadata from
 * the same inputs. It deliberately does not read the clock itself: callers pass
 * `nowMs`, and the route captures one clock reading per response so every
 * counter block on a payload describes the same instant.
 *
 * Semantics:
 *  - `coverage_window` is the ISO week's seven UTC days (`start` = Monday,
 *    `end` = Sunday). `days_covered` counts days that have begun AND are on/after
 *    the counter ship date; `days_missing` is the remainder.
 *  - `week_closed` is true only once the last UTC day of the week has closed
 *    (i.e. at 00:00 UTC on the following Monday). An in-progress week is never
 *    complete, even when every recorded day so far is post-ship.
 *  - `partial` is true when the week is in progress, when any of its days
 *    predates the counter, or when the ship day itself falls inside the week
 *    (that UTC day carries only post-ship serves). `partial_reason` names the
 *    exact condition. A completed week fully after the ship date is the only
 *    complete read.
 */

const DAY_MS = 86_400_000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface CoverageWindow {
  /** First UTC day of the ISO week (Monday). */
  start: string;
  /** Last UTC day of the ISO week (Sunday). */
  end: string;
  /** UTC days of the week that have begun and are on/after the ship date. */
  days_covered: number;
  /** UTC days of the week not covered by the counter. */
  days_missing: number;
}

export interface CounterCoverageMetadata {
  /** UTC date the counter shipped ("YYYY-MM-DD"). */
  counter_shipped_at: string;
  coverage_window: CoverageWindow;
  /** True only after the week's last UTC day has closed. */
  week_closed: boolean;
  partial: boolean;
  partial_reason: string | null;
}

export interface CounterCoverageInput {
  /** ISO week key ("2026-W49"). */
  week: string;
  /** UTC date the counter shipped ("YYYY-MM-DD"). */
  shippedAt: string;
  /** Clock reading for this response; defaults to the current time. */
  nowMs?: number;
  /** Optional counter label used only in the reason text. */
  counterLabel?: string;
}

function utcDayStart(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
}

function isoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

/** Monday 00:00 UTC of an ISO week key, or null when the key is unparseable. */
export function isoWeekBounds(
  week: string,
): { startMs: number; endMs: number; start: string; end: string } | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(week);
  if (!m) return null;
  const year = Number(m[1]);
  const weekNo = Number(m[2]);
  if (!Number.isFinite(year) || weekNo < 1 || weekNo > 53) return null;
  const jan4 = Date.UTC(year, 0, 4);
  const jan4Day = new Date(jan4).getUTCDay() || 7; // Mon=1 … Sun=7
  const week1Monday = jan4 - (jan4Day - 1) * DAY_MS;
  const startMs = week1Monday + (weekNo - 1) * 7 * DAY_MS;
  return {
    startMs,
    endMs: startMs + 6 * DAY_MS,
    start: isoDate(startMs),
    end: isoDate(startMs + 6 * DAY_MS),
  };
}

function shipDayMs(shippedAt: string): number | null {
  if (!DATE_RE.test(shippedAt)) return null;
  const ms = Date.parse(`${shippedAt}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Build the coverage metadata for one counter on one ISO week. The caller
 * supplies the counter's one-time ship date (a build fact that must not move
 * when the box redeploys the same commit) and a single clock reading.
 */
export function counterCoverageMetadata(
  input: CounterCoverageInput,
): CounterCoverageMetadata {
  const nowMs = input.nowMs ?? Date.now();
  const bounds = isoWeekBounds(input.week);
  const shipMs = shipDayMs(input.shippedAt);
  const label = input.counterLabel ? `${input.counterLabel} ` : "";
  if (bounds === null || shipMs === null) {
    return {
      counter_shipped_at: input.shippedAt,
      coverage_window: {
        start: bounds?.start ?? "",
        end: bounds?.end ?? "",
        days_covered: 0,
        days_missing: 7,
      },
      week_closed: false,
      partial: true,
      partial_reason: `partial coverage: ${label}cannot resolve the ISO week ${input.week} or its ship date ${input.shippedAt}`,
    };
  }

  const todayMs = utcDayStart(nowMs);
  const lastDayClosedMs = bounds.startMs + 7 * DAY_MS;
  const weekClosed = nowMs >= lastDayClosedMs;
  const weekStarted = todayMs >= bounds.startMs;

  let covered = 0;
  let preShipDays = 0;
  for (let i = 0; i < 7; i += 1) {
    const dayMs = bounds.startMs + i * DAY_MS;
    if (dayMs < shipMs) preShipDays += 1;
    if (dayMs >= shipMs && dayMs <= todayMs) covered += 1;
  }
  const missing = 7 - covered;
  const shipDayInWeek = shipMs >= bounds.startMs && shipMs <= bounds.endMs;

  const reasons: string[] = [];
  if (!weekStarted) {
    reasons.push(
      `ISO week ${input.week} has not begun: 0 of 7 UTC days have started`,
    );
  }
  if (shipDayInWeek) {
    reasons.push(
      `${label}shipped ${input.shippedAt}, a UTC day inside ISO week ${input.week}; that day carries only post-ship serves, so the week aggregate is partial`,
    );
  } else if (preShipDays > 0) {
    reasons.push(
      `${label}shipped ${input.shippedAt}, after ISO week ${input.week} began; ${preShipDays} of the week's 7 UTC days predate the counter`,
    );
  }
  if (!weekClosed && weekStarted) {
    reasons.push(
      `ISO week ${input.week} is in progress: ${covered} of 7 UTC days recorded and the last UTC day (${bounds.end}) has not closed (week_closed: false)`,
    );
  } else if (weekClosed && missing > 0 && !shipDayInWeek) {
    reasons.push(
      `only ${covered} of 7 UTC days are covered (${missing} missing)`,
    );
  }

  const partial = !weekClosed || missing > 0 || shipDayInWeek;
  return {
    counter_shipped_at: input.shippedAt,
    coverage_window: {
      start: bounds.start,
      end: bounds.end,
      days_covered: covered,
      days_missing: missing,
    },
    week_closed: weekClosed,
    partial,
    partial_reason: partial
      ? `partial coverage: ${reasons.join("; ")}`
      : null,
  };
}

/**
 * REEA-1623 — the UTC date the zero-offer serve counter shipped (REEA-807,
 * 2026-09-12). It predates the retained read window, so every week the route
 * can currently serve is post-ship; the flag is still published so a future
 * reader cannot mistake the absence of a warning for proof of a complete read.
 * One-time build fact: it must not move on redeploy.
 */
export const ZERO_OFFER_COUNTER_SHIPPED_AT = "2026-09-12";

/**
 * REEA-1623 — the UTC date the shopper-visible TTV band counters shipped
 * (REEA-1307, 2026-11-28). One-time build fact.
 */
export const SHOPPER_TTV_COUNTER_SHIPPED_AT = "2026-11-28";

/**
 * REEA-1623 — the UTC date the shopper CTR basis was complete: the
 * results-page `page_view` beacon shipped 2026-11-27 and the product-detail
 * `product_view` beacon shipped 2026-11-29. The basis is not complete until
 * the LATER surface exists, so the counter date is 2026-11-29. One-time build
 * fact.
 */
export const SHOPPER_CTR_BASIS_SHIPPED_AT = "2026-11-29";

/**
 * REEA-1623 — the UTC date the comparison-depth fold and the Kuwait-answer /
 * coupon-coverage counters shipped (REEA-1451, 2026-11-30). `comparison_depth`
 * already published this date; the foreign-only share derives from the same
 * counters, so it shares it. One-time build fact.
 */
export const COVERAGE_COUNTERS_SHIPPED_AT = "2026-11-30";

/**
 * REEA-1645 — the UTC date the v15 depth-basis counters shipped: the
 * in-market (retailer-lane) depth numerator `comparison_cards_serves_kw_multi`
 * and the cross-border offer-share terms `offers_total` /
 * `offers_cross_border`. The Kuwait-price numerator reuses the existing
 * `comparison_cards_multi_retailer` counter (shipped 2026-11-30) and keeps its
 * original coverage window; only the retailer-lane basis and the offer share
 * are new, so they carry this later ship date and a partial window on any week
 * that straddles it. One-time build fact: it must not move on redeploy.
 */
export const DEPTH_BASIS_COUNTER_SHIPPED_AT = "2026-12-04";
