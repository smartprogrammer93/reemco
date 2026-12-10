"use client";

/**
 * REEA-1360 — the product/comparison surface to the Mizan spec (§4.3):
 * 375 header with a 112px image frame + `IMAGE VIA {RETAILER}` caption + a
 * 24/29 title and a 40x40 share control at the title's inline-end; the
 * best-price panel grammar (`BEST EFFECTIVE PRICE` 9px mono, verified stamp,
 * price 40px/52px, delta, 48px full-width CTA, 8px fine print); the
 * price-spread ruler with an aria-hidden SVG and an sr-only carrier table; a
 * tear-off coupon that appears only after its owning retailer answered; two
 * 64px alternatives ledger rows; a 375 sticky best-live-price bar that only
 * appears once the panel scrolls out; and the 1280 `1fr` + 360px sticky side
 * rail carrying the panel and the collection log.
 *
 * The identity (image, one h1) ships in the server render; every price,
 * coupon, delta and collection row derives from the SAME request-scoped
 * resolution the page and its metadata share (lib/pdp-page-data.ts), so one
 * screen never shows two contradicting freshness passes. Every clock value
 * comes from the page's baked `renderStartMs`; the client ticker only starts
 * after mount (REEA-283/REEA-1091, no React #418).
 */

import { Suspense, useEffect, useRef, useState, use } from "react";
import LocaleLink from "@/components/LocaleLink";
import { useCollection, type CollectionPhase } from "@/lib/collect/useCollection";
import type { CollectJob, LiveOffer } from "@/lib/collect/types";
import type { CountryCode } from "@/lib/country";
import {
  HOME_MARKET,
  crossMarketHeadlineParts,
  headlineOfferFor,
  isCrossMarketOffer,
  marketName,
  marketPriceLabel,
  marketStockLabel,
  offerMarket,
  scopeProductsByMarket,
  sortOffersByMarket,
} from "@/lib/market";
import { formatCountryPrice } from "@/lib/format";
// REEA-1236 — the PDP rail shares the results rail's ONE figure contract.
import { railFromPriceLabel, railFromPriceLabelGuarded } from "@/lib/alternatives";
import { bestCouponForOffer, composePrice, realCouponsFor } from "@/lib/price-composition";
import PriceCompositionLine from "@/components/PriceCompositionLine";
import TrackedOutboundLink from "@/components/TrackedOutboundLink";
import CollectionPulse from "@/components/CollectionPulse";
import OfferStatusToken, { StatusLegend, statusCopy } from "@/components/OfferStatus";
// REEA-1255 / REEA-1361 — the SAME share menu the results surface uses
// (no parallel PDP implementation): the PDP is the other comparison surface.
import ShareMenu from "@/components/ShareMenu";
import { useProbeTag } from "@/components/ProbeProvider";
import { buildResultsHref } from "@/lib/country";
// REEA-1714 — the PDP's comparison links and offer CTAs keep the probe tag.
import { withProbe } from "@/lib/probe-carry";
import { cleanDisplayTitle, displayCardTitle, displayTitleChanged } from "@/lib/display-title";
import { proxiedImageSrc } from "@/lib/image-proxy";
import StoresLine from "@/components/StoresLine";
import SafeProductImage from "@/components/SafeProductImage";
import ProductImageFallback from "@/components/ProductImageFallback";
import PdpActions from "@/components/product/PdpActions";
import { AlertButton } from "@/components/ds";
import { shopperCopy } from "@/lib/shopper-copy";
import { categoryArtOf } from "@/lib/category-art";
import type { SavedProduct } from "@/lib/shopper-list";
import { cheapestListedKwd, foldAlternativeRows } from "@/components/ProductResultCard";
import { absoluteStamp, ageSeconds, localizedAgeFor, localizedAgeFromStamp } from "@/lib/relative-time";
import { checkedAgeBareLabel, checkedAgeLabel, clientLocale, fill, getStrings, type Locale } from "@/lib/i18n";
import { isStaleCoupon } from "@/lib/coupon-validity";
import {
  applicablePromotions,
  promotionLine,
  promotionTerms,
  type Promotion,
} from "@/lib/promotions/apply";
import { offerStatusForLiveOffer } from "@/lib/offer-status";
// REEA-1162 — one row per distinct retailer offer and a distinct-retailer
// count line: the collect run scrapes one listing per merged-card row, so a
// retailer's same-price colourway listings arrived as duplicate rows.
import { dedupeRetailerOfferRows, distinctRetailerCount, mergeInheritedOfferRows } from "@/lib/offer-rows";
// REEA-1817 — an offer more than 60% below the card median leaves the main
// offers table and rides the hidden "possible mismatch" disclosure.
import { isPossibleMismatchOffer } from "@/lib/sanity-verdict";
// REEA-1246 — the ONE headline claim (in-stock wins; OOS is a price reference).
import { pdpHeadlineClaim } from "@/lib/pdp-click-seed";
// REEA-1246 AC3 — one row per RETAILER in the collection log, exactly the
// fold the collection rail already uses.
import { foldLaneChipsByRetailer, type LaneChip } from "@/lib/lane-chips";
import type { Coupon, NormalizedProduct } from "@/types/product";

/** REEA-1142 — market-scoped order: the selected market's offers lead, the
 *  cross-market ones follow as a labeled group (same ladder inside each). */
function sortLiveOffers(offers: LiveOffer[], scope: CountryCode | null): LiveOffer[] {
  return sortOffersByMarket(offers, null, scope);
}

/** Deterministic expiry label: `30 NOV` / `30 نوفمبر`, derived from the ISO
 *  date with a fixed month table (never `toLocaleDateString`, so the server
 *  and the browser cannot disagree and hydration stays clean). */
const EN_MONTHS = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"];
const AR_MONTHS = [
  "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو",
  "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
];
function expiryLabel(iso: string | null, locale: Locale): string | null {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso);
  if (!m) return null;
  const month = Number(m[2]);
  if (month < 1 || month > 12) return null;
  const day = Number(m[3]);
  if (!Number.isFinite(day)) return null;
  return `${day} ${locale === "ar" ? AR_MONTHS[month - 1] : EN_MONTHS[month - 1]}`;
}

/** Mizan §3.9 — the price-spread ruler. Marks are plotted only for offers
 *  that actually arrived; the sr-only table is the real carrier (retailer,
 *  price, status), so the SVG is a delighter, never the only comparison
 *  surface. The AR axis is mirrored by computed coordinates — never a CSS
 *  mirror, which would mirror the text too. */
function PriceRuler({
  offers,
  locale,
  nowMs,
}: {
  offers: LiveOffer[];
  locale?: Locale;
  nowMs: number;
}) {
  const l = locale ?? clientLocale();
  const t = getStrings(l);
  const priced = offers
    .filter((o) => o.currency.trim().toUpperCase() === "KWD" && Number.isFinite(o.price) && o.price > 0)
    .sort((a, b) => a.price - b.price);
  if (priced.length === 0) return null;
  const min = priced[0].price;
  const max = priced[priced.length - 1].price;
  const span = Math.max(max - min, 0.001);
  const mirror = l === "ar";
  // Inline-start is left in LTR and right in RTL; the lowest mark sits at the
  // inline-start in both, so the axis itself reverses.
  const plot = (p: number) => {
    const frac = priced.length === 1 ? 0 : (p - min) / span;
    return mirror ? 308 - frac * 296 : 12 + frac * 296;
  };
  const anchor = mirror ? "end" : "start";
  return (
    <figure className="rc-price-ruler">
      <figcaption>
        <span>{t.priceSpread}</span>
        <span className="rc-price-ruler-count">{priced.length}</span>
      </figcaption>
      <svg viewBox="0 0 320 64" aria-hidden="true" focusable="false">
        <line x1="12" y1="40" x2="308" y2="40" stroke="currentColor" strokeWidth="1.5" />
        <line x1="12" y1="34" x2="12" y2="46" stroke="currentColor" strokeWidth="1.5" />
        <line x1="308" y1="34" x2="308" y2="46" stroke="currentColor" strokeWidth="1.5" />
        {priced.map((o, i) => {
          const x = plot(o.price);
          const status = offerStatusForLiveOffer(o, nowMs);
          const fillColour =
            status === "verified"
              ? "var(--rc-ink)"
              : status === "stale"
                ? "var(--rc-line-strong)"
                : "var(--rc-warn)";
          return (
            <g key={`${o.merchant}-${o.price}-${i}`}>
              <line x1={x} y1="34" x2={x} y2="46" stroke="currentColor" strokeWidth="1.5" />
              <rect
                x={x - 2.5}
                y="28"
                width="5"
                height="5"
                fill={i === 0 ? "var(--rc-live)" : fillColour}
                stroke="var(--rc-ink)"
                strokeWidth="1"
              />
            </g>
          );
        })}
      </svg>
      <div className="rc-price-ruler-legend">
        <bdi className="tabular">{formatCountryPrice(min, "KWD", HOME_MARKET, l).primary}</bdi>
        <bdi className="tabular">{formatCountryPrice(max, "KWD", HOME_MARKET, l).primary}</bdi>
      </div>
      <div className="sr-only">
        <table>
          <caption>{t.priceSpread}</caption>
          <thead>
            <tr>
              <th scope="col">{t.tableRetailer}</th>
              <th scope="col">{t.tablePrice}</th>
              <th scope="col">{t.tableStatus}</th>
            </tr>
          </thead>
          <tbody>
            {priced.map((o, i) => (
              <tr key={`${o.merchant}-${o.price}-${i}`}>
                <th scope="row">{o.merchant}</th>
                <td>{formatCountryPrice(o.price, "KWD", HOME_MARKET, l).primary}</td>
                <td>{statusCopy(offerStatusForLiveOffer(o, nowMs), l).label}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <span className="sr-only" aria-hidden="true" data-ruler-anchor={anchor} />
    </figure>
  );
}

function ProductMedia({
  product,
  merchant,
  locale,
}: {
  product: NormalizedProduct;
  /** REEA-1360 §3.2 — the retailer the fetched image came from. */
  merchant?: string | null;
  locale?: Locale;
}) {
  // REEA-1128 — same proxied-source policy as the results card: a Shopify
  // product photo is fetched through our own origin, so the hero cannot show
  // a broken thumbnail (or log a console 403) when the retailer CDN refuses
  // the browser's hotlink fetch. A proxied source uses the retrying image so a
  // refusal wave does not leave the hero on the miss glyph.
  const src = proxiedImageSrc(product.image ?? product.offers.find((o) => o.image)?.image);
  const alt = `${cleanDisplayTitle(product.title)} — product image`;
  const t = getStrings(locale ?? clientLocale());
  return (
    <div className="rc-product-media-wrap">
      <div className="rc-product-media">
        {src ? (
          <>
            {/* REEA-1592 — the hero photo is in the server HTML but its bytes
                arrive after first paint, so the frame used to paint an empty
                white ~320px box. A deliberate loading fill sits behind the
                image; REEA-1773 — SafeProductImage swaps to the neutral
                category illustration if the photo never decodes. */}
            <span className="rc-media-skeleton" aria-hidden />
            <SafeProductImage src={src} alt={alt} title={product.title} width={320} height={320} />
          </>
        ) : (
          /* REEA-1773 — no fetched image: a neutral category illustration,
             never a stock photo and never a blank frame. */
          <ProductImageFallback title={product.title} size={320} />
        )}
      </div>
      <p className="rc-image-caption">
        {src && merchant ? fill(t.imageVia, { x: merchant }) : t.noImageFromRetailer}
      </p>
    </div>
  );
}

function HeroOfferRow({
  offer,
  locale,
  nowMs,
  primary,
  scope,
  priceDelta = 0,
  promotions = [],
}: {
  offer: LiveOffer;
  locale?: Locale;
  nowMs: number;
  primary: boolean;
  /** REEA-1142 — the market this surface speaks for. */
  scope: CountryCode | null;
  /** Plan §5.4 — bank-card offers and retailer coupons from the catalog. A
   *  promotion is a published term shown beside the offer; it never changes
   *  the price on the row. */
  promotions?: Promotion[];
  /** REEA-1350 §3.7 — the selected variant's KWD delta, so the hero row's
   *  figure moves with the variant the shopper picked and never disagrees
   *  with the price above it. 0 for the cheapest (default) selection. */
  priceDelta?: number;
}) {
  const t = getStrings(locale ?? clientLocale());
  const status = offerStatusForLiveOffer(offer, nowMs);
  const age = ageSeconds(offer.collectedAt, nowMs);
  // AC1 — a cross-market row keeps its own currency and carries the ≈KD
  // reference behind it, so a Saudi price never reads as a Kuwait price.
  const cross = isCrossMarketOffer(offer, scope);
  const market = offerMarket(offer.currency);
  const price = formatCountryPrice(offer.price + priceDelta, offer.currency, null, locale);
  // Plan §5.4 — what applies to THIS row right now. Kuwait/KWD rows only: a
  // foreign listing never borrows a Kuwait card campaign.
  const applied =
    offer.currency === "KWD"
      ? applicablePromotions(
          {
            retailer: offer.merchant,
            priceKwd: (Math.round((offer.price + priceDelta) * 1000) / 1000).toFixed(3),
          },
          promotions,
          nowMs,
        )
      : { bankCard: null, coupon: null, all: [] };
  return (
    /* REEA-1719 item 2 — the PDP offer row is a real 5-column ledger
       (Retailer · Price · Stock · Status · Checked) plus its CTA. Each cell is
       a grid item in a shared track template that the header above uses too,
       so header x = row x; the price, checked stamp and CTA can no longer
       intersect. RTL mirrors the whole grid (the document direction flips
       auto-placement), never an individual child reorder.
       Item 3 — the checked cell is the row's ONE freshness token (relative
       age); the status cell states verification state only, with no absolute
       clock, so EN and AR render the same field. */
    <div
      className={`rc-offer-row${offer.inStock ? "" : " is-out"}`}
      data-offer-status={status}
      data-offer-collected-at={offer.collectedAt}
    >
      <div className="rc-offer-cell is-retailer">
        <span className="rc-retailer-name">
          <bdi className="logo lat">{offer.merchant}</bdi>
        </span>
        {cross && market ? (
          // REEA-1161 — full market qualifier on the hero row too, with the
          // same title fallback the shelf card uses.
          <span
            className="label-token rc-market-badge"
            title={marketPriceLabel(market, locale)}
          >
            <bdi>{marketPriceLabel(market, locale)}</bdi>
          </span>
        ) : null}
        {cross && market ? (
          <span className="label-token rc-market-badge" title={marketStockLabel(market, locale)}>
            <bdi>{marketStockLabel(market, locale)}</bdi>
          </span>
        ) : null}
        {[applied.bankCard, applied.coupon].map((entry) =>
          entry ? (
            <a
              key={entry.promotion.id}
              className="rc-offer-promo"
              href={entry.promotion.sourceUrl}
              target="_blank"
              rel="noopener noreferrer"
              title={promotionTerms(entry.promotion, locale ?? "en") ?? undefined}
            >
              <bdi>{promotionLine(entry.promotion, entry.savingKwd, locale ?? "en")}</bdi>
            </a>
          ) : null,
        )}
      </div>
      <div className="rc-offer-cell is-price">
        <span className="price-cur rc-price-sm tabular">
          <bdi>{price.primary}</bdi>
        </span>
        {price.alt && (
          <span className="price-alt">
            <span className="price-alt-sep" aria-hidden>· </span>
            <bdi>{price.alt}</bdi>
          </span>
        )}
      </div>
      <div className="rc-offer-cell is-stock">
        <span className={`rc-stock${offer.inStock ? "" : " is-out"}`}>
          <span className="dot" aria-hidden />
          {offer.inStock ? t.inStock : t.outOfStock}
        </span>
      </div>
      <div className="rc-offer-cell is-status">
        <OfferStatusToken status={status} locale={locale} />
      </div>
      <div className="rc-offer-cell is-checked">
        {/* REEA-1747 B — the CHECKED header names the field, so the cell carries
            the bare age. The full "Checked …" sentence clipped at the 80–92px
            track (EN 96/92 at 1280, 96/89 at 768); the bare token fits without
            widening the column, keeping the 16px gutter to the price cell. */}
        <span className="rc-checked">{age == null ? t.dateUnknown : checkedAgeBareLabel(locale ?? clientLocale(), age)}</span>
      </div>
      <div className="rc-offer-cell is-cta">
        {/* REEA-1719 item 5 AC2 — every offer CTA names its retailer. Only the
            rank-01 offer is a filled primary; every other row is outlined. */}
        {offer.inStock ? (
          <TrackedOutboundLink
            href={offer.url}
            query=""
            rank={0}
            itemId={offer.merchant}
            retailer={offer.merchant}
            aria-label={fill(t.offerGoTo, { x: offer.merchant })}
            className={`${primary ? "btn-primary" : "btn-secondary"} focusable rc-offer-cta`}
          >
            {t.goToStore}
          </TrackedOutboundLink>
        ) : (
          <button
            type="button"
            className="btn-secondary rc-offer-cta"
            aria-label={fill(t.offerGoTo, { x: offer.merchant })}
            disabled
          >
            {t.goToStore}
          </button>
        )}
      </div>
    </div>
  );
}

function OfferTable({
  offers,
  locale,
  nowMs,
  scope,
  promotions = [],
}: {
  offers: LiveOffer[];
  locale?: Locale;
  nowMs: number;
  scope: CountryCode | null;
  promotions?: Promotion[];
}) {
  const t = getStrings(locale ?? clientLocale());
  // REEA-1817 (Recovery Plan §3.3 item 4) — the main offers table is the
  // like-for-like set. A flagged offer more than 60% below the card median is
  // not comparable evidence, so it leaves the table and rides the hidden
  // "possible mismatch" disclosure below it (same rule as the results card).
  // LiveOffer does not declare the query-time `sanity` slot at the type level,
  // but the inherited catalog rows carry it (PriceOffer is a superset), so the
  // predicate reads the runtime field through the same shape it already owns.
  const sanityOf = (offer: LiveOffer) =>
    isPossibleMismatchOffer(
      offer as unknown as { sanity?: { status?: string; reason?: string; ratioToMedian?: number } },
    );
  const visible = offers.filter((offer) => !sanityOf(offer));
  const mismatch = offers.filter((offer) => sanityOf(offer));
  return (
    <div className="rc-offers-table">
      <h2>{fill(t.offersTableTitle, { n: distinctRetailerCount(visible) })}</h2>
      {/* REEA-1719 item 3 AC3 — the legend is a definition, not a claim about
          this run, so it sits in a disclosure instead of painting "Verified"
          above rows that may still be provisional. */}
      <details className="rc-legend-disclosure">
        <summary className="rc-legend-summary">{t.legendSummary}</summary>
        <StatusLegend locale={locale} />
      </details>
      {/* REEA-1719 item 2 AC1/AC4 — five real header cells that share the row
          grid (Retailer · Price · Stock · Status · Checked); the empty sixth
          header cell is gone (the CTA column has no label). */}
      <div className="rc-table-head" aria-hidden>
        <span>{t.tableRetailer}</span>
        <span>{t.tablePrice}</span>
        <span>{t.tableStock}</span>
        <span>{t.tableStatus}</span>
        <span>{t.tableChecked}</span>
      </div>
      {visible.map((offer, i) => (
        <HeroOfferRow
          key={`${offer.merchant}-${offer.url}`}
          offer={offer}
          locale={locale}
          nowMs={nowMs}
          primary={i === 0}
          scope={scope}
          promotions={promotions}
        />
      ))}
      {mismatch.length > 0 && (
        <details className="rc-card-more rc-mismatch-bucket" data-mismatch-bucket="true">
          <summary className="rc-card-more-summary">
            {fill(t.mismatchBucket, { n: mismatch.length })}
          </summary>
          {mismatch.map((offer) => (
            <HeroOfferRow
              key={`${offer.merchant}-${offer.url}`}
              offer={offer}
              locale={locale}
              nowMs={nowMs}
              primary={false}
              scope={scope}
              promotions={promotions}
            />
          ))}
        </details>
      )}
    </div>
  );
}

function TableSkeleton({ locale }: { locale?: Locale }) {
  const t = getStrings(locale ?? clientLocale());
  return (
    <div className="rc-offers-table" aria-busy="true" aria-label={t.offersTableAria}>
      {/* REEA-1192 — no count is known yet, so never render the `{n}`
          placeholder as an ellipsis ("All offers · … retailers"). */}
      <h2>{t.offersTableTitlePending}</h2>
      {[0, 1, 2].map((i) => (
        <div className="rc-offer-row" key={i}>
          <div className="rc-offer-line line-a">
            <span className="rc-sk rc-sk-line" style={{ inlineSize: "30%" }} />
            <span className="rc-sk rc-sk-line" style={{ inlineSize: "20%" }} />
          </div>
          <div className="rc-offer-line line-b">
            <span className="rc-sk rc-sk-line" style={{ inlineSize: "25%" }} />
            <span className="rc-sk rc-sk-line" style={{ inlineSize: "30%" }} />
          </div>
        </div>
      ))}
    </div>
  );
}

function PanelFallback({ locale }: { locale?: Locale }) {
  const t = getStrings(locale ?? clientLocale());
  return (
    <div className="rc-offers-table" aria-busy="true" aria-label={t.liveCollectionAria}>
      <p style={{ font: "var(--rc-text-body)", color: "var(--rc-body-text)" }}>
        {t.startingLive}{" "}
        <button type="button" onClick={() => window.location.reload()} className="rc-inline-action hover:underline" style={{ color: "var(--rc-primary)" }}>
          {t.collectNow}
        </button>
      </p>
    </div>
  );
}

/** Mizan §3.6 — the tear-off coupon. One coupon per sheet; several are listed
 *  in a `<details>` group. The surface only renders once the retailer that
 *  owns the coupon answered (the caller filters), and it is omitted entirely
 *  when there is none — never an empty box. */
function CouponSheet({
  coupon,
  index,
  locale,
  nowMs,
}: {
  coupon: Coupon;
  index: number;
  locale?: Locale;
  nowMs: number;
}) {
  const l = locale ?? clientLocale();
  const t = getStrings(l);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const code = coupon.code?.trim() ?? null;
  const expiresAtMs = coupon.expiresAt ? Date.parse(coupon.expiresAt) : NaN;
  const expired = Number.isFinite(expiresAtMs) && expiresAtMs <= nowMs;
  const expiry = expiryLabel(coupon.expiresAt, l);
  // REEA-1466 AC-4 — the record's own fetch moment; >24 h is stale and the
  // sheet stops claiming a live discount (the amount/description stay as the
  // retailer published them, the stamp says when we saw them).
  const fetched = coupon.fetchedAt ? absoluteStamp(coupon.fetchedAt) : null;
  const stale = isStaleCoupon(coupon, nowMs);
  const headingId = `rc-coupon-${index}`;

  async function copyCode(): Promise<void> {
    if (!code || expired) return;
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(code);
        setCopied(true);
        if (timer.current) clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 2000);
      }
    } catch {
      /* clipboard refusal leaves the code selectable in place */
    }
  }

  return (
    <section className={`rc-coupon${expired ? " is-expired" : ""}`} aria-labelledby={headingId}>
      <span className="rc-coupon-perf" aria-hidden />
      <div className="rc-coupon-body">
        <h3 id={headingId} className="rc-coupon-heading">
          {fill(t.couponHeading, { x: coupon.discount })}
        </h3>
        <p className="rc-coupon-amount">{coupon.discount}</p>
        <p className="rc-coupon-desc">{coupon.description}</p>
        {code ? (
          <div className="rc-coupon-code-row">
            <code className="rc-coupon-code" dir="ltr">{code}</code>
            {expired ? (
              <span className="rc-coupon-stamp">{t.couponExpired}</span>
            ) : (
              <button
                type="button"
                className="rc-coupon-copy focusable"
                onClick={() => void copyCode()}
                aria-label={fill(t.couponCopyAria, { x: code })}
              >
                {copied ? t.couponCopied : t.couponCopy}
              </button>
            )}
          </div>
        ) : (
          <p className="rc-coupon-unverified">{t.couponUnverified}</p>
        )}
        {expiry && coupon.expiresAt ? (
          <p className="rc-coupon-expiry">
            <time dateTime={coupon.expiresAt}>{fill(t.couponExpires, { x: expiry })}</time>
          </p>
        ) : null}
        {fetched != null && (
          <p className="rc-coupon-fetched">
            <time dateTime={coupon.fetchedAt}>
              {stale ? fill(t.couponStaleChecked, { x: fetched }) : fill(t.couponChecked, { x: fetched })}
            </time>
          </p>
        )}
        <span aria-live="polite" className="sr-only">
          {copied && code ? fill(t.couponCopiedAnnounce, { x: code }) : ""}
        </span>
      </div>
    </section>
  );
}

function CouponSurface({
  coupons,
  locale,
  nowMs,
}: {
  coupons: Coupon[];
  locale?: Locale;
  nowMs: number;
}) {
  const t = getStrings(locale ?? clientLocale());
  if (coupons.length === 0) return null;
  if (coupons.length === 1) {
    return (
      <div className="rc-coupon-surface">
        <CouponSheet coupon={coupons[0]} index={0} locale={locale} nowMs={nowMs} />
      </div>
    );
  }
  return (
    <div className="rc-coupon-surface">
      <details>
        <summary className="rc-coupon-group-summary">
          {fill(t.couponsGroup, { n: coupons.length })}
        </summary>
        {coupons.map((c, i) => (
          <CouponSheet key={`${c.code ?? c.discount}-${i}`} coupon={c} index={i} locale={locale} nowMs={nowMs} />
        ))}
      </details>
    </div>
  );
}

export default function ProductHero(props: {
  product: NormalizedProduct;
  country?: CountryCode | null;
  locale?: Locale;
  /** REEA-1140 — the results query this product was reached from, carried on
   *  the link so client-started collections resolve the same merged group. */
  query?: string;
  firstStage?: Promise<CollectJob | null>;
  /** REEA-283/REEA-1091 — the product page's baked server render clock. Every
   *  age / elapsed / status label on the first paint derives from it, so the
   *  served HTML and the hydration pass agree (no Date.now() recompute → no
   *  React #418); the live ticker only starts after mount. */
  renderStartMs?: number;
  /** REEA-1255 — server-resolved origin for the WhatsApp share URL. */
  shareOrigin?: string;
  /** REEA-1360 §3.6 — curated catalog coupon extras for this identity, passed
   *  from the server render when the resolved live group carries none. A
   *  served coupon always wins; this only fills an empty array, never invents
   *  a live price. */
  fallbackCoupons?: Coupon[];
  /** Plan §5.4 — the catalog's bank-card offers and validated coupons, read
   *  server-side. A row shows the ones that apply to it; the price is never
   *  moved by a promotion. */
  promotions?: Promotion[];
  /** Plan §5.4 — the identity the price alert is created against. The alert
   *  backend resolves CATALOG ids and slugs only, so the PDP hands it the id
   *  the page was addressed by; the live group's feed id names no catalog row
   *  and would answer `product_not_found`. */
  alertProductId?: string;
}) {
  return (
    <Suspense fallback={<PanelFallback locale={props.locale} />}>
      <ProductHeroBody {...props} />
    </Suspense>
  );
}

function ProductHeroBody({
  product,
  country,
  locale,
  query = "",
  firstStage,
  renderStartMs,
  shareOrigin,
  fallbackCoupons,
  promotions = [],
  alertProductId,
}: {
  product: NormalizedProduct;
  country?: CountryCode | null;
  locale?: Locale;
  query?: string;
  firstStage?: Promise<CollectJob | null>;
  renderStartMs?: number;
  shareOrigin?: string;
  fallbackCoupons?: Coupon[];
  promotions?: Promotion[];
  alertProductId?: string;
}) {
  const t = getStrings(locale ?? clientLocale());
  // REEA-1714 — the PDP document's probe tag: its "all offers" comparison link,
  // alternatives links and best-price CTAs keep a tagged visit tagged.
  const probe = useProbeTag();
  const snap = firstStage ? use(firstStage) : null;
  // REEA-1140 — a client restart (or 404 recovery) carries the results query
  // and market, so the server resolves the same merged group the page did.
  const viewCountry: CountryCode | null = country === undefined ? HOME_MARKET : country;
  const { state, cachedNoticeAt, start, retryRetailer, attach } = useCollection(
    product.productId,
    snap,
    query,
    viewCountry,
  );
  const [staleFallback, setStaleFallback] = useState<CollectJob | null>(null);
  // REEA-283/REEA-1091 — the FIRST paint reuses the page's baked render clock
  // instead of a fresh Date.now(), so the streamed hero/offer ages, status
  // tokens and elapsed label are identical in the served HTML and the
  // hydration pass. The interval takes over with the real clock after mount.
  const [now, setNow] = useState(() => renderStartMs ?? Date.now());
  const phase = state as CollectionPhase;
  const collecting = phase.kind === "polling";
  // REEA-1360 §4.3 — the 375 sticky bar appears only after the best-price
  // panel has scrolled out. It starts hidden in the server render (the panel
  // is visible there), so hydration has nothing to disagree with.
  const [stickyVisible, setStickyVisible] = useState(false);
  const panelRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!collecting) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [collecting]);

  useEffect(() => {
    if (snap) attach(snap);
    else void start();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [product.productId]);

  useEffect(() => {
    const job = phase.kind === "terminal" ? phase.job : null;
    const previousId = job?.status === "failed" ? job.previousJobId : undefined;
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (cancelled) return;
      if (!previousId) {
        setStaleFallback(null);
        return;
      }
      try {
        const res = await fetch(`/api/collect-jobs/${previousId}`, { cache: "no-store" });
        if (res.ok && !cancelled) setStaleFallback((await res.json()) as CollectJob);
      } catch {
        /* error state stands */
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- phase derives from state; the effect re-runs on every poll snapshot.
  }, [state]);

  // REEA-1360 §4.3 — the collection log's auto-check is a real re-check on the
  // spec's 30s cadence, not a label: a settled run schedules the next live
  // collection while the tab is visible. The line states the cadence.
  useEffect(() => {
    if (phase.kind !== "terminal") return;
    const id = setInterval(() => {
      if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
      void start({ force: true });
    }, 30_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase.kind]);

  const job = phase.kind === "polling" || phase.kind === "terminal" ? phase.job : null;
  // REEA-1177 AC 6d-1/6d-2 — the PDP speaks for the same market as the shelf
  // it came from; a direct visit defaults to Kuwait, an explicit null is ALL.
  // A market-scoped PDP renders that market's offers; cross-market rows stay
  // only when the product has no in-market offer (AC 6d-3).
  const scope = viewCountry;
  // REEA-1192 — collection continuity: the PDP inherits the shelf collection's
  // offer set and freshness (every row carries the query-time `collectedAt`
  // the card was built from) and lets this page's live re-checks replace the
  // rows they re-checked. Rendering only `job.offers` was the defect: at first
  // paint one lane had answered, so the conversion page claimed "1 retailer
  // answered" and priced the partial set while its own payload carried the
  // card's full set. Rows without a collection stamp (catalog seeds) are not
  // inherited — they render only once a live fetch confirms them.
  const inheritedOffers = ((product.offers ?? []) as unknown as LiveOffer[]).filter(
    (o) => typeof o.collectedAt === "string" && o.collectedAt !== "",
  );
  const jobOffers = job ? (job.offers as unknown as LiveOffer[]) : [];
  const mergedOffers = mergeInheritedOfferRows(inheritedOffers, jobOffers);
  const scopedLiveOffers = mergedOffers.length
    ? (scopeProductsByMarket(
        [{ ...product, offers: mergedOffers as unknown as NormalizedProduct["offers"] }],
        scope,
      )[0].offers as unknown as LiveOffer[])
    : [];
  // REEA-1162 — the table is a retailer comparison: fold the same-price
  // duplicate rows one retailer's colourway listings produced, so the rows and
  // the "N retailers" count line describe distinct retailers. The cheapest
  // row of each retailer still leads, so the hero price is unchanged.
  const offers = mergedOffers.length ? dedupeRetailerOfferRows(sortLiveOffers(scopedLiveOffers, scope)) : [];
  const localBest = headlineOfferFor(offers as unknown as NormalizedProduct["offers"], scope);
  const hasLocalOffer = localBest !== null;
  // REEA-1246 AC2 — the ONE headline decision: an in-stock offer always wins;
  // when only out-of-stock lanes answered, the cheapest row is a disclosed
  // price reference, never an unqualified "best price". The old
  // `localBest ?? crossBest ?? offers[0]` fallback could headline an
  // un-buyable row with no label.
  const headlineClaim = pdpHeadlineClaim(offers as unknown as NormalizedProduct["offers"], scope);
  const best = headlineClaim.best as LiveOffer | null;
  const oosReference = headlineClaim.kind === "out-of-stock-reference";
  // REEA-1198 — same split as the shelf card: the sentence wraps, the price
  // token ("KD 0.47") stays one unbroken figure on the disclosed-fallback path.
  // An out-of-stock reference carries its own label instead of the
  // "no Kuwait offer" sentence (a foreign OOS row is not a price to lead on).
  const headlineParts =
    hasLocalOffer || oosReference
      ? null
      : crossMarketHeadlineParts(offers as unknown as NormalizedProduct["offers"], scope, locale);
  // REEA-1328 — the hero prices the cheapest variant, so the identity line
  // must name THAT variant. The group's canonical title is an arbitrary member
  // spelling (it said "Blue" while the selected chip and the hero price were
  // Black); the variation set is the served truth for this page. Selection is
  // derived from the price-sorted set (delta 0 = the cheapest variant the
  // headline uses), never a positional `i === 0` literal.
  const cheapestVariation = product.variations.length
    ? product.variations.reduce((cheapest, v) => (v.priceDelta < cheapest.priceDelta ? v : cheapest))
    : null;
  // REEA-1350 (REEA-1345 §3.7 folded in) — the variant group is a real radio
  // group, so the selection is shopper state. The initial value is the
  // cheapest variant (the one the hero prices); it is derived from the served
  // variation set on the server render and on the client render alike, so the
  // first paint is identical in both and hydration cannot drift.
  const [selectedVariationId, setSelectedVariationId] = useState<string | null>(
    cheapestVariation?.id ?? null,
  );
  const selectedVariation =
    product.variations.find((v) => v.id === selectedVariationId) ?? cheapestVariation;
  // §3.7 — "the current price and CTA must update with the variant". The
  // figure is measured from the cheapest selection, so first paint adds 0 and
  // the page the shopper already sees does not change. Variant deltas are
  // KWD-space amounts, so they only ride a KWD offer; a foreign-currency row
  // keeps its own listed amount instead of mixing currencies.
  const variantDeltaKwd =
    selectedVariation && cheapestVariation
      ? selectedVariation.priceDelta - cheapestVariation.priceDelta
      : 0;
  const heroDelta = best && best.currency.trim().toUpperCase() === "KWD" ? variantDeltaKwd : 0;
  const escapeLabel = (label: string) => label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const titleColour = selectedVariation
    ? product.variations.find((v) => {
        if (v.id === selectedVariation.id) return false;
        try {
          return new RegExp(`\\b${escapeLabel(v.label)}\\b`, "i").test(product.title);
        } catch {
          return product.title.toLowerCase().includes(v.label.toLowerCase());
        }
      })
    : null;
  const variantTitle =
    titleColour && selectedVariation
      ? product.title.replace(
          new RegExp(`\\b${escapeLabel(titleColour.label)}\\b`, "i"),
          selectedVariation.label,
        )
      : product.title;
  const displayTitle = cleanDisplayTitle(variantTitle);
  const titleChanged = displayTitleChanged(product.title, displayTitle);
  // REEA-1162 / REEA-1192 — the answered line is a RETAILER count and it must
  // describe the SAME row set the offer table renders, so the two lines can
  // never disagree. With the inherited set in place this counts the card's
  // retailers even before this page's own re-checks land.
  const answered = distinctRetailerCount(offers);
  // REEA-1192 — only a retailer with NO rendered row is "missing"; a lane that
  // failed but whose inherited row still renders is already represented.
  const renderedMerchants = new Set(offers.map((o) => o.merchant.trim().toLowerCase()));
  // REEA-1177 AC 6a-1/6a-5 — compose the PDP hero from the SAME served
  // figures: listed − appliedDiscount = effective. Derived was-price coupon
  // entries are not coupons; a real coupon is applied to its own merchant's
  // offer only. An unknown conditional discount leaves effective null and
  // the hero prints the listed figure, never a subtracted face value.
  // REEA-1360 §3.6 — the sheet reads the served coupons; when the resolved
  // identity carries none, the server-passed catalog extras fill the empty
  // array (the same rule withCatalogId applies to variations/alternatives).
  // A live group often carries a DERIVED was-price entry (code:null) rather
  // than the real coupon, so "the served array is non-empty" is not evidence
  // that a coupon exists. Merge the served records with the curated extras and
  // let realCouponsFor drop the derived entries; a served record always wins
  // its own code so no coupon is printed twice.
  const servedCoupons = product.coupons ?? [];
  const seenCouponCodes = new Set(
    servedCoupons.map((c) => (c.code ?? "").trim().toLowerCase()).filter((c) => c !== ""),
  );
  const couponRecords = [
    ...servedCoupons,
    ...(fallbackCoupons ?? []).filter((c) => {
      const code = (c.code ?? "").trim().toLowerCase();
      if (code !== "" && seenCouponCodes.has(code)) return false;
      return true;
    }),
  ];
  const realCoupons = realCouponsFor(couponRecords, product.offers);
  // An expired coupon still renders (with its EXPIRED stamp) but must never
  // reduce the price: composition reads only the unexpired set.
  const liveCoupons = realCoupons.filter((c) => {
    if (!c.expiresAt) return true;
    const at = Date.parse(c.expiresAt);
    return !Number.isFinite(at) || at > now;
  });
  const bestCoupon = best ? bestCouponForOffer(best as unknown as NormalizedProduct["offers"][number], liveCoupons) : null;
  const recomposed = best
    ? composePrice({
        price: best.price,
        currency: best.currency,
        wasPrice: best.wasPrice,
        coupon: bestCoupon,
      })
    : null;
  // REEA-1246 — a seeded row carries the card's own listed − applied =
  // effective statement, so the first paint prints exactly the figure the
  // shopper clicked (a shelf coupon must not disappear on the PDP). Live
  // rows carry no composition and are recomposed here as before.
  const servedComposition =
    best != null
      ? ((best as unknown as NormalizedProduct["offers"][number]).priceComposition ?? null)
      : null;
  const bestComposition = servedComposition ?? recomposed?.priceComposition ?? null;
  const heroEffective = bestComposition
    ? (bestComposition.effective ?? bestComposition.listed)
    : null;
  const heroPrice =
    best != null && heroEffective != null
      ? formatCountryPrice(heroEffective + heroDelta, best.currency, hasLocalOffer ? viewCountry : null, locale)
      : null;
  // The wishlist/compare payload this page writes is the same record a shelf
  // card writes, so a saved product keeps one card anatomy everywhere. Only a
  // KWD headline becomes the saved price: a cross-market figure must never be
  // stored as if it were a Kuwaiti total, and no was-price is stored (a
  // retailer strikethrough is not a validated drop).
  const savedPrice =
    best != null && heroEffective != null && best.currency.trim().toUpperCase() === "KWD"
      ? Math.max(0, heroEffective + heroDelta)
      : 0;
  const savedImage = proxiedImageSrc(product.image ?? product.offers.find((o) => o.image)?.image);
  const savedItem: SavedProduct = {
    id: product.productId,
    title: displayTitle,
    href: `/product/${encodeURIComponent(product.slug ?? product.productId)}`,
    price: savedPrice,
    storeCount: distinctRetailerCount(offers),
    fallbackSrc: categoryArtOf(product.title),
    ...(product.brand?.trim() ? { brand: product.brand.trim() } : {}),
    ...(savedImage ? { imageSrc: savedImage } : {}),
    ...(selectedVariation?.label?.trim() ? { variant: selectedVariation.label.trim() } : {}),
  };
  // REEA-1360 §4.3 — the delta under the best price: the gap to the next
  // cheapest comparable (same-currency, in-stock) offer, printed only when the
  // best really is cheaper. Never invented, never shown on a single-offer page.
  const bestNative = bestComposition ? (bestComposition.effective ?? bestComposition.listed) : null;
  const nextNative = best && bestNative != null
    ? offers.reduce<number | null>((lowest, o) => {
        if (o === best) return lowest;
        if (!o.inStock) return lowest;
        if (o.currency.trim().toUpperCase() !== best.currency.trim().toUpperCase()) return lowest;
        const native = composePrice({
          price: o.price,
          currency: o.currency,
          wasPrice: o.wasPrice,
        }).priceComposition;
        const figure = native.effective ?? native.listed;
        return lowest == null || figure < lowest ? figure : lowest;
      }, null)
    : null;
  const bestDelta =
    best && bestNative != null && nextNative != null && nextNative > bestNative + heroDelta
      ? nextNative - (bestNative + heroDelta)
      : null;
  const deltaPrice =
    best && bestDelta != null
      ? formatCountryPrice(bestDelta, best.currency, hasLocalOffer ? viewCountry : null, locale).primary
      : null;
  // REEA-1122 — the variant chips ride the SAME price pass as the hero: the
  // effective KWD-space figure. Before any live offer lands, fall back to the
  // identity record's cheapest effective offer, so the chip still carries a
  // real figure instead of the old raw delta ("Orange KD 0").
  const liveBestKwd = best
    ? composePrice({
        price: best.price,
        currency: best.currency,
        wasPrice: best.wasPrice,
        coupon: bestCoupon,
      }).effectivePrice
    : null;
  const variantBaseKwd = liveBestKwd ?? cheapestListedKwd(product, scope);
  // REEA-1246 AC1 — while this page's own re-check is still running, a
  // headline that came from the inherited/clicked rows is provisional.
  const provisional = collecting && best != null;
  // REEA-1322 AC5 — the collection failed ENTIRELY (no live row answered) and
  // the only rows left are the inherited `o=`/click seed or a stored last
  // observation. The figure is still real live-collected data, but it is not
  // this visit's answer: it must be labelled degraded instead of silently
  // becoming the final price.
  const degradedSeed =
    job?.status === "failed" &&
    jobOffers.length === 0 &&
    inheritedOffers.length > 0 &&
    offers.length > 0;

  // REEA-1360 §3.2 — the image caption names the retailer the image came from.
  const imageMerchant =
    best?.merchant ?? product.offers.find((o) => o.merchant)?.merchant ?? null;
  // REEA-1360 §3.6 — the coupon surface appears only after the retailer that
  // owns it answered; with no owning answer the surface is omitted entirely.
  const answeredCoupons = realCoupons.filter((c) => {
    const owner = (c.merchant ?? best?.merchant ?? "").trim().toLowerCase();
    return owner !== "" && renderedMerchants.has(owner);
  });
  // REEA-1360 §4.3 — the collection log's real per-retailer rows. The expected
  // set is the product's own seed retailers (the same set the fan-out scrapes)
  // unioned with the live run's subtasks; never a static registry.
  const seedRetailers = Array.from(
    new Set(
      (product.offers ?? [])
        .map((o) => (o.merchant ?? "").trim())
        .filter((m) => m !== ""),
    ),
  );
  const laneChips = job ? foldLaneChipsByRetailer(job.subtasks) : [];
  const logRows: LaneChip[] = [...laneChips];
  for (const retailer of seedRetailers) {
    if (!logRows.some((r) => r.retailer.trim().toLowerCase() === retailer.toLowerCase())) {
      logRows.push({ retailer, status: "pending", offersFound: 0, listings: 1 });
    }
  }
  const logAnswered = logRows.filter((r) => r.status === "done").length;
  const logTotal = logRows.length;

  // REEA-1360 §3.11 — the sticky bar follows the panel, not the scroll offset:
  // it shows once the panel's bottom leaves the viewport, and a scroll-up past
  // 120px dismisses it until the shopper scrolls down again. Client-only
  // effect; the first paint is the server's hidden state.
  useEffect(() => {
    const node = panelRef.current;
    if (!node || typeof window === "undefined") return;
    let lastY = window.scrollY;
    let upward = 0;
    const onScroll = () => {
      const y = window.scrollY;
      const dy = y - lastY;
      upward = dy < 0 ? upward + -dy : 0;
      lastY = y;
      const rect = node.getBoundingClientRect();
      if (rect.bottom < 0 && upward <= 120) setStickyVisible(true);
      else if (rect.bottom >= 0 || upward > 120) setStickyVisible(false);
    };
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [best?.url, heroPrice?.primary]);  // REEA-1362 — a stale-only best offer is labelled BEST AVAILABLE · STALE on
  // the PDP best-price panel too (never a bare figure that reads as live).
  const staleBestPdp =
    best != null &&
    offerStatusForLiveOffer(best, now) === "stale" &&
    !offers.some((o) => o !== best && offerStatusForLiveOffer(o, now) !== "stale");

  return (
    // REEA-1277 — the identity this page actually resolved, machine-readable.
    // The sitemap probe asserts it equals the listed URL's own key, so a PDP
    // that paints another product's offer set can no longer pass on the
    // canonical tag alone. Nested result cards carry their own ids; this one
    // is the page identity (first in document order).
    <div className="rc-product-wrap" data-product-id={product.productId}>
      <nav className="rc-results-meta" aria-label={t.allOffersLead}>
        {/* REEA-1140 — the back link returns to the query the shopper came
            from when it is carried; a shared-link visit keeps the title. */}
        <LocaleLink href={buildResultsHref(query || product.title, 1, viewCountry, false, probe)}>{t.allOffersLead}</LocaleLink>
      </nav>
      <div className="rc-product-layout">
        <div className="rc-product-head">
          <div className="rc-product-hero">
            <ProductMedia product={product} merchant={imageMerchant} locale={locale} />
            <div className="rc-product-title-block">
              <div className="rc-product-title-row">
                <h1>
                  <bdi className="lat">{displayTitle}</bdi>
                </h1>
                {/* REEA-1360 §3.10 — the share control is a 40x40 target at the
                    title's inline-end (the sheet/popover itself is REEA-1361).
                    REEA-1348 — the share payload rides the SAME selected-variant
                    inputs as the h1 above and the hero price/CTA: `displayTitle`
                    names the selected variant and `heroDelta` is that variant's
                    KWD-space delta (0 on the cheapest selection and whenever the
                    headline offer is non-KWD), so the message can never name one
                    variant while quoting another's amount. */}
                <div className="rc-product-share">
                  <ShareMenu
                    product={product}
                    query={query}
                    country={viewCountry}
                    locale={locale}
                    origin={shareOrigin}
                    variant="pdp"
                    loading={collecting && !offers.some((o) => o.inStock)}
                    shareTitle={displayTitle}
                    variantDeltaKwd={heroDelta}
                  />
                </div>
              </div>
              {titleChanged && (
                <details style={{ marginBlockStart: 4 }}>
                  <summary className="label-token cursor-pointer" style={{ color: "var(--rc-muted)" }}>
                    {t.originalTitleLabel}
                  </summary>
                  <p style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}>{product.title}</p>
                </details>
              )}
              {headlineParts && (
                <p className="rc-market-headline" role="status">
                  <bdi>{headlineParts.prefix}<span className="rc-price-token">{headlineParts.price}</span>{headlineParts.suffix}</bdi>
                </p>
              )}

            </div>
          </div>
        </div>

        {/* Mizan §4.3 — the 1280 side rail: best-price panel + collection log,
            sticky at top:16px. At 375 this block is the panel directly under
            the header (the log is the desktop-only provenance surface). */}
        <aside className="rc-product-side">
          {best && heroPrice ? (
            <section
              ref={panelRef}
              className="rc-product-best rc-hero-offer"
              aria-labelledby="rc-best-price-heading"
            >
              <div className="rc-best-head">
                <h2 id="rc-best-price-heading" className="rc-best-label">
                  {staleBestPdp ? t.staleBestLabel : t.bestEffectivePrice}
                </h2>
                <OfferStatusToken status={offerStatusForLiveOffer(best, now)} locale={locale} />
              </div>
              <p className="rc-product-price tabular price-cur">
                <bdi>{heroPrice.primary}</bdi>
              </p>
              {heroPrice.alt && (
                <span className="price-alt">
                  · <bdi>{heroPrice.alt}</bdi>
                </span>
              )}
              {oosReference ? (
                // REEA-1246 AC2 — no buyable offer answered: the figure is a
                // disclosed price reference, never a best-price claim.
                <span className="price-reference label-token" role="status">
                  <bdi>{t.priceReference}</bdi>
                </span>
              ) : null}
              {deltaPrice ? (
                <p className="rc-best-delta">
                  <bdi>{`↓ ${deltaPrice} ${t.belowNextBest}`}</bdi>
                </p>
              ) : null}
              {provisional ? (
                // REEA-1246 AC1 — first paint is seeded from the shelf card's
                // live rows; until this page's own fan-out converges the figure
                // is explicitly provisional (it can only improve or be
                // re-confirmed, never silently worse than the click).
                <p className="rc-provisional" role="status">
                  <bdi>{t.pdpProvisional}</bdi>
                </p>
              ) : null}
              {degradedSeed ? (
                // REEA-1322 AC5 — the collection failed entirely: the figure is
                // the inherited/seed set, not this visit's answer. Say so and
                // offer the retry instead of letting the seed read as final.
                <>
                  <p className="rc-provisional" role="alert">
                    <bdi>{t.pdpDegradedSeed}</bdi>
                  </p>
                  <button
                    type="button"
                    onClick={() => void start({ force: true })}
                    className="btn-secondary focusable min-h-11 px-4"
                    style={{ marginBlockStart: 8 }}
                  >
                    {t.tryAgain}
                  </button>
                </>
              ) : null}
              {!hasLocalOffer && best && isCrossMarketOffer(best, scope) && offerMarket(best.currency) ? (
                // REEA-1177 AC 6d-3 — the only-offer foreign card names its
                // market and carries the delivery caveat. REEA-1246 — an
                // out-of-stock-only KWD page is NOT a foreign page, so the
                // caveat must not claim "Delivery from Kuwait".
                <p className="rc-market-caveat" role="note">
                  <bdi>
                    {fill(t.crossMarketCaveat, {
                      market: marketName(offerMarket(best.currency) as CountryCode, locale),
                    })}
                  </bdi>
                </p>
              ) : null}
              {bestComposition && (bestComposition.appliedDiscount ?? 0) > 0 && (
                <PriceCompositionLine
                  composition={bestComposition}
                  merchant={best.merchant}
                  currency={best.currency}
                  country={hasLocalOffer ? viewCountry : null}
                  locale={locale}
                  comparison
                  couponText={bestCoupon?.discount}
                />
              )}
              {best.inStock ? (
                <TrackedOutboundLink
                  href={best.url}
                  query=""
                  rank={0}
                  itemId={best.merchant}
                  retailer={best.merchant}
                  className="rc-best-cta btn-primary focusable"
                >
                  {fill(t.offerGoTo, { x: best.merchant })}
                </TrackedOutboundLink>
              ) : (
                <button type="button" className="rc-best-cta btn-secondary" disabled>
                  {fill(t.offerGoTo, { x: best.merchant })}
                </button>
              )}
              <p className="rc-best-fine">{t.bestFinePrint}</p>
              {/* The shopper's own lists, beside the CTA where the intent is
                  highest: save this product and add it to the compare table. */}
              <PdpActions locale={locale ?? "en"} item={savedItem} />
              <PriceRuler offers={offers} locale={locale} nowMs={now} />
            </section>
          ) : phase.kind === "terminal" && job?.status === "failed" ? (
            <div className="rc-error-state" role="alert" aria-live="assertive" aria-atomic="true">
              <svg className="icon" width={34} height={34} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden>
                <circle cx="12" cy="12" r="9" />
                <path d="M12 7v6M12 17h.01" />
              </svg>
              <h2>{t.errorRetailersTitle}</h2>
              <p>{t.errorRetailersBody}</p>
              <button type="button" onClick={() => void start({ force: true })} className="btn-primary focusable min-h-11 px-4">
                {t.tryAgain}
              </button>
            </div>
          ) : (
            <section className="rc-product-best is-collecting" aria-labelledby="rc-best-price-heading">
              <h2 id="rc-best-price-heading" className="rc-best-label">
                {t.bestEffectivePrice}
              </h2>
              <p className="rc-best-collecting">{t.collectingLiveOffers}</p>
              <div
                className="rc-best-progress"
                role="progressbar"
                aria-label={t.collectingLiveOffers}
                aria-valuemin={0}
                aria-valuemax={logTotal || 1}
                aria-valuenow={logAnswered}
              >
                <span
                  className="rc-best-progress-fill"
                  style={{ inlineSize: `${logTotal > 0 ? Math.round((logAnswered / logTotal) * 100) : 0}%` }}
                />
              </div>
              <button type="button" className="rc-best-cta btn-secondary" disabled>
                {t.collectingCta}
              </button>
            </section>
          )}
          <section className="rc-product-provenance" aria-label={t.productProvenanceAria}>
            <StoresLine
              stores={distinctRetailerCount(offers)}
              collectedAt={best?.collectedAt}
              nowMs={now}
              locale={locale ?? "en"}
            />
            <button
              type="button"
              className="rc-inline-action hover:underline"
              onClick={() => void start({ force: true })}
              disabled={phase.kind === "starting" || phase.kind === "polling"}
            >
              {t.refresh}
            </button>
          </section>
        </aside>

        <div className="rc-product-main">
          {job && job.status === "collecting" && (
            <CollectionPulse
              job={job}
              elapsedLabel={`${Math.max(0, Math.round((now - Date.parse(job.startedAt)) / 1000))}s`}
              onRetryRetailer={(retailer) => void retryRetailer(retailer, job.jobId)}
              locale={locale}
            />
          )}

          {product.variations.length > 0 && (
            <section aria-label={t.variationsLabel} className="rc-variations-section">
              <h2>{t.variationsLabel}</h2>
              {/* REEA-1350 (REEA-1345 §3.7 folded in) — a real radio group, not
                  a row of decorative spans: one visually hidden but focusable
                  <input type="radio"> per variant inside its label, so Tab reaches
                  the group, arrows move the selection and Space selects it. The
                  old `role="radio"` + `aria-pressed` spans were pointer-only AND
                  carried an attribute the radio role does not support
                  (aria-allowed-attr). Selection is state and drives the hero price
                  and the hero offer row's figure below. */}
              <div className="rc-variants" role="radiogroup" aria-label={t.variationsLabel}>
                {product.variations.map((v) => {
                  // REEA-1122 — the results card prints the variant's ABSOLUTE
                  // price (base + delta); the hero used to print the raw delta, so
                  // the cheapest variant read "Orange KD 0" beside a paid product.
                  // Same convention here: name + absolute KWD figure. No base →
                  // name only, never an invented number.
                  const chipPrice =
                    variantBaseKwd != null
                      ? formatCountryPrice(variantBaseKwd + v.priceDelta, "KWD", viewCountry, locale).primary
                      : null;
                  // REEA-1328 — selected = the variant the hero actually prices,
                  // never the first array slot.
                  const selected = selectedVariation?.id === v.id;
                  return (
                    <label key={v.id} className={`rc-variant${selected ? " is-selected" : ""}`}>
                      <input
                        type="radio"
                        name={`rc-variant-${product.productId}`}
                        value={v.id}
                        checked={selected}
                        onChange={() => setSelectedVariationId(v.id)}
                        className="rc-variant-input"
                      />
                      {selected ? (
                        <svg className="check" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <path d="m4 12.5 5 5L20 6.5" />
                        </svg>
                      ) : null}
                      {v.label}
                      {/* REEA-1096 D2/D3 — the selected state is the checked radio
                          plus the check glyph; the chip is name + price, never a
                          verification status token. */}
                      {chipPrice ? (
                        <span className="tabular" style={{ fontWeight: 600, color: "var(--rc-ink)" }}>
                          <bdi>{chipPrice}</bdi>
                        </span>
                      ) : null}
                    </label>
                  );
                })}
              </div>
            </section>
          )}

          {/* REEA-1360 §8 — ONE canonical offer ledger. The old hero offer row
              repeated the best retailer/price inside the same viewport; the
              best-price panel is now the only place the headline offer appears
              twice (its CTA), and the ledger is the single comparison list. */}
          {offers.length > 0 ? (
            <OfferTable offers={offers} locale={locale} nowMs={now} scope={scope} promotions={promotions} />
          ) : phase.kind === "polling" || phase.kind === "starting" || phase.kind === "idle" ? (
            <TableSkeleton locale={locale} />
          ) : job?.status === "failed" && staleFallback && staleFallback.offers.length > 0 ? (
            <div className="rc-offers-table">
              <p className="rc-results-meta">
                {t.showingCachedLead}{" "}
                {localizedAgeFromStamp(locale ?? "en", staleFallback.finishedAt ?? staleFallback.startedAt, now) ??
                  t.dateUnknown}{" "}
                {t.staleNote}
              </p>
              <OfferTable offers={dedupeRetailerOfferRows(sortLiveOffers(scopeProductsByMarket([{ ...product, offers: staleFallback.offers as unknown as NormalizedProduct["offers"] }], scope)[0].offers as unknown as LiveOffer[], scope))} locale={locale} nowMs={now} scope={scope} promotions={promotions} />
            </div>
          ) : null}

          <CouponSurface coupons={answeredCoupons} locale={locale} nowMs={now} />

          {/* Plan §5.3 item 3 / §5.4 — the price alert, right under the offer
              ledger where the shopper has just seen the spread. The outlined
              variant keeps the page's one saffron fill (the deal flag) intact. */}
          <section
            aria-labelledby="rc-alert-heading"
            className="mt-6 flex flex-col gap-2 rounded-lg border border-line bg-surface p-4"
          >
            <h2 id="rc-alert-heading" className="text-[16px] font-semibold text-ink">
              {shopperCopy(locale ?? "en").alertHeading}
            </h2>
            <p className="text-[13px] text-ink-muted">{shopperCopy(locale ?? "en").alertLead}</p>
            <AlertButton
              locale={locale ?? "en"}
              variant="outline"
              product={alertProductId ?? product.productId}
            />
          </section>

          {(
            [
              [t.alternativesLabel, foldAlternativeRows(product.alternatives).slice(0, 2), true],
              [t.pairsWithLabel, foldAlternativeRows(product.pairsWith ?? []).slice(0, 2), false],
            ] as const
          ).map(([label, rows, cheaperClaim]) =>
            rows.length === 0 ? null : (
              <section key={label} aria-label={label} className="rc-alt-section">
                <h2>{label}</h2>
                {/* Mizan §3.8 — a ledger list of 64px rows: 44px monogram
                    thumbnail, `LOWEST LIVE OFFER` 8px mono, price at the
                    inline-end, and the WHOLE row is one link. */}
                <ul className="rc-alt-ledger">
                  {rows.map((a) => {
                    // REEA-1236 — the PDP shares the rail component contract: the
                    // cheaper-alternatives row carries the AC4 unit guard, a
                    // complementary "Pairs with" row gets the honest label.
                    const figure = cheaperClaim
                      ? railFromPriceLabelGuarded(a, variantBaseKwd, locale)
                      : railFromPriceLabel(a, locale);
                    // REEA-1360 reopen — resolve the proxied thumb once; an
                    // absent/unproxyable image falls back to the monogram.
                    const altImage = a.image ? proxiedImageSrc(a.image) : undefined;
                    return (
                      <li key={a.productId} className={`rc-alt ${cheaperClaim ? "rc-alt-row" : "rc-pair-row"}`}>
                        <LocaleLink href={buildResultsHref(a.title, 1, viewCountry, false, probe)} className="rc-alt-link">
                          {/* REEA-1360 reopen (REEA-1343) — a real 64px retailer
                              image when the served alternative carries one, through
                              the existing /api/image proxy; otherwise the monogram
                              tile (never a stock photo). */}
                          <span className="rc-alt-thumb" aria-hidden={altImage ? undefined : true}>
                            <SafeProductImage
                              src={altImage}
                              alt={displayCardTitle(a.title)}
                              title={a.title}
                              width={64}
                              height={64}
                            />
                          </span>
                          {/* REEA-1360 reopen (REEA-1343) — the price is its own
                              line at the row's inline-end, so the name keeps the
                              full copy width instead of being squeezed to 46px by
                              a long AR price string (measured scrollWidth 186 >
                              clientWidth 119 EN / 86 AR). */}
                          <span className="rc-alt-copy">
                            <span className="rc-alt-label">{t.lowestLiveOffer}</span>
                            <span className="rc-alt-name">
                              <bdi>{displayCardTitle(a.title)}</bdi>
                            </span>
                            {figure != null && (
                              <span className="rc-alt-price tabular">
                                <bdi>{`${t.fromWord} ${figure}`}</bdi>
                              </span>
                            )}
                          </span>
                        </LocaleLink>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ),
          )}

        </div>
      </div>

      {/* Mizan §3.11 — 375-only sticky best-live-price bar. Hidden in the
          server render (the panel is on screen), absent entirely when no price
          exists (degraded), and removed from focus while hidden. */}
      {best && heroPrice ? (
        <div
          className="rc-sticky-bar"
          role="region"
          aria-label={t.bestLivePrice}
          hidden={!stickyVisible}
        >
          <p className="rc-sticky-label">{t.bestLivePrice}</p>
          <p className="rc-sticky-price tabular">
            <bdi>{heroPrice.primary}</bdi>
          </p>
          <TrackedOutboundLink
            href={best.url}
            query=""
            rank={0}
            itemId={best.merchant}
            retailer={best.merchant}
            className="rc-sticky-cta btn-primary focusable"
          >
            {fill(t.offerGoTo, { x: best.merchant })}
          </TrackedOutboundLink>
        </div>
      ) : null}
    </div>
  );
}
