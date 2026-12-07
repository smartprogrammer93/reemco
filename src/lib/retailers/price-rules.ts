/**
 * REEA-1846 — a store's "price on request" values, declared as data.
 *
 * A retailer that cannot price an item sometimes publishes a round sentinel
 * instead of omitting the field: Wibi writes 100000.000 (and 1000000.000 /
 * 10000.000) for its call-for-price workstations, and grocery feeds use
 * 0.001. Those amounts are not prices and must never win a comparison.
 *
 * The rule is per retailer, next to its politeness and commercial policy, so
 * the ingester contract stays the same for every store. Each declaration
 * carries the public source and the date it was observed; nothing here is
 * guessed from a price alone. `docs/retailers.md` records the evidence.
 */
import { kwd3, type RawProduct } from "@/lib/retailers/types";

/** The lowest amount a real Kuwait retail item is expected to cost, in KWD.
 * A sub-0.010 amount (the grocery feeds publish 0.001) is a placeholder; the
 * 0.025-0.045 water and snack prices the audit found are real. */
export const DEFAULT_PLACEHOLDER_BELOW_KWD = "0.010";

export interface PriceRuleEvidence {
  /** The public feed or page the rule was observed on. */
  sourceUrl: string;
  /** ISO date the evidence was captured. */
  observedAt: string;
  /** What was seen, in shopper terms. */
  note: string;
}

export interface PriceRules {
  /** Exact 3-decimal amounts the store publishes to mean "call for price". */
  placeholderKwd: readonly string[];
  /** Any amount strictly below this is a placeholder (default 0.010). */
  belowKwd?: string;
  /** Where the rule came from. Required: a rule without evidence is a guess. */
  evidence: PriceRuleEvidence;
}

export interface PriceAvailability {
  /** False when the source's amount is a placeholder, not a buyable price. */
  available: boolean;
  /** `placeholder` when the amount matched the store's rule. */
  note?: "placeholder";
}

function amountOf(value: string): number | null {
  try {
    return Number(kwd3(value));
  } catch {
    return null;
  }
}

/**
 * Whether the store's published amount is a buyable price. An unknown or
 * unparseable amount is treated as unavailable: the catalog never invents a
 * price. Exact matches are normalized to 3 decimals so `100000` and
 * `100000.000` read as the same sentinel.
 */
export function priceAvailabilityOf(priceKwd: string, rules?: PriceRules): PriceAvailability {
  const amount = amountOf(priceKwd);
  if (amount === null || amount <= 0) return { available: false, note: "placeholder" };
  if (rules) {
    const placeholders = new Set(rules.placeholderKwd.map((value) => kwd3(value)));
    if (placeholders.has(kwd3(priceKwd))) return { available: false, note: "placeholder" };
    const below = amountOf(rules.belowKwd ?? DEFAULT_PLACEHOLDER_BELOW_KWD);
    if (below !== null && amount < below) return { available: false, note: "placeholder" };
    return { available: true };
  }
  // No declared rule: the shared floor still catches the grocery 0.001
  // sentinel without inventing a store-specific value.
  const floor = amountOf(DEFAULT_PLACEHOLDER_BELOW_KWD);
  return floor !== null && amount < floor
    ? { available: false, note: "placeholder" }
    : { available: true };
}

/** Apply a retailer's declared rules to one parsed item. */
export function withPriceRules(raw: RawProduct, rules?: PriceRules): RawProduct {
  if (raw.priceAvailable === false) return raw;
  const verdict = priceAvailabilityOf(raw.priceKwd, rules);
  if (verdict.available) return raw;
  return { ...raw, priceAvailable: false, priceNote: verdict.note };
}
