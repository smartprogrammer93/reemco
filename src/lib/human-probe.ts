/**
 * REEA-1713 — the human-probe window read for the REEA-1708 day-14 gate.
 *
 * The gate read needs five tables (sessions by day, first-card p50/p75 per
 * surface, zero-offer rate, 503 incidence, AR/EN split) over REAL human
 * sessions tagged `probe=human`. The weekly counters are ISO-week buckets, so
 * this module builds the 14-day window read from the aggregate human-probe
 * day/metric map lib/metrics.ts records — one integer per (UTC day, metric),
 * no per-serve row, no session id, no cookie.
 *
 * Honesty rules (the point of the block):
 *  - a UTC day before `counter_shipped_at` publishes null in
 *    `sessions_by_day` with the stated reason "counter shipped after this UTC
 *    day" — never 0, because a zero before the counter existed is not an
 *    observation;
 *  - a UTC day that has not begun yet also publishes null, never 0;
 *  - a zero denominator publishes `rate` / `incidence` as null WITH a
 *    `null_reason`, never 0 presented as a rate;
 *  - `basis` states the served stamp, the one-time counter ship date, the
 *    coverage window (covered/missing days) and the explicit `partial` flag,
 *    so no reader has to infer a complete read from silence.
 *
 * Pure: no I/O, no clock reads (callers pass `nowMs` and `servedStamp`), so
 * the route and the tests build the same block from the same inputs.
 */
import {
  TTV_BAND_NAMES,
  ttvPercentiles,
  utcDayKey,
  type TtvBand,
  type WeekCountersMap,
} from "@/lib/metrics";

/** The label every field in this block describes. */
export const HUMAN_PROBE_LABEL = "human" as const;

/**
 * REEA-1713 — the UTC day the human-probe counter shipped (2026-12-04). A
 * one-time build fact: it must not move on redeploy. Days before it carry no
 * labelled probe data and cannot be recovered (the ticket says: do not
 * backfill, do not guess).
 */
export const HUMAN_PROBE_COUNTER_SHIPPED_AT = "2026-12-04";

/** The fixed 14-day measurement window the REEA-1708 gate read scores. */
export const HUMAN_PROBE_WINDOW_START = "2026-12-04";
export const HUMAN_PROBE_WINDOW_END = "2026-12-17";

const DAY_MS = 86_400_000;

export interface HumanProbeSurfaceTiming {
  first_card_p50_ms: number | null;
  first_card_p75_ms: number | null;
  samples: number;
}

export interface HumanProbeZeroOfferRate {
  numerator: number;
  denominator: number;
  rate: number | null;
  null_reason: string | null;
}

export interface HumanProbeHttp5xx {
  serves_5xx: number;
  serves_total: number;
  incidence: number | null;
  null_reason: string | null;
}

export interface HumanProbeCoverageWindow {
  start: string;
  end: string;
  days_covered: number;
  days_missing: number;
}

export interface HumanProbeBasis {
  served_stamp: string;
  counter_shipped_at: string;
  coverage_window: HumanProbeCoverageWindow;
  partial: boolean;
  partial_reason: string | null;
}

/** The exact AC2 shape: no extra field, no omitted field. */
export interface HumanProbeWindowBlock {
  probe_label: typeof HUMAN_PROBE_LABEL;
  n: number;
  window: { start: string; end: string };
  sessions_by_day: Record<string, number | null>;
  by_surface: {
    results: HumanProbeSurfaceTiming;
    product: HumanProbeSurfaceTiming;
  };
  zero_offer_rate: HumanProbeZeroOfferRate;
  http_5xx: HumanProbeHttp5xx;
  locale_split: { en: number; ar: number };
  basis: HumanProbeBasis;
}

function parseDayMs(day: string): number | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
}

/** Every UTC date in [start, end], inclusive. */
function daysBetween(start: string, end: string): string[] {
  const startMs = parseDayMs(start);
  const endMs = parseDayMs(end);
  if (startMs === null || endMs === null || endMs < startMs) return [];
  const out: string[] = [];
  for (let ms = startMs; ms <= endMs; ms += DAY_MS) {
    out.push(new Date(ms).toISOString().slice(0, 10));
  }
  return out;
}

function clamp(n: unknown): number {
  return typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** The human-probe day/metric map key: `<YYYY-MM-DD>:<metric>`. */
function dayMetricKey(day: string, metric: string): string {
  return `${day}:${metric}`;
}

/**
 * REEA-1713 — aggregate the recorded human-probe day/metric integers by UTC
 * date and metric. The map is read from every retained ISO-week bucket; a
 * day with no key reads 0 (the counter creates a bucket on the first serve,
 * so "no entry" on a covered day means no human-probe serve that day).
 */
function collectHumanProbeDays(
  weeks: WeekCountersMap,
): Map<string, Map<string, number>> {
  const byDay = new Map<string, Map<string, number>>();
  for (const week of Object.values(weeks ?? {})) {
    const map = week?.human_probe_days;
    if (!map || typeof map !== "object") continue;
    for (const [key, value] of Object.entries(map)) {
      const sep = key.indexOf(":");
      if (sep !== 10) continue; // not a `YYYY-MM-DD:metric` key
      const day = key.slice(0, sep);
      const metric = key.slice(sep + 1);
      if (!metric) continue;
      const n = clamp(value);
      if (n <= 0) continue;
      const bucket = byDay.get(day) ?? new Map<string, number>();
      bucket.set(metric, (bucket.get(metric) ?? 0) + n);
      byDay.set(day, bucket);
    }
  }
  return byDay;
}

function sumMetric(
  byDay: Map<string, Map<string, number>>,
  days: readonly string[],
  metric: string,
): number {
  let n = 0;
  for (const day of days) n += clamp(byDay.get(day)?.get(metric));
  return n;
}

/** First-card timing for one surface from the human-probe band integers. */
function surfaceTiming(
  byDay: Map<string, Map<string, number>>,
  days: readonly string[],
  surface: "results" | "product",
): HumanProbeSurfaceTiming {
  const bands = Object.fromEntries(TTV_BAND_NAMES.map((name) => [name, 0])) as Record<
    TtvBand,
    number
  >;
  for (const day of days) {
    const bucket = byDay.get(day);
    if (!bucket) continue;
    for (const band of TTV_BAND_NAMES) {
      bands[band] += clamp(bucket.get(`ttv:${surface}:${band}`));
    }
  }
  const p = ttvPercentiles(bands);
  return {
    first_card_p50_ms: p.p50_ms,
    first_card_p75_ms: p.p75_ms,
    samples: p.samples,
  };
}

export interface HumanProbeWindowInput {
  /** The retained weekly counters (lib/metrics.ts read path). */
  weeks: WeekCountersMap;
  /** One clock reading for the whole payload (the route captures one). */
  nowMs?: number;
  /** The served build stamp the route quotes everywhere else. */
  servedStamp: string;
  /**
   * Optional override for the one-time ship date. The production route never
   * passes it (the constant is the build fact); tests use it to exercise the
   * pre-ship null rule without moving the fixed measurement window.
   */
  counterShippedAt?: string;
}

/**
 * Build the AC2 `human_probe` block. Every value is derived from recorded
 * aggregate integers; nothing is inferred, backfilled or guessed.
 */
export function buildHumanProbeWindow(
  input: HumanProbeWindowInput,
): HumanProbeWindowBlock {
  const nowMs = input.nowMs ?? Date.now();
  const shippedAt = input.counterShippedAt ?? HUMAN_PROBE_COUNTER_SHIPPED_AT;
  const today = utcDayKey(nowMs);
  const windowDays = daysBetween(HUMAN_PROBE_WINDOW_START, HUMAN_PROBE_WINDOW_END);
  const byDay = collectHumanProbeDays(input.weeks);

  const sessionsByDay: Record<string, number | null> = {};
  const coveredDays: string[] = [];
  const preShipDays: string[] = [];
  const futureDays: string[] = [];
  for (const day of windowDays) {
    if (day < shippedAt) {
      // Before the counter existed: null, never 0.
      sessionsByDay[day] = null;
      preShipDays.push(day);
    } else if (day > today) {
      // The UTC day has not begun: null, never 0.
      sessionsByDay[day] = null;
      futureDays.push(day);
    } else {
      sessionsByDay[day] = clamp(byDay.get(day)?.get("serves"));
      coveredDays.push(day);
    }
  }

  const n = coveredDays.reduce((total, day) => total + clamp(byDay.get(day)?.get("serves")), 0);
  const zeroOfferNumerator = sumMetric(byDay, coveredDays, "zero");
  const zeroOfferDenominator = n;
  const zeroOfferRate =
    zeroOfferDenominator > 0 ? zeroOfferNumerator / zeroOfferDenominator : null;

  const serves5xx = sumMetric(byDay, coveredDays, "5xx");
  // A captured 5xx on a human-probe request may belong to a serve whose
  // after() tail also completed; the two counters are therefore not provably
  // disjoint. `serves_total` is the greater of the recorded serve count and
  // the captured error count, so `serves_5xx <= serves_total` holds and the
  // incidence is an honest (slightly conservative) upper bound rather than a
  // ratio that can exceed 100%.
  const servesTotal = Math.max(n, serves5xx);
  const incidence = servesTotal > 0 ? serves5xx / servesTotal : null;

  const daysCovered = coveredDays.length;
  const daysMissing = windowDays.length - daysCovered;
  const partial = preShipDays.length > 0 || futureDays.length > 0 || daysMissing > 0;

  const reasons: string[] = [];
  if (preShipDays.length > 0) {
    reasons.push(
      `the counter shipped ${shippedAt}, after these UTC days of the window: ${preShipDays.join(", ")}; each publishes null in sessions_by_day with null_reason "counter shipped after this UTC day"`,
    );
  } else {
    reasons.push(
      `a UTC day before counter_shipped_at publishes null in sessions_by_day with null_reason "counter shipped after this UTC day" (this window has no such day: the counter shipped on its first UTC day)`,
    );
  }
  if (futureDays.length > 0) {
    reasons.push(
      `${futureDays.length} UTC day(s) of the 14-day window have not begun yet (${futureDays[0]}..${futureDays[futureDays.length - 1]}) and publish null in sessions_by_day, never 0`,
    );
  }
  if (preShipDays.length === 0 && futureDays.length === 0 && daysMissing > 0) {
    reasons.push(`${daysMissing} UTC day(s) of the window carry no counter coverage`);
  }

  return {
    probe_label: HUMAN_PROBE_LABEL,
    n,
    window: { start: HUMAN_PROBE_WINDOW_START, end: HUMAN_PROBE_WINDOW_END },
    sessions_by_day: sessionsByDay,
    by_surface: {
      results: surfaceTiming(byDay, coveredDays, "results"),
      product: surfaceTiming(byDay, coveredDays, "product"),
    },
    zero_offer_rate: {
      numerator: zeroOfferNumerator,
      denominator: zeroOfferDenominator,
      rate: zeroOfferRate,
      null_reason:
        zeroOfferRate === null
          ? "no human-probe serve was recorded in the covered days of the window (denominator 0): the zero-offer rate is null, never 0%."
          : null,
    },
    http_5xx: {
      serves_5xx: serves5xx,
      serves_total: servesTotal,
      incidence,
      null_reason:
        incidence === null
          ? "no human-probe serve and no captured 5xx were recorded in the covered days of the window (denominator 0): the 5xx incidence is null, never 0%."
          : null,
    },
    locale_split: {
      en: sumMetric(byDay, coveredDays, "loc_en"),
      ar: sumMetric(byDay, coveredDays, "loc_ar"),
    },
    basis: {
      served_stamp: input.servedStamp,
      counter_shipped_at: shippedAt,
      coverage_window: {
        start: HUMAN_PROBE_WINDOW_START,
        end: HUMAN_PROBE_WINDOW_END,
        days_covered: daysCovered,
        days_missing: daysMissing,
      },
      partial,
      partial_reason: partial ? `partial coverage: ${reasons.join("; ")}` : null,
    },
  };
}
