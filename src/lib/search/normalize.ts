/**
 * The ONE fold for catalog search text (Recovery Plan §3.1, §5.3 item 2).
 *
 * Shared by the query builder, the synonym-table keys and the Postgres
 * document function (the SQL migration repeats the same steps so the stored
 * `search_text` and the typed query are compared in one form). It is pure and
 * browser-safe.
 *
 * Steps: case fold; Arabic alef/ya/ta-marbuta/hamza folding; Arabic-Indic and
 * Persian digits; diacritic/tatweel strip; leading definite article `ال`
 * removed from Arabic tokens (so `الرز` and `رز` are one term); punctuation to
 * spaces.
 */
const ARABIC_LETTERS = "\\u0600-\\u06FF";

function stripArticle(token: string): string {
  // Only Arabic words long enough to carry the article; a bare "ال" (LG) or
  // a two-letter word stays as typed.
  if (token.length >= 4 && token.startsWith("ال")) return token.slice(2);
  return token;
}

/**
 * Fold the Arabic letters that vary by spelling, one character for one
 * character so match offsets stay aligned. The query fold, the head-noun
 * vocabulary and the department-word table all match through this, so a
 * curated pattern written with ء/ة/أ still answers the folded query and a
 * raw Arabic title ("حذاء" folds to "حذاا", "عباية" to "عبايه").
 */
export function foldArabicLetters(text: string): string {
  return text
    .replace(/[\u0621\u0622\u0623\u0625\u0627\u0671]/g, "ا")
    .replace(/\u0629/g, "ه")
    .replace(/\u0649/g, "ي")
    .replace(/\u0624/g, "و")
    .replace(/\u0626/g, "ي");
}

export function normalizeSearchText(text: string): string {
  const folded = foldArabicLetters(
    text
      .toLowerCase()
      .replace(/[\u0640\u064B-\u065F\u0670]/g, ""),
  )
    .replace(/[\u0660-\u0669]/g, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (digit) => String(digit.charCodeAt(0) - 0x06f0))
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  return folded
    .split(" ")
    .map((token) => stripArticle(token))
    .filter(Boolean)
    .join(" ");
}

// A model spelling split across tokens ("galaxy s 25", "macbook air m 4",
// "ps 5") is one model code in the catalog ("S25", "M4", "PS5"). Only the
// model letter prefixes join; "tv 55" must stay two tokens, or the shelf
// word "tv" becomes the nonsense code "tv55".
const MODEL_PREFIX = new Set(["s", "m", "a", "x", "ps", "p", "g", "z"]);

export function tokenizeSearchText(text: string): string[] {
  const normalized = normalizeSearchText(text);
  if (normalized.length === 0) return [];
  const raw = normalized.split(" ");
  const joined: string[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const token = raw[index];
    const next = raw[index + 1];
    if (MODEL_PREFIX.has(token) && next !== undefined && /^\d+$/.test(next)) {
      joined.push(`${token}${next}`);
      index += 1;
    } else {
      joined.push(token);
    }
  }
  return joined;
}

/**
 * The two halves of a token the tokenizer joined as a model code ("x2160" was
 * "x 2160"). The catalog document keeps the typed spacing, so a query that
 * joined a dimension ("3840 x 2160") must also read it as the two words the
 * title carries. Returns null when the token is not a joined prefix+number.
 */
export function modelPrefixSplit(token: string): [string, string] | null {
  const match = /^([a-z]{1,2})(\d+)$/i.exec(token);
  if (!match) return null;
  if (!MODEL_PREFIX.has(match[1].toLowerCase())) return null;
  return [match[1], match[2]];
}

/** True when the text carries an Arabic-script character. */
export function hasArabicScript(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

export { ARABIC_LETTERS };
