/**
 * REEA-1898 — the fragrance identity.
 *
 * A perfume has no model code and no shelf model line: the same bottle is
 * spelled "Dior Sauvage Eau de Toilette 100 ml" at one store and "Dior Sauvage
 * For Men EDT - 100 ml" at another. What identifies it is the house, the line
 * (the flanker name), the concentration (EDP, EDT, parfum, extrait, elixir),
 * the volume, and whether it is a tester or a gift set — a 3-piece gift set is
 * not the bottle, and a 60 ml parfum is not its 100 ml eau de toilette.
 *
 * Everything is read from the fetched title. `perfumeOf` returns null when the
 * title names no concentration, so a non-fragrance never enters the rule.
 */
import { canonicalFields, canonicalTokens } from "@/lib/ingest/canonical-product";
import { parseSizePack } from "@/lib/catalog/pack";

export interface PerfumeIdentity {
  /** The house (canonical brand token), e.g. "dior". */
  brand: string;
  /** The sorted flanker/line words, e.g. "sauvage" or "eau sauvage extreme". */
  line: string;
  /** The concentration, one canonical spelling, or "". */
  concentration: string;
  /** The stated volume in millilitres, or null. */
  volumeMl: number | null;
  /** The title says tester. */
  tester: boolean;
  /** The title says gift set / coffret / set. */
  giftSet: boolean;
  /** The gender the title states ("men", "women", "unisex"), or "". */
  gender: string;
}

/** Concentration phrases, specific-first so "eau de parfum" never reads as a
 *  bare "parfum" and "eau de toilette" never as "toilette". */
const CONCENTRATIONS: readonly { id: string; re: RegExp }[] = [
  { id: "edp", re: /\beau\s+de\s+parfum\b|\bedp\b/i },
  { id: "edt", re: /\beau\s+de\s+toilette\b|\bedt\b/i },
  { id: "extrait", re: /\bextrait(?:\s+de\s+parfum)?\b/i },
  { id: "elixir", re: /\belixir\b/i },
  { id: "cologne", re: /\beau\s+de\s+cologne\b|\bcologne\b/i },
  { id: "parfum", re: /\bparfum\b/i },
];

/** The whole concentration phrase is removed before the line is read, so "Eau
 *  Sauvage Eau de Toilette" keeps "eau sauvage" as its line while "Sauvage
 *  EDT" keeps "sauvage". */
const CONCENTRATION_PHRASE_RE =
  /\beau\s+de\s+parfum\b|\beau\s+de\s+toilette\b|\beau\s+de\s+cologne\b|\bextrait(?:\s+de\s+parfum)?\b|\belixir\b|\bedp\b|\bedt\b|\bparfum\b|\bcologne\b/gi;

/** Words that spell the gender, the tester/gift-set state or the bottle, not
 *  the line. */
const LINE_NOISE: ReadonlySet<string> = new Set([
  "de", "du", "toilette", "spray", "vaporisateur", "vapourisateur", "natural",
  "splash", "tester", "men", "man", "mens", "women", "woman", "womens",
  "him", "her", "for", "homme", "femme", "unisex", "unisexe", "pour",
  "ml", "l", "oz", "litre", "litres", "liter", "liters",
  "pc", "pcs", "piece", "pieces", "set", "gift", "box", "coffret",
  // House-name words a retailer prefixes to the same bottle: "Christian Dior"
  // and "Dior" are one house, so the prefix is not part of the flanker line.
  "christian", "yves", "saint", "laurent", "dolce", "gabbana", "paco",
  "rabanne", "carolina", "herrera", "jean", "paul", "gaultier", "tom", "ford",
  "hugo", "boss", "calvin", "klein", "maison", "martin", "margiela", "jo",
  "malone", "swiss", "arabian", "haramain", "paris", "corner", "ard",
  "zaafaran", "elie", "saab", "narciso", "rodriguez", "francis", "kurkdjian",
  "by", "kilian", "acqua", "di", "parma",
]);

/** A size span in the title ("100 ml", "1.7 oz", "3.4fl oz"). */
const SIZE_SPAN_RE =
  /\d+(?:[.,]\d+)?\s*(?:ml|millilit(?:re|er)s?|l|litres?|liters?|ltrs?|fl\s*oz|oz|cl|غرام|مل|لتر)(?![a-zء-ي])/gi;

const TESTER_RE = /\btester\b/i;
const MEN_RE = /\b(?:men|man|mens|him|homme|pour\s+homme|for\s+men)\b/i;
const WOMEN_RE = /\b(?:women|woman|womens|her|femme|pour\s+femme|for\s+women|for\s+her)\b/i;
const UNISEX_RE = /\bunisex(?:e)?\b/i;
const GIFT_SET_RE =
  /\b(?:gift\s+set|gift\s+box|coffret|set\s+of|\d+\s*(?:pcs|pieces?|pc)\s+set|\d+\s*-\s*(?:pcs|pieces?|pc)\s+set)\b/i;

/** Accent folding: "Extrême" and "Extreme" are one flanker. */
function foldDiacritics(value: string): string {
  return value.normalize("NFD").replace(/\p{Diacritic}/gu, "");
}

/** The fragrance identity a title names, or null when it names no concentration. */
export function perfumeOf(title: string): PerfumeIdentity | null {
  const folded = foldDiacritics(title).toLowerCase();
  const brand = canonicalFields(title).brand;
  if (brand === "") return null;
  let concentration = "";
  for (const { id, re } of CONCENTRATIONS) {
    if (re.test(folded)) {
      concentration = id;
      break;
    }
  }
  if (concentration === "") return null;
  const pack = parseSizePack(title);
  const volumeMl = pack && pack.basis === "volume" ? Math.round(pack.total) : null;
  const brandTokens = new Set(brand.split(" ").filter(Boolean));
  const line = [
    ...new Set(
      canonicalTokens(folded.replace(CONCENTRATION_PHRASE_RE, " ").replace(SIZE_SPAN_RE, " ")).filter(
        (token) =>
          token.length >= 2 &&
          !brandTokens.has(token) &&
          !LINE_NOISE.has(token) &&
          !/^\d/.test(token),
      ),
    ),
  ]
    .sort()
    .join(" ");
  const gender = UNISEX_RE.test(folded)
    ? "unisex"
    : MEN_RE.test(folded)
      ? "men"
      : WOMEN_RE.test(folded)
        ? "women"
        : "";
  return {
    brand,
    line,
    concentration,
    volumeMl,
    tester: TESTER_RE.test(folded),
    giftSet: GIFT_SET_RE.test(folded),
    gender,
  };
}

/** True when two listings are the same sellable fragrance: same house, same
 *  line, same concentration, same volume (when both state one), and both are
 *  (or both are not) a tester or a gift set. */
export function samePerfume(a: PerfumeIdentity, b: PerfumeIdentity): boolean {
  if (a.brand !== b.brand || a.line === "" || a.line !== b.line) return false;
  if (a.concentration !== b.concentration) return false;
  if (a.tester !== b.tester || a.giftSet !== b.giftSet) return false;
  // A house sells the same flanker for him and for her; "unisex" or an unstated
  // gender is a wildcard, but "men" never joins "women".
  if (
    (a.gender === "men" && b.gender === "women") ||
    (a.gender === "women" && b.gender === "men")
  ) {
    return false;
  }
  if (a.volumeMl !== null && b.volumeMl !== null) {
    const scale = Math.max(a.volumeMl, b.volumeMl, 1);
    if (Math.abs(a.volumeMl - b.volumeMl) > Math.max(scale * 0.02, 1)) return false;
  }
  return true;
}

/** The blocking key the resolver and the repair pass group on: house + line. */
export function perfumeBlockKey(identity: PerfumeIdentity): string {
  return `${identity.brand}|${identity.line}`;
}
