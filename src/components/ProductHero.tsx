"use client";

/**
 * REEA-1069 — Direction A product hero + full-width offers table
 * (REEA-1055 §3 product anatomy, AC8/AC9). The identity (image, one h1) ships
 * in the server render; the price, savings, coupon and first offer render
 * ONLY from the live collection job this view starts, so one screen never
 * shows two contradicting freshness passes.
 *
 * Layout targets: image 320px desktop / 200px at 375, h1 28/22px, price 44px,
 * first offer inside the hero (y≈262 at 1280, y≈538 at 375 — both inside the
 * AC8 thresholds 400/600), offers table at 100% of the content width with the
 * single-line fixed-column anatomy at ≥641px and the two-line row at 375.
 * Accessories and cheaper alternatives sit BELOW the offers table.
 */

import { Suspense, useEffect, useState, use } from "react";
import LocaleLink from "@/components/LocaleLink";
import Image from "next/image";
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
import OfferStatusToken, { StatusLegend } from "@/components/OfferStatus";
// REEA-1255 — the SAME WhatsApp share component the results surface uses
// (no parallel PDP implementation): the PDP is the other comparison surface.
import ShareWhatsAppButton from "@/components/ShareWhatsAppButton";
import { buildResultsHref } from "@/lib/country";
import { cleanDisplayTitle, displayTitleChanged } from "@/lib/display-title";
import { isProxiedImageSrc, proxiedImageSrc } from "@/lib/image-proxy";
import ProxyRetryImage from "@/components/ProxyRetryImage";
import { cheapestListedKwd, foldAlternativeRows } from "@/components/ProductResultCard";
import { ageSeconds, localizedAgeFor, localizedAgeFromStamp } from "@/lib/relative-time";
import { checkedAgeLabel, clientLocale, fill, getStrings, type Locale } from "@/lib/i18n";
import { offerStatusForLiveOffer } from "@/lib/offer-status";
// REEA-1162 — one row per distinct retailer offer and a distinct-retailer
// count line: the collect run scrapes one listing per merged-card row, so a
// retailer's same-price colourway listings arrived as duplicate rows.
import { dedupeRetailerOfferRows, distinctRetailerCount, mergeInheritedOfferRows } from "@/lib/offer-rows";
// REEA-1246 — the ONE headline claim (in-stock wins; OOS is a price reference).
import { pdpHeadlineClaim } from "@/lib/pdp-click-seed";
import type { NormalizedProduct } from "@/types/product";

/** REEA-1142 — market-scoped order: the selected market's offers lead, the
 *  cross-market ones follow as a labeled group (same ladder inside each). */
function sortLiveOffers(offers: LiveOffer[], scope: CountryCode | null): LiveOffer[] {
  return sortOffersByMarket(offers, null, scope);
}

/** Mizan §3.5 — the price-spread ruler. Marks are plotted only for offers
 * that actually arrived; the sr-only table is the real carrier, so the SVG
 * is a delighter, never the only comparison surface. */
function PriceRuler({ offers, locale }: { offers: LiveOffer[]; locale?: Locale }) {
  const t = getStrings(locale ?? clientLocale());
  const priced = offers
    .filter((o) => o.currency.trim().toUpperCase() === "KWD" && Number.isFinite(o.price) && o.price > 0)
    .sort((a, b) => a.price - b.price);
  if (priced.length < 2) return null;
  const min = priced[0].price;
  const max = priced[priced.length - 1].price;
  const span = Math.max(max - min, 0.001);
  const x = (p: number) => 12 + ((p - min) / span) * 296;
  return (
    <figure className="rc-price-ruler">
      <figcaption>
        <span>{t.priceSpread}</span>
        <span className="rc-price-ruler-count">{priced.length}</span>
      </figcaption>
      <svg viewBox="0 0 320 64" role="img" aria-label={t.priceSpread}>
        <line x1="12" y1="40" x2="308" y2="40" stroke="currentColor" strokeWidth="1.5" />
        <line x1="12" y1="34" x2="12" y2="46" stroke="currentColor" strokeWidth="1.5" />
        <line x1="308" y1="34" x2="308" y2="46" stroke="currentColor" strokeWidth="1.5" />
        {priced.map((o, i) => (
          <g key={`${o.merchant}-${o.price}-${i}`}>
            <line x1={x(o.price)} y1="34" x2={x(o.price)} y2="46" stroke="currentColor" strokeWidth="1.5" />
            <rect x={x(o.price) - 2.5} y="28" width="5" height="5" fill="currentColor" />
          </g>
        ))}
      </svg>
      <div className="rc-price-ruler-legend">
        <bdi className="tabular">{formatCountryPrice(min, "KWD", HOME_MARKET, locale).primary}</bdi>
        <bdi className="tabular">{formatCountryPrice(max, "KWD", HOME_MARKET, locale).primary}</bdi>
      </div>
      <div className="sr-only">
        <table>
        <caption>{t.priceSpread}</caption>
        <thead>
          <tr>
            <th scope="col">{t.pricesHeading}</th>
            <th scope="col">KWD</th>
          </tr>
        </thead>
        <tbody>
          {priced.map((o, i) => (
            <tr key={`${o.merchant}-${o.price}-${i}`}>
              <th scope="row">{o.merchant}</th>
              <td>{formatCountryPrice(o.price, "KWD", HOME_MARKET, locale).primary}</td>
            </tr>
          ))}
        </tbody>
        </table>
      </div>
    </figure>
  );
}

function ProductMedia({
  product,
  query,
  country,
  locale,
  origin,
  shareLoading,
}: {
  product: NormalizedProduct;
  query?: string;
  country?: CountryCode | null;
  locale?: Locale;
  origin?: string;
  shareLoading?: boolean;
}) {
  // REEA-1128 — same proxied-source policy as the results card: a Shopify
  // product photo is fetched through our own origin, so the hero cannot show
  // a broken thumbnail (or log a console 403) when the retailer CDN refuses
  // the browser's hotlink fetch. A proxied source uses the retrying image so a
  // refusal wave does not leave the hero on the miss glyph.
  const src = proxiedImageSrc(product.image ?? product.offers.find((o) => o.image)?.image);
  const alt = `${cleanDisplayTitle(product.title)} — product image`;
  return (
    <div className="rc-product-media">
      {src ? (
        isProxiedImageSrc(src) ? (
          <ProxyRetryImage src={src} alt={alt} width={320} height={320} />
        ) : (
          <Image src={src} alt={alt} width={320} height={320} unoptimized referrerPolicy="no-referrer" />
        )
      ) : (
        <span className="rc-media-glyph" aria-hidden>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.4} width={56} height={56}>
            <path d="M3 9.5 5.5 4h13L21 9.5V20H3V9.5Z" />
            <path d="M3 9.5h18M8.5 13.5h7" />
          </svg>
        </span>
      )}
      {/* REEA-1255 / REEA-1257 §2.2 — the share control lives inside the
          media box at its top-inline-end, replacing the old absolute Copy
          pill (0px layout height, so the h1/price/offer rows do not move). */}
      <ShareWhatsAppButton
        product={product}
        query={query}
        country={country}
        locale={locale}
        origin={origin}
        variant="pdp"
        loading={shareLoading}
      />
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
}: {
  offer: LiveOffer;
  locale?: Locale;
  nowMs: number;
  primary: boolean;
  /** REEA-1142 — the market this surface speaks for. */
  scope: CountryCode | null;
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
  return (
    <div className={`rc-offer-row${offer.inStock ? "" : " is-out"}`}>
      <div className="rc-offer-line line-a">
        <span className="rc-retailer-name">
          <bdi className="logo lat">{offer.merchant}</bdi>
        </span>
        {cross && market ? (
          // REEA-1161 — full market qualifier on the hero row too, with the
          // same title fallback the shelf card uses.
          <span
            className="label-token rc-market-badge rounded px-2 py-0.5"
            title={marketPriceLabel(market, locale)}
            style={{ background: "var(--rc-canvas)", color: "var(--rc-body-text)", border: "1px solid var(--rc-line)" }}
          >
            <bdi>{marketPriceLabel(market, locale)}</bdi>
          </span>
        ) : null}
        <span className={`rc-stock${offer.inStock ? "" : " is-out"}`}>
          <span className="dot" aria-hidden />
          {offer.inStock ? t.inStock : t.outOfStock}
        </span>
        {cross && market ? (
          <span
            className="label-token rc-market-badge rounded px-2 py-0.5"
            title={marketStockLabel(market, locale)}
            style={{ background: "var(--rc-canvas)", color: "var(--rc-body-text)", border: "1px solid var(--rc-line)" }}
          >
            <bdi>{marketStockLabel(market, locale)}</bdi>
          </span>
        ) : null}
        {/* REEA-963 — a flagged/cached cross-market row keeps its one
            verification token; only the unqualified "Verified" is replaced by
            the market badge above. */}
        {!cross || status !== "verified" ? (
          <OfferStatusToken status={status} locale={locale} />
        ) : null}
      </div>
      <div className="rc-offer-line line-b">
        {/* REEA-1096 D10 — the conversion stays inside the price block, and at
            375 the price + conversion + checked stamp share the card's proven
            two-line geometry, so a foreign-currency row is 93px like every
            other row (and 64px in the ≥641 single-line table). */}
        <span className="rc-price-block">
          {/* REEA-1156 D10 — the font shorthand stays on .rc-price-sm so the
              >=641px single-row rule can set the 20px/20px line; only the
              weight/ink override is inline (it used to carry a font shorthand
              that out-ranked the responsive line-height). */}
          <span className="price-cur rc-price-sm tabular" style={{ fontWeight: 600, color: "var(--rc-ink)" }}>
            <bdi>{price.primary}</bdi>
          </span>
          <span className="rc-price-meta">
            {price.alt && (
              <span className="price-alt">
                <span className="price-alt-sep" aria-hidden>· </span>
                <bdi>{price.alt}</bdi>
              </span>
            )}
            <span className="rc-checked">{age == null ? t.dateUnknown : checkedAgeLabel(locale ?? clientLocale(), age)}</span>
          </span>
        </span>
        {offer.inStock ? (
          <TrackedOutboundLink
            href={offer.url}
            query=""
            rank={0}
            itemId={offer.merchant}
            retailer={offer.merchant}
            className={`${primary ? "btn-primary" : "btn-secondary"} focusable min-h-9 shrink-0 px-3 rc-offer-cta`}
          >
            {primary ? fill(t.offerGoTo, { x: offer.merchant }) : t.offerGo}
          </TrackedOutboundLink>
        ) : (
          <button type="button" className="btn-secondary rc-offer-cta" disabled>
            {t.offerGo}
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
}: {
  offers: LiveOffer[];
  locale?: Locale;
  nowMs: number;
  scope: CountryCode | null;
}) {
  const t = getStrings(locale ?? clientLocale());
  return (
    <div className="rc-offers-table">
      <h2>{fill(t.offersTableTitle, { n: distinctRetailerCount(offers) })}</h2>
      {/* Spec §3: the status legend appears once on the product page too. It
          sits with the offers table (below the hero) so it never pushes the
          first offer past the AC8 y=600 ceiling at 375. */}
      <StatusLegend locale={locale} />
      <div className="rc-table-head" aria-hidden>
        <span>{t.tableRetailer}</span>
        <span>{t.tablePrice}</span>
        <span>{t.tableStock}</span>
        <span>{t.tableStatus}</span>
        <span>{t.tableChecked}</span>
        <span />
      </div>
      {offers.map((offer, i) => (
        <HeroOfferRow
          key={`${offer.merchant}-${offer.url}`}
          offer={offer}
          locale={locale}
          nowMs={nowMs}
          primary={i === 0}
          scope={scope}
        />
      ))}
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
}: {
  product: NormalizedProduct;
  country?: CountryCode | null;
  locale?: Locale;
  query?: string;
  firstStage?: Promise<CollectJob | null>;
  renderStartMs?: number;
  shareOrigin?: string;
}) {
  const t = getStrings(locale ?? clientLocale());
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
  const failedRetailers = job
    ? [...new Set(
        job.subtasks
          .filter((s) => s.status === "failed" || s.status === "timeout")
          .map((s) => s.retailer),
      )].filter((merchant) => !renderedMerchants.has(merchant.trim().toLowerCase()))
    : [];
  // REEA-1177 AC 6a-1/6a-5 — compose the PDP hero from the SAME served
  // figures: listed − appliedDiscount = effective. Derived was-price coupon
  // entries are not coupons; a real coupon is applied to its own merchant's
  // offer only. An unknown conditional discount leaves effective null and
  // the hero prints the listed figure, never a subtracted face value.
  const realCoupons = realCouponsFor(product.coupons, product.offers);
  const bestCoupon = best ? bestCouponForOffer(best as unknown as NormalizedProduct["offers"][number], realCoupons) : null;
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
  const heroListedLabel =
    best != null && bestComposition != null && (bestComposition.appliedDiscount ?? 0) > 0
      ? formatCountryPrice(bestComposition.listed + heroDelta, best.currency, hasLocalOffer ? viewCountry : null, locale).primary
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

  return (
    // REEA-1277 — the identity this page actually resolved, machine-readable.
    // The sitemap probe asserts it equals the listed URL's own key, so a PDP
    // that paints another product's offer set can no longer pass on the
    // canonical tag alone. Nested result cards carry their own ids; this one
    // is the page identity (first in document order).
    <div
      className="mx-auto w-full rc-product-wrap"
      data-product-id={product.productId}
      style={{ maxWidth: "var(--rc-layout-max-w)", paddingInline: "var(--rc-gutter)", paddingBlock: "var(--rc-space-4)" }}
    >
      <nav className="rc-results-meta" aria-label={t.allOffersLead}>
        {/* REEA-1140 — the back link returns to the query the shopper came
            from when it is carried; a shared-link visit keeps the title. */}
        <LocaleLink href={buildResultsHref(query || product.title, 1, viewCountry)}>{t.allOffersLead}</LocaleLink>
      </nav>
      <div className="rc-product-hero">
        <ProductMedia
          product={product}
          query={query}
          country={viewCountry}
          locale={locale}
          origin={shareOrigin}
          shareLoading={collecting && !offers.some((o) => o.inStock)}
        />
        <div>
          <h1 style={{ marginBlockStart: "var(--rc-space-2)" }}>
            <bdi className="lat">{displayTitle}</bdi>
          </h1>
          {titleChanged && (
            <details style={{ marginBlockStart: 4 }}>
              <summary className="label-token cursor-pointer" style={{ color: "var(--rc-muted)" }}>
                {t.originalTitleLabel}
              </summary>
              <p style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}>{product.title}</p>
            </details>
          )}
          {best && heroPrice ? (
            <>
              {headlineParts && (
                <p
                  className="rc-market-headline"
                  role="status"
                  style={{ font: "var(--rc-text-body)", color: "var(--rc-body-text)", marginBlock: "0 4px" }}
                >
                  <bdi>{headlineParts.prefix}<span className="rc-price-token">{headlineParts.price}</span>{headlineParts.suffix}</bdi>
                </p>
              )}
              <div className="rc-product-best">
                <span className="rc-product-price tabular price-cur">
                  {(locale ?? "en") === "ar" ? <span className="price-from">{t.fromWord} </span> : null}
                  <bdi>{heroPrice.primary}</bdi>
                </span>
                {heroPrice.alt && <span className="price-alt">· <bdi>{heroPrice.alt}</bdi></span>}
                {heroListedLabel && (
                  <span className="rc-price-was tabular">
                    <bdi>{heroListedLabel}</bdi>
                  </span>
                )}
                {oosReference ? (
                  // REEA-1246 AC2 — no buyable offer answered: the figure is a
                  // disclosed price reference, never a best-price claim.
                  <span className="price-reference label-token" role="status">
                    <bdi>{t.priceReference}</bdi>
                  </span>
                ) : null}
              </div>
              {provisional ? (
                // REEA-1246 AC1 — first paint is seeded from the shelf card's
                // live rows; until this page's own fan-out converges the figure
                // is explicitly provisional (it can only improve or be
                // re-confirmed, never silently worse than the click).
                <p
                  className="rc-provisional"
                  role="status"
                  style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)", marginBlock: "4px 0" }}
                >
                  <bdi>{t.pdpProvisional}</bdi>
                </p>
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
              <PriceRuler offers={offers} locale={locale} />
              <div className="rc-hero-offer">
                <HeroOfferRow offer={best} locale={locale} nowMs={now} primary scope={scope} priceDelta={heroDelta} />
              </div>
              <p className="rc-product-meta">
                {fill(answered === 1 ? t.productCollectedOne : t.productCollected, {
                  age:
                    best.collectedAtEpochMs != null
                      ? localizedAgeFor(locale ?? "en", best.collectedAtEpochMs, now)
                      : (() => {
                          const secs = ageSeconds(best.collectedAt, now);
                          return secs == null ? t.dateUnknown : checkedAgeLabel(locale ?? "en", secs);
                        })(),
                  n: answered,
                })}
              </p>
            </>
          ) : phase.kind === "terminal" && job?.status === "failed" ? (
            <div className="rc-error-state" role="alert" style={{ marginBlockStart: "var(--rc-space-4)" }}>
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
            <div className="rc-skeleton" style={{ marginBlockStart: "var(--rc-space-4)" }} aria-busy="true">
              <div className="rc-sk rc-sk-line short" />
              <div className="rc-sk rc-sk-fill rc-sk-price" />
              <div className="rc-sk rc-sk-line" />
              <div className="rc-sk rc-sk-line" style={{ blockSize: 44 }} />
            </div>
          )}
        </div>
      </div>

      {failedRetailers.length > 0 && offers.length > 0 ? (
        <div className="rc-partial" role="status">
          <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 11v5M12 7.8h.01" />
          </svg>
          <p>
            {fill(t.productRetailersAnswered, { n: answered })}
            {/* REEA-1156 — a separator before the retailer list, so the line
                reads "5 retailers answered · Eureka" / "استجاب 5 متاجر:
                Eureka" instead of a run-on verb phrase. The Latin name stays
                an isolated bdi (dir=ltr via .lat). */}
            {locale === "ar" ? ": " : " · "}
            {failedRetailers.map((name, i) => (
              <span key={name}>
                <bdi className="lat">{name}</bdi>
                {i < failedRetailers.length - 1 ? "، " : ""}
              </span>
            ))}
          </p>
        </div>
      ) : null}

      {job && job.status === "collecting" && (
        <CollectionPulse
          job={job}
          elapsedLabel={`${Math.max(0, Math.round((now - Date.parse(job.startedAt)) / 1000))}s`}
          onRetryRetailer={(retailer) => void retryRetailer(retailer, job.jobId)}
          locale={locale}
        />
      )}

      {offers.length > 0 ? (
        <OfferTable offers={offers} locale={locale} nowMs={now} scope={scope} />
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
          <OfferTable offers={dedupeRetailerOfferRows(sortLiveOffers(scopeProductsByMarket([{ ...product, offers: staleFallback.offers as unknown as NormalizedProduct["offers"] }], scope)[0].offers as unknown as LiveOffer[], scope))} locale={locale} nowMs={now} scope={scope} />
        </div>
      ) : null}

      {job && job.status === "complete" && !cachedNoticeAt && (
        <p style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)", marginBlockStart: 8 }}>
          {t.liveResultsLead}{" "}
          {localizedAgeFromStamp(locale ?? "en", job.finishedAt ?? job.startedAt, now) ?? t.dateUnknown} ·{" "}
          <button type="button" onClick={() => void start({ force: true })} className="rc-inline-action hover:underline" style={{ color: "var(--rc-primary)" }}>
            {t.collectAgain}
          </button>
        </p>
      )}
      {cachedNoticeAt && (
        <p style={{ marginBlockStart: 8 }}>
          <span className="cached-chip">
            {t.cachedLead} {new Date(cachedNoticeAt).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}
          </span>
        </p>
      )}

      {product.variations.length > 0 && (
        <section aria-label={t.variationsLabel} style={{ marginBlockStart: "var(--rc-space-6)" }}>
          <h2 style={{ font: "var(--rc-text-h2)" }}>{t.variationsLabel}</h2>
          {/* REEA-1350 (REEA-1345 §3.7 folded in) — a real radio group, not a
              row of decorative spans: one visually hidden but focusable
              <input type="radio"> per variant inside its label, so Tab reaches
              the group, arrows move the selection and Space selects it. The
              old `role="radio"` + `aria-pressed` spans were pointer-only AND
              carried an attribute the radio role does not support
              (aria-allowed-attr). Selection is state and drives the hero price
              and the hero offer row's figure below. */}
          <div
            className="rc-variants"
            role="radiogroup"
            aria-label={t.variationsLabel}
            style={{ marginBlockStart: "var(--rc-space-3)" }}
          >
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

      {(
        [
          [t.alternativesLabel, foldAlternativeRows(product.alternatives), true],
          [t.pairsWithLabel, foldAlternativeRows(product.pairsWith ?? []), false],
        ] as const
      ).map(([label, rows, cheaperClaim]) =>
        rows.length === 0 ? null : (
          <section key={label} aria-label={label} style={{ marginBlockStart: "var(--rc-space-6)" }}>
            <h2 style={{ font: "var(--rc-text-h2)" }}>{label}</h2>
            <div className="rc-alt-grid">
              {rows.map((a) => {
                // REEA-1236 — the PDP shares the rail component contract: the
                // cheaper-alternatives row carries the AC4 unit guard, a
                // complementary "Pairs with" row gets the honest label.
                const figure = cheaperClaim
                  ? railFromPriceLabelGuarded(a, variantBaseKwd, locale)
                  : railFromPriceLabel(a, locale);
                return (
                  <article className="rc-alt" key={a.productId}>
                    <LocaleLink href={buildResultsHref(a.title, 1, viewCountry)} className="name">
                      <bdi>{cleanDisplayTitle(a.title)}</bdi>
                    </LocaleLink>
                    {figure != null && (
                      <div className="price tabular">
                        <bdi>{`${t.fromWord} ${figure}`}</bdi>
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        ),
      )}
    </div>
  );
}
