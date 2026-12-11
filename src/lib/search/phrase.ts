/**
 * Whether a title carries the shopper's query as one phrase.
 *
 * The catalog's titles and the shopper's text are folded by the same normalizer
 * (case, Arabic forms, punctuation), so "USB-C" and "usb c" are one spelling.
 * The compact compare also ignores spacing between a number and its unit: the
 * catalog writes "50ml" where the shopper's copy says "50 ml", and that is the
 * same product, not a different one. A phrase hit is the signal that the
 * shopper named a product, not just typed words that appear somewhere.
 */
import { normalizeSearchText } from "./normalize";
import { modelIdentityTokens } from "./query";

/** The normalized text with every space removed. */
export function compactSearchText(text: string): string {
  return normalizeSearchText(text).replace(/ /g, "");
}

/** True when the title carries the query as one phrase (spacing-insensitive). */
export function titleCarriesQuery(query: string, title: string): boolean {
  const normalizedQuery = normalizeSearchText(query);
  if (normalizedQuery.length < 4) return false;
  if (normalizeSearchText(title).includes(normalizedQuery)) return true;
  const compactQuery = compactSearchText(query);
  return compactQuery.length >= 4 && compactSearchText(title).includes(compactQuery);
}

/**
 * True when the shopper pasted a product title rather than a shelf word. Two
 * readings count: two or more words that are a large part of the title as one
 * phrase, or three or more words of which at least four fifths are in the
 * title (a pasted title may omit a word the catalog added, such as "Apple").
 * A one-word shelf word ("panadol") is neither, so the In-stock selection
 * keeps its normal behaviour.
 */
export function isFullTitleQuery(query: string, title: string): boolean {
  const tokens = normalizeSearchText(query).split(" ").filter(Boolean);
  // One word is a shelf word ("headphones", "panadol"), never a pasted title.
  if (tokens.length < 2) return false;
  const compactQuery = compactSearchText(query);
  const compactTitle = compactSearchText(title);
  if (compactQuery.length < 7 || compactTitle.length === 0) return false;
  if (compactTitle.includes(compactQuery) && compactQuery.length / compactTitle.length >= 0.5) {
    return true;
  }
  if (tokens.length < 3) return false;
  const titleTokens = new Set(normalizeSearchText(title).split(" "));
  const covered = tokens.filter((token) => titleTokens.has(token)).length;
  return covered / tokens.length >= 0.8;
}

/** True when the title carries one of the query's model codes ("EL-1140"). */
export function titleCarriesModel(query: string, title: string): boolean {
  const models = modelIdentityTokens(query);
  if (models.length === 0) return false;
  const upper = title.toUpperCase();
  return models.some((model) => upper.includes(model));
}
