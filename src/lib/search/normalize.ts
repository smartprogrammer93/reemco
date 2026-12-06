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

export function normalizeSearchText(text: string): string {
  const folded = text
    .toLowerCase()
    .replace(/[\u0640\u064B-\u065F\u0670]/g, "")
    .replace(/[\u0621\u0622\u0623\u0625\u0627\u0671]/g, "ا")
    .replace(/\u0629/g, "ه")
    .replace(/\u0649/g, "ي")
    .replace(/\u0624/g, "و")
    .replace(/\u0626/g, "ي")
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

export function tokenizeSearchText(text: string): string[] {
  const normalized = normalizeSearchText(text);
  return normalized.length === 0 ? [] : normalized.split(" ");
}

/** True when the text carries an Arabic-script character. */
export function hasArabicScript(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

export { ARABIC_LETTERS };
