/**
 * REEA-1255 — the WhatsApp text+link share behind the comparison surface.
 *
 * Visual/UX source of truth: REEA-1257 `spec` (placement, payload, states,
 * EN/AR copy, 375/1280). This module owns the PAYLOAD only; the anchor's
 * placement/states live in ShareWhatsAppButton.
 *
 * Spec §3 rules implemented here:
 *  - product title = the rendered title (cleanDisplayTitle), capped at 80;
 *  - offers = the surface's in-market, IN-STOCK offers, deduped by retailer
 *    (cheapest per retailer), sorted ascending by the converted KD value,
 *    capped at 3;
 *  - each line = `{n}. {retailer} {price}` where price is the same
 *    formatCountryPrice figure the surface renders (`≈KD` preserved for a
 *    non-KWD source, never a bare native amount under a KD label);
 *  - link = the canonical PDP URL (origin + /product/<id>), with `?q=` only
 *    when the surface's rendered PDP link carries it; every other parameter
 *    is stripped;
 *  - AR wraps the Latin retailer/price runs and a Latin product title in
 *    U+2066/U+2069 so the RTL sentence does not reorder them;
 *  - 0 in-stock offers = the not-stocked template with the PDP link, never
 *    `KD 0`;
 *  - `href = https://wa.me/?text=` + encodeURIComponent(message), asserted
 *    under 2,000 characters.
 *
 * REEA-1348 — the payload is variant-aware when the surface passes the
 * selected variant: `shareTitle` names the variant the page is showing (the
 * h1/selected chip) and `variantDeltaKwd` prices that variant, so a shopper
 * can never share a message that names one variant while quoting another's
 * amount. Both are optional and default to the record title / zero delta, so
 * surfaces without a variant picker (result cards) are byte-identical.
 *
 * Pure: no clock, no randomness, no client env reads. The server render
 * passes origin/query/locale/country down, so SSR and hydration agree.
 */
import type { CountryCode } from "@/lib/country";
import { shareMarketParam } from "@/lib/canonical-url";
import { cleanDisplayTitle } from "@/lib/display-title";
import { formatCountryPrice, toKwdNumeric } from "@/lib/format";
import type { Locale } from "@/lib/i18n";
import { SHARE_COPY } from "@/lib/share-copy";
import { localizedPath } from "@/lib/locale-url";
import { HOME_MARKET, isCrossMarketOffer } from "@/lib/market";
import type { NormalizedProduct, PriceOffer } from "@/types/product";

/** Spec §3.1 — 3 offer lines max. */
export const WHATSAPP_SHARE_MAX_OFFERS = 3;
/** Spec §3.2 rule 4 — the final wa.me URL must stay under 2,000 chars. */
export const WHATSAPP_SHARE_MAX_HREF = 2000;
/** Spec §3.2 rule 1 — title cap (77 + ellipsis). */
export const WHATSAPP_SHARE_MAX_TITLE = 80;

/** Bidi isolate characters for the AR message (spec §3.2 rule 7). */
const LRI = "\u2066";
const PDI = "\u2069";

export interface WhatsAppShare {
  /** `https://wa.me/?text=…` — the rendered anchor href. */
  href: string;
  /** Decoded prefilled message (also emitted as data-share-message). */
  message: string;
  /** True when at least one in-stock in-market offer rode the message. */
  hasOffers: boolean;
}

/** Cap the rendered title per spec §3.2 rule 1 (77 + …). */
export function capShareTitle(raw: string): string {
  const clean = cleanDisplayTitle(raw).replace(/\s+/g, " ").trim();
  if (clean.length <= WHATSAPP_SHARE_MAX_TITLE) return clean;
  return `${clean.slice(0, WHATSAPP_SHARE_MAX_TITLE - 3)}…`;
}

/** The canonical PDP URL: origin + /product/<id>, plus ?q= only when the
 *  surface's rendered PDP link carries the query, plus the declared
 *  non-default filter state. Transient params (`o` clicked-card seed,
 *  `rc_refresh` / `_r` refresh markers) are never copied: the recipient runs
 *  a fresh collection.
 *  REEA-1321 — the URL is locale-scoped: a share started on an Arabic surface
 *  links /ar/product/<id>, so the recipient opens Arabic rather than falling
 *  back to their own cookie locale (the URL is the source of truth).
 *  REEA-1322 — a share started on a filtered results view carries the active
 *  market (`market=sa`, `market=ALL`) and, when the shopper had the
 *  out-of-stock reveal on, `stock=all`. `undefined` market means the surface
 *  does not know the selection and omits the param; `null` is the explicit
 *  All chip. */
export function buildPdpShareUrl(
  origin: string,
  productId: string,
  query?: string,
  locale: Locale = "en",
  market?: CountryCode | "ALL" | null,
  showOutOfStock = false,
): string {
  const path = localizedPath(locale, `/product/${encodeURIComponent(productId)}`);
  const base = `${origin.replace(/\/+$/, "")}${path}`;
  const parts: string[] = [];
  // `encodeURIComponent` (not URLSearchParams) keeps the existing `%20` space
  // encoding every PDP share link has used, so old and new links stay one form.
  if (query && query.trim() !== "") parts.push(`q=${encodeURIComponent(query.trim())}`);
  const marketParam = shareMarketParam(market);
  if (marketParam !== null) parts.push(`market=${marketParam}`);
  if (showOutOfStock) parts.push("stock=all");
  return parts.length === 0 ? base : `${base}?${parts.join("&")}`;
}

interface ShareOffer {
  retailer: string;
  price: string;
  kwd: number;
}

/**
 * The offers the surface renders for the selected market, in-stock only,
 * deduped by retailer (cheapest per retailer), ascending by converted KD.
 *
 * REEA-1348 — `variantDeltaKwd` is the selected variant's KWD-space delta
 * against the variant the surface headlines (the same figure ProductHero adds
 * to the hero price and prints on the chip). It rides KWD offers only: a
 * variant delta is a KD amount, so adding it to a foreign-currency row would
 * mix currencies. 0 (or absent) is the cheapest selection and changes nothing.
 */
export function shareOffers(
  product: NormalizedProduct,
  scope: CountryCode,
  locale: Locale = "en",
  variantDeltaKwd = 0,
): ShareOffer[] {
  const delta = Number.isFinite(variantDeltaKwd) ? variantDeltaKwd : 0;
  const byRetailer = new Map<string, ShareOffer>();
  for (const offer of product.offers as PriceOffer[]) {
    if (!offer.inStock) continue;
    if (isCrossMarketOffer(offer, scope)) continue;
    const retailer = (offer.merchant ?? "").trim();
    if (!retailer) continue;
    const key = retailer.toLowerCase();
    const native =
      delta !== 0 && offer.currency.trim().toUpperCase() === "KWD" ? offer.price + delta : offer.price;
    const kwd = toKwdNumeric(native, offer.currency);
    const candidate: ShareOffer = {
      retailer,
      price: formatCountryPrice(native, offer.currency, scope, locale).primary,
      kwd,
    };
    const current = byRetailer.get(key);
    if (!current || candidate.kwd < current.kwd) byRetailer.set(key, candidate);
  }
  return [...byRetailer.values()]
    .sort((a, b) => a.kwd - b.kwd || a.retailer.localeCompare(b.retailer))
    .slice(0, WHATSAPP_SHARE_MAX_OFFERS);
}

function hasArabic(text: string): boolean {
  return /[\u0600-\u06FF]/.test(text);
}

function bidiTitle(title: string, locale: Locale): string {
  // Spec §3.2 rule 7 — isolate a Latin title inside the AR sentence.
  return locale === "ar" && !hasArabic(title) ? `${LRI}${title}${PDI}` : title;
}

function offerToken(offer: ShareOffer, locale: Locale, index: number): string {
  const token = `${offer.retailer} ${offer.price}`;
  return locale === "ar" ? `${index + 1}. ${LRI}${token}${PDI}` : `${index + 1}. ${token}`;
}

export function buildWhatsAppShare(opts: {
  product: NormalizedProduct;
  /** The query the surface was reached with; omitted on a direct PDP visit. */
  query?: string;
  /** Server-resolved site origin (lib/site-origin.ts). */
  origin: string;
  locale: Locale;
  /** Viewer's market selection; null = the explicit All chip, undefined =
   *  the surface does not know it (omitted from the shared URL). */
  country?: CountryCode | null;
  /**
   * REEA-1322 — true when the shopper had the results out-of-stock reveal on;
   * the shared URL carries `stock=all` so the recipient sees the same filtered
   * view. Ignored by the PDP (it always shows the full offer set).
   */
  showOutOfStock?: boolean;
  /**
   * REEA-1348 — the title the surface actually renders (the PDP's h1, which
   * names the SELECTED variant). The product record's own `title` is the
   * group's arbitrary member spelling, so a share built from it can name a
   * variant the page is not showing. Absent = the record title (cards).
   */
  shareTitle?: string;
  /**
   * REEA-1348 — the selected variant's KWD-space delta against the variant
   * the surface headlines, exactly the figure the hero price and the selected
   * chip carry. Applied to KWD offers only; absent/0 changes nothing.
   */
  variantDeltaKwd?: number;
}): WhatsAppShare {
  const t = SHARE_COPY[opts.locale];
  const scope = opts.country ?? HOME_MARKET;
  const title = capShareTitle(opts.shareTitle ?? opts.product.title);
  const pdpUrl = buildPdpShareUrl(
    opts.origin,
    opts.product.productId,
    opts.query,
    opts.locale,
    opts.country,
    opts.showOutOfStock ?? false,
  );
  const offers = shareOffers(opts.product, scope, opts.locale, opts.variantDeltaKwd ?? 0);

  const message =
    offers.length > 0
      ? opts.locale === "ar"
        ? `${bidiTitle(title, "ar")} — ${t.shareWaLead}\n${offers
            .map((o, i) => offerToken(o, "ar", i))
            .join("\n")}\n${t.shareWaLink} ${pdpUrl}`
        : `${title} — ${t.shareWaLead}\n${offers
            .map((o, i) => offerToken(o, "en", i))
            .join("\n")}\n${t.shareWaLink} ${pdpUrl}`
      : opts.locale === "ar"
        ? `${bidiTitle(title, "ar")} — ${t.shareWaNotStocked} ${pdpUrl}`
        : `${title} — ${t.shareWaNotStocked} ${pdpUrl}`;

  return {
    href: `https://wa.me/?text=${encodeURIComponent(message)}`,
    message,
    hasOffers: offers.length > 0,
  };
}
