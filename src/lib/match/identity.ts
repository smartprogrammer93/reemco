/**
 * Matcher v2 — identity extraction (Recovery Plan §3.3 item 1).
 *
 * Identity first: GTIN/EAN/UPC, MPN, manufacturer model number and Apple-style
 * part numbers beat any title similarity. A wrong match is worse than a
 * missing one, so an identity is only emitted when it is real evidence:
 *
 *  - GTIN digits must pass the mod-10 check digit — a 13-digit price or pack
 *    count in a title is not a barcode;
 *  - a model number is the canonical extractor's code-shaped token (it already
 *    refuses generation suffixes like "iphone17");
 *  - source-provided identities (the retailer's own feed) are trusted as
 *    given, normalized and scoped global/retailer exactly as the source says.
 *
 * Every value comes from the fetched item; nothing is bundled.
 */
import { canonicalFields } from "@/lib/collect/canonical-product";
import type { IdentityKind, ProductIdentity } from "@/lib/retailers/types";
import { matchableTitle } from "./normalize";

export type MatchIdentityKind = IdentityKind;
export type IdentityScope = "global" | "retailer";

export interface MatchIdentity {
  kind: MatchIdentityKind;
  value: string;
  normalized: string;
  scope: IdentityScope;
}

/**
 * Normalize an upstream identity; returns null when the value cannot be trusted.
 *
 * Matcher v3 — a manufacturer code is compared across stores that spell it
 * differently: case, spaces, dashes and region suffixes (`/XZN`, `-XSA`). The
 * normal form removes those separators and the trailing Kuwait/GCC region
 * code, so "UA75U8000FU/XZN" and "ua75u8000fu" are one identity. GTIN stays
 * digits only.
 */
export function normalizeIdentity(kind: IdentityKind, value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (kind === "gtin") {
    const digits = trimmed.replace(/[^0-9]/g, "");
    return [8, 12, 13, 14].includes(digits.length) ? digits : null;
  }
  // A retailer SKU is their own opaque id: keep its spelling, only upper-case
  // and collapse spaces. Manufacturer codes get the separator/region fold.
  const normalized =
    kind === "sku" ? trimmed.toUpperCase().replace(/\s+/g, " ") : normalizedCode(trimmed);
  return normalized.length > 0 && normalized.length <= 64 ? normalized : null;
}

/** Region suffixes a GCC retailer appends to a manufacturer code. */
const REGION_SUFFIX_RE = /(XZN|XSA|XSG|XUA|XAR|XFA|XME|XEG|XEV|XKU|XAA|XJO|XSD|XSS|XSR)$/;

/** One spelling for a manufacturer code: upper case, separators gone, a
 *  trailing region suffix stripped when a real base code remains. */
export function normalizedCode(value: string): string {
  let code = value.trim().toUpperCase();
  // "UA75U8000FU/XZN" or "UA75U8000FU / XZN": the suffix after the slash is
  // the region, not the model.
  const slash = code.indexOf("/");
  if (slash > 0) code = code.slice(0, slash);
  code = code.replace(/[\s\-_.]+/g, "");
  const suffix = REGION_SUFFIX_RE.exec(code);
  if (suffix && code.length - suffix[1].length >= 8) code = code.slice(0, -suffix[1].length);
  return code;
}

/** True when two normalized manufacturer codes name the same SKU: equal, or
 *  one is the other with a region/vendor prefix/suffix (length >= 6). */
export function codesAgree(a: string, b: string): boolean {
  const left = normalizedCode(a);
  const right = normalizedCode(b);
  if (left === "" || right === "" || left === right) return true;
  const [short, long] = left.length <= right.length ? [left, right] : [right, left];
  if (short.length < 6) return false;
  return long.startsWith(short) || long.endsWith(short);
}

/** GS1 mod-10 check digit for GTIN-8/12/13/14. */
export function validGtin(digits: string): boolean {
  if (![8, 12, 13, 14].includes(digits.length)) return false;
  let sum = 0;
  const body = digits.slice(0, -1);
  for (let i = 0; i < body.length; i += 1) {
    const digit = Number(body[body.length - 1 - i]);
    sum += digit * (i % 2 === 0 ? 3 : 1);
  }
  const check = (10 - (sum % 10)) % 10;
  return check === Number(digits[digits.length - 1]);
}

function dedupe(identities: MatchIdentity[]): MatchIdentity[] {
  const seen = new Set<string>();
  const out: MatchIdentity[] = [];
  for (const identity of identities) {
    const key = `${identity.scope}:${identity.kind}:${identity.normalized}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(identity);
  }
  return out;
}

/** The GTINs a title states: standalone digit runs with a valid check digit. */
export function gtinsInTitle(title: string): string[] {
  const found: string[] = [];
  for (const match of title.matchAll(/(?<!\d)(\d{8,14})(?!\d)/g)) {
    const digits = match[1];
    if (![8, 12, 13, 14].includes(digits.length)) continue;
    if (!validGtin(digits)) continue;
    found.push(digits);
  }
  return found;
}

/** The manufacturer model number a title prints, as identity evidence. */
export function modelNumberInTitle(title: string): string {
  return canonicalFields(matchableTitle(title)).modelNumber.toUpperCase();
}

/**
 * A title-derived code strong enough to be a stored GLOBAL identity. A family
 * code read off one retailer's prose ("M70H" on two TV sizes) is useful for
 * attribute matching but must not claim the catalog-wide identity slot; a real
 * shelf code (two digit runs, "AF3500", "MDWL4AB") may.
 */
export function strongModelNumber(code: string): boolean {
  if (code === "") return false;
  // A dimension ("180X200", "70X140") is two digit runs but not a model: it
  // names the size of a mattress, a sheet and a towel alike, so as a global
  // identity it folds every bedding product of that size onto one card. Those
  // rows still join on their family (brand + model line + size), which keeps
  // a mattress with its own siblings and never with a bed frame.
  if (isDimensionCode(code)) return false;
  const runs = (code.match(/\d+/g) ?? []).length;
  if (runs >= 2) return true;
  if (/^[a-z]{1,2}\d{3,}$/i.test(code)) return true;
  return /^[a-z]{2,5}\d{1,4}[a-z]{2,}$/i.test(code);
}

/** A code that is really a size: two figures joined by an x ("180x200",
 *  "11x14.5"). A furniture feed prints the size in its model field, and as a
 *  catalog-wide identity it folds a bed frame, a mattress and a bedroom set
 *  of that size onto one card. */
export function isDimensionCode(value: string): boolean {
  // The feed may print the unit too ("180x200 cm"), and the identity fold
  // strips the separators ("180X200CM"), so both spellings have to read.
  const compact = value.trim().replace(/[\s\-_.]+/g, "");
  return /^\d+(?:\.\d+)?[x×]\d+(?:\.\d+)?(?:cm|mm|m|inch|in)?$/i.test(compact);
}

/**
 * Every identity this item carries: the source's own identities first, then
 * the title-derived model number and barcode. The caller resolves the product
 * identity-first from this list.
 */
export function extractIdentities(raw: {
  title: string;
  identities?: ProductIdentity[];
}): MatchIdentity[] {
  const identities: MatchIdentity[] = [];
  for (const identity of raw.identities ?? []) {
    const normalized = normalizeIdentity(identity.kind, identity.value);
    if (!normalized) continue;
    // A size in the feed's model field is not a model: the family/variant
    // tuple already carries it, and every same-size product would fold.
    if (identity.kind === "model" && isDimensionCode(identity.value)) continue;
    identities.push({
      kind: identity.kind,
      value: identity.value.trim(),
      normalized,
      scope: identity.scope === "retailer" ? "retailer" : "global",
    });
  }
  for (const gtin of gtinsInTitle(raw.title)) {
    identities.push({ kind: "gtin", value: gtin, normalized: gtin, scope: "global" });
  }
  const model = modelNumberInTitle(raw.title);
  if (model && strongModelNumber(model)) {
    identities.push({ kind: "model", value: model, normalized: model, scope: "global" });
  }
  return dedupe(identities);
}
