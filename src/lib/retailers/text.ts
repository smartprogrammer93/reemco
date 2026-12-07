/**
 * Shared text, URL and money helpers for retailer parsers.
 *
 * A retailer source is read as structured data wherever it publishes one; this
 * module holds the small pieces every parser needs to turn a published field
 * into a catalog value. Nothing here guesses: a missing value stays missing.
 */
import { kwd3, type WarrantyType } from "@/lib/retailers/types";

/** Strip tags and entities from a retailer's HTML description. */
export function stripHtml(html: string | undefined): string | undefined {
  if (!html) return undefined;
  const text = html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
  return text ? text.slice(0, 600) : undefined;
}

/** Resolve a source URL (absolute, protocol-relative or path) against the retailer origin. */
export function absoluteUrl(raw: unknown, baseUrl: string): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const url = new URL(raw.trim(), baseUrl);
    return url.protocol === "http:" || url.protocol === "https:" ? url.toString() : null;
  } catch {
    return null;
  }
}

/**
 * A numeric amount as a 3-decimal KWD string. KWD has fils, so a source value
 * with more precision is rounded to the nearest fils; a zero/negative/NaN
 * amount is not a price and returns null.
 */
export function kwdOfNumber(value: unknown): string | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : Number.NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  try {
    return kwd3(n.toFixed(3));
  } catch {
    return null;
  }
}

/** GTIN-8/12/13/14 check digit; an unvalidated barcode is not a global identity. */
export function isValidGtin(raw: string): boolean {
  if (!/^\d{8}$|^\d{12,14}$/.test(raw)) return false;
  const digits = raw.split("").map(Number);
  const check = digits.pop() as number;
  let sum = 0;
  for (let i = digits.length - 1, weight = 3; i >= 0; i -= 1, weight = weight === 3 ? 1 : 3) {
    sum += digits[i] * weight;
  }
  return (10 - (sum % 10)) % 10 === check;
}

/** A published code that looks like a manufacturer code (letters and digits, no spaces). */
export function isManufacturerCode(value: string): boolean {
  const trimmed = value.trim();
  if (trimmed.length < 4 || trimmed.length > 40) return false;
  if (!/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(trimmed)) return false;
  return /[0-9]/.test(trimmed) && /[A-Za-z]/.test(trimmed);
}

/**
 * The model the retailer publishes. Two real shapes exist: a spec table
 * (`<td>Model</td><td>…</td>`) and a bullet list (`Model: …`), plus a trailing
 * `- MODEL` in titles (Panasonic TN-43S55CGU).
 */
export function extractModel(html: string | undefined, title: string): string | undefined {
  const table = /<td[^>]*>\s*(?:Model(?:\s*(?:Number|No\.?))?|الموديل)\s*<\/td>\s*<td[^>]*>\s*([^<]{2,120}?)\s*<\/td>/i.exec(
    html ?? "",
  );
  if (table) return table[1].replace(/\s+/g, " ").trim().slice(0, 80) || undefined;

  const text = stripHtml(html) ?? "";
  const labelled = /(?:^|\s)(?:Model(?:\s*(?:Number|No\.?))?|الموديل)\s*:\s*([^:]{2,80})(?=\s+[A-Z][A-Za-z0-9 /&.-]{1,30}:|$)/i.exec(
    text,
  );
  if (labelled) return labelled[1].replace(/\s+/g, " ").trim().slice(0, 80) || undefined;

  const trailing = /\s[-–]\s([A-Za-z0-9][A-Za-z0-9._/-]{2,24})\s*$/.exec(title.trim());
  if (trailing && /\d/.test(trailing[1]) && /[A-Za-z]/.test(trailing[1])) return trailing[1];
  return undefined;
}

const WORD_NUMBERS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
};

function toNumber(token: string): number | null {
  const lower = token.toLowerCase();
  if (WORD_NUMBERS[lower] !== undefined) return WORD_NUMBERS[lower];
  const n = Number.parseInt(token, 10);
  return Number.isFinite(n) ? n : null;
}

const NUMBER_WORD = "one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve";

/**
 * Warranty provenance and term from the retailer's own published text. The
 * type is only set when the source names it; a bare "1 Year Warranty" stays
 * `unknown` because it does not say whether it is the local agent's.
 *
 * Region variants are the other common signal in Kuwait listings: "(Global)"
 * and "Middle East Version" stock carries the international warranty, while a
 * "Japanese VR" unit is a parallel import with no local agent behind it.
 */
export function warrantyFromText(text: string | undefined): { type: WarrantyType; months?: number } {
  const haystack = text ?? "";
  let type: WarrantyType = "unknown";
  if (/grey\s*import|parallel\s*import|موازي|japan(?:ese)?\s*(?:vr|version|import)|ياباني/i.test(haystack)) {
    type = "grey_import";
  } else if (
    /international(?:\s+(?:warranty|version))?|global\s*version|\(global\)|middle\s*east\s*version|imported|ضمان\s*دولي/i.test(
      haystack,
    )
  ) {
    type = "international";
  } else if (
    /official(?:\s+(?:agent|dealer|warranty))?|local\s*(?:agent|warranty)|ضمان\s*الوكيل|وكيل/i.test(haystack)
  ) {
    type = "official";
  }

  let months: number | undefined;
  const years = /(\d+|one|two|three|four|five)\s*(?:years?|سنة|سنوات)/i.exec(haystack);
  const monthMatch = /(\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\s*(?:months?|شهر|أشهر)/i.exec(
    haystack,
  );
  if (years) {
    const n = toNumber(years[1]);
    if (n !== null) months = n * 12;
  } else if (monthMatch) {
    const n = toNumber(monthMatch[1]);
    if (n !== null) months = n;
  }
  return { type, ...(months !== undefined ? { months } : {}) };
}

/**
 * Delivery ETA in days from a retailer's published sentence ("delivery in 3
 * weeks", "next day", "same day"). Only a phrase the source wrote produces a
 * value; an unstated ETA stays undefined.
 */
export function deliveryEtaFromText(text: string | undefined): string | undefined {
  const haystack = text ?? "";
  const weeks = new RegExp(`(?:within|in|خلال|بعد)\\s*(${NUMBER_WORD}|\\d+)\\s*(?:working\\s*)?(?:weeks?|أسابيع)`, "i").exec(
    haystack,
  );
  if (weeks) {
    const n = toNumber(weeks[1]);
    if (n !== null) {
      const days = n * 7;
      return `${days} days`;
    }
  }
  const range = new RegExp(
    `(${NUMBER_WORD}|\\d+)\\s*(?:-|–|to|إلى)\\s*(${NUMBER_WORD}|\\d+)\\s*(?:(?:working|business)\\s*)?(?:days?|يوم|أيام)`,
    "i",
  ).exec(haystack);
  if (range) {
    const from = toNumber(range[1]);
    const to = toNumber(range[2]);
    if (from !== null && to !== null) return from === to ? `${to} days` : `${from}-${to} days`;
  }
  const within = new RegExp(
    `(?:within|خلال)\\s*(${NUMBER_WORD}|\\d+)\\s*(?:(?:working|business)\\s*)?(?:days?|يوم|أيام)`,
    "i",
  ).exec(haystack);
  if (within) {
    const n = toNumber(within[1]);
    if (n !== null) return `${n} day${n === 1 ? "" : "s"}`;
  }
  if (/next[- ]day|اليوم\s*التالي/i.test(haystack)) return "1 day";
  if (/same[- ]day|نفس\s*اليوم/i.test(haystack)) return "same day";
  return undefined;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&",
  quot: '"',
  apos: "'",
  lt: "<",
  gt: ">",
  nbsp: " ",
  ndash: "–",
  mdash: "—",
  hellip: "…",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
};

/** Decode the entities retailers actually publish in titles and descriptions. */
export function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&([a-z]+);/gi, (match, name) => NAMED_ENTITIES[name.toLowerCase()] ?? match)
    .replace(/\s+/g, " ")
    .trim();
}

/** A 3-decimal KWD amount from an integer published in minor units (×1000). */
export function kwdFromMinor(minor: string | number, exponent = 3): string {
  const raw = typeof minor === "number" ? Math.trunc(minor).toString() : minor.trim();
  if (!/^\d+$/.test(raw)) throw new Error(`not a minor-unit amount: ${JSON.stringify(minor)}`);
  const scale = BigInt(10) ** BigInt(exponent);
  const value = BigInt(raw);
  const whole = value / scale;
  const fraction = (value % scale).toString().padStart(exponent, "0");
  return `${whole}.${fraction}`;
}

