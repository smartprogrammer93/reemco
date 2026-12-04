/**
 * REEA-1322 — the ONE canonical/share URL contract for `/results` and
 * `/product/<slug>`.
 *
 * PM decision on REEA-1309 items 2 and 3 (binding):
 *  - filter state stays in the query string and a non-default view is
 *    SELF-CANONICAL, so a copied address declares the view it reproduces;
 *  - no sort control is added; `sort` is reserved and unknown values are
 *    ignored exactly like every other unknown param;
 *  - the canonical share URL is route + `q` (results) / slug + `q` (PDP) +
 *    locale + non-default filter state. `o` (the clicked-card offers seed)
 *    and `rc_refresh` / `_r` (transient refresh markers) never enter it.
 *
 * Addressable param contract (documented on the ticket, not renamed here):
 *  - `market=kw|sa|eg|ALL` — default `kw`; `ALL` is the All chip. The default
 *    is omitted from the canonical, every other value is carried. Values are
 *    normalized to the contract's lowercase country form; the `ALL` sentinel
 *    stays uppercase so it cannot be confused with a country code.
 *  - `stock=all` — default in-stock only; `all` includes out-of-stock.
 *  - `page=N` — supported, canonical only for page > 1.
 *  - Reserved, not implemented: `sort=<value>`, `verified=1`, `coupons=1`.
 *    They are simply absent from the canonical because they do not change the
 *    view; no reader may reject them.
 *  - Unknown/invalid values are ignored (the resolution chain falls back to
 *    the default) and never produce a 5xx.
 *  - Defaults are pinned (KW, in-stock). Changing a default is a breaking
 *    change to shared links: note it and migrate the canonical.
 *
 * Pure and dependency-free of I/O: callers pass the raw request params and
 * receive the exact search string the canonical (and every share surface)
 * must carry. The locale prefix is applied by lib/locale-url.ts, so an AR
 * page canonicalises to `/ar/...` with the SAME search string.
 */
import { sanitizeMarket, type CountryCode } from "@/lib/country";
import { sanitizePage, sanitizeSearchQuery } from "@/lib/search-params";
import { sanitizeShowOutOfStock, sanitizeStockParam } from "@/lib/stock";

/** The pinned default market: the company's home market (KW). */
export const DEFAULT_RESULTS_MARKET: CountryCode = "KW";
/** The pinned default stock view: in-stock only. */
export const DEFAULT_SHOW_OUT_OF_STOCK = false;

/** The reserved, not-implemented params. Documented so a future reader does
 *  not mistake their absence from the canonical for a dropped feature. */
export const RESERVED_PARAMS = ["sort", "verified", "coupons"] as const;

/** A Next search-param value may arrive as a repeated array; the resolution
 *  chain reads the first value everywhere, so the canonical does the same. */
function firstParam(raw: unknown): unknown {
  return Array.isArray(raw) ? raw[0] : raw;
}

/**
 * The addressable `market=` value for an EXPLICIT selection, or null when the
 * selection is the pinned default, absent, or invalid (all of which the
 * server resolves as the default and therefore omits from the canonical).
 *
 * `market=ALL` is carried (it is a distinct, addressable view); `kw` is not.
 */
export function canonicalMarketParam(raw: unknown): string | null {
  const market = sanitizeMarket(firstParam(raw));
  if (market === null) return null;
  if (market === "ALL") return "ALL";
  if (market === DEFAULT_RESULTS_MARKET) return null;
  return market.toLowerCase();
}

/**
 * The addressable `stock=` value for an EXPLICIT selection. `stock=all` is
 * carried; the in-stock default is omitted. The legacy `?oos=1` flag is
 * normalized onto the modern `stock=all` address so one view has one URL.
 */
export function canonicalStockParam(rawStock: unknown, rawOos: unknown): string | null {
  const stock = sanitizeStockParam(firstParam(rawStock));
  const value =
    stock !== null ? stock : sanitizeShowOutOfStock(firstParam(rawOos));
  if (value === null || value === DEFAULT_SHOW_OUT_OF_STOCK) return null;
  return "all";
}

/**
 * The typed variant for surfaces that already hold the resolved selection
 * (a card/share component). `undefined` means "the surface does not know the
 * viewer's selection" and omits the param; `null` is the explicit ALL chip.
 */
export function shareMarketParam(
  market: CountryCode | "ALL" | null | undefined,
): string | null {
  if (market === undefined) return null;
  if (market === null || market === "ALL") return "ALL";
  if (market === DEFAULT_RESULTS_MARKET) return null;
  return market.toLowerCase();
}

export interface ResultsUrlState {
  /** Sanitized query text (empty when absent). */
  query: string;
  /** Sanitized page (1 when absent/invalid). */
  page: number;
  /** Addressable non-default market value, or null. */
  market: string | null;
  /** Addressable non-default stock value, or null. */
  stock: string | null;
}

/**
 * Resolve the addressable state from raw request params. Explicit `market=`
 * wins over the legacy `?c=` exactly like the server chain; an invalid
 * `market=` falls through to `c=` (and then to the default).
 */
export function resultsUrlStateFromParams(params: {
  q?: unknown;
  page?: unknown;
  market?: unknown;
  c?: unknown;
  stock?: unknown;
  oos?: unknown;
}): ResultsUrlState {
  const query = sanitizeSearchQuery(firstParam(params.q)) ?? "";
  const page = sanitizePage(firstParam(params.page));
  const explicitMarket = sanitizeMarket(firstParam(params.market));
  const legacyMarket = sanitizeMarket(firstParam(params.c));
  const market = explicitMarket ?? legacyMarket;
  return {
    query,
    page,
    market:
      market === null
        ? null
        : market === "ALL"
          ? "ALL"
          : market === DEFAULT_RESULTS_MARKET
            ? null
            : market.toLowerCase(),
    stock: canonicalStockParam(params.stock, params.oos),
  };
}

/** Build the search string for a resolved addressable state. Parameter order
 *  is stable (`q`, `page`, `market`, `stock`) so the canonical is one string,
 *  not a family of equivalent permutations. The query keeps the site's
 *  canonical `%20` encoding (the form the sitemap and the pre-existing
 *  canonical use), not the `+` form of a form submission. */
export function resultsSearchFromState(state: ResultsUrlState): string {
  const parts: string[] = [];
  if (state.query !== "") parts.push(`q=${encodeURIComponent(state.query)}`);
  if (state.page > 1) parts.push(`page=${state.page}`);
  if (state.market !== null) parts.push(`market=${state.market}`);
  if (state.stock !== null) parts.push(`stock=${state.stock}`);
  return parts.length === 0 ? "" : `?${parts.join("&")}`;
}

/**
 * The `/results` canonical search string (including the leading `?`), for a
 * non-default filtered view. AC1: `?q=iphone&market=sa&stock=all`.
 *
 * `sort`/`verified`/`coupons` are accepted (so a caller can pass the whole
 * request) and deliberately ignored: they are reserved, not implemented, and
 * an unknown value can never enter the canonical or break the render.
 *
 * REEA-1714 AC4 — `probe` is the URL-borne measurement tag. It is accepted so
 * a caller can pass the whole request, and deliberately omitted: a tagged
 * visit and an untagged one are ONE document URL, never a duplicate-URL class.
 */
export function canonicalResultsSearch(params: {
  q?: unknown;
  page?: unknown;
  market?: unknown;
  c?: unknown;
  stock?: unknown;
  oos?: unknown;
  sort?: unknown;
  verified?: unknown;
  coupons?: unknown;
  probe?: unknown;
}): string {
  return resultsSearchFromState(resultsUrlStateFromParams(params));
}

/**
 * The `/product/<slug>` canonical search string. Per the PM decision the PDP
 * canonical keeps `q` out (it is provenance for the collection, not identity)
 * and carries only a non-default market when one is explicitly declared.
 * `o=` (clicked-card seed) and `rc_refresh`/`_r` are transient and never enter.
 * REEA-1714 AC4 — `probe` is the URL-borne measurement tag and never enters
 * the PDP canonical either.
 */
export function canonicalPdpSearch(params: {
  market?: unknown;
  c?: unknown;
  probe?: unknown;
}): string {
  const explicitMarket = sanitizeMarket(firstParam(params.market));
  const legacyMarket = sanitizeMarket(firstParam(params.c));
  const market = explicitMarket ?? legacyMarket;
  const value =
    market === null
      ? null
      : market === "ALL"
        ? "ALL"
        : market === DEFAULT_RESULTS_MARKET
          ? null
          : market.toLowerCase();
  return value === null ? "" : `?market=${value}`;
}
