/**
 * Matcher v2 — normalized attributes (Recovery Plan §3.3 item 2).
 *
 * After identities, the matcher reads the title's normalized attributes:
 * brand + model family + storage + colour + region/condition, plus the
 * category roles the guards need. This is the canonical tuple the merge gate
 * already applies (`canonicalFields`) read through the bilingual fold, so an
 * Arabic and an English spelling of one SKU land on one tuple.
 *
 * A variant is the same family in another storage/colour/capacity: it keeps
 * its own product row and is linked to the family head (`family_id`), which is
 * what lets the results page render one card with a selector (§3.3 item 8).
 */
import { canonicalFields, type CanonicalFields } from "@/lib/collect/canonical-product";
import {
  categoryGuardAllows,
  consumableCategoriesOf,
  deviceCategoryOf,
} from "@/lib/collect/category-guard";
import { matchableTitle } from "./normalize";

export interface MatchAttributes {
  fields: CanonicalFields;
  /** The device category the title names, or null. */
  deviceCategory: string | null;
  /** Consumable aisles the title names (grocery/pharmacy/household). */
  consumableCategories: string[];
  /** Same family regardless of storage/colour/capacity. */
  familyKey: string;
  /** The variant inside that family. */
  variantKey: string;
}

export function matchAttributes(title: string): MatchAttributes {
  const fields = canonicalFields(matchableTitle(title));
  const familyKey = [fields.brand, fields.modelLine, fields.platform]
    .filter((value) => value !== "")
    .join("|");
  const variantKey = [fields.storage, fields.color, fields.capacity]
    .filter((value) => value !== "")
    .join("|");
  return {
    fields,
    deviceCategory: deviceCategoryOf(title),
    consumableCategories: [...consumableCategoriesOf(title)],
    familyKey,
    variantKey,
  };
}

/**
 * True when the two listings may share a card on category evidence. Wraps the
 * category guard so the matcher has one import surface for the guard.
 */
export function sameCategory(aTitle: string, bTitle: string): boolean {
  return categoryGuardAllows(aTitle, bTitle);
}

/** Same family, different variant: storage/colour/capacity differ. */
export function isVariantOf(a: MatchAttributes, b: MatchAttributes): boolean {
  if (a.familyKey === "" || a.familyKey !== b.familyKey) return false;
  return a.variantKey !== b.variantKey;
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
  ];
  for (const [x, y] of pairs) if (x !== "" && x === y) score += 1;
  return score;
}
