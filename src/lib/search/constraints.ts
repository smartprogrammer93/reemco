/**
 * Structured constraints a shopper stated in the query.
 *
 * "tv 55 inch under 200" carries two facts the catalog can honour: a 55-inch
 * screen and a KD 200 ceiling. Title-only full-text search cannot honour them,
 * because the numbers leak from marketing tags ("MS3:Above 55\" TV" on every
 * Xcite TV above 55 inches) and because a bare number is dropped from the
 * tsquery when it looks like a price. So the numbers are parsed here as
 * structured constraints and the catalog applies them to the product's own
 * screen size, storage and true total price.
 *
 * Only constraints the shopper actually stated are parsed. A number without a
 * unit, a price cue or a TV shelf word stays a title token ("iphone 17").
 */
export interface QueryConstraints {
  /** True-total ceiling the shopper stated ("under 200"), or null. */
  maxPriceKwd: number | null;
  /** Screen size in inches the shopper stated ("55 inch"), or null. */
  sizeInches: number | null;
  /** Storage capacity the shopper stated ("512gb"), or null. */
  storage: string | null;
}

export interface ParsedQueryConstraints {
  constraints: QueryConstraints;
  /** Number tokens consumed by a constraint, so they are not also required
   *  from the title (a tag is not a spec). */
  consumedNumbers: string[];
}

const PRICE_CUE =
  /(?:\b(?:less than|cheaper than|up to|upto|under|below|max(?:imum)?|budget)\b|أقل من|اقل من|أرخص من|ارخص من|تحت|بحدود|في حدود)\s*(?:kd|kwd|د\.?\s?ك|دينار)?\s*(\d{1,5}(?:\.\d{1,3})?)/i;

const SIZE_CUE = /(\d{2,3}(?:\.\d)?)\s*(?:-?\s*)?(?:inch(?:es)?|"|”|بوصة|انش|إنش)/i;

const STORAGE_CUE = /(\d+(?:\.\d+)?)\s*(gb|tb)\b/i;
const STORAGE_CUE_AR = /(\d+(?:\.\d+)?)\s*(جيجا|تيرا)/i;

/** Shelf words that make a bare number a screen size ("tv 55"). */
const TV_WORDS: ReadonlySet<string> = new Set([
  "tv", "television", "تلفزيون", "تلفاز", "شاشه", "شاشة",
]);

const ARABIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/g;

function asciiDigits(text: string): string {
  return text.replace(ARABIC_DIGITS, (digit) => {
    const code = digit.charCodeAt(0);
    const base = code >= 0x06f0 ? 0x06f0 : 0x0660;
    return String(code - base);
  });
}

/** The numbers a constraint consumed, in the token form the query builder
 *  produces (folded ASCII digits). */
function consumed(numbers: readonly (number | null)[]): string[] {
  return numbers
    .filter((value): value is number => value !== null)
    .map((value) => String(value));
}

/**
 * Read the stated constraints from a shopper query. `tokens` is the folded
 * token list, used only to spot the TV shelf word that turns a bare number
 * into a screen size.
 */
export function parseQueryConstraints(raw: string, tokens: readonly string[] = []): ParsedQueryConstraints {
  const text = asciiDigits(raw);
  const price = text.match(PRICE_CUE);
  const size = text.match(SIZE_CUE);
  const storageEn = text.match(STORAGE_CUE);
  const storageAr = text.match(STORAGE_CUE_AR);

  const maxPriceKwd = price ? Number(price[1]) : null;
  let sizeInches = size ? Number(size[1]) : null;
  const storage = storageEn
    ? `${storageEn[1]} ${storageEn[2].toUpperCase()}`
    : storageAr
      ? `${storageAr[1]} ${storageAr[2] === "تيرا" ? "TB" : "GB"}`
      : null;

  // A TV shelf query with a bare 32–100 number means the screen size ("tv 55"),
  // not a model code. The unit form above already covers "55 inch".
  if (sizeInches === null && tokens.some((token) => TV_WORDS.has(token))) {
    const bare = tokens.find((token) => /^\d{2,3}$/.test(token) && Number(token) >= 32 && Number(token) <= 100);
    if (bare) sizeInches = Number(bare);
  }

  return {
    constraints: { maxPriceKwd, sizeInches, storage },
    consumedNumbers: consumed([price ? Number(price[1]) : null, sizeInches]),
  };
}

function attribute(attributes: Record<string, string> | null, ...keys: string[]): string | null {
  if (!attributes) return null;
  for (const key of keys) {
    const value = attributes[key];
    if (value !== undefined && value !== null && String(value).trim() !== "") return String(value);
  }
  return null;
}

/** True when the product's own screen size is the stated inches. */
export function sizeMatches(title: string, attributes: Record<string, string> | null, inches: number): boolean {
  const stated = attribute(attributes, "Screen Size", "screen size", "Size", "size");
  if (stated) {
    const match = stated.match(/(\d{2,3}(?:\.\d)?)/);
    if (match && Number(match[1]) === inches) return true;
    // A size attribute that names another screen size is decisive.
    if (match) return false;
  }
  return new RegExp(`(?:^|\\D)${inches}\\s*(?:-?\\s*)?(?:inch|inches|"|”|بوصة)`, "i").test(title);
}

/** True when the product's own storage is the stated capacity. */
export function storageMatches(
  title: string,
  attributes: Record<string, string> | null,
  storage: string,
): boolean {
  const [amount, unit] = storage.split(" ");
  const stated = attribute(attributes, "storage", "Storage", "capacity");
  if (stated) {
    const match = stated.match(/(\d+(?:\.\d+)?)\s*(GB|TB)/i);
    if (match) return Number(match[1]) === Number(amount) && match[2].toUpperCase() === unit;
  }
  const titleMatch = title.match(new RegExp(`(?:^|\\D)${amount}\\s*(GB|TB)\\b`, "i"));
  return Boolean(titleMatch && titleMatch[1].toUpperCase() === unit);
}

/** True when the true total (price + delivery) is at or under the ceiling. */
export function priceMatches(totalKwd: string, maxPriceKwd: number): boolean {
  return Number(totalKwd) <= maxPriceKwd + 1e-9;
}
