/**
 * REEA-170 — country filter for the search-results experience (KWD-first).
 *
 * One shared contract for the whole filter path so every surface derived
 * from offers honors the same selection:
 *  - each retailer adapter tags its live hits with a country (see
 *    src/lib/collect/live-search.ts); the server filters hits right before
 *    grouping, so main prices, availability, retailer counts, best-price
 *    flags and cheaper alternatives are ALL computed from the filtered set;
 *  - the bundled static-export fallback feed (catalog offers) carries only a
 *    currency, so client-side filtering maps currency → country there.
 *
 * Persistence follows the app's existing preference/store mechanism (REEA-84
 * same-tab pattern in useCollection.ts): the ACTIVE choice rides on the URL
 * (`/results?q=…&c=KW`) and the remembered choice lives in a module-level
 * slot that survives client-side navigations within the tab session. A new
 * search picks the value up through the hidden input in SearchForm, so the
 * selection carries over without being re-selected.
 *
 * REEA-280 layers two things on top of that contract:
 *  - a DEFAULT market derived from the coarse Accept-Language hint when the
 *    shopper has stated nothing else (ar-KW/en-KW → Kuwait/KWD; ar-SA →
 *    Saudi/SAR; ar-EG/en-EG → Egypt/EGP). Unmapped locales keep the old
 *    "All" behavior — the hint only picks among the three existing tabs;
 *  - the one-tap pill choice persists across sessions through a SINGLE
 *    language-preference cookie (`rc_market`) — the only persistent storage
 *    the app keeps; it holds nothing but the shopper's own market pick
 *    (or an explicit "ALL" for the All tab).
 * Resolution order everywhere: explicit `?c=` → the cookie → the header hint.
 *
 * Graceful degradation: with no selection (null) every offer matches and
 * behavior is identical to the pre-feature page.
 */
import type { NormalizedProduct } from "@/types/product";
import { alternativeFromPriceOf } from "@/lib/alternatives";
// REEA-1714 — internal navigation builders carry the URL-borne probe tag.
import { withProbe } from "@/lib/probe-carry";

export const COUNTRY_OPTIONS = [
  { code: "KW", label: "Kuwait", currency: "KWD" },
  { code: "SA", label: "Saudi Arabia", currency: "SAR" },
  { code: "EG", label: "Egypt", currency: "EGP" },
] as const;

export type CountryCode = (typeof COUNTRY_OPTIONS)[number]["code"];

/** Allowlisted normalize of the `?c=` search param; anything else → All. */
export function sanitizeCountry(raw: unknown): CountryCode | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toUpperCase();
  return COUNTRY_OPTIONS.find((o) => o.code === v)?.code ?? null;
}

/**
 * REEA-1177 AC 6d-2 — allowlisted normalize of the `?market=` param. Returns
 * the explicit ALL sentinel, a served market, or null for an invalid/absent
 * value (so the resolution chain can fall through).
 */
export function sanitizeMarket(raw: unknown): CountryCode | "ALL" | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toUpperCase();
  if (v === "ALL") return "ALL";
  return sanitizeCountry(v);
}

/** Country selection → its currency code — the lead figure's space on price
 *  rows (REEA-283): SA→SAR, KW→KWD, EG→EGP. */
export function currencyForCountry(code: CountryCode): string {
  return COUNTRY_OPTIONS.find((o) => o.code === code)?.currency ?? "KWD";
}

/* ---- REEA-280 — locale-aware market default + one persisted preference. ---- */

/** The single language-preference cookie. No other persistent storage. */
export const MARKET_COOKIE = "rc_market";
/** A year: a deliberate market pick outlives the session it was made in. */
const MARKET_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/**
 * Normalize the cookie value. `ALL` is the explicit All-tab choice — it
 * reads back as the plain null ("match every offer") selection; unknown or
 * absent values read as null so the next hint layer still applies.
 */
export function normalizeMarketCookie(raw: unknown): CountryCode | "ALL" | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toUpperCase();
  if (v === "ALL") return "ALL";
  return sanitizeCountry(v);
}

/** Region-subtag → tab map. Coarse on purpose (AC-2): only the region
 *  decides, and only the three served markets map. */
const REGION_COUNTRY: Record<string, CountryCode> = { KW: "KW", SA: "SA", EG: "EG" };

/**
 * Coarse Accept-Language hint (REEA-280 AC-2): walk the header's locales in
 * weight order (q descending, stable on equal q, exactly as RFC 9110 orders
 * them) and take the first region subtag that maps to a served market. A
 * language-only tag ("ar", "en") carries no market signal and is skipped —
 * guessing past the explicit region would be profiling, not a hint. No match
 * keeps today's "All" behavior.
 */
export function countryFromAcceptLanguage(header: string | null | undefined): CountryCode | null {
  if (!header) return null;
  const entries: { country: CountryCode | null; q: number; order: number }[] = [];
  header.split(",").forEach((part, order) => {
    const segments = part.trim().split(";");
    const locale = segments[0]?.trim();
    if (!locale) return;
    let q = 1;
    for (const p of segments.slice(1)) {
      const m = /^q=(\d(?:\.\d+)?)$/i.exec(p.trim());
      if (m) q = Number(m[1]);
    }
    const region = locale.split("-")[1]?.toUpperCase();
    entries.push({
      country: region ? REGION_COUNTRY[region] ?? null : null,
      q: Number.isFinite(q) ? q : 1,
      order,
    });
  });
  entries.sort((a, b) => b.q - a.q || a.order - b.order);
  for (const e of entries) if (e.country) return e.country;
  return null;
}

/**
 * The one resolution chain every surface shares (REEA-280): explicit `?c=`
 * wins (it is the shopper's stated choice for THIS view — even `c=all`
 * counts, dropping to the unfiltered list); otherwise the persisted pill
 * choice from the language-preference cookie; otherwise the coarse header
 * hint. Unset at every layer keeps the pre-feature "All" behavior.
 */
export function resolveCountrySelection(
  rawParam: unknown,
  cookieRaw: unknown,
  acceptLanguage: string | null | undefined,
): CountryCode | null {
  const param = Array.isArray(rawParam) ? rawParam[0] : rawParam;
  if (typeof param === "string" && param.trim() !== "") return sanitizeCountry(param);
  const cookie = normalizeMarketCookie(cookieRaw);
  if (cookie === "ALL") return null;
  if (cookie) return cookie;
  return countryFromAcceptLanguage(acceptLanguage);
}

/**
 * REEA-1770 — Kuwait is the ONLY served market (Recovery Plan §2.5: "remove all
 * non-Kuwait retailers from shopper surfaces… delete the Saudi/Egypt filters").
 *
 * The legacy resolution chain below still parses `?market=`, the legacy `?c=`,
 * the persisted `rc_market` cookie and the Accept-Language region hint, so an
 * old copied URL or a returning shopper's stale cookie cannot change what the
 * site serves. Whatever it resolves to is clamped to Kuwait:
 *
 *  - `market=sa` / `market=eg` / `market=ALL` from a pre-1770 link → Kuwait;
 *  - a persisted `rc_market=SA` cookie → Kuwait (nothing rewrites it, and
 *    nothing has to: the served view no longer depends on it);
 *  - `ar-SA` / `en-EG` Accept-Language hints → Kuwait.
 *
 * Returning a concrete "KW" (never null) is deliberate: the fan-out and the
 * render both filter on it, so an offer whose storefront stamped SAR/EGP/AED
 * is dropped from every surface (see `matchesCountry`).
 */
export function resolveResultsMarket(
  _rawMarket: unknown,
  _rawLegacyC: unknown,
  _cookieRaw: unknown,
  _acceptLanguage: string | null | undefined,
): CountryCode | null {
  return "KW";
}

/**
 * Currency → country mapping for offer surfaces that only carry a currency
 * (catalog feed offers, LiveOffer rows). Mirrors the adapter tags: KWD stores
 * answer from Kuwait, jarir.com from Saudi Arabia, amazon.eg from Egypt.
 */
const CURRENCY_COUNTRY: Record<string, CountryCode> = {
  KWD: "KW",
  SAR: "SA",
  EGP: "EG",
};

export function countryForCurrency(currency: string): CountryCode | null {
  return CURRENCY_COUNTRY[currency.trim().toUpperCase()] ?? null;
}

/** True when the offer belongs to the selection; no selection always matches. */
export function matchesCountry(country: CountryCode | null, currency: string): boolean {
  if (!country) return true;
  return countryForCurrency(currency) === country;
}

/** Offers visible under the selection, order preserved. */
export function filterOffersByCountry<T extends { currency: string }>(
  offers: T[],
  country: CountryCode | null,
): T[] {
  if (!country) return offers;
  return offers.filter((o) => matchesCountry(country, o.currency));
}

/**
 * Apply the selection to a normalized-product list client-side. On the live
 * server path the offers are already filtered before grouping (this is then
 * an idempotent pass); on the static-host catalog fallback this is the filter.
 * Alternative `fromPrice` figures are recomputed from the filtered offers of
 * the referenced product, and alternatives left with no matching offer are
 * dropped — everything derived from offers honors the selection.
 */
export function filterProductsByCountry(
  products: NormalizedProduct[],
  country: CountryCode | null,
): NormalizedProduct[] {
  if (!country) return products;
  return products.map((p) => {
    const offers = filterOffersByCountry(p.offers, country);
    const alternatives = p.alternatives.flatMap((a) => {
      const alt = products.find((x) => x.productId === a.productId);
      if (!alt) return [a];
      const altOffers = filterOffersByCountry(alt.offers, country);
      if (altOffers.length === 0) return [];
      // REEA-1236 — KWD-space rebuild with the winning offer's own currency +
      // native amount; a raw native minimum must never reach a KD label.
      const priced = alternativeFromPriceOf(altOffers);
      const image = a.image ?? alt.image ?? altOffers.find((o) => o.image)?.image;
      return priced == null
        ? []
        : [{ ...a, ...priced, ...(image ? { image } : {}) }];
    });
    return { ...p, offers, alternatives };
  });
}

/** Build the results URL the pills and carry-over links share. REEA-186: the
 *  optional stock-selection flag rides along so alternatives/pill navigation
 *  keeps the shopper's "show out-of-stock" choice; unset keeps today's URLs. */
export function buildResultsHref(
  query: string,
  page: number,
  country: CountryCode | null,
  showOutOfStock = false,
  /** REEA-1714 — the URL-borne probe tag, when this visit carries one. */
  probe?: string | null,
): string {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  if (page > 1) params.set("page", String(page));
  // REEA-1177 AC 6d-2 — the shareable URL carries the market and stock
  // selections in the addressable form. Kuwait/in-stock are the defaults, so
  // they are omitted; ALL is explicit (otherwise it would reproduce Kuwait).
  // REEA-1322 — the addressable contract is `market=kw|sa|eg|ALL`: country
  // codes are lowercase so the chip-written URL is byte-identical to the
  // self-canonical (AC1); the ALL sentinel stays uppercase.
  if (country === null) params.set("market", "ALL");
  else if (country !== "KW") params.set("market", country.toLowerCase());
  if (showOutOfStock) params.set("stock", "all");
  const qs = params.toString();
  return withProbe(qs ? `/results?${qs}` : "/results", probe);
}

/**
 * REEA-1140 — the product link carries the query it was collected for, so the
 * detail page re-runs the SAME live fan-out and the SAME merge map instead of
 * decoding the slug into a different search phrase (which is how a 5-offer
 * card landed on a 1-retailer PDP). Country rides along for the same reason:
 * the detail view must derive its figures from the filtered offer set the
 * shopper was looking at.
 */
export function buildProductHref(
  productId: string,
  query: string,
  country: CountryCode | null,
  /** REEA-1246 — the clicked card's offer set (lib/pdp-click-seed.ts). The
   *  detail view seeds its first paint from it, so the click shows the shelf's
   *  price even when the shelf's query memo has not finalized yet. */
  seed?: string | null,
  /** REEA-1714 — the URL-borne probe tag, when this visit carries one. */
  probe?: string | null,
): string {
  const params = new URLSearchParams();
  if (query) params.set("q", query);
  // REEA-1177 AC 6d-2 — carry the market in the addressable form so the
  // detail view reproduces the shelf the shopper came from.
  // REEA-1322 — same lowercase country form as buildResultsHref; `o` is the
  // clicked-card seed and stays an internal optimisation (the share builders
  // strip it, the PDP canonical never carries it).
  if (country === null) params.set("market", "ALL");
  else if (country !== "KW") params.set("market", country.toLowerCase());
  if (seed) params.set("o", seed);
  const qs = params.toString();
  return withProbe(`/product/${encodeURIComponent(productId)}${qs ? `?${qs}` : ""}`, probe);
}

/* ---- Remembered selection: same-tab slot + the one preference cookie. ---- */

let rememberedCountry: CountryCode | null = null;

/** Pill clicks record the choice for the next search's hidden input AND for
 *  the next visit: the same write lands in the single language-preference
 *  cookie (REEA-280 AC-2 — a one-tap SAR/EGP switch persists; clicking All
 *  persists the explicit unfiltered choice as `ALL`). The cookie write is
 *  guarded so non-browser hosts (vitest node env, prerender) stay on the
 *  module slot alone. */
export function rememberCountry(code: CountryCode | null): void {
  rememberedCountry = code;
  if (typeof document !== "undefined") {
    document.cookie = `${MARKET_COOKIE}=${code ?? "ALL"}; path=/; max-age=${MARKET_COOKIE_MAX_AGE}; SameSite=Lax`;
  }
}

/** The cookie read behind the same-tab slot: a returning tab (or a fresh
 *  page-load on the static-host fallback) picks the persisted choice up
 *  without re-selecting. */
export function readMarketCookie(): CountryCode | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${MARKET_COOKIE}=([^;]*)`));
  const value = normalizeMarketCookie(match?.[1]);
  return value === "ALL" ? null : value;
}

/**
 * REEA-1616 — the RAW persisted market value (`kw|sa|eg|ALL`) for the client
 * popstate re-resolution. Unlike readMarketCookie this keeps the explicit ALL
 * sentinel, so a forward entry that omits `market` resolves exactly the way
 * the server would resolve the same address (cookie → Accept-Language → KW).
 */
export function readMarketCookieRaw(): string | undefined {
  if (typeof document === "undefined") return undefined;
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${MARKET_COOKIE}=([^;]*)`));
  return match?.[1];
}

export function recallCountry(): CountryCode | null {
  return rememberedCountry ?? readMarketCookie();
}

/** Test support: deterministic starting point across cases. */
export function resetCountryPrefs(): void {
  rememberedCountry = null;
  if (typeof document !== "undefined") {
    document.cookie = `${MARKET_COOKIE}=; path=/; max-age=0`;
  }
}
