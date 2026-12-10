/**
 * Price facets that split the shelf (REEA-1881).
 *
 * A fixed "Under KD 50 / KD 50–100 / …" ladder is honest for electronics and
 * useless for rice, where every card is under KD 50 and the sidebar shows one
 * bucket. The buckets here are derived from the served prices and rounded to a
 * shopper-readable step, so the facet offers a real narrowing in every
 * department while every bucket stays a half-open range the grid can honour.
 *
 * Pure: same prices, same buckets.
 */

export interface PriceBucket {
  /** Stable filter value: "<min>-<max>" (max "inf" for the top bucket). */
  value: string;
  min: number;
  max: number;
  label: { en: string; ar: string };
}

/** A readable step for the shelf's own price range. */
function stepFor(span: number): number {
  if (span <= 2) return 0.25;
  if (span <= 5) return 0.5;
  if (span <= 20) return 1;
  if (span <= 100) return 5;
  if (span <= 500) return 10;
  if (span <= 2000) return 50;
  return 100;
}

function roundUp(value: number, step: number): number {
  return Math.ceil(value / step) * step;
}

function formatKd(value: number): string {
  // The facet is a range boundary, not a card price: two decimals is enough to
  // read ("KD 2.50"), and the card itself still prints three.
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

/** The price buckets the served shelf can actually split into, or none. */
export function adaptivePriceBuckets(prices: readonly number[]): PriceBucket[] {
  const finite = prices.filter((price) => Number.isFinite(price) && price >= 0).sort((a, b) => a - b);
  if (finite.length < 2) return [];
  const min = finite[0];
  const max = finite[finite.length - 1];
  if (!(max > min)) return [];
  const step = stepFor(max - min);
  const quantile = (q: number) => finite[Math.min(finite.length - 1, Math.floor(q * finite.length))];
  const boundaries = [...new Set(
    [quantile(0.25), quantile(0.5), quantile(0.75)]
      .map((value) => roundUp(value, step))
      .filter((value) => value > min && value < max),
  )].sort((a, b) => a - b);
  // A tiny shelf can collapse every quantile onto one boundary; keep the
  // midpoint so the facet still offers two choices.
  if (boundaries.length === 0) boundaries.push(roundUp((min + max) / 2, step));
  const edges = [0, ...boundaries, Number.POSITIVE_INFINITY];
  const buckets: PriceBucket[] = [];
  for (let index = 0; index < edges.length - 1; index += 1) {
    const low = edges[index];
    const high = edges[index + 1];
    if (high <= low) continue;
    const highLabel = high === Number.POSITIVE_INFINITY ? null : formatKd(high);
    buckets.push({
      value: `${formatKd(low)}-${highLabel ?? "inf"}`,
      min: low,
      max: high,
      label: highLabel === null
        ? { en: `Over KD ${formatKd(low)}`, ar: `أكثر من ${formatKd(low)} د.ك` }
        : low === 0
          ? { en: `Under KD ${highLabel}`, ar: `أقل من ${highLabel} د.ك` }
          : { en: `KD ${formatKd(low)} – ${highLabel}`, ar: `${formatKd(low)} – ${highLabel} د.ك` },
    });
  }
  return buckets;
}

/** Parse one filter value into its half-open range, or null when malformed. */
export function parsePriceBucket(value: string): { min: number; max: number } | null {
  const [rawMin, rawMax] = value.split("-");
  const min = Number(rawMin);
  const max = rawMax === "inf" ? Number.POSITIVE_INFINITY : Number(rawMax);
  if (!Number.isFinite(min) || (max !== Number.POSITIVE_INFINITY && !Number.isFinite(max))) return null;
  return max > min ? { min, max } : null;
}

/** True when a price falls inside the bucket's half-open range. */
export function priceInBucket(price: number, bucket: { min: number; max: number }): boolean {
  return price >= bucket.min && price < bucket.max;
}
