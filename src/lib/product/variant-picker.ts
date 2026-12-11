/**
 * Where a product page's variant chip goes (REEA-1926).
 *
 * The picker and the colour fold must agree on what "the same phone in Silver"
 * means. The fold (`src/lib/catalog/colour-variants.ts`) treats a missing
 * screen size as a wildcard and opens the cheapest live member of the colour
 * group; the picker used to require the current row's exact screen size and
 * opened whichever family row the read happened to list first, so a live
 * wildcard-screen row that was cheaper was skipped.
 *
 * One rule for both surfaces: storage and colour are exact (never a cross),
 * a missing screen size is a wildcard (a stated different one is not), and the
 * chip opens the cheapest live matching row — the fold's lead.
 *
 * Pure: no clock, no database, no React.
 */
import { colourKey } from "@/lib/catalog/variant-labels";
import type { VariantAxes } from "@/lib/product/variant-options";

/** The picker row's axes, structurally the same as `CatalogVariantSummary`. */
export interface PickerVariant {
  id: string;
  slug: string;
  axes: VariantAxes;
  /** Cheapest fresh in-stock total, or null when the row has no live offer. */
  bestTotalKwd: string | null;
}

export type PickerAxis = "storage" | "size" | "colour";

/**
 * The fold's colour value: a multi-word official name ("Deep Blue", "Cosmic
 * Orange") becomes the base colour the card counts, so the picker cannot show
 * one colour twice or claim a different count from the card.
 */
export function foldColourKey(value: string | undefined): string {
  if (!value) return "";
  const direct = colourKey(value);
  if (direct) return direct;
  for (const token of value.toLowerCase().split(/[^a-z]+/)) {
    const key = colourKey(token);
    if (key) return key;
  }
  return "";
}

export function valuesOf(variants: readonly PickerVariant[], key: PickerAxis): string[] {
  if (key === "colour") {
    return [
      ...new Set(
        variants
          .map((variant) => foldColourKey(variant.axes.colour))
          .filter((value): value is string => Boolean(value)),
      ),
    ];
  }
  return [...new Set(variants.map((variant) => variant.axes[key]).filter((value): value is string => Boolean(value)))];
}

/**
 * A row matches an axis when it carries that value. The screen size is the one
 * wildcard axis, as in the fold: a row that does not state one is the same
 * phone, while a row stating a different size is not.
 */
export function matchesAxis(variant: PickerVariant, axis: PickerAxis, value: string): boolean {
  if (axis === "colour") return foldColourKey(variant.axes.colour) === value;
  const stated = variant.axes[axis];
  if (axis === "size") return !stated || stated === value;
  return stated === value;
}

function priceOf(variant: PickerVariant): number {
  return variant.bestTotalKwd === null ? Number.POSITIVE_INFINITY : Number(variant.bestTotalKwd);
}

/**
 * The page a chip opens: the cheapest live row that keeps every other axis the
 * shopper is looking at. A value with no such row has no page and stays a
 * disabled chip. The id is the deterministic tiebreak, as in the fold.
 */
export function pickerTargetFor(
  variants: readonly PickerVariant[],
  current: Record<string, string>,
  key: PickerAxis,
  value: string,
): PickerVariant | null {
  const others = Object.entries(current).filter(([axis]) => axis !== key);
  let target: PickerVariant | null = null;
  for (const variant of variants) {
    if (variant.bestTotalKwd === null) continue;
    if (!matchesAxis(variant, key, value)) continue;
    if (!others.every(([axis, axisValue]) => matchesAxis(variant, axis as PickerAxis, axisValue))) continue;
    if (
      target === null ||
      priceOf(variant) < priceOf(target) ||
      (priceOf(variant) === priceOf(target) && variant.id < target.id)
    ) {
      target = variant;
    }
  }
  return target;
}
