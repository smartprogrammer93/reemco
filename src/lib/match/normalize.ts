/**
 * Matcher v2 — bilingual normalization (Recovery Plan §3.3 item 7).
 *
 * A retailer in Kuwait spells the same device in Arabic and in English, with
 * Arabic-Indic digits and with the Arabic brand/model spellings shoppers use.
 * This module folds one title into the form the identity extractor reads, so
 * "آيفون ١٧ برو ٢٥٦ جيجا" and "iPhone 17 Pro 256GB" reach one tuple:
 *
 *  - Arabic-Indic digits (٠-٩ and ۰-۹) become Latin digits, so a capacity or
 *    model number stated in Arabic still discriminates;
 *  - a curated Arabic brand/model token is transliterated through the existing
 *    Arabic lexicon (ايفون → iphone, جالكسي → galaxy, سامسونج → samsung, …);
 *  - every other Arabic token keeps the lexicon's match fold (alef/ya/
 *    ta-marbuta/diacritics) with the definite article stripped, so two Arabic
 *    spellings of one word still meet.
 *
 * Nothing here is catalog data: the lexicon is a set of matching rules, and
 * every value the matcher compares comes from the fetched title.
 */
import {
  arabicAliasEntryForToken,
  foldArabicForMatch,
} from "@/lib/arabic-lexicon";

const ARABIC_SCRIPT = /[\u0600-\u06FF]/;
const ARABIC_INDIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;

/** Fold Arabic-Indic digits onto their Latin value. */
export function foldArabicDigits(text: string): string {
  return text.replace(ARABIC_INDIC_DIGITS, (digit) => {
    const code = digit.charCodeAt(0);
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660);
  });
}

/**
 * Tier/model words Arabic retailer titles spell inside a model line. The
 * Arabic lexicon owns brands and product families; these are the modifiers
 * that ride after them ("جالكسي اس 26 الترا" → "galaxy s26 ultra") and that
 * would otherwise stay Arabic tokens and fork the model line.
 */
const ARABIC_MODEL_WORDS = new Map<string, string>([
  ["اس", "s"], ["ترا", "ultra"], ["الترا", "ultra"],
  ["برو", "pro"], ["ماكس", "max"], ["بلس", "plus"], ["اير", "air"],
  ["ميني", "mini"], ["نوت", "note"], ["تاب", "tab"], ["فولد", "fold"],
  ["فليب", "flip"], ["لايت", "lite"], ["نيو", "neo"], ["برايم", "prime"],
  ["ايدج", "edge"], ["سيريس", "series"],
]);

/** One Arabic token → the Latin token the identity extractor reads, or the
 *  folded Arabic token when the lexicon knows no Latin spelling. */
export function transliterateArabicToken(token: string): string {
  const entry = arabicAliasEntryForToken(token);
  if (entry) return entry.latin;
  const folded = foldArabicForMatch(token).replace(/^ال/, "");
  const modelWord = ARABIC_MODEL_WORDS.get(folded) ?? ARABIC_MODEL_WORDS.get(token);
  if (modelWord) return modelWord;
  return folded;
}

/**
 * The title in the form the matcher reads. Latin titles pass through with
 * their Arabic-Indic digits folded; Arabic titles have each token
 * transliterated or folded. Deterministic and pure.
 */
export function matchableTitle(title: string): string {
  // `٫` (U+066B) is the Arabic decimal separator: it is the same quantity as
  // a Latin decimal point, so "١٫٥ لتر" and "1.5 L" reach one tuple.
  const foldedDigits = foldArabicDigits(title).replace(/٫/g, ".");
  // A size printed with spaces ("70 x 140 cm", "180 × 200") is the same size
  // as "70x140": folding the separator keeps one family for the same product
  // instead of forking a duplicate card on a retailer's spacing.
  const foldedSizes = foldedDigits.replace(/(?<=\d)\s*[x×]\s*(?=\d)/gi, "x");
  if (!ARABIC_SCRIPT.test(foldedSizes)) return foldedSizes;
  return foldedSizes
    .split(/\s+/)
    .map((token) => {
      // Retailer punctuation rides inside a whitespace token ("ماكس," or
      // "-ماكس"): the lexicon lookup reads the letter core, not the comma,
      // so a comma cannot fork one Arabic title from its twin. A decimal
      // point between digits is part of the quantity ("1.5لتر" is not
      // "15لتر") and must survive the strip.
      const core = token
        .replace(/[^\p{L}\p{N}.]+/gu, "")
        .replace(/^\.+|\.+$/g, "");
      if (core === "") return token;
      return ARABIC_SCRIPT.test(core) ? transliterateArabicToken(core) : token;
    })
    .join(" ");
}

/** A stable key for "these two listings are the same title". Used for the
 *  aliases cache: two retailers' spellings collapse to one key once decided. */
export function titleAliasKey(title: string): string {
  return matchableTitle(title)
    .toLowerCase()
    .replace(/[^a-z0-9.\u0600-\u06FF]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}
