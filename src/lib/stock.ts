/**
 * REEA-186 — in-stock-only search results by default, with an opt-in toggle
 * ("Show out-of-stock items") on the search-results surface.
 *
 * Same shared contract as the REEA-170 country filter, one rule per surface:
 *  - the server filters the live offer set right after collection and BEFORE
 *    pagination, so counts, best-price flags, retailer counts and cheaper
 *    alternatives are all computed from the visible offer set;
 *  - the client re-applies the same pass idempotently on the server-served
 *    data and in full on the static-host catalog fallback.
 *
 * Semantics chosen for "items known to be out of stock":
 *  - offer rows with `inStock === false` are hidden by default; with the
 *    toggle enabled every offer row shows again;
 *  - a product card whose offers are ALL out of stock disappears with them
 *    (no empty card is left behind);
 *  - offers without a stock signal stay visible — only a KNOWN out-of-stock
 *    is hidden, so missing availability data never silently drops a listing.
 *
 * The toggle rides the URL (`/results?q=…&oos=1`) exactly like the country
 * selection: the ACTIVE choice is a link target, every derived figure
 * re-collects live under it, and the same-tab remembered preference lives in
 * a module-level slot (REEA-84 pattern) so a new search from the header form
 * carries it without re-selecting. No cookies / localStorage / cross-session
 * ids. Product pages are NOT touched by this filter: the detail view keeps
 * showing in-stock and out-of-stock options together (spec §"Product page").
 *
 * Offers always come from the live per-retailer adapters; this module only
 * selects among what was just fetched — never a bundled catalog.
 */
import type { NormalizedProduct, PriceOffer } from "@/types/product";
import type { CountryCode } from "@/lib/country";
import { HOME_MARKET, isCrossMarketOffer } from "@/lib/market";
import { alternativeFromPriceOf } from "@/lib/alternatives";

/**
 * Allowlisted normalize of the `?oos=` search param. Checked ⇔ "1"/"true";
 * unchecked ⇔ ""/"0"/"false" (an unchecked hidden field submits an empty
 * value); unset → null so the next fallback in the resolution chain applies.
 */
export function sanitizeShowOutOfStock(raw: unknown): boolean | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "1" || v === "true") return true;
  if (v === "" || v === "0" || v === "false") return false;
  return null;
}

/**
 * REEA-1177 AC 6d-2 — allowlisted normalize of the `?stock=` param:
 * `in` = in-stock only (showOutOfStock false), `all` = show every listing
 * (true). Null for invalid/absent so the legacy `?oos=` layer can apply.
 */
export function sanitizeStockParam(raw: unknown): boolean | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "in") return false;
  if (v === "all") return true;
  return null;
}

/**
 * REEA-1177 AC 6d-2 — the results page's stock resolution: explicit
 * `?stock=in|all` first, then the legacy `?oos=` flag, default in-stock only.
 * A copied URL reproduces the view because the chip writes the same param.
 */
export function resolveResultsStock(rawStock: unknown, rawOos: unknown): boolean {
  const stock = sanitizeStockParam(rawStock);
  if (stock !== null) return stock;
  return sanitizeShowOutOfStock(rawOos) ?? false;
}

/** True unless the listing is KNOWN out of stock (missing signal stays). */
export function offerIsVisible(o: Pick<PriceOffer, "inStock">): boolean {
  return o.inStock !== false;
}

/** Visible offers under the selection, order preserved. */
export function filterOffersByStock<T extends Pick<PriceOffer, "inStock">>(
  offers: T[],
  showOutOfStock: boolean,
): T[] {
  if (showOutOfStock) return offers;
  return offers.filter(offerIsVisible);
}

/**
 * Apply the selection to a normalized-product list. With the toggle enabled
 * this is a no-op passthrough; otherwise out-of-stock offer rows are dropped,
 * cards left with no visible offer are dropped too, and alternative
 * `fromPrice` figures are recomputed from the visible offers of the referenced
 * product (alternatives with no visible offer are dropped). On the server path
 * this runs after the server's identical pass, so it is idempotent there and
 * is the whole filter on the static-host catalog fallback.
 *
 * REEA-822 — the optional `keep` predicate exempts matching cards from the
 * card-level drop when ALL their offers are out of stock: the card survives
 * with its full live offer set and renders its honest out-of-stock state.
 * The exact-SKU results view passes the REEA-743 code match here — an
 * honest zero may only state that the SKU has no offers at all, never that
 * its only answer is merely unavailable (REEA-758 check-1 lead guard). Every
 * non-matching card keeps the plain REEA-186 contract.
 */
export function filterProductsByStock(
  products: NormalizedProduct[],
  showOutOfStock: boolean,
  keep?: (p: NormalizedProduct) => boolean,
): NormalizedProduct[] {
  if (showOutOfStock) return products;
  const out: NormalizedProduct[] = [];
  for (const p of products) {
    const offers = filterOffersByStock(p.offers, false);
    if (offers.length === 0) {
      if (keep?.(p) && p.offers.length > 0) out.push(p);
      continue;
    }
    const alternatives = p.alternatives.flatMap((a) => {
      const alt = products.find((x) => x.productId === a.productId);
      if (!alt) return [a];
      const altOffers = filterOffersByStock(alt.offers, false);
      if (altOffers.length === 0) return [];
      // REEA-1236 — rebuild the "from" figure in KWD-space with the winning
      // offer's own currency + native amount. The old pass took the raw native
      // minimum, so a SAR 3,279 listing painted "from KD 3,279" on a card whose
      // headline said KD 383.44.
      const priced = alternativeFromPriceOf(altOffers);
      // REEA-1360 reopen — carry the referenced item's own retailer image so
      // the alternatives ledger can render a real 64px thumb.
      const image = a.image ?? alt.image ?? altOffers.find((o) => o.image)?.image;
      return priced == null
        ? []
        : [{ ...a, ...priced, ...(image ? { image } : {}) }];
    });
    out.push({ ...p, offers, alternatives });
  }
  return out;
}

/**
 * REEA-213 — which card in a FINAL sorted list carries the single "Best
 * price" badge: the first card that has at least one in-stock offer; when no
 * card in the list is stocked, the first card. Callers compute it per
 * rendered block (Devices container, plain list) so the badge never scans
 * past the top block — cheaper lower-tier cards cannot steal it.
 */
/**
 * REEA-213 — which card in a FINAL sorted list carries the single "Best
 * price" badge: the first card that has at least one in-stock offer; when no
 * card in the list is stocked, the first card. Callers compute it per
 * rendered block (Devices container, plain list) so the badge never scans
 * past the top block — cheaper lower-tier cards cannot steal it.
 * REEA-963 FR-1.4 — a best-price claim rests only on offers that passed the
 * query-time sanity pass: cards whose in-stock offers are ALL flagged are
 * skipped, and when the list holds in-stock offers but every one is flagged
 * the claim is suppressed (-1) instead of resting on flagged prices. The
 * zero-stock fallback keeps the old first-card rule.
 */
export function bestBadgeIndex(
  products: readonly NormalizedProduct[],
  scope: CountryCode | null = HOME_MARKET,
): number {
  // REEA-1142 AC2 — the "Best price" claim rests only on offers of the
  // SELECTED market. A cross-market (converted) offer may rank inside its
  // labeled group, but it can never carry an unqualified Kuwait best claim.
  const i = products.findIndex((p) =>
    p.offers.some(
      (o) => o.inStock && o.sanity?.status !== "flagged" && !isCrossMarketOffer(o, scope),
    ),
  );
  if (i >= 0) return i;
  // No local claim available: a cross-market-only stocked card still owns the
  // flag SLOT (the pending "Checking Kuwait stores…" state needs an owner),
  // but the card withholds "Best price" itself. A list whose in-stock offers
  // are ALL flagged suppresses the claim (-1), as before.
  const crossStocked = products.findIndex((p) =>
    p.offers.some(
      (o) => o.inStock && o.sanity?.status !== "flagged" && isCrossMarketOffer(o, scope),
    ),
  );
  if (crossStocked >= 0) return crossStocked;
  const anyStocked = products.findIndex((p) => p.offers.some((o) => o.inStock));
  if (anyStocked >= 0) return -1; // stocked, but only flagged — no claim
  return products.length > 0 ? 0 : -1;
}

/* ---- Same-tab remembered selection (existing module-slot pattern). ---- */
let rememberedShowOutOfStock: boolean | null = null;

/** Toggle clicks record the choice for the next search's hidden input. */
export function rememberShowOutOfStock(value: boolean | null): void {
  rememberedShowOutOfStock = value;
}

export function recallShowOutOfStock(): boolean | null {
  return rememberedShowOutOfStock;
}

/** Test support: deterministic starting point across cases. */
export function resetStockPrefs(): void {
  rememberedShowOutOfStock = null;
}
