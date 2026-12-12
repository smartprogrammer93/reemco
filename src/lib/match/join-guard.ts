/**
 * REEA-1837 (Recovery Plan §3.3 items 2–3) — the hard refusal gate for a
 * product join.
 *
 * The judged 2026-W50 sample found 40 wrong cards in four classes: different
 * brand (Kenwood on a Black+Decker card, Realme/Vivo phones on an Arzum/Hitachi
 * card), different model family (iPad Air on an iPad 9, S25 FE on S25+), a
 * different category/accessory/consumable (water flossers on a water boiler, a
 * vacuum bag on a cordless vacuum, bread on an oven) and unrelated grocery
 * items (condensed milk on a fresh-milk card, dried mango on dates).
 *
 * A join is only allowed when every class guard agrees. This module is pure and
 * deterministic on the two fetched titles; it can only REFUSE a join, never
 * create one. The resolver applies it on every path (identity, alias, model
 * code, attributes, variant) and the live grouping applies it before folding a
 * card, so a wrong brand/model/class never reaches a card no matter which
 * evidence started the join.
 *
 * The vocabularies are roles for tokens (brand lockups, model-family modifiers,
 * product jobs), not a product table: every value compared comes from the two
 * titles themselves.
 */
import {
  canonicalFields,
  canonicalTokens,
  consumableMergeCompatible,
  isConsumableTitle,
  lineCompatible,
  modelNumbersAgree,
  sameSkuCompatible,
} from "@/lib/ingest/canonical-product";
import { categoryGuardAllows, deviceCategoryOf } from "@/lib/ingest/category-guard";
import { isDimensionCode } from "@/lib/match/identity";
import { familyKeyOf, productJobOf, variantAxesOf } from "@/lib/match/variant";
import { matchableTitle } from "@/lib/match/normalize";
import { isAccessoryTitle } from "@/lib/relevance";

export type JoinBlock = "accessory" | "category" | "consumable" | "brand" | "model-family" | "product-type";

export interface JoinSide {
  title: string;
}

/** Accessory nouns the shared marker table does not own. A watch strap and a
 *  vacuum bag are parts of the device, not the device. */
const ACCESSORY_COMPOUND_RE = /\bstraps?\b|\b(vacuum|dust) bags?\b/i;

/**
 * Brand lockups a Kuwait retailer prints. The scan collects EVERY match, so a
 * co-branded title ("Anker Soundcore") intersects the card's own brand set and
 * is not refused on a false first-match; two disjoint brand sets are two
 * products.
 */
const BRAND_PATTERNS: readonly { key: string; re: RegExp }[] = [
  { key: "blackdecker", re: /black\s*(?:&|\+|and)?\s*decker/ },
  { key: "russell hobbs", re: /russell\s*hobbs/ },
  { key: "tp-link", re: /\btp[\s-]?link\b/ },
  { key: "al baraka", re: /\bal[\s-]*baraka\b/ },
  { key: "samsung", re: /\bsamsung\b/ },
  { key: "apple", re: /\bapple\b/ },
  { key: "xiaomi", re: /\bxiaomi\b/ },
  { key: "huawei", re: /\bhuawei\b/ },
  { key: "honor", re: /\bhonor\b/ },
  { key: "realme", re: /\brealme\b/ },
  { key: "vivo", re: /\bvivo\b/ },
  { key: "oppo", re: /\boppo\b/ },
  { key: "oneplus", re: /\boneplus\b/ },
  { key: "nothing", re: /\bnothing\b/ },
  { key: "sony", re: /\bsony\b/ },
  { key: "bose", re: /\bbose\b/ },
  { key: "lg", re: /\blg\b/ },
  { key: "asus", re: /\basus\b/ },
  { key: "lenovo", re: /\blenovo\b/ },
  { key: "dell", re: /\bdell\b/ },
  { key: "hp", re: /\bhp\b/ },
  { key: "microsoft", re: /\bmicrosoft\b/ },
  { key: "google", re: /\bgoogle\b/ },
  { key: "nokia", re: /\bnokia\b/ },
  { key: "motorola", re: /\bmotorola\b/ },
  { key: "tecno", re: /\btecno\b/ },
  { key: "infinix", re: /\binfinix\b/ },
  { key: "philips", re: /\bphilips\b/ },
  { key: "hisense", re: /\bhisense\b/ },
  { key: "tcl", re: /\btcl\b/ },
  { key: "sharp", re: /\bsharp\b/ },
  { key: "toshiba", re: /\btoshiba\b/ },
  { key: "panasonic", re: /\bpanasonic\b/ },
  { key: "midea", re: /\bmidea\b/ },
  { key: "wansa", re: /\bwansa\b/ },
  { key: "kenwood", re: /\bkenwood\b/ },
  { key: "daewoo", re: /\bdaewoo\b/ },
  { key: "hitachi", re: /\bhitachi\b/ },
  { key: "delonghi", re: /\bdelonghi\b/ },
  { key: "braun", re: /\bbraun\b/ },
  { key: "tefal", re: /\btefal\b/ },
  { key: "electrolux", re: /\belectrolux\b/ },
  { key: "canon", re: /\bcanon\b/ },
  { key: "epson", re: /\bepson\b/ },
  { key: "beurer", re: /\bbeurer\b/ },
  { key: "waterpik", re: /\bwaterpik\b/ },
  { key: "orca", re: /\borca\b/ },
  { key: "arzum", re: /\barzum\b/ },
  { key: "dexon", re: /\bdexon\b/ },
  { key: "primera", re: /\bprimera\b/ },
  { key: "blueair", re: /\bblueair\b/ },
  { key: "earldom", re: /\bearldom\b/ },
  { key: "brezza", re: /\bbrezza\b/ },
  { key: "riwbox", re: /\briwbox\b/ },
  { key: "timberland", re: /\btimberland\b/ },
  { key: "sage", re: /\bsage\b/ },
  { key: "cleenwood", re: /\bcleenwood\b/ },
  { key: "kitco", re: /\bkitco\b/ },
  { key: "universal", re: /\buniversal\b/ },
  { key: "maggi", re: /\bmaggi\b/ },
  { key: "almarai", re: /\balmarai\b/ },
  { key: "baraka", re: /\bbaraka\b/ },
  { key: "persil", re: /\bpersil\b/ },
  { key: "anker", re: /\banker\b/ },
  { key: "soundcore", re: /\bsoundcore\b/ },
  { key: "eufy", re: /\beufy\b/ },
  { key: "jbl", re: /\bjbl\b/ },
  { key: "dyson", re: /\bdyson\b/ },
  { key: "krups", re: /\bkrups\b/ },
  { key: "govee", re: /\bgovee\b/ },
  { key: "mercusys", re: /\bmercusys\b/ },
  { key: "zte", re: /\bzte\b/ },
  { key: "ikon", re: /\bikon\b/ },
  { key: "taurus", re: /\btaurus\b/ },
  { key: "vestel", re: /\bvestel\b/ },
  { key: "smartix", re: /\bsmartix\b/ },
  { key: "gravastar", re: /\bgravastar\b/ },
  { key: "yamaha", re: /\byamaha\b/ },
  { key: "nutricook", re: /\bnutricook\b/ },
  { key: "lusine", re: /\blusine\b/ },
  { key: "fanttik", re: /\bfanttik\b/ },
  { key: "akai", re: /\bakai\b/ },
  { key: "uakeen", re: /\buakeen\b/ },
  { key: "belkin", re: /\bbelkin\b/ },
  { key: "ferrero", re: /\bferrero\b/ },
  { key: "nivea", re: /\bnivea\b/ },
  { key: "colgate", re: /\bcolgate\b/ },
  { key: "panadol", re: /\bpanadol\b/ },
  { key: "dove", re: /\bdove\b/ },
];

/** Brand keys the title states. Empty when the title names no known brand. */
export function brandKeys(title: string): Set<string> {
  const lower = title.toLowerCase();
  const keys = new Set<string>();
  for (const { key, re } of BRAND_PATTERNS) {
    if (re.test(lower)) keys.add(key);
  }
  return keys;
}

/** Two brand sets are compatible when they share at least one product brand. */
function brandsConflict(a: Set<string>, b: Set<string>): boolean {
  if (a.size === 0 || b.size === 0) return false;
  for (const key of a) if (b.has(key)) return false;
  return true;
}

/** Grocery descriptors that name a DIFFERENT product line, not a pack size:
 *  fresh milk ≠ condensed/evaporated/chocolate milk, a dates pack ≠ dried
 *  mango, full-fat ≠ low-fat. Two titles that state different words from one
 *  group are two grocery products even under the same brand anchor. */
const GROCERY_LINE_WORDS: readonly (readonly string[])[] = [
  ["fresh", "long", "life", "condensed", "evaporated", "flavoured", "flavored", "chocolate", "protein", "skimmed", "full", "low", "fat", "free"],
  ["dates", "date", "mango", "peach", "apricot", "strawberry", "raspberry", "blueberry", "raisins", "prunes", "fig", "figs"],
];

/** True when two grocery titles name conflicting lines of the same aisle. */
export function groceryLineConflict(aTitle: string, bTitle: string): boolean {
  const aTokens = new Set(canonicalTokens(aTitle));
  const bTokens = new Set(canonicalTokens(bTitle));
  for (const group of GROCERY_LINE_WORDS) {
    const aSet = group.filter((word) => aTokens.has(word));
    const bSet = group.filter((word) => bTokens.has(word));
    if (aSet.length === 0 || bSet.length === 0) continue;
    const same =
      aSet.length === bSet.length && aSet.every((word) => bSet.includes(word));
    if (!same) return true;
  }
  return false;
}

/** Model-family tokens that distinguish one model from its sibling. A stated
 *  modifier on one side that the other side's title never names is a different
 *  family ("S25 FE" is not the "S25+"; "Vivobook Go 14" is not the "Vivobook
 *  14"), even when the partial-match rule would otherwise fold them. */
const FAMILY_MODIFIERS: ReadonlySet<string> = new Set([
  "pro", "plus", "max", "ultra", "mini", "lite", "se", "fe", "go",
  "fold", "flip", "compact", "prime", "neo", "edge", "series",
]);

/** The model family one title states, as tokens, or [] when it names none. */
function familyTokens(title: string): string[] {
  return canonicalFields(title).modelLine.split(" ").filter(Boolean);
}

/** The model-line words left after removing the brand and the stated code.
 *  Empty means the title names only a spec code ("AC1200"), not a family. */
function familyWordsBeyondBrand(title: string, line: string, code: string): string[] {
  const brandTokens = new Set([...brandKeys(title)].flatMap((key) => key.split(/[\s-]+/)));
  return line
    .split(" ")
    .filter((token) => token !== "" && token !== code && !brandTokens.has(token));
}

/**
 * True when two game listings state different numbered editions of one series
 * ("Black Ops 7" vs "Black Ops 6", "Black Ops 7" vs "Black Ops Cold War"). A
 * game's model line ("Call of Duty") cannot tell its editions apart, and the
 * edition is the product's identity; a shared edition token is the same game.
 */
function gamingEditionConflict(aTitle: string, bTitle: string): boolean {
  if (deviceCategoryOf(aTitle) !== "gaming-console" && deviceCategoryOf(bTitle) !== "gaming-console") {
    return false;
  }
  const aTokens = canonicalTokens(aTitle);
  const bTokens = canonicalTokens(bTitle);
  const baseOf = (token: string): string => token.replace(/\d.*$/, "");
  const editions = (tokens: string[]): string[] =>
    tokens.filter((token) => {
      const digits = token.match(/\d+/)?.[0] ?? "";
      return /^[a-z]{1,8}\d/.test(token) && digits.length <= 2;
    });
  const aEditions = editions(aTokens);
  const bEditions = editions(bTokens);
  for (const a of aEditions) {
    for (const b of bEditions) {
      const base = baseOf(a);
      if (base.length >= 2 && base === baseOf(b) && a !== b) return true;
    }
  }
  // One title names the series without the edition number the other states.
  const aSet = new Set(aTokens);
  const bSet = new Set(bTokens);
  for (const token of aEditions) {
    const base = baseOf(token);
    if (base.length >= 2 && bSet.has(base) && !bSet.has(token) && !bEditions.some((b) => baseOf(b) === base)) {
      return true;
    }
  }
  for (const token of bEditions) {
    const base = baseOf(token);
    if (base.length >= 2 && aSet.has(base) && !aSet.has(token) && !aEditions.some((a) => baseOf(a) === base)) {
      return true;
    }
  }
  return false;
}

/**
 * True when the model families disagree: two stated model codes that do not
 * agree, a family modifier the other title never names, or a shared spec code
 * on one side where the other side names a family.
 */
function modelFamilyConflict(aTitle: string, bTitle: string): boolean {
  const a = canonicalFields(aTitle);
  const b = canonicalFields(bTitle);
  // A dimension ("180x200") is a size, not a model: two furniture listings of
  // one size are not one product, so it never stands in for a model code.
  const aDimension = isDimensionCode(a.modelNumber);
  const bDimension = isDimensionCode(b.modelNumber);
  if (a.modelNumber !== "" && b.modelNumber !== "" && !aDimension && !bDimension) {
    if (!modelNumbersAgree(a.modelNumber, b.modelNumber)) return true;
    // A shared code can be a spec ("AC1200" is a speed class, not a model):
    // when one side's model line is ONLY the brand plus that code, the other
    // side's family words are a different product ("Archer C6" ≠ "MR402").
    if (a.modelLine !== "" && b.modelLine !== "" && !lineCompatible(a.modelLine, b.modelLine)) {
      const aBare = familyWordsBeyondBrand(aTitle, a.modelLine, a.modelNumber).length === 0;
      const bBare = familyWordsBeyondBrand(bTitle, b.modelLine, b.modelNumber).length === 0;
      if (aBare || bBare) return true;
    }
  } else if (a.modelLine !== "" && b.modelLine !== "" && !lineCompatible(a.modelLine, b.modelLine)) {
    // REEA-1889 — a descriptive model line ("Ultra Portable" vs "Wireless
    // Portable") is not a model difference when both titles share the series
    // family their own code names ("go4"). A colour sibling with a live offer
    // must still reach its family card. Two real model heads still differ.
    const aFamily = familyKeyOf(variantAxesOf(aTitle));
    const bFamily = familyKeyOf(variantAxesOf(bTitle));
    if (aFamily === "" || aFamily !== bFamily) return true;
  }
  if (gamingEditionConflict(aTitle, bTitle)) return true;
  const aFamily = familyTokens(aTitle);
  const bFamily = familyTokens(bTitle);
  if (aFamily.length > 0 && bFamily.length > 0) return false;
  const stated = aFamily.length > 0 ? aFamily : bFamily;
  if (stated.length === 0) return false;
  const otherTitle = aFamily.length > 0 ? bTitle : aTitle;
  const otherTokens = new Set(canonicalTokens(otherTitle));
  // A title that states no model line can only join a modeled product when it
  // repeats one of that product's family words ("Honor WIN 2" names no
  // "Magic V6"), and it may not omit a stated family modifier ("S25 FE").
  if (!stated.some((token) => otherTokens.has(token))) return true;
  for (const token of stated) {
    if (FAMILY_MODIFIERS.has(token) && !otherTokens.has(token)) return true;
  }
  return false;
}

/**
 * The first class that refuses the join, or null when the two listings may
 * share a card. Refusal-only: the caller still applies the identity/attribute
 * merge rule; this gate never creates a join.
 */
export function joinBlock(a: JoinSide, b: JoinSide): JoinBlock | null {
  // Read both titles through the bilingual fold, exactly as the matcher does:
  // an Arabic spelling must reach the same tuple as its Latin twin.
  const aTitle = matchableTitle(a.title);
  const bTitle = matchableTitle(b.title);
  if (isAccessoryTitle(aTitle) !== isAccessoryTitle(bTitle)) return "accessory";
  if (ACCESSORY_COMPOUND_RE.test(aTitle) !== ACCESSORY_COMPOUND_RE.test(bTitle)) {
    return "accessory";
  }
  if (!categoryGuardAllows(aTitle, bTitle)) return "category";
  // REEA-1884 — the same device family can carry different product jobs:
  // an iPhone 17 Air case is not its camera lens protector. Both titles
  // must state a job and the jobs must agree; an unknown job never blocks.
  const aJob = productJobOf(aTitle);
  const bJob = productJobOf(bTitle);
  if (aJob !== "" && bJob !== "" && aJob !== bJob) return "product-type";
  // REEA-1944 — a wireless-mic kit's transmitter count is a hard form axis:
  // the 1 TX + 1 RX kit is not the 2 TX + 1 RX + charging case kit, even
  // though both print one model name and the same accessory job.
  const aTx = variantAxesOf(aTitle).transmitters;
  const bTx = variantAxesOf(bTitle).transmitters;
  if (aTx !== "" && bTx !== "" && aTx !== bTx) return "product-type";

  // A device title that merely contains a food word ("Rice Cooker") is not a
  // consumable; only a title with no device class is read as grocery/pharmacy.
  const aConsumable = deviceCategoryOf(aTitle) === null && isConsumableTitle(aTitle);
  const bConsumable = deviceCategoryOf(bTitle) === null && isConsumableTitle(bTitle);
  if (aConsumable && bConsumable) {
    // Grocery/pharmacy: the brand anchor, form and pack must agree. A fresh
    // milk card never takes condensed or chocolate milk; a dates card never
    // takes dried mango. A pack-size variant is still one family.
    if (
      !sameSkuCompatible(canonicalFields(aTitle), canonicalFields(bTitle)) &&
      !consumableMergeCompatible(aTitle, bTitle)
    ) {
      return "consumable";
    }
    if (groceryLineConflict(aTitle, bTitle)) return "consumable";
  }

  if (brandsConflict(brandKeys(aTitle), brandKeys(bTitle))) return "brand";

  // A consumable has no model line; the grocery rule above already decided it.
  if (!aConsumable && !bConsumable && modelFamilyConflict(aTitle, bTitle)) {
    return "model-family";
  }
  return null;
}
