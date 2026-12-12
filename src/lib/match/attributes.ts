/**
 * Matcher v3 — normalized attributes (Recovery Plan §3.3 item 2).
 *
 * After identities, the matcher reads the title's normalized attributes:
 * brand + model family + storage + colour + region/condition, plus the
 * category roles the guards need. This is the canonical tuple the merge gate
 * already applies (`canonicalFields`) read through the bilingual fold, so an
 * Arabic and an English spelling of one SKU land on one tuple.
 *
 * Matcher v3 adds the hard variant axes (capacity, screen size, pack size,
 * model number and bundle state). A product row is one sellable variant:
 * only colour may differ inside a family, and the colourway keeps its own row
 * linked to the family head (`family_id`), which is what lets the results page
 * render one card with a selector (§3.3 item 8).
 */
import {
  canonicalFields,
  consumableCatalogJoin,
  isConsumableTitle,
  sameSkuCompatible,
  type CanonicalFields,
} from "@/lib/ingest/canonical-product";
import {
  categoryGuardAllows,
  consumableCategoriesOf,
  deviceCategoryOf,
} from "@/lib/ingest/category-guard";
import { matchableTitle } from "./normalize";
import {
  axesEvidence,
  colourDiffers,
  familyKeyOf,
  variantAxesConflict,
  variantAxesOf,
  variantKeyOf,
  type VariantAxes,
} from "@/lib/match/variant";

export interface MatchAttributes {
  /** The bilingual-folded title this tuple was read from. */
  title: string;
  fields: CanonicalFields;
  /** The device category the title names, or null. */
  deviceCategory: string | null;
  /** Consumable aisles the title names (grocery/pharmacy/household). */
  consumableCategories: string[];
  /** Same family regardless of colour. */
  familyKey: string;
  /** The variant inside that family. */
  variantKey: string;
  /** The hard variant axes, for the refusal gate and the catalog columns. */
  axes: VariantAxes;
}

export function matchAttributes(title: string, sourceBrand?: string): MatchAttributes {
  const fields = canonicalFields(matchableTitle(title));
  const axes = variantAxesOf(title, sourceBrand);
  return {
    title: matchableTitle(title),
    fields,
    deviceCategory: deviceCategoryOf(title),
    consumableCategories: [...consumableCategoriesOf(title)],
    familyKey: familyKeyOf(axes),
    variantKey: variantKeyOf(axes),
    axes,
  };
}

/** The jsonb the catalog stores per offer for the capacity/model integrity
 *  check (`/api/catalog/audit`). */
export function axesOf(title: string, sourceBrand?: string): Record<string, string | boolean> {
  return axesEvidence(variantAxesOf(title, sourceBrand));
}

/**
 * True when the two listings may share a card on category evidence. Wraps the
 * category guard so the matcher has one import surface for the guard.
 */
export function sameCategory(aTitle: string, bTitle: string): boolean {
  return categoryGuardAllows(aTitle, bTitle);
}

/** True when two listings may share a family: a non-empty family key that
 *  agrees, and the same bundle state. REEA-1890 — this is the one check every
 *  variant link (attributes, alias, identity, LLM) goes through, so a variant
 *  can never be chained onto a family whose model head it does not share. */
export function sameFamily(a: MatchAttributes, b: MatchAttributes): boolean {
  if (a.familyKey === "" || a.familyKey !== b.familyKey) return false;
  // A bundle is its own family, never a variant of the single item.
  return a.axes.bundle === b.axes.bundle;
}

/** Same family, different variant: a hard axis or the colour differs. */
export function isVariantOf(a: MatchAttributes, b: MatchAttributes): boolean {
  if (!sameFamily(a, b)) return false;
  // Storage/capacity/screen/pack differences are variants of one family: each
  // keeps its own product row, linked to the head (the selector the plan
  // wants). The same-SKU rule above is what keeps prices inside a variant.
  return a.variantKey !== b.variantKey;
}

/**
 * Matcher v3 — the catalog join rule: same sellable variant, no hard axis
 * conflict, no colour difference. Title similarity alone may only join when
 * brand, model family and every variant attribute agree.
 *
 * REEA-1890 — two different titles whose model line is only the brand and the
 * colour ("UGREEN … HP202 White" and "BS-HP-010316 – White", both reduced to
 * "hp" + "white") carry no model evidence, so they are not enough to share a
 * card. Two spellings of the SAME title still join: there is nothing else to
 * tell apart.
 */
/** Pack sizes, pack nouns and listing chrome that do not name the product
 *  line. A line signature drops these so "Bayara Black Seed 200 g" and
 *  "Bayara Black Seed" read as one line, while "Black Seed" and "Black Eye
 *  Beans" stay apart. "free" is kept: a sugar-free drink is its own line. */
const LINE_NOISE: ReadonlySet<string> = new Set([
  "the", "and", "for", "with", "of", "in", "on", "to", "from", "by", "per",
  "new", "original", "fresh", "premium", "quality", "best", "special",
  "offer", "price", "imported", "local", "pure", "natural", "classic",
  "supreme", "deluxe", "advanced", "essential", "bonus", "selected", "finest",
  "pack", "packs", "packet", "packets", "pcs", "pc", "pieces", "piece",
  "count", "ct", "unit", "units", "bottle", "bottles", "box", "boxes",
  "tube", "tubes", "jar", "jars", "can", "cans", "tin", "tins", "sachet",
  "sachets", "carton", "cartons", "bag", "bags", "value", "multipack",
  "assorted", "single", "total", "top", "down", "squeezy", "family", "size",
  // Standalone unit words a store prints after the number.
  "g", "gm", "gms", "kg", "kgs", "mg", "ml", "l", "ltr", "litre", "litres",
  "liter", "liters", "oz", "tablet", "tablets", "capsule", "capsules",
  "sachet", "sachets", "sheet", "sheets",
  // The audience is not the line: "For Him" and "For Men" are one product.
  "men", "women", "man", "woman", "him", "her", "unisex", "ladies", "gents",
  "boys", "girls", "boy", "girl",
  // Arabic pack nouns.
  "كجم", "كغ", "جم", "غرام", "مل", "لتر", "لترات", "مغ", "حبة", "حبات",
  "قرص", "اقراص", "كبسولة", "كبسولات", "كيس", "اكياس", "عبوة", "عبوات",
]);

/** A token that is a pack size ("500ml", "1.5l", "30x250ml", "6x330g", "12").
 *  Storage ("256gb") is kept: it is identity for devices. */
const SIZE_TOKEN_RE =
  /^\d+(?:[.,]\d+)?(?:x\d+(?:[.,]\d+)?)?(?:g|gm|gms|kg|kgs|mg|ml|l|ltr|litre|litres|liter|liters|oz|pcs|pc|piece|pieces|tablets?|tabs?|caplets?|capsules?|softgels?|sachets?|bags?|sheets?|count|ct)?$/;

/**
 * The product-line words a title names, with pack sizes and listing chrome
 * removed. A brand-only family key ("Bayara", "Clorox") hides that "Black Eye
 * Beans" and "Black Seed" are different lines; this is the evidence that keeps
 * them apart.
 */
export function titleIdentitySignature(title: string): string {
  return [...new Set(
    title
      .toLowerCase()
      .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
      .split(/\s+/)
      .filter((word) => word.length > 1 && !SIZE_TOKEN_RE.test(word) && !LINE_NOISE.has(word)),
  )].sort().join(" ");
}

/**
 * True when the two titles can name the same line: the same words, or one
 * store's brand-omitted spelling (at most two extra words). A different line
 * ("Black Seed" vs "Black Eye Beans") is false even when every parsed axis
 * agrees.
 */
export function titleLineCompatible(a: string, b: string): boolean {
  const sa = new Set(titleIdentitySignature(a).split(" ").filter(Boolean));
  const sb = new Set(titleIdentitySignature(b).split(" ").filter(Boolean));
  if (sa.size === 0 || sb.size === 0) return true;
  if (sa.size === sb.size && [...sa].every((word) => sb.has(word))) return true;
  const [small, large] = sa.size < sb.size ? [sa, sb] : [sb, sa];
  return [...small].every((word) => large.has(word)) && large.size - small.size <= 2;
}

/** A model code, a game-credit denomination or a two-word model line. A single
 *  brand word ("Bayara", "Rose", "Clorox") is not line evidence, and a pack
 *  size alone is not either: "Bayara Black Seed 200 g" still names only the
 *  brand. */
function hasProductLineEvidence(a: MatchAttributes): boolean {
  if (a.fields.modelNumber !== "" || a.axes.denomination !== "") return true;
  return a.fields.modelLine.split(" ").filter((token) => token.length > 1).length >= 2;
}

export function sameSkuForCatalog(a: MatchAttributes, b: MatchAttributes): boolean {
  if (variantAxesConflict(a.axes, b.axes)) return false;
  if (colourDiffers(a.axes, b.axes)) return false;
  // Grocery, beauty and pharmacy are compared by brand + product line + pack,
  // not by a model code: two stores' spellings of one line share a card when
  // the consumable rule agrees, even though neither title has a model number
  // or a pack count. A device title that merely contains a food word ("Rice
  // Cooker", "Milk Frother") keeps the device rule below.
  const aDevice = deviceCategoryOf(a.title) !== null;
  const bDevice = deviceCategoryOf(b.title) !== null;
  const aConsumable = isConsumableTitle(a.title);
  const bConsumable = isConsumableTitle(b.title);
  if (!aDevice && !bDevice && (aConsumable || bConsumable)) {
    if (consumableCatalogJoin(a.title, b.title)) return true;
    // When both titles name a consumable aisle the rule has decided, and a
    // different pack/form/strength must not fall back to the device rule.
    if (aConsumable && bConsumable) return false;
  }
  // A title whose only line word is the brand ("Bayara", "Rose", "Clorox")
  // carries no model evidence: when either side is that weak, the two titles
  // must agree on their line words, not merely on the parsed fields.
  if ((!hasProductLineEvidence(a) || !hasProductLineEvidence(b)) && a.title.toLowerCase() !== b.title.toLowerCase()) {
    return titleLineCompatible(a.title, b.title);
  }
  return (
    a.fields.brand === b.fields.brand || a.fields.brand === "" || b.fields.brand === ""
  ) && sameSkuCompatible(a.fields, b.fields);
}

/**
 * The number of identity fields two listings agree on, used only to rank
 * candidates. More shared identity is stronger evidence.
 */
export function identityScore(a: MatchAttributes, b: MatchAttributes): number {
  let score = 0;
  const pairs: [string, string][] = [
    [a.fields.brand, b.fields.brand],
    [a.fields.modelLine, b.fields.modelLine],
    [a.fields.platform, b.fields.platform],
    [a.fields.storage, b.fields.storage],
    [a.fields.color, b.fields.color],
    [a.fields.capacity, b.fields.capacity],
    [a.fields.modelNumber, b.fields.modelNumber],
    [a.axes.screenSize, b.axes.screenSize],
    [a.axes.packSize, b.axes.packSize],
  ];
  for (const [x, y] of pairs) if (x !== "" && x === y) score += 1;
  return score;
}
