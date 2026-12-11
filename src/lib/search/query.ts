/**
 * Query normalization and intent for catalog search (Recovery Plan §3.1,
 * §5.3 item 2).
 *
 * One query becomes one `SearchQuery`: the Arabic-folded tokens, the curated
 * EN/AR/transliteration expansions, the brand/category/model intent, and the
 * Postgres tsquery the catalog reads. Pure and browser-safe: no I/O, no store.
 *
 * The Arabic fold is shared with `lib/arabic-lexicon.ts` (alef/ya/ta-marbuta,
 * Arabic-Indic digits); the transliteration and category table is
 * `lib/search/synonyms.ts`. A wrong expansion is worse than no expansion, so
 * only curated terms are expanded.
 */
import { arabicQueryAlias } from "@/lib/arabic-lexicon";
import { normalizedCode } from "@/lib/match/identity";
import { parseQueryConstraints, type QueryConstraints } from "./constraints";
import { modelPrefixSplit, normalizeSearchText, tokenizeSearchText } from "./normalize";
import { expansionFor, isAccessoryQuery } from "./synonyms";

export { normalizeSearchText as normalizeQueryText };

export function tokenizeQuery(text: string): string[] {
  return tokenizeSearchText(text);
}

/** Words that describe the shopping task, not the product: requiring them
 *  would zero a valid shelf ("iphone price kuwait", "عروض بقالة"). Spec units
 *  are dropped too: a title that says "65-inch" does not carry the word
 *  "inch", and the number is the discriminating token. */
const STOPWORDS: ReadonlySet<string> = new Set([
  "price", "prices", "cheap", "cheapest", "best", "offer", "offers", "deal",
  "deals", "kuwait", "kw", "ksa", "buy", "online", "shop",
  "and", "with", "for", "to", "the", "a", "an", "of",
  "inch", "inches", "kg", "kilo", "kilos", "gb", "tb", "hz", "mah", "ram",
  "ssd", "hdd", "ml", "l", "g", "m", "oz", "cl", "mb", "mhz", "ghz",
  "liter", "litre", "ltr", "cm", "mm", "ton", "ft", "rpm", "mp", "px",
  "megapixel", "watt", "w",
  "سعر", "اسعار", "رخيص", "ارخص", "افضل", "عروض", "عرض", "كويت", "الكويت",
  "مقارنه", "مقارنة", "و", "في", "من", "على", "الى", "مع",
  "بوصة", "كيلو", "جيجا", "تيرا", "هرتز", "رام", "لتر", "طن", "ميجا",
  "lel", "lil", "derasa", "al3ab", "study",
  "ikea", "centre", "center", "student", "budget", "ergonomic", "under", "seater", "maqa3id", "ايكيا",
  "مريح", "للدراسة", "للالعاب", "مقاعد", "اشخاص", "طعام",
]);

/** Split a spec token so "10kg" also answers a title that says "10 kg", and
 *  "200x300" answers "200 x 300". */
function specAlternatives(token: string): string[][] {
  const unit = token.match(/^(\d+(?:\.\d+)?)([a-z]{1,6})$/i);
  if (unit) {
    const out: string[][] = [[unit[1], unit[2]]];
    if (STOPWORDS.has(unit[2].toLowerCase())) out.push([unit[1]]);
    return out;
  }
  const size = token.match(/^(\d+)[x×](\d+)$/i);
  if (size) return [[size[1], size[2]]];
  return [];
}

/**
 * Unit words that the catalog glues to a number in a title ("50ml", "15W",
 * "256GB"). The shopper's copy often puts a space between them, so the query
 * has to be able to read the number as a prefix of the glued catalog token.
 */
const GLUED_UNITS: ReadonlySet<string> = new Set([
  "ml", "l", "g", "m", "oz", "cl", "kg", "mg", "gb", "tb", "mb", "mah", "w",
  "kw", "hz", "mhz", "ghz", "mp", "px", "cm", "mm", "ft", "inch", "inches",
]);

/**
 * The prefix lexeme a number needs when the catalog may carry it glued to a
 * unit. "50 ml" answers "50ml"; "50MP" answers "50mp"; "411 l" answers "411l".
 * A bare number with no unit stays exact ("17" must not match "170").
 */
function numericPrefixOf(token: string, next: string | undefined): string | null {
  const glued = /^(\d+)[a-z]+$/i.exec(token);
  if (glued) return `${glued[1]}:*`;
  if (/^\d+$/.test(token) && next !== undefined && GLUED_UNITS.has(next)) {
    return `${token}:*`;
  }
  return null;
}

/** The product words a shopper typed: task words and numbers that a
 *  constraint already consumed are not product intent. Used to tell a
 *  store-only query ("عروض لولو") from a product query in that store. */
export function productTokensOf(text: string): string[] {
  const { consumedNumbers } = parseQueryConstraints(text, tokenizeQuery(text));
  return tokenizeQuery(text).filter(
    (token) => !STOPWORDS.has(token) && !consumedNumbers.includes(token),
  );
}

/** One AND group: alternatives of token sequences, any of which may answer. */
interface TermGroup {
  alternatives: string[][];
}

export type SearchIntent = "brand" | "model" | "category" | "generic";

export interface SearchQuery {
  /** The shopper's query, trimmed. */
  raw: string;
  /** The folded query the index is compared against. */
  normalized: string;
  tokens: string[];
  /** Curated Latin spelling when an Arabic alias resolved the query. */
  resolved: string | null;
  intent: SearchIntent;
  /** Exact brand filter (canonical spelling), or null. */
  brand: string | null;
  /** Brand a model family belongs to (ranking signal only), or null. */
  modelBrand: string | null;
  /** Curated category slug for a generic shelf query, or null. */
  category: string | null;
  /** The category any word in the query names, even when a brand or model
   *  intent overrides `category`. The relaxation ladder reads this when a
   *  brand the catalog cannot answer still names a shelf ("huda beauty
   *  palette" → beauty). */
  shelfCategory: string | null;
  /** Uppercase identity tokens for `product_identities.normalized`. */
  modelTokens: string[];
  /** Every curated Latin form this query resolved to. The class guard reads
   *  these, so "stayer" is known to mean curtains even though the typed word
   *  never says so. */
  classTerms: string[];
  /** The two sides of a comparison query ("a vs b", "مقارنة a و b"), or null.
   *  A comparison is answered from both sides, never one brand's SKUs. */
  comparison: string[] | null;
  /** True when the shopper asked for an accessory (so it is not demoted). */
  accessoryQuery: boolean;
  /** Structured facts the shopper stated (screen size, price ceiling, storage)
   *  that the catalog must honour instead of trusting a title tag. */
  constraints: QueryConstraints;
  /** A valid `to_tsquery('simple', …)` string; empty when no tokens. */
  tsquery: string;
  /** Every curated expansion this query used, for traceability. */
  expansions: string[];
}

function lexeme(token: string): string {
  const clean = token.replace(/[^\p{L}\p{N}]+/gu, "");
  if (clean === "") return "";
  // Short numbers stay exact ("17" must not match "170"); longer numbers are
  // prefixes so "6000" answers a title that writes "6000mAh", and word tokens
  // are prefixes so a partially typed or plural form still answers.
  if (/^[0-9]+$/.test(clean)) return clean.length >= 3 ? `${clean}:*` : clean;
  return `${clean}:*`;
}

function groupOf(alternatives: string[][], filterStopwords = true): TermGroup | null {
  const expanded: string[][] = [];
  for (const tokens of alternatives) {
    // A unit form ("inch", "kg") is a stopword: requiring it would zero a
    // title that writes 65" or 10 kg. Drop it; the number is the signal.
    const kept = filterStopwords
      ? tokens.filter((token) => !STOPWORDS.has(token.toLowerCase()))
      : tokens;
    if (kept.length === 0) continue;
    expanded.push(kept);
    for (const token of kept) expanded.push(...specAlternatives(token));
  }
  const cleaned = expanded
    .map((tokens) => tokens.map(lexeme).filter(Boolean))
    .filter((tokens) => tokens.length > 0);
  if (cleaned.length === 0) return null;
  return { alternatives: cleaned };
}

function tsqueryOf(groups: readonly TermGroup[]): string {
  return groups
    .map((group) => {
      const alternatives = group.alternatives.map((tokens) => tokens.join(" & "));
      return alternatives.length > 1 ? `(${alternatives.join(" | ")})` : alternatives[0];
    })
    .filter(Boolean)
    .join(" & ");
}

/**
 * Model-number identities in the raw query. Kept before tokenization so a
 * hyphenated or spaced code ("CFI-2000", "SM-R530", "10 KG") survives as one
 * identity token; `product_identities.normalized` stores the uppercase form.
 */
export function modelIdentityTokens(raw: string): string[] {
  const out = new Set<string>();
  const patterns = [
    // Code-shaped only: "CFI-2000", "AF3500", "PS5". A spaced brand+number
    // pair ("iphone 17") is a title phrase, not an identity — including it
    // made an iPhone 17 (non-Pro) an identity hit under "iphone 17 pro".
    /\b[a-z]{1,8}-?\d{2,}[a-z0-9-]*\b/gi,
    /\b\d{2,}[a-z]{1,8}\b/gi,
    /\b[a-z]{1,6}\d{1,8}\b/gi,
  ];
  for (const pattern of patterns) {
    for (const match of raw.matchAll(pattern)) {
      const token = match[0].trim().replace(/\s+/g, " ").toUpperCase();
      if (token.length >= 3 && token.length <= 64) out.add(token);
    }
  }
  return [...out];
}

/** The curated entry whose longest phrase matches at `index`, if any. */
function matchPhrase(tokens: readonly string[], index: number): { entry: ReturnType<typeof expansionFor>; length: number } | null {
  for (let length = Math.min(3, tokens.length - index); length >= 1; length -= 1) {
    const phrase = tokens.slice(index, index + length).join(" ");
    const entry = expansionFor(phrase);
    if (entry) return { entry, length };
  }
  return null;
}

interface Analysis {
  groups: TermGroup[];
  expansions: string[];
  /** Curated Latin forms of every matched entry (the class guard's input). */
  forms: string[];
  brand: string | null;
  modelBrand: string | null;
  category: string | null;
  modelIntent: boolean;
}

function analyzeText(text: string, consumedNumbers: ReadonlySet<string> = new Set()): Analysis {
  const tokens = tokenizeQuery(text);
  // "tv 55 inch under 200" carries a price, not a spec: the 200 is not in any
  // title, so requiring it would zero the shelf. Drop a bare number >= 100
  // when the query names a price ceiling.
  const priceQuery = /\b(?:under|below|less|than|budget)\b|ارخص|رخيص|سعر/i.test(text);
  const groups: TermGroup[] = [];
  const expansions: string[] = [];
  const forms: string[] = [];
  let brand: string | null = null;
  let modelBrand: string | null = null;
  let category: string | null = null;
  let modelIntent = false;

  for (let index = 0; index < tokens.length; ) {
    const match = matchPhrase(tokens, index);
    if (match?.entry) {
      const entry = match.entry;
      const typed = tokens.slice(index, index + match.length);
      const alternatives: string[][] = entry.forms.map((form) => tokenizeQuery(form));
      if (entry.keepTyped) alternatives.push(typed);
      const group = groupOf(alternatives);
      if (group) groups.push(group);
      expansions.push(typed.join(" "));
      forms.push(...entry.forms);
      if (entry.brand) brand = entry.brand;
      if (entry.modelBrand && !brand) modelBrand = entry.modelBrand;
      if (entry.category && !category) category = entry.category;
      if (entry.modelIntent) modelIntent = true;
      for (const token of typed) {
        if (/^[a-z]+\d+[a-z0-9]*$/i.test(token) || /^\d+[a-z]+$/i.test(token)) modelIntent = true;
      }
      index += match.length;
      continue;
    }
    const token = tokens[index];
    // A number a structured constraint consumed is not a title token: the
    // title may carry "Above 55\" TV" in a marketing tag, which is not a spec.
    if (consumedNumbers.has(token)) {
      index += 1;
      continue;
    }
    if (!STOPWORDS.has(token) && !(priceQuery && /^\d+$/.test(token) && Number(token) >= 100)) {
      const group = groupOf([[token]]);
      if (group) {
        // A token the tokenizer joined as a model code must also be readable
        // as the two words the catalog's own title carries: "3840 x 2160" is
        // one dimension, not the code "x2160".
        const split = modelPrefixSplit(token);
        if (split) {
          const splitGroup = groupOf([split]);
          if (splitGroup) group.alternatives.push(...splitGroup.alternatives);
          // The catalog may glue the dimension's number to its unit
          // ("84cm"), so the split reading also takes the number as a prefix.
          group.alternatives.push([`${split[0]}:*`, `${split[1]}:*`]);
        }
        // A number the catalog may glue to its unit ("50 ml" → "50ml").
        const prefix = numericPrefixOf(token, tokens[index + 1]);
        if (prefix) group.alternatives.push([prefix]);
        groups.push(group);
      }
    }
    if (/^[a-z]+\d+[a-z0-9]*$/i.test(token) || /^\d+[a-z]+$/i.test(token)) modelIntent = true;
    index += 1;
  }
  // A query made only of task words still needs an answer: fall back to the
  // typed tokens rather than an empty tsquery.
  if (groups.length === 0) {
    for (const token of tokens.slice(0, 4)) {
      const group = groupOf([[token]], false);
      if (group) groups.push(group);
    }
  }
  return { groups, expansions, forms, brand, modelBrand, category, modelIntent };
}

// "X vs Y" and the Arabic "مقارنة X و Y" both ask for two sides. The Arabic
// conjunction is a split point only when a comparison word is present, so an
// ordinary "غسالة و نشافة" keeps its own AND groups unless it names one.
const COMPARISON_MARKER = /\bvs\.?\b|\bversus\b|مقارنة|مقارنه/i;

/**
 * The sides of a comparison query, or an empty array when the shopper did not
 * ask for one. Each side is searched on its own so both products answer; the
 * sides are capped at four, the compare table's own limit.
 */
export function comparisonSidesOf(raw: string): string[] {
  if (!COMPARISON_MARKER.test(raw)) return [];
  const marked = raw
    .replace(/\bvs\.?\b|\bversus\b/gi, " | ")
    .replace(/مقارنة|مقارنه/gi, " | ");
  const sides = marked
    .split(/\s*\|\s*|\s+و\s+/)
    .map((side) => side.trim())
    .filter(Boolean);
  return sides.length >= 2 ? sides.slice(0, 4) : [];
}

/**
 * Build the search intent for one shopper query. The caller passes the raw
 * text; this function never reads the catalog (brand detection from the
 * catalog's own brand rows happens in the search module).
 */
export function buildSearchQuery(raw: string): SearchQuery {
  const trimmed = raw.trim();
  // A curated phrase in this table ("شاشة حماية", "ماك بوك اير", "اكس بوكس
  // سيريس اكس") must be read before the lexicon's per-token bridge, or the
  // first token's category spelling ("شاشة" → tv) destroys the phrase.
  const rawTokens = tokenizeQuery(trimmed);
  const hasCuratedPhrase = rawTokens.some((_, index) => {
    for (let length = Math.min(3, rawTokens.length - index); length >= 2; length -= 1) {
      if (expansionFor(rawTokens.slice(index, index + length).join(" "))) return true;
    }
    return false;
  });
  const alias = hasCuratedPhrase ? null : arabicQueryAlias(trimmed);
  const base = alias ? alias.to : trimmed;
  const tokens = tokenizeQuery(base);
  const parsed = parseQueryConstraints(trimmed, tokens);
  const consumed = new Set(parsed.consumedNumbers);
  const analysis = analyzeText(base, consumed);

  // A comparison query ("oled vs qled", "iphone 17 pro vs 17 pro max") asks
  // for both sides. Requiring every token in one title would zero it; each
  // side is its own AND group and the sides are OR alternatives.
  const comparison = comparisonSidesOf(trimmed);
  let tsquery = tsqueryOf(analysis.groups.slice(0, 8));
  if (comparison.length >= 2) {
    const sideQueries = comparison
      .map((side) => tsqueryOf(analyzeText(side, consumed).groups.slice(0, 6)))
      .filter(Boolean);
    if (sideQueries.length >= 2) tsquery = sideQueries.join(" | ");
  }

  const rawModelTokens = [...new Set([
    ...modelIdentityTokens(trimmed),
    ...modelIdentityTokens(base),
    ...tokens.filter((token) => /^[a-z]+\d+[a-z0-9]*$/i.test(token) || /^\d+[a-z]+$/i.test(token)),
  ])];
  // The catalog stores a manufacturer code with separators and a region
  // suffix folded ("CFI-2000" → "CFI2000"), so the identity lookup needs the
  // folded spelling too; the raw spelling stays for title ranking.
  const modelTokens = [...new Set([
    ...rawModelTokens.map((token) => token.toUpperCase()),
    ...rawModelTokens.map((token) => normalizedCode(token)),
  ])];

  // A model-family token plus a generation/spec number is a model query, even
  // when the number is bare ("iphone 17 pro", "galaxy s24", "macbook air m4").
  // That turns on the accessory guard, so an iPhone wallet cannot lead the
  // phone shelf. A number a constraint consumed ("under 200") is not a model
  // generation, so it cannot turn a TV shelf into a model query.
  const modelIntent =
    analysis.modelIntent ||
    (analysis.modelBrand !== null &&
      tokens.some((token) => /\d/.test(token) && !consumed.has(token)));

  // A brand filter is the hard guard: a brand-qualified query must not return
  // another brand. A comparison names two brands, so a single hard filter
  // would hide one side; both sides answer instead.
  const effectiveBrand = comparison.length >= 2 ? null : analysis.brand;
  const effectiveCategory = !effectiveBrand && !modelIntent ? analysis.category : null;

  const intent: SearchIntent = effectiveBrand
    ? "brand"
    : modelIntent
      ? "model"
      : analysis.category
        ? "category"
        : "generic";

  return {
    raw: trimmed,
    normalized: normalizeSearchText(base),
    tokens,
    resolved: alias ? alias.to : null,
    intent,
    brand: effectiveBrand,
    modelBrand: analysis.modelBrand,
    category: effectiveCategory,
    shelfCategory: analysis.category,
    modelTokens,
    classTerms: [...new Set(analysis.forms.map((form) => form.toLowerCase()))],
    comparison: comparison.length >= 2 ? comparison : null,
    accessoryQuery: isAccessoryQuery(base),
    constraints: parsed.constraints,
    tsquery,
    expansions: analysis.expansions,
  };
}
