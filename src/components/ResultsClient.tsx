"use client";

import { Component, Fragment, Suspense, useEffect, useMemo, useRef, useState, use, type ComponentProps, type ReactNode } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import LocaleLink from "@/components/LocaleLink";
import FilterBar from "@/components/FilterBar";
import ResultsRail, { type RailFilterCounts, type RailSnapshot } from "@/components/ResultsRail";
import ProductResultCard from "@/components/ProductResultCard";
import { searchProducts } from "@/lib/search";
import { sanitizePage, sanitizeSearchQuery } from "@/lib/search-params";
import { bestBadgeIndex, recallShowOutOfStock, rememberShowOutOfStock, resolveResultsStock, sanitizeShowOutOfStock, sanitizeStockParam } from "@/lib/stock";
import {
  buildResultsHref,
  countryFromAcceptLanguage,
  readMarketCookieRaw,
  recallCountry,
  rememberCountry,
  resolveResultsMarket,
  sanitizeMarket,
  type CountryCode,
} from "@/lib/country";
import {
  emptyMatchCase,
  hiddenMatchReport,
  type HiddenFilter,
} from "@/lib/hidden-matches";
import { trackEvents } from "@/lib/telemetry";
import {
  buildOfferRenderedEvents,
  buildRelatedClick,
  priceSanityStatusOf,
  type RenderedOffer,
} from "@/lib/metrics-events";
import { HeadingGhost, MetaGhost, StampGhost, coverageLhTier } from "@/components/SkeletonSlots";
// REEA-1362 — the state library (loading / partial / degraded / empty / stale)
// lives in ONE module so the route flash and the streamed shell share the same
// reserved geometry and the same honesty copy.
import {
  CollectionLoadingPanel,
  CollectionSkeletonRows,
  WaitingRows,
  DegradedPanel,
  EmptySearchPanel,
  collectionProgressFrom,
  degradedReasons,
  DEFAULT_LANE_TOTAL,
  type CollectionPhase,
} from "@/components/ResultsStateLibrary";
import { PRODUCTS } from "@/lib/feed";
import { realCouponsFor } from "@/lib/price-composition";
import { resultsShelfCards, resultsShelfSections, shelfSectionsFromProducts, RESULTS_PAGE_SIZE, CATEGORY_SHELF_CARDS, freshCardsForFlush, paintedIdsAfter, preferRicherSnapshot, shelfCardBudget, payloadIntentOf, heroCountOf, paintedShelfFromStagesSync, ledgerMerchantsOf, similarRailPage, type SimilarRailPlan } from "@/lib/results-shelf";
// REEA-1709 — the ONE per-lane coverage funnel (candidates_returned /
// kept_in_scope / rendered) the strip, rail and coverage box all publish.
import { funnelBasisOf, type LaneFunnel } from "@/lib/lane-funnel";
// REEA-1430 — the zero-hero honesty decision: the ONE pure rule that says when
// a shelf must state "no exact match" and which card is the closest one.
import { zeroHeroDecision, type ZeroHeroDecision } from "@/lib/zero-hero";
// REEA-1201 (Bet 7A-2) — the honest shelf's pure decisions: the in-scope count
// plural ladder and the thin-shelf test (same comparison-merchant count the
// card basis prints, so the page line can never contradict a card).
// REEA-1261 — the exact-model ladder and card set, so a brand+model query
// counts only the cards that answer the shopper's exact product.
import {
  exactModelCardCount,
  exactModelCardsOf,
  exactModelCountTemplate,
  exactModelOnlyOutsideMarket,
  isExactModelQuery,
  isThinShelf,
} from "@/lib/shelf-honesty";
// REEA-1493 — the query-side category table, read only to decide whether the
// zero-hero line's slot must be reserved before the payload answers.
import { categoryIntent } from "@/lib/relevance";
import { formatPrice, sortOffers } from "@/lib/format";
import {
  HOME_MARKET,
  marketName,
  marketViewScope,
  offerMarket,
  sortOffersByMarket,
} from "@/lib/market";
import { merchantMarketCode } from "@/lib/collect/coverage";
// REEA-1450 — the Kuwait-first market floor: the payload's own tier, the stable
// partition and the document-level zero-in-market fact. The renderer only
// reads them; it never invents a second definition.
import { marketTierSummary, partitionByMarketTier, foreignOnlyCardsAreSaudiOnly } from "@/lib/market-tier";
import SearchForm from "@/components/SearchForm";
import CollectionStrip, { collectionCountsOf, type CollectionCounts } from "@/components/CollectionStrip";
import ResultsStickySearch from "@/components/ResultsStickySearch";
// REEA-1714 — the URL-borne probe tag for every internal link on this document.
import { ProbeProvider, useProbeTag } from "@/components/ProbeProvider";
import { withProbe } from "@/lib/probe-carry";
import { coverageParts, type LaneQuarantine, type LiveSearchResult } from "@/lib/collect/coverage";
// REEA-1749 — the ONE coverage ledger every surface renders.
import {
  buildCoverageLedger,
  ledgerParts,
  ledgerSummaryText,
  type CoverageLedger,
} from "@/lib/coverage-ledger";
import { markLiveRefresh, withRefreshBypass } from "@/lib/query-cache";
import { collectedAgeLabel, clientLocale, fill, getStrings, type Locale } from "@/lib/i18n";
// REEA-1218 (Bet 8) — the static AR↔EN lexicon is browser-safe (no I/O); the
// results surface reads it only for the substitution line and the Arabic
// empty-state suggestions, so the lexicon ships as one static asset (AC-7).
import { arabicQueryAlias, type ResolvedQuery } from "@/lib/arabic-lexicon";
// REEA-1247 — nearest in-market recovery for the zero-offer page: pure, live
// from the run's own snapshot products, and never a fabricated offer.
import { nearestMatches } from "@/lib/zero-recovery";
// REEA-1334 — the zero-exact-match recovery shelf: the SAME live snapshot's
// non-primary rows, rendered as full cards instead of a dead end.
import { recoveryShelfCards, type RecoveryShelfCard } from "@/lib/recovery-shelf";
// REEA-1541 — the recovery relevance gate: the closest-match line names a
// same-product-type card, or says there is none, never a token-only neighbour.
import { closestRelevantCardOf } from "@/lib/recovery-relevance";
// REEA-1266 — the ONE provisional-shell marker pair shared with the
// /api/health funnel walk, so the probe's "still working" detection can never
// drift from what this renderer actually stamps.
import {
  COLLECTION_PENDING_ATTR,
  COLLECTION_PENDING_VALUE,
} from "@/lib/collect/shell-markers";
import type { NormalizedProduct } from "@/types/product";

/**
 * REEA-114: the results surface renders EXACTLY what the server collected at
 * query time (see src/app/results/page.tsx) — offers/titles/coupons/stock and
 * the freshness chips all ride on the passed-in products. No client-side
 * fallback array: hydration reuses the served data; a new query re-runs the
 * server collection through the router.
 *
 * REEA-178: with a staged run (`stages`) the same live collection streams —
 * each adapter flush appends its merged-so-far cards inside its own Suspense
 * boundary, so the first price paints while slower adapters are still in
 * flight. Appends never reorder already-visible cards; once every stage has
 * settled the view converges onto the exact full-ranked snapshot the blocking
 * path produced (shared final render path). Country/stock selections are
 * applied per snapshot before slicing, same rules as the plain path.
 */

const PAGE_SIZE = RESULTS_PAGE_SIZE;

/* Brief v4 loading/error states come from app/results/loading.tsx and the
   boundary below — keep the markup identical to the former in-component
   versions (Theme v1 §3.5, Brief v4). */
class ResultsErrorBoundary extends Component<
  { children: ReactNode; locale?: Locale },
  { failed: boolean }
> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      const t = getStrings(this.props.locale ?? clientLocale());
      return (
        <div className="rc-error-state" role="alert" aria-atomic="true">
          <svg className="icon" width={34} height={34} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} aria-hidden>
            <circle cx="12" cy="12" r="9" />
            <path d="M12 7v6M12 17h.01" />
          </svg>
          <h2>{t.errorRetailersTitle}</h2>
          <p>{t.errorRetailersBody}</p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            className="btn-primary focusable min-h-11 px-4"
          >
            {t.tryAgain}
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

/* Brief v4 loading state: card-shaped ghosts with sheen + the slim amber
   pulse bar carrying the "checking stores" label — never a blank area.
   REEA-224 item 2: ghosts + heading slot mirror the real geometry; REEA-756
   adds the named per-retailer row slots. The geometry lives in the shared
   SkeletonSlots module so this streamed fallback, the route flash in
   results/loading.tsx, and the append blocks' reserves stay byte-identical
   across all three sites. */

export function LoadingFallback({ locale }: { locale?: Locale }) {
  // REEA-1362 — the collecting flash is the state library's loading panel: a
  // 64px collection strip from the first paint (REEA-1478: the dispatched
  // store count, not a false "0 answered"; CHECKING LIVE STORES…,
  // aria-busy="true") plus three reserved 64px rows (rank, 8px sunken bar +
  // 38% brand overlay, WAITING… 8px amber). The heading and coverage-line
  // reserves stay so the settled h1 and meta land in their own boxes
  // (REEA-224 identical-markup rule with results/loading.tsx).
  return (
    <div className="space-y-4">
      <CollectionLoadingPanel locale={locale} />
      <HeadingGhost />
      <StampGhost locale={locale} />
    </div>
  );
}

/* REEA-1267 — the ONE-LINE false-empty escape. An active filter that hides a
   confident in-scope match is named on one line with the true hidden count and
   a one-tap reveal; it is never a "no match" claim. The count comes from the
   SAME painted shelf chain the renderer uses (lib/hidden-matches.ts), so the
   line, the filter chip and the revealed set cannot drift (F-2). EN+AR copy is
   one sentence; the control is the "— Show all" tail, so at 375 the line wraps
   as words, never overflows. Rendered by the empty state (zero visible cards)
   and above a partially-hidden shelf, so a shopper who sees some results still
   learns the filter is hiding more.
   REEA-1276 — the separator and the action live in ONE non-wrapping tail unit.
   Before this the 375 EN case-b panel split them (line 1 ended on a dangling
   "—", line 2 held "Show all") because the flex row wrapped item-by-item. The
   tail is atomic now, so it either fits beside the sentence or moves whole. */
function HiddenMatchesLine({
  count,
  filter,
  country,
  locale,
  onReveal,
}: {
  count: number;
  filter: HiddenFilter;
  country: CountryCode | null;
  locale?: Locale;
  onReveal?: () => void;
}) {
  const resolvedLocale = locale ?? clientLocale();
  const t = getStrings(resolvedLocale);
  const filterLabel = filter === "stock" ? t.inStock : countryLabel(country, t);
  return (
    <div
      className="rc-hidden-escape"
      data-hidden-matches="true"
      data-hidden-count={count}
      data-hidden-filter={filter}
      data-empty-hidden="true"
      role="status"
    >
      <p style={{ font: "var(--rc-text-body)", color: "var(--rc-ink)" }}>
        {fill(t.hiddenEscapeLine, {
          n: count,
          unit: count === 1 ? t.matchOne : t.matchMany,
          filter: filterLabel,
        })}
        <span className="rc-hidden-escape-tail" data-hidden-escape-tail="true">
          <span aria-hidden className="rc-hidden-escape-sep">
            {" — "}
          </span>
          <button
            type="button"
            className="rc-hidden-escape-action focusable"
            data-hidden-reveal={filter}
            data-empty-reveal={filter}
            onClick={onReveal}
          >
            {t.hiddenEscapeAction}
          </button>
        </span>
      </p>
    </div>
  );
}

/* REEA-964 FR-1 — the honest empty state. Copy is SPEC-PINNED (FR-1.1):
   heading exactly "No match found" (do not reword without PM sign-off), a
   sub-line suggesting rephrasing, then the THREE static editorially chosen
   example queries rendered as pills. The failed query lives in the pre-filled
   retry input (FR-1.2), not in the heading. REEA-437's tries line stays — a
   zero answer names what the live run searched. Supersedes the REEA-281
   live-suggestion pill row: a loosely-related suggestion must never
   masquerade as an onward result.
   E6: when the run's notes show the merchants ERRORED (zero offers because
   the stores didn't answer), the card says so instead of implying a no-match
   — honesty cuts both ways.
   REEA-1114 AC1/AC2 — filter-aware: a zero visible set that an ACTIVE filter
   hid is case (b). It names the filter and the count and offers the one-tap
   reveal; the spelling/broader-term copy is reserved for a genuine no-match
   (a) and the outage copy for a failed collection (c). Never a dead end while
   we hold the rows. */
function EmptyState({
  query,
  checked,
  country,
  locale,
  tries,
  hidden,
  onReveal,
}: {
  query: string;
  /** REEA-1362 — the live-checked retailer count for the empty kicker. */
  checked: number;
  country: CountryCode | null;
  locale?: Locale;
  /** REEA-437 AC-2 — the query forms the live run issued before declaring
   *  empty (whole query, then the trimmed-token widening), named on the card
   *  so a zero answer states what was tried instead of just saying "none". */
  tries?: string[];
  /** REEA-1114 AC1 — the active filter that hid ≥1 confident match. */
  hidden?: { filter: HiddenFilter; count: number } | null;
  /** REEA-1114 AC4 — reveal in place (client selection), query kept. */
  onReveal?: () => void;
}) {
  const resolvedLocale = locale ?? clientLocale();
  const t = getStrings(resolvedLocale);
  // REEA-1267 F-1 — a filter-hidden zero is not a no-match: one line names the
  // filter, the true count and the one-tap reveal. No spelling copy, no
  // suggestion chips (the query was fine, the filter was the problem).
  if (hidden) {
    return (
      <div className="rc-empty rc-empty-hidden" data-empty-state="true" data-empty-case="b">
        <HiddenMatchesLine
          count={hidden.count}
          filter={hidden.filter}
          country={country}
          locale={resolvedLocale}
          onReveal={onReveal}
        />
      </div>
    );
  }
  // REEA-1362 — the genuine no-match is the spec §3.13 empty search: exact
  // kicker/heading/copy strings, the three suggestion chips and a ledger-left
  // alignment (no centred card, no icon block). The pre-filled retry field
  // stays directly under the chips (REEA-964 FR-1.2).
  return (
    <EmptySearchPanel query={query} checked={checked} country={country} locale={resolvedLocale}>
      {tries && tries.length > 0 ? (
        <p style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}>
          {fill(t.triedForms, { tries: tries.join("”, “") })}
        </p>
      ) : null}
      <div className="mt-2">
        <SearchForm defaultValue={query} country={country} locale={locale} />
      </div>
    </EmptySearchPanel>
  );
}

/**
 * REEA-1218 AC-3 — the explicit Arabic substitution line. When an Arabic query
 * is served under its curated Latin alias (the same alias the live fan-out is
 * dispatched under), the shelf names both spellings instead of silently
 * substituting. The copy is Arabic by AC-3 even on an English-chrome view,
 * because the line is about the shopper's Arabic query.
 */
function AliasSubstitutionLine({
  query,
  resolvedQuery,
}: {
  query: string;
  resolvedQuery?: ResolvedQuery;
}) {
  // REEA-1411 AC-3 — the server render's resolved-query record wins when it
  // rides the payload; the client-side fold is the static-host fallback so the
  // line and the payload can never name two different aliases.
  const alias = resolvedQuery
    ? { from: resolvedQuery.requested, to: resolvedQuery.resolved }
    : arabicQueryAlias(query);
  if (!alias) return null;
  const t = getStrings("ar");
  return (
    <p
      data-alias-substitution="true"
      data-alias-from={alias.from}
      data-alias-to={alias.to}
      data-resolved-query={alias.to}
      data-resolved-query-source={resolvedQuery?.source ?? "arabic_lexicon"}
      className="mt-2"
      style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}
    >
      {fill(t.aliasSubstitution, { alias: alias.to, query: alias.from })}
    </p>
  );
}

/**
 * REEA-1270 (Bet 3) AC R-2 — the near-miss correction line. When the live
 * dispatch corrected a misspelled Latin brand/model token, the page names the
 * spelling it actually searched ("Showing results for “iphone 17 pro”" / the
 * AR equivalent). The line is rendered on the shelf, the empty state and the
 * provisional stream alike, so a corrected query is never a silent
 * substitution — and the probe reads `data-near-miss-*` off it. Copy follows
 * the chrome locale: this is a statement about the shopper's Latin query, not
 * an Arabic-query disclosure like the Bet 8 alias line.
 */
function NearMissCorrectionLine({
  correction,
  locale,
}: {
  correction?: { from: string; to: string };
  locale?: Locale;
}) {
  if (!correction || correction.to === correction.from) return null;
  const t = getStrings(locale ?? clientLocale());
  return (
    <p
      data-near-miss-correction="true"
      data-near-miss-from={correction.from}
      data-near-miss-to={correction.to}
      className="mt-2"
      style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}
    >
      {fill(t.nearMissCorrection, { to: correction.to })}
    </p>
  );
}

/** REEA-1096 D11 — a collection FAILURE is "no retailer answered" (every note
 *  errored, or there are no notes at all). One errored lane among answering
 *  ones is a partial response, not an outage: that empty state still says
 *  "No match found" and drops the outage line. */
function collectionFailed(notes: LiveSearchResult["notes"]): boolean {
  return notes.length > 0 && notes.every((n) => typeof n.error === "string");
}

/* REEA-965 — map one rendered card to its offer-metrics facts (FR-3.3's
   offer_rendered/coupon_hit unit). The retailer is the merchant whose offer
   LEADS the card — the same sortOffers order the rows render in, so the
   attributed retailer is the one the card's CTA acts on; priceSanityStatus
   rides R1's per-offer annotation (null when the cohort pass never ran). */
function offerMetricsFor(
  products: readonly NormalizedProduct[],
  country: CountryCode | null,
): RenderedOffer[] {
  // REEA-1142 — the attributed retailer is the card's LEAD offer in the same
  // market-scoped order the rows render in, so a converted cross-market row
  // never impersonates the local lead in the funnel.
  const scope = marketViewScope(country);
  return products.map((p) => {
    const lead = sortOffersByMarket(p.offers, p.coupons[0] ?? null, scope)[0];
    return {
      offerId: p.productId,
      retailer: lead?.merchant ?? "unknown",
      // REEA-1177 AC 6a-3 — a derived was-price entry is not a coupon.
      hasCoupon: realCouponsFor(p.coupons, p.offers).length > 0,
      priceSanityStatus: priceSanityStatusOf(lead?.sanity),
    };
  });
}

/* REEA-964 FR-2 — the related-accessories band: the SECOND section of the
   results page, always clearly labeled "not an exact match", capped at
   RELATED_CAP (6), visually subordinate (compact rows, muted band styling —
   visual polish belongs to the Graphic Designer). Never renders as peer
   cards inside primary results.
   REEA-965 — a band-item click fires the spec-table `related_click`
   (queryId, offerId, retailer) fire-and-forget; the retailer is the item's
   cheapest-offer merchant and the event simply doesn't fire when the item
   carries no offer (no invented retailer — data minimization). */
function RelatedBand({
  items,
  locale,
  queryId,
}: {
  items: NormalizedProduct[];
  locale?: Locale;
  queryId?: string;
}) {
  const t = getStrings(locale ?? clientLocale());
  // REEA-1714 — a related-band product link is still part of the tagged flow.
  const probe = useProbeTag();
  if (items.length === 0) return null;
  return (
    <section
      className="related-band"
      aria-label={t.relatedNotExactLabel}
      data-related-band="true"
      style={{ marginTop: "var(--rc-space-8)" }}
    >
      <h2 className="related-band-title" style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}>
        {t.relatedNotExactLabel}
      </h2>
      <ul className="related-band-list mt-2">
        {items.map((p) => {
          const priced = [...p.offers].sort((a, b) => a.price - b.price)[0];
          /* REEA-1472 — the accessible name must CONTAIN the visible row text.
             The row visibly carries the title and the price, so the name is
             built from the same two strings (one helper keeps them identical);
             axe `label-content-name-mismatch` then reports 0. */
          const priceText = priced
            ? `${t.fromWord} ${formatPrice(priced.price, priced.currency, locale)}`
            : null;
          return (
            <li key={p.productId} className="related-item" data-related-item="true">
              <span className="related-chip">{t.relatedChip}</span>
              <LocaleLink
                href={withProbe(`/product/${encodeURIComponent(p.productId)}`, probe)}
                className="related-item-link focusable"
                aria-label={
                  priceText
                    ? `${t.relatedChip}: ${p.title} ${priceText}`
                    : `${t.relatedChip}: ${p.title}`
                }
                onClick={() => {
                  // REEA-965 AC-9 — fire-and-forget; navigation is not delayed.
                  if (!queryId || !priced) return;
                  trackEvents([
                    buildRelatedClick({ queryId, offerId: p.productId, retailer: priced.merchant }),
                  ]);
                }}
              >
                <span className="related-item-title">{p.title}</span>
                {/* REEA-1472 — a whitespace-only flex item is not rendered; it
                    keeps the extracted visible text joined exactly like the
                    accessible name, so WCAG 2.5.3 holds. */}
                {" "}
                {priceText ? (
                  <span className="related-item-meta" style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}>
                    {priceText}
                  </span>
                ) : null}
              </LocaleLink>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/* REEA-1201 AC 7b-2 — the labelled accessory band. It renders ONLY the cards
   the payload scoped `accessory`, always BELOW the primary shelf, and reuses
   the related band's compact-row markup/classes so no new visual direction or
   component library enters the page. Accessory rows are not primary results;
   their clicks ride the same `related_click` event as the related band. */
function AccessoryBand({
  items,
  locale,
  queryId,
}: {
  items: NormalizedProduct[];
  locale?: Locale;
  queryId?: string;
}) {
  const t = getStrings(locale ?? clientLocale());
  // REEA-1714 — an accessory-band product link keeps the tag too.
  const probe = useProbeTag();
  if (items.length === 0) return null;
  return (
    <section
      className="related-band accessory-band"
      aria-label={t.accessoryBandAria}
      data-accessory-band="true"
      style={{ marginTop: "var(--rc-space-8)" }}
    >
      <h2 className="related-band-title" style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}>
        {t.accessoryBandLabel}
      </h2>
      <ul className="related-band-list mt-2">
        {items.map((p, i) => {
          const priced = [...p.offers].sort((a, b) => a.price - b.price)[0];
          /* REEA-1472 — the band link's accessible name includes the visible
             price, so `label-content-name-mismatch` cannot fire on it. */
          const priceText = priced
            ? `${t.fromWord} ${formatPrice(priced.price, priced.currency, locale)}`
            : null;
          return (
            <li
              key={p.productId}
              className="related-item"
              data-accessory-item="true"
              /* REEA-1430 AC-1/AC-4/AC-7 — the band row carries the payload's
                 own scope and intent. Its rank restarts at 1 INSIDE this band
                 (`data-band-rank`), while `data-rank` stays the document-unique
                 shelf sequence: an accessory row can therefore never claim
                 document rank 1 for a model-intent query, and a document-wide
                 rank probe still reads unique values. */
              data-product-scope="accessory"
              data-intent={p.intent ?? undefined}
              data-band="accessory"
              data-band-rank={i + 1}
            >
              <span className="related-chip">{t.accessoryChip}</span>
              <LocaleLink
                href={withProbe(`/product/${encodeURIComponent(p.productId)}`, probe)}
                className="related-item-link focusable"
                aria-label={
                  priceText
                    ? `${t.accessoryChip}: ${p.title} ${priceText}`
                    : `${t.accessoryChip}: ${p.title}`
                }
                onClick={() => {
                  if (!queryId || !priced) return;
                  trackEvents([
                    buildRelatedClick({ queryId, offerId: p.productId, retailer: priced.merchant }),
                  ]);
                }}
              >
                <span className="related-item-title">{p.title}</span>
                {/* REEA-1472 — a whitespace-only flex item is not rendered; it
                    keeps the extracted visible text joined exactly like the
                    accessible name, so WCAG 2.5.3 holds. */}
                {" "}
                {priceText ? (
                  <span className="related-item-meta" style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}>
                    {priceText}
                  </span>
                ) : null}
              </LocaleLink>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * REEA-1450 — the zero-in-market statement. It renders ABOVE the first card
 * exactly when the query's painted shelf carries no in-market (Kuwait) card,
 * so a Saudi price at position 1 is never presented as a Kuwait answer. The
 * copy is pinned in both locales (lib/i18n.ts `zeroInMarketStatement`).
 *
 * REEA-1458 — the sentence must not hard-code "showing Saudi prices" on a
 * shelf whose foreign-only cards are Egypt-only or a mix of foreign markets.
 * It takes the painted foreign-only cards and picks the honest sentence with
 * the SAME `foreignOnlyCardsAreSaudiOnly` detection the band heading uses, so
 * the statement and the heading can never disagree about where the prices come
 * from. The Saudi case keeps the bound AC-1/AC-2 copy byte-for-byte.
 */
function ZeroInMarketStatement({
  items,
  locale,
}: {
  /** The painted foreign-only cards this statement sits above (the band's own
   *  item set, so the two lines describe one population). */
  items: NormalizedProduct[];
  locale?: Locale;
}) {
  const t = getStrings(locale ?? clientLocale());
  const onlySaudi = foreignOnlyCardsAreSaudiOnly(items);
  return (
    <p
      className="zero-in-market-line"
      role="note"
      data-zero-in-market="true"
      style={{
        font: "var(--rc-text-body)",
        color: "var(--rc-ink)",
        marginTop: "var(--rc-space-2)",
        marginBottom: "var(--rc-space-2)",
      }}
    >
      {onlySaudi ? t.zeroInMarketStatement : t.zeroInMarketStatementMixed}
    </p>
  );
}

/**
 * REEA-1450 — the labelled foreign-only band. It holds every card the server
 * stamped `foreign_only` and sits BELOW the in-market shelf, so breadth stays
 * available while no foreign-only card can answer a Kuwait query from above an
 * in-market one. It reuses the existing band heading/list grammar (the same
 * `related-band-title` and shelf grid classes) — no new visual language. Each
 * row keeps its own market chip and delivery caveat through the card itself,
 * and the heading names Saudi delivery only when every item in the band really
 * is a Saudi storefront (otherwise the honest "from abroad" variant).
 *
 * REEA-1458 — the Saudi detection is the ONE `foreignOnlyCardsAreSaudiOnly`
 * definition in lib/market-tier.ts, shared with the zero-in-market statement
 * above the shelf; the visible heading, its accessible label and that statement
 * therefore always agree about where the prices come from.
 */
function ForeignOnlyBand({
  items,
  query,
  country,
  showOutOfStock,
  locale,
  queryId,
  shareOrigin,
  renderStartMs,
  rankBase,
}: {
  items: NormalizedProduct[];
  query: string;
  country: CountryCode | null;
  showOutOfStock: boolean;
  locale?: Locale;
  queryId?: string;
  shareOrigin?: string;
  renderStartMs?: number;
  /** The document rank the first band card continues from (AC-4: `data-rank`
   *  is unique within the painted document). */
  rankBase: number;
}) {
  const t = getStrings(locale ?? clientLocale());
  if (items.length === 0) return null;
  const onlySaudi = foreignOnlyCardsAreSaudiOnly(items);
  return (
    <section
      className="related-band foreign-only-band"
      aria-label={onlySaudi ? t.foreignOnlyBandAria : t.foreignOnlyBandAriaMixed}
      data-foreign-only-band="true"
      data-market-tier="foreign_only"
      style={{ marginTop: "var(--rc-space-8)" }}
    >
      <h2
        className="related-band-title"
        data-foreign-only-band-heading="true"
        style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}
      >
        {onlySaudi ? t.foreignOnlyBandLabel : t.foreignOnlyBandLabelMixed}
      </h2>
      <ol
        className={`${GRID_CLASS} rc-ledger`}
        aria-label={t.searchResultsAria}
        style={{ marginTop: "var(--rc-space-4)" }}
      >
        {items.map((p, i) => (
          <li key={p.productId} className="rc-ledger-item">
            <ProductResultCard
              product={p}
              isBest={false}
              ledger
              query={query}
              rank={rankBase + i}
              country={country}
              showOutOfStock={showOutOfStock}
              locale={locale}
              renderStartMs={renderStartMs}
              cascadeIndex={i}
              queryId={queryId}
              shareOrigin={shareOrigin}
            />
          </li>
        ))}
      </ol>
    </section>
  );
}

/**
 * REEA-1247 AC3/AC4/AC5 — the zero-offer recovery surface. It replaces the old
 * "Accessories for this product" band on a page that has no product: a zero
 * result cannot own accessories, and padding the last impression with a
 * children's book and a games console is the defect this ticket names.
 *
 * Only REAL live offers from this run's own snapshot are eligible. Every item
 * must carry the shopper's matched query term (the label names it) and at least
 * one in-market (Kuwait) offer, so the band never claims a Kuwait match that
 * has no Kuwait price. When nothing is in market the page says "Not stocked in
 * Kuwait" and keeps the foreign offers in a separate, clearly-labelled band.
 * Capped at RECOVERY_CAP; deterministic order from the snapshot alone.
 */
function ZeroRecovery({
  products,
  query,
  locale,
  queryId,
}: {
  /** The selection-filtered non-primary cards of the run (related + accessory). */
  products: NormalizedProduct[];
  query: string;
  locale?: Locale;
  queryId?: string;
}) {
  const l = locale ?? clientLocale();
  const t = getStrings(l);
  // REEA-1714 — the zero-offer recovery rows are product links in the flow.
  const probe = useProbeTag();
  const { inMarket, foreign } = nearestMatches(query, products);
  if (inMarket.length === 0 && foreign.length === 0) return null;
  return (
    <>
      {inMarket.length > 0 ? (
        <section
          className="related-band recovery-band"
          aria-label={t.youMightAlsoLike}
          data-recovery-band="true"
          style={{ marginTop: "var(--rc-space-8)" }}
        >
          <h2 className="related-band-title" style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}>
            {t.youMightAlsoLike}
          </h2>
          <ul className="related-band-list mt-2">
            {inMarket.map((item) => {
              /* REEA-1472 — same accessible-name-contains-visible-text rule. */
              const chip = fill(t.closestMatchChip, { term: item.matchedTerm });
              const priceText = `${t.fromWord} ${formatPrice(item.price, item.currency, locale)}`;
              return (
              <li
                key={item.product.productId}
                className="related-item"
                data-recovery-item="true"
                data-recovery-term={item.matchedTerm}
                data-recovery-market="KW"
              >
                <span className="related-chip">{chip}</span>
                <LocaleLink
                  href={withProbe(`/product/${encodeURIComponent(item.product.productId)}`, probe)}
                  className="related-item-link focusable"
                  aria-label={`${chip}: ${item.product.title} ${priceText}`}
                  onClick={() => {
                    if (!queryId) return;
                    trackEvents([
                      buildRelatedClick({
                        queryId,
                        offerId: item.product.productId,
                        retailer: item.offers[0]?.merchant ?? "unknown",
                      }),
                    ]);
                  }}
                >
                  <span className="related-item-title">{item.product.title}</span>
                  {/* REEA-1472 — non-rendering flex whitespace keeps the
                      visible text joined like the accessible name. */}
                  {" "}
                  <span className="related-item-meta" style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}>
                    {priceText}
                  </span>
                </LocaleLink>
              </li>
              );
            })}
          </ul>
        </section>
      ) : (
        <p
          className="not-stocked-line"
          data-not-stocked="true"
          style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)", marginTop: "var(--rc-space-4)" }}
        >
          {t.notStockedInKuwait}
        </p>
      )}
      {foreign.length > 0 ? (
        <section
          className="related-band foreign-band"
          aria-label={t.foreignAlternativesLabel}
          data-foreign-band="true"
          style={{ marginTop: "var(--rc-space-8)" }}
        >
          <h2 className="related-band-title" style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}>
            {t.foreignAlternativesLabel}
          </h2>
          <ul className="related-band-list mt-2">
            {foreign.map((item) => {
              /* REEA-1472 — same accessible-name-contains-visible-text rule. */
              const chip = marketName(item.market, l);
              const priceText = `${t.fromWord} ${formatPrice(item.price, item.currency, locale)}`;
              return (
              <li
                key={item.product.productId}
                className="related-item"
                data-foreign-item="true"
                data-recovery-term={item.matchedTerm}
                data-market={item.market}
              >
                <span className="related-chip">{chip}</span>
                <LocaleLink
                  href={withProbe(`/product/${encodeURIComponent(item.product.productId)}`, probe)}
                  className="related-item-link focusable"
                  aria-label={`${chip}: ${item.product.title} ${priceText}`}
                  onClick={() => {
                    if (!queryId) return;
                    trackEvents([
                      buildRelatedClick({
                        queryId,
                        offerId: item.product.productId,
                        retailer: item.offers[0]?.merchant ?? "unknown",
                      }),
                    ]);
                  }}
                >
                  <span className="related-item-title">{item.product.title}</span>
                  {/* REEA-1472 — non-rendering flex whitespace keeps the
                      visible text joined like the accessible name. */}
                  {" "}
                  <span className="related-item-meta" style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}>
                    {priceText}
                  </span>
                </LocaleLink>
              </li>
              );
            })}
          </ul>
        </section>
      ) : null}
    </>
  );
}

/* REEA-1334 AC-1/AC-2 — the zero-exact-match recovery shelf.
   A page whose exact shelf is empty must not be a wall when the SAME run
   already fetched live rows: the non-primary, query-term-carrying rows render
   here as full result cards (the card contract, not compact chips), capped at
   RECOVERY_SHELF_CAP, with the pinned honesty header above them. Every card
   carries its visible "not an exact match" stamp and the payload's own match
   reason, so a closest match can never read as the exact product. The shelf
   replaces the REEA-1247 compact recovery band on pages where it renders (the
   band would repeat the same rows); a page with no eligible row keeps the
   band and the unchanged zero state (AC-4). */
function recoveryStampFor(
  card: RecoveryShelfCard,
  t: ReturnType<typeof getStrings>,
): { label: string; reason: string; reasonKey: string } {
  const reason =
    card.productScope === "variant"
      ? t.matchStampVariant
      : card.productScope === "consumable"
        ? t.matchStampRelated
        : card.matchReason === "brand_family"
          ? t.matchStampSameBrand
          : card.matchReason === "query_token"
            ? t.matchStampSameFamily
            : t.matchStampSimilarModel;
  return { label: t.notExactMatchStamp, reason, reasonKey: card.matchReason };
}

/* REEA-1541 — the zero-hero line's closest-card fields, decided by the ONE
   recovery relevance gate. The shipped line named the first card in the
   recovery/accessory/related order, so `لابتوب` named a laptop bag above four
   real laptops and a microwave query could name popcorn. This walks the same
   ordered list and returns the first card that positively names the query's
   product type; when the type is known and no card names it, the line states
   "no same-category match" instead of naming a different product (AC-2). */
function closestHeroFields(
  ordered: readonly NormalizedProduct[],
  query: string,
): { closestTitle: string | null; noSameCategory: boolean } {
  const closest = closestRelevantCardOf(ordered, query);
  return {
    closestTitle: closest.card?.title ?? null,
    noSameCategory: !closest.sameCategory,
  };
}

function RecoveryShelf({
  cards,
  query,
  page,
  country,
  showOutOfStock,
  locale,
  queryId,
  renderStartMs,
  shareOrigin,
}: {
  cards: RecoveryShelfCard[];
  query: string;
  page: number;
  country: CountryCode | null;
  showOutOfStock: boolean;
  locale?: Locale;
  queryId?: string;
  renderStartMs?: number;
  shareOrigin?: string;
}) {
  if (cards.length === 0) return null;
  const l = locale ?? clientLocale();
  const t = getStrings(l);
  const anyInMarket = cards.some((card) => card.market === HOME_MARKET);
  return (
    <>
      {/* REEA-1247 AC5 — when no eligible card carries a Kuwait offer the
          page still states that plainly; the shelf below then carries the
          foreign rows with their own market labels (never a KD figure). */}
      {!anyInMarket ? (
        <p
          className="not-stocked-line"
          data-not-stocked="true"
          style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)", marginTop: "var(--rc-space-4)" }}
        >
          {t.notStockedInKuwait}
        </p>
      ) : null}
      <section
        className="rc-recovery-shelf"
        aria-label={t.recoveryShelfTitle}
        data-recovery-shelf="true"
        data-recovery-shelf-count={cards.length}
        style={{ marginTop: "var(--rc-space-8)" }}
      >
        <h2
          className="rc-recovery-shelf-title"
          data-recovery-shelf-title="true"
          style={{ font: "var(--rc-text-body)", color: "var(--rc-ink)", marginBottom: "var(--rc-space-2)" }}
        >
          {t.recoveryShelfTitle}
        </h2>
        <div className="rc-shelf">
          {cards.map((card, i) => (
            <ProductResultCard
              key={card.product.productId}
              product={card.product}
              query={query}
              rank={(page - 1) * PAGE_SIZE + i}
              country={country}
              showOutOfStock={showOutOfStock}
              locale={locale}
              renderStartMs={renderStartMs}
              queryId={queryId}
              shareOrigin={shareOrigin}
              matchStamp={recoveryStampFor(card, t)}
              recoveryMeta={{ matchedTerm: card.matchedTerm, market: card.market }}
              compact
            />
          ))}
        </div>
      </section>
    </>
  );
}

/* REEA-1709 — the labelled more/similar rail. The shelf trim keeps the
   comparison-led primary page; the candidates it could not spend a slot on are
   NOT discarded: they render here as real cards (retailer, price, market,
   stock) with a heading that names the category it matched on. When every card
   on the rail is an in-scope product the heading says "More <q>"; when the
   exact-match gate rejected the set it says "Similar <q> — not an exact match"
   and each card carries the visible not-exact stamp. The "Show more" control
   is a real locale-preserving link to ?page=N+1 (cold-loadable, back/forward
   safe), never an infinite scroll. The aggregate funnel and the per-lane rows
   ride the section's data attributes and its disclosure, so the strip, this
   rail and the coverage line publish ONE definition and one number. */
function SimilarRail({
  plan,
  funnelShelf,
  query,
  page,
  country,
  showOutOfStock,
  locale,
  queryId,
  renderStartMs,
  shareOrigin,
}: {
  plan: SimilarRailPlan;
  /** REEA-1709 — the ONE served funnel promise the strip and the rail share. */
  funnelShelf?: Promise<{ painted: boolean; answered: number; funnel?: LaneFunnel; ledger?: CoverageLedger }>;
  query: string;
  page: number;
  country: CountryCode | null;
  showOutOfStock: boolean;
  locale?: Locale;
  queryId?: string;
  renderStartMs?: number;
  shareOrigin?: string;
}) {
  const probe = useProbeTag();
  const l = locale ?? clientLocale();
  const t = getStrings(l);
  const ledger = use(funnelShelf ?? EMPTY_LEDGER);
  const funnel = ledger.funnel ?? null;
  if (plan.cards.length === 0) return null;
  const title = plan.anyInScope
    ? fill(t.similarRailMoreTitle, { q: query, n: plan.total, m: plan.stores })
    : fill(t.similarRailNotExactTitle, { q: query, n: plan.total, m: plan.stores });
  const nextHref = plan.hasMore
    ? buildResultsHref(query, page + 1, country, showOutOfStock, probe)
    : null;
  const funnelJson = funnel
    ? JSON.stringify({
        basis: funnel.basis,
        totals: {
          candidates_returned: funnel.totals.candidatesReturned,
          listings_returned: funnel.totals.listingsReturned,
          kept_in_scope: funnel.totals.keptInScope,
          rendered: funnel.totals.rendered,
          rendered_in_market: funnel.totals.renderedInMarket,
        },
        answered: funnel.answered,
        carriesInMarket: funnel.carriesInMarket,
        shipsFromAbroad: funnel.shipsFromAbroad,
        similarOnly: funnel.similarOnly,
        failed: funnel.failed,
        lanes: funnel.rows.map((row) => ({
          merchant: row.merchant,
          candidates_returned: row.candidatesReturned,
          kept_in_scope: row.keptInScope,
          rendered: row.rendered,
        })),
      })
    : undefined;
  return (
    <section
      className="rc-similar-rail"
      aria-label={t.similarRailAria}
      data-similar-rail="true"
      data-similar-rail-kind={plan.anyInScope ? "more" : "similar"}
      data-similar-rail-count={plan.cards.length}
      data-similar-rail-total={plan.total}
      data-similar-rail-stores={plan.stores}
      data-similar-rail-basis={plan.basis}
      data-similar-rail-has-more={plan.hasMore ? "1" : "0"}
      data-funnel-candidates={funnel ? String(funnel.totals.candidatesReturned) : undefined}
      data-funnel-kept={funnel ? String(funnel.totals.keptInScope) : undefined}
      data-funnel-rendered={funnel ? String(funnel.totals.rendered) : undefined}
      data-funnel-answered={funnel ? String(funnel.answered) : undefined}
      data-funnel={funnelJson}
      style={{ marginTop: "var(--rc-space-8)" }}
    >
      <h2
        className="rc-similar-rail-title"
        data-similar-rail-title="true"
        style={{ font: "var(--rc-text-body)", color: "var(--rc-ink)", marginBottom: "var(--rc-space-2)" }}
      >
        {title}
      </h2>
      <ol className="rc-shelf rc-similar-shelf">
        {plan.cards.map((p, i) => (
          <li key={p.productId} className="rc-similar-item">
            <ProductResultCard
              product={p}
              query={query}
              rank={(page - 1) * PAGE_SIZE + i}
              country={country}
              showOutOfStock={showOutOfStock}
              locale={locale}
              renderStartMs={renderStartMs}
              queryId={queryId}
              shareOrigin={shareOrigin}
              compact
              {...(() => {
                const inScope =
                  (p.productScope === "primary" || p.productScope === "variant") &&
                  p.matchReason !== "related";
                return inScope
                  ? {}
                  : {
                      matchStamp: {
                        label: t.notExactMatchStamp,
                        reason: t.matchStampRelated,
                        reasonKey: "related",
                      },
                    };
              })()}
            />
          </li>
        ))}
      </ol>
      {nextHref ? (
        <LocaleLink
          className="rc-show-more focusable"
          href={nextHref}
          data-show-more="true"
          aria-label={fill(t.showMoreResultsAria, { n: Math.min(RESULTS_PAGE_SIZE, plan.remaining) })}
        >
          {t.showMoreResults}
        </LocaleLink>
      ) : null}
      {funnel ? (
        <div className="rc-funnel" data-funnel-basis={funnel.basis}>
          <p className="rc-funnel-line" data-funnel-line="true">
            {fill(t.funnelLine, {
              candidates: funnel.totals.candidatesReturned,
              kept: funnel.totals.keptInScope,
              rendered: funnel.totals.rendered,
            })}
          </p>
          <p className="rc-funnel-basis" data-funnel-basis-label="true">
            {fill(t.funnelBasisLabel, { page })}
          </p>
          <details className="rc-funnel-lanes">
            <summary>{fill(t.funnelLine, {
              candidates: funnel.totals.candidatesReturned,
              kept: funnel.totals.keptInScope,
              rendered: funnel.totals.rendered,
            })}</summary>
            <ul>
              {funnel.rows.map((row) => (
                <li key={row.merchant} data-funnel-lane={row.merchant}>
                  <bdi className="lat">{row.merchant}</bdi>
                  {" — "}
                  {row.candidatesReturned} returned · {row.keptInScope} kept · {row.rendered} rendered
                </li>
              ))}
            </ul>
          </details>
        </div>
      ) : null}
    </section>
  );
}

/* REEA-1261 AC-2 — the exact-model count line. On a brand+model query the
   shopper named ONE product, so the page counts the exact-model cards the
   shelf actually renders (never the neighbours that share a token) and says
   when every one of them is carried outside the selected market. The number
   and the shelf read the SAME predicate (carriesExactModel), so the sentence
   cannot contradict the cards below it. */
function ExactModelCountLine({
  count,
  market,
  noneInMarket,
  locale,
}: {
  count: number;
  market: string;
  noneInMarket: boolean;
  locale?: Locale;
}) {
  const l = locale ?? clientLocale();
  const template = exactModelCountTemplate(l, count, noneInMarket);
  return (
    <p
      className="in-scope-count exact-model-count"
      data-exact-model-count="true"
      data-exact-model-total={count}
      data-exact-model-none-in-market={noneInMarket ? "true" : "false"}
      aria-live="polite"
      aria-atomic="true"
      /* REEA-1719 item 1 — the type lives in the stylesheet so the 375
         compact rhythm can override it (inline font shorthand won). */
      style={{ color: "var(--rc-ink)", marginTop: "var(--rc-space-3)" }}
    >
      {fill(template, { n: count, market })}
    </p>
  );
}

/* REEA-1430 / REEA-1492 — the zero-hero honesty line. It sits ABOVE the first
   card on a shelf that holds no card answering the query and states the
   CEO-approved AC-10 wording ("Showing similar items — no exact match"). One
   statement per zero-primary shelf: the model-intent accessories clause was
   removed because it repeated the same "no exact match" claim in the same
   line (served `ps5` read broken); the labelled accessory band below already
   carries the compatibility claim. The closest card is named from the shelf's
   own payload — never invented. The query and the title stay bidi-isolated so
   the Arabic sentence keeps its RTL order. */
function ZeroHeroLine({
  decision,
  query,
  locale,
}: {
  decision: ZeroHeroDecision;
  query: string;
  locale?: Locale;
}) {
  const l = locale ?? clientLocale();
  const t = getStrings(l);
  // REEA-1492 — one statement per zero-primary shelf: both kinds render the
  // AC-10 similar-items sentence. Split on every `{q}` occurrence so each query
  // mention stays bidi-isolated; this template carries exactly one.
  const template = t.zeroHeroSimilarLine;
  const parts = template.split("{q}");
  return (
    <p
      className="zero-hero-line"
      data-zero-hero="true"
      data-zero-hero-kind={decision.kind}
      role="note"
      aria-label={t.zeroHeroAria}
      /* REEA-1719 item 1 — class-owned type so the 375 compact rule applies. */
      style={{ color: "var(--rc-ink)", marginTop: "var(--rc-space-3)" }}
    >
      {parts.map((part, index) => (
        <Fragment key={index}>
          {part}
          {index < parts.length - 1 ? <bdi>{query}</bdi> : null}
        </Fragment>
      ))}
      {decision.closestTitle ? (
        <>
          {" "}
          <span data-zero-hero-closest="true" style={{ color: "var(--rc-muted)" }}>
            {t.zeroHeroClosest.split("{title}")[0]}
            <bdi>{decision.closestTitle}</bdi>
            {t.zeroHeroClosest.split("{title}")[1] ?? ""}
          </span>
        </>
      ) : decision.noSameCategory ? (
        <>
          {" "}
          <span data-zero-hero-no-same-category="true" style={{ color: "var(--rc-muted)" }}>
            {t.zeroHeroNoSameCategory}
          </span>
        </>
      ) : null}
    </p>
  );
}

/* REEA-1201 AC 7b-3 — thin-shelf honesty: when every rendered card carries one
   in-market retailer, the page says no cross-retailer match was found instead
   of letting the shelf imply a comparison. */
function ThinShelfLine({ query, locale }: { query: string; locale?: Locale }) {
  const l = locale ?? clientLocale();
  const t = getStrings(l);
  const [before, after] = t.thinShelfLine.split("{q}");
  return (
    <p
      className="thin-shelf-line"
      data-thin-shelf="true"
      role="note"
      /* REEA-1719 item 1 — class-owned type so the 375 compact rule applies. */
      style={{ color: "var(--rc-muted)", marginTop: "var(--rc-space-2)" }}
    >
      {before}
      <bdi>{query}</bdi>
      {after ?? ""}
    </p>
  );
}

/* Design v3 §5.2 grid: single-column list, two columns only ≥1280px.
   minmax(0,1fr) tracks keep long product titles from widening the grid past
   the viewport at 375px (smoke step 5). Shared by the staged and plain paths
   so both converge on identical markup.
   REEA-964 FR-2.1 — the grid renders ONLY confident matches, inside the
   primary <section> (distinct role/heading in the DOM so the two-section
   separation is machine-checkable); below-threshold rows ride the labeled
   RelatedBand instead (the REEA-189 Devices/Accessories stacked grids —
   which still let an accessory peer with the device at full card size — are
   superseded by the confidence partition). */
function ResultsGrid({
  products,
  query,
  page,
  country,
  showOutOfStock,
  renderStartMs,
  locale,
  kuwaitBatchPending,
  kuwaitPendingStatus,
  queryId,
  shareOrigin,
  mustCarryMiss = false,
}: {
  products: NormalizedProduct[];
  query: string;
  page: number;
  country: CountryCode | null;
  showOutOfStock: boolean;
  renderStartMs?: number;
  locale?: Locale;
  /** REEA-835/847 — the two facts the lead card's flag slot decides on (see
   *  ProductResultCard): the Kuwait batch may still land for this render, and
   *  whether the rendered set carries zero Kuwait-primary offers. Absent
   *  batch-pending = settled rules, byte-for-byte. */
  kuwaitBatchPending?: boolean;
  kuwaitPendingStatus?: boolean;
  /** REEA-965 — per-query metrics id, threaded to the cards' click events. */
  queryId?: string;
  /** REEA-1255 — server-resolved origin for the card share's PDP URL. */
  shareOrigin?: string;
  /** REEA-1417 — the serve is missing a must-carry retailer, so every card
   *  qualifies its best-price claim to the responding population. */
  mustCarryMiss?: boolean;
}) {
  const t = getStrings(locale ?? clientLocale());
  // REEA-1450 — the Kuwait-first floor: the in-market shelf paints only the
  // `in_market` cards; the server-stamped `foreign_only` cards go to the
  // labelled band below it. `data-rank` stays unique across both (AC-4).
  const { inMarket, foreignOnly } = partitionByMarketTier(products);
  const { zeroInMarket } = marketTierSummary(products);
  // REEA-1142 AC2 — the single "Best price" badge rests on a LOCAL offer only.
  const bestAt = bestBadgeIndex(inMarket, marketViewScope(country));
  const rankBase = (page - 1) * PAGE_SIZE;
  return (
    <section aria-label={t.primaryResultsAria} data-primary-section="true">
      {zeroInMarket ? <ZeroInMarketStatement items={foreignOnly} locale={locale} /> : null}
      {inMarket.length > 0 ? (
      /* REEA-1359 / Mizan §3.3 — the results ledger is an ORDERED list whose
          entries are <li><article>: rank comes from the <ol>, the 24px rank
          rail is decorative (aria-hidden on the entry), and every entry is a
          real list item instead of a bare <div><article> pair. */
      <ol
        className="rc-shelf rc-ledger"
        aria-label={t.searchResultsAria}
        style={{ marginTop: "var(--rc-space-8)" }}
      >
        {inMarket.map((p, i) => (
          <li key={p.productId} className="rc-ledger-item">
            <ProductResultCard
              product={p}
              isBest={i === bestAt}
              ledger
              kuwaitBatchPending={kuwaitBatchPending} kuwaitPendingStatus={kuwaitPendingStatus}
              query={query}
              rank={rankBase + i}
              country={country}
              showOutOfStock={showOutOfStock} locale={locale}
              renderStartMs={renderStartMs}
              cascadeIndex={i}
              queryId={queryId}
              shareOrigin={shareOrigin}
              mustCarryMiss={mustCarryMiss}
            />
          </li>
        ))}
      </ol>
      ) : null}
      <ForeignOnlyBand
        items={foreignOnly}
        query={query}
        country={country}
        showOutOfStock={showOutOfStock}
        locale={locale}
        queryId={queryId}
        shareOrigin={shareOrigin}
        renderStartMs={renderStartMs}
        rankBase={rankBase + inMarket.length}
      />
    </section>
  );
}

export default function ResultsClient(props: {
  /** Server-collected live set (REEA-114). Absent props fall back to the
   *  client-side feed read so tests and the static-export host still work. */
  query?: string;
  /** REEA-1411 AC-3 — the server render's resolved-query record for the
   *  served payload (requested spelling → curated alias). Absent = the query
   *  was dispatched as typed. */
  resolvedQuery?: ResolvedQuery;
  page?: number;
  products?: NormalizedProduct[];
  suggestions?: NormalizedProduct[];
  /** REEA-170 country selection resolved server-side from `?c=` (null = All). */
  country?: CountryCode | null;
  /** REEA-186 stock selection resolved server-side from `?oos=` (false = hide). */
  showOutOfStock?: boolean;
  /** REEA-178 staged live collection — one promise per adapter flush. */
  stages?: Promise<LiveSearchResult>[];
  /** REEA-1478 — the exact ledger the served document paints, folded to the
   *  two numbers the counter needs (never the full product payload). */
  ledgerShelf?: Promise<{ painted: boolean; answered: number; funnel?: LaneFunnel; ledger?: CoverageLedger }>;
  /** REEA-283 server-render clock. Serialized into the streamed props so
   *  hydration reuses the SAME value the SSR freshness digit was computed
   *  from — no Date.now() recompute on either pass, no mismatch. */
  renderStartMs?: number;
  /** REEA-279 chrome locale resolved server-side; client chain otherwise. */
  locale?: Locale;
  /** REEA-965 — per-query-execution id from the server render; consumed by
   *  the R2 instrumentation (search_performed / zero_result_shown). */
  queryId?: string;
  /** REEA-1078 AC9 — merchants whose retailer zone is recorded unreachable
   *  from this egress. The coverage sentence names them as unreachable
   *  instead of letting a silent zero read as "we don't stock it". */
  unreachableLanes?: readonly string[];
  /** REEA-1312 — the request-time lane quarantine derived server-side from the
   *  measured rolling-week success: lanes below the 50% floor that also failed
   *  this run leave the comparison population and are named as temporarily
   *  unavailable with their owner's re-check date. */
  quarantine?: LaneQuarantine;
  /** REEA-1255 — server-resolved site origin for the WhatsApp share URL
   *  (lib/site-origin.ts). Passed down, never read from the client env. */
  shareOrigin?: string;
  /** REEA-1270 AC R-2 — the near-miss correction the server dispatch applied
   *  (staged snapshots carry it on the final flush; the blocking/static
   *  fallback reads it here). Absent = the query was dispatched as typed. */
  correction?: LiveSearchResult["correction"];

  /** REEA-1359 / Mizan §4.2 — the number of lanes this serve dispatched, from
   *  the server render's own collector set (never a bundled lane list). The
   *  64px collection strip counts the lanes still collecting against it. */
  laneTotal?: number;
  /** REEA-1362 — the lanes this serve dispatched (COVERAGE_ORDER minus the
   *  retired set), so the state library's strip names the retailer it is still
   *  waiting on instead of only counting it. */
  queriedLanes?: readonly string[];
  queriedTotal?: number;
  /** REEA-1447 — the must-carry policy merchants the serve knows about, so the
   *  strip can name a must-carry lane that answered nothing on this serve. */
  mustCarryLanes?: readonly string[];
  /** REEA-1447 — lanes measured at literal 0% success in today's bucket (the
   *  served lane-health evidence, passed from the server render). */
  zeroSuccessLanes?: readonly string[];
  /** REEA-1714 — the URL-borne probe tag this results serve carries. */
  probe?: string | null;
}) {
  return (
    // REEA-1714 — one document-scoped tag for the forms, cards, offer CTAs and
    // related-band links below. Null for an untagged serve, so nothing gains a
    // `probe=` (AC3).
    <ProbeProvider probe={props.probe ?? null}>
      <Suspense fallback={<LoadingFallback locale={props.locale} />}>
        <ResultsInner {...props} />
      </Suspense>
    </ProbeProvider>
  );
}

function SelectionRow({
  country,
  showOutOfStock,
  onSelectCountry,
  onToggleStock,
  onRefresh,
  locale,
  hiddenByStock,
  hiddenByCountry,
  counts,
}: {
  country: CountryCode | null;
  showOutOfStock: boolean;
  onSelectCountry: (code: CountryCode | null) => void;
  onToggleStock: (next: boolean) => void;
  onRefresh: () => void;
  locale?: Locale;
  /** REEA-1114 AC3 — the active filter's hidden-match count for the chip. */
  hiddenByStock?: number;
  hiddenByCountry?: number;
  /** REEA-1359 / Mizan §4.2 — per-filter counts on every chip. */
  counts?: FilterCounts | null;
}) {
  // REEA-1069 — the Direction A filter/market bar: six controls, two rows at
  // 375, selected state with a check glyph + aria-pressed. The controls filter
  // the already-loaded live payload IN PLACE (REEA-291 AC4); Refresh is the
  // one explicit action that re-runs the collection.
  return (
    <FilterBar
      country={country}
      showOutOfStock={showOutOfStock}
      onSelectCountry={onSelectCountry}
      onToggleStock={onToggleStock}
      onRefresh={onRefresh}
      locale={locale}
      hiddenByStock={hiddenByStock}
      hiddenByCountry={hiddenByCountry}
      counts={counts}
    />
  );
}

/** REEA-1359 / Mizan §4.2 — the counts the filter chips carry. Derived from
 *  the SAME loaded live payload the chips filter (never a second fetch, never
 *  a bundled count): one product can carry offers in several markets, so the
 *  market counts are products with ≥1 offer in that market. */
/* REEA-1364 (R-08) — at 1280 the results surface is a 240px sticky rail plus
   the 1fr ledger; below 1280 the rail is display:none and the page keeps its
   single-column chip-bar composition. The same DOM serves both: the rail is
   the desktop expression of the same in-place controls, never a second fetch. */
function ResultsLayout({ rail, children, locale }: { rail: ReactNode; children: ReactNode; locale?: Locale }) {
  const t = getStrings(locale ?? clientLocale());
  return (
    <div className="rc-results-layout">
      <div className="rc-sr-only" aria-live="assertive" aria-atomic="true" data-error-announcer="true" />
      <div className="rc-results-main">{children}</div>
      <aside className="rc-results-rail" aria-label={t.filterAria}>
        {rail}
      </aside>
    </div>
  );
}

function ResultsRailFor(props: {
  stages?: readonly Promise<LiveSearchResult>[];
  products?: NormalizedProduct[];
  /** REEA-1372 — server-folded collection snapshot for the served document. */
  seedSnap?: RailSnapshot | null;
  locale?: Locale;
  country: CountryCode | null;
  showOutOfStock: boolean;
  onSelectCountry: (code: CountryCode | null) => void;
  onToggleStock: (next: boolean) => void;
  onRefresh: () => void;
  hiddenByStock?: number;
  hiddenByCountry?: number;
  counts?: RailFilterCounts | null;
  /** REEA-1478 - the ledger fold for the rail's answered figure. */
  ledgerAnswered?: number;
  /** REEA-1417 — a must-carry retailer is missing on this serve. */
  mustCarryMiss?: boolean;
}) {
  return <ResultsRail {...props} />;
}

export interface FilterCounts {
  all: number;
  KW: number;
  SA: number;
  EG: number;
  inStock: number;
}

export function filterCountsOf(products: readonly NormalizedProduct[]): FilterCounts {
  let kw = 0;
  let sa = 0;
  let eg = 0;
  let inStock = 0;
  for (const p of products) {
    let hasKw = false;
    let hasSa = false;
    let hasEg = false;
    let hasStock = false;
    for (const o of p.offers) {
      const market = offerMarket(o.currency);
      if (market === "KW") hasKw = true;
      else if (market === "SA") hasSa = true;
      else if (market === "EG") hasEg = true;
      if (o.inStock) hasStock = true;
    }
    if (hasKw) kw += 1;
    if (hasSa) sa += 1;
    if (hasEg) eg += 1;
    if (hasStock) inStock += 1;
  }
  return { all: products.length, KW: kw, SA: sa, EG: eg, inStock };
}

/* REEA-1099 — the shelf card population lives in ONE shared definition
   (src/lib/results-shelf.ts) so the renderer and the comparison-depth counter
   can never drift apart. Selections apply BEFORE the confidence partition,
   per snapshot — same chain the plain path runs, so staged and converged
   views agree. REEA-964: the partition splits the filtered set into primary
   (confident) and related (below threshold, capped) — the page slice applies
   to the PRIMARY list only; the related band is capped by the partition
   itself, on every page. REEA-822: the exact-SKU keep-predicate rides the
   stock stage so the code-matched card survives the default OOS card-level
   drop (its all-OOS offer set renders honestly as out-of-stock instead of
   erasing the lead into a fake zero). */
const stagedSections = resultsShelfSections;
const stagedView = resultsShelfCards;

/* Design v3 grid inside one streaming block (see StageAppend). */
const GRID_CLASS = "rc-shelf";

/* REEA-970 — pending-window ghost for the streamed FIRST-flush boundary.
   Root cause of the QA adverse finding on REEA-759 criterion 3: the REEA-756
   named per-retailer slot ghosts shipped only inside LoadingFallback (the
   outer Suspense fallback) and the results/loading.tsx route flash — but on
   the live streaming path ResultsInner renders synchronously (it never
   suspends on the stages), so the outer fallback is unreachable, and the
   index-0 StageAppend boundary carried `fallback={null}`. The card region
   therefore painted BLANK while the first adapter flush was in flight; the
   only pending paint was the anonymous heading slot. The ghost composes the
   SAME shared SkeletonSlots geometry (SkeletonCard's named slots) on the
   settled grid's own class, so the pending region shows the retailers' named
   slots instead of a blank band, and the first flush swaps INTO the reserved
   geometry (REEA-756 swap-in-place rule) instead of appearing over nothing.
   Two ghosts mirror the xl two-column settled grid; below xl they stack
   one-per-row exactly like real cards. aria-hidden: presentation chrome,
   never announced content. */
function StagedGridGhost({ locale }: { locale?: Locale }) {
  // REEA-1362 — the first-flush reserve is the state library's loading rows,
  // not the old 560px skeleton cards: rank rail, 8px sunken bar + 38% brand
  // overlay, WAITING… 8px amber, 64px each (spec §3.13). The collecting strip
  // above is already on screen from the first paint.
  // REEA-1493 — the three rows alone reserve 192px while the settled rank-1
  // card is 615–775px tall at desktop, so the streamed card segment's arrival
  // grew the grid inside the viewport and pushed the shelf below it down (the
  // residual AR 1280 laptop CLS, ~0.21). The slot now reserves the settled
  // card geometry (--rc-first-card-reserve) under the same rows, so the card
  // lands in its slot instead of over a short ghost; the rows stay at the
  // slot's top and the slot is invisible, so the reserve costs no pixels.
  return (
    <div className="rc-first-flush-slot" data-first-flush-slot="true" aria-hidden>
      <CollectionSkeletonRows count={3} locale={locale} />
    </div>
  );
}


function FlushBlock(props: {
  products: NormalizedProduct[];
  bestAt: number;
  query: string;
  page: number;
  country: CountryCode | null;
  showOutOfStock: boolean;
  renderStartMs?: number;
  locale?: Locale;
  kuwaitBatchPending?: boolean;
  kuwaitPendingStatus?: boolean;
  /** REEA-965 — per-query metrics id (threaded via the StageAppend spread). */
  queryId?: string;
  /** REEA-1255 — server-resolved origin for the card share's PDP URL. */
  shareOrigin?: string;
  /** REEA-1450 — the document rank this flush continues from, so `data-rank`
   *  stays unique across the append-only flushes (AC-4). */
  rankBase?: number;
  /** REEA-1450 — the final flush owns the foreign-only band and, when the run
   *  has no in-market card at all, the zero-in-market statement above it. */
  isFinalFlush?: boolean;
  /** REEA-1450 — the run's painted shelf carries zero in-market cards. */
  zeroInMarket?: boolean;
}) {
  const { products, bestAt, query, page, country, showOutOfStock, renderStartMs, locale, kuwaitBatchPending, kuwaitPendingStatus } = props;
  if (products.length === 0) return null;
  const rankBase = props.rankBase ?? (page - 1) * PAGE_SIZE;
  // REEA-1450 — the floor is absolute: this block paints the in-market cards in
  // the primary ledger and the server-stamped foreign-only cards in the
  // labelled band below it. An intermediate flush never carries a foreign card
  // (the paint chain reserves every streaming slot for in-market rows), so the
  // band only ever appears on the final flush — after every in-market card.
  const { inMarket, foreignOnly } = partitionByMarketTier(products);
  // REEA-213: inside a participating block the badge rides the first
  // in-stock card of the final sorted order, never a later cheaper one.
  const badgeAt = bestAt < 0 ? -1 : bestBadgeIndex(inMarket, marketViewScope(country));
  return (
    <div>
      {props.isFinalFlush && props.zeroInMarket ? (
        <ZeroInMarketStatement items={foreignOnly} locale={locale} />
      ) : null}
      {inMarket.length > 0 ? (
        <ol className={`${GRID_CLASS} rc-ledger`} aria-label={getStrings(locale ?? clientLocale()).searchResultsAria}>
          {inMarket.map((p, i) => (
            <li key={p.productId} className="rc-ledger-item">
              <ProductResultCard
                product={p}
                isBest={i === badgeAt}
                ledger
                kuwaitBatchPending={kuwaitBatchPending} kuwaitPendingStatus={kuwaitPendingStatus}
                query={query}
                rank={rankBase + i}
                country={country}
                showOutOfStock={showOutOfStock} locale={locale}
                renderStartMs={renderStartMs}
                cascadeIndex={i}
                queryId={props.queryId}
                shareOrigin={props.shareOrigin}
              />
            </li>
          ))}
        </ol>
      ) : null}
      {props.isFinalFlush ? (
        <ForeignOnlyBand
          items={foreignOnly}
          query={query}
          country={country}
          showOutOfStock={showOutOfStock}
          locale={locale}
          queryId={props.queryId}
          shareOrigin={props.shareOrigin}
          renderStartMs={renderStartMs}
          rankBase={rankBase + inMarket.length}
        />
      ) : null}
    </div>
  );
}

/* One boundary per adapter flush: renders only the cards NEW in this snapshot.
   A card whose id already appeared in ANY earlier painted flush keeps its slot
   and is not re-rendered (append-only over cumulative snapshots, AC-2).
   REEA-1141 — the baseline is CUMULATIVE, not the adjacent prior snapshot: an
   empty intermediate flush (an adapter that answered with no kept offers) used
   to reset the diff baseline, so the next flush re-rendered products already
   painted by the stale replay lead. A replay snapshot (cached stale-while-
   revalidate / shared-layer warm, `snap.replay`) is not painted at all: the
   live stage paints the newest version of the same products, so the fresh
   shelf REPLACES the stale one instead of appending beside it.
   All values derive purely from the snapshot pair — no mutable accumulators —
   so flush order, hydration, and re-renders land on identical markup.

   REEA-964: flushes render CONFIDENT (primary) cards only; the related band
   is a separate final-stage boundary (StageEmptyState below), so a
   below-threshold row can never append into the primary flow mid-stream. */
const EMPTY_PAINTED_IDS: ReadonlySet<string> = new Set<string>();

/**
 * REEA-1372 — the strip's counts must be folded from the run's own final
 * snapshot, not a first-paint 0/total that only a client effect can correct.
 * The served document used to carry "0/21 ANSWERED" above priced cards; with
 * no JS (curl, QA document reads, a slow hydration) the contradiction was
 * permanent.
 *
 * This boundary suspends on the LAST stage — the same converged snapshot the
 * final card flush paints — so the served document carries the real counts
 * beside the real shelf. While the run is still collecting the honest first
 * paint is the pending strip (the dispatched store count, LIVE, CHECKING LIVE
 * STORES…), which states no answered figure at all.
 *
 * REEA-1478 — the seed is folded from the SAME cards the ledger paints for
 * this page (`ledgerMerchantsOf`), so the served counter equals the retailers
 * with a rendered offer row instead of every responder.
 */
const EMPTY_LEDGER: Promise<{ painted: boolean; answered: number; funnel?: LaneFunnel; ledger?: CoverageLedger }> = Promise.resolve({ painted: false, answered: 0 });

function StageCollectionStrip(props: {
  stages: Promise<LiveSearchResult>[];
  /** REEA-1478 - the exact ledger fold from the page render. */
  ledgerShelf?: Promise<{ painted: boolean; answered: number; funnel?: LaneFunnel; ledger?: CoverageLedger }>;
  laneTotal: number;
  locale?: Locale;
  stopped?: boolean;
  frozenCounts?: CollectionCounts;
  frozenAt?: string;
  /** REEA-1478 — the results view identity the ledger is painted for. */
  query: string;
  page: number;
  country: CountryCode | null;
  showOutOfStock: boolean;
  /** REEA-1447 — the server-published must-carry / zero-success lane sets, so
   *  the served document names the miss and excludes it from the count even
   *  without JS. */
  mustCarryLanes?: readonly string[];
  zeroSuccessLanes?: readonly string[];
  /** REEA-1749 — the dispatched roster and coverage policy sets. */
  queriedLanes?: readonly string[];
  unreachableLanes?: readonly string[];
  quarantine?: LaneQuarantine;
}) {
  const final = use(props.stages[props.stages.length - 1]);
  // REEA-1478 - suspend on the exact cumulative paint chain the served
  // document runs, then fold the counter from those same cards. Callers that
  // do not pass the promise (unit tests) fold the budgeted chain from the
  // final snapshot instead.
  const ledgerShelf = use(props.ledgerShelf ?? EMPTY_LEDGER);
  // A zero-primary page paints no shelf card at all: its ledger is the
  // recovery shelf, which the converged fold handles. Fall back to it instead
  // of claiming "0 answered" above recovery cards.
  const seedAnswered =
    props.ledgerShelf && ledgerShelf.painted
      ? ledgerShelf.answered
      : ledgerMerchantsOf(final, props.query, props.page, props.country, props.showOutOfStock, false).length;
  const seedCounts = collectionCountsOf(final, props.laneTotal, undefined, seedAnswered);
  // REEA-1447 AC-2 — the no-JS / curl view must carry the same miss line and
  // store-count exclusion the hydrated view derives.
  const missedLanes = missedLanesOf(final, props.mustCarryLanes, props.zeroSuccessLanes);
  // REEA-1749 — the served document's strip reads the ONE ledger. The server
  // builds it for the served document; unit-test callers (no promise) build
  // the same object from the same snapshot and painted cards, so the strip
  // and the details block cannot disagree on either path.
  const serverLedger = ledgerShelf.ledger;
  const painted = paintedShelfFromStagesSync(
    [final],
    props.query,
    props.page,
    props.country,
    props.showOutOfStock,
  );
  const rail = similarRailPage(
    final,
    props.query,
    props.page,
    props.country,
    props.showOutOfStock,
    painted.length,
  );
  const ledger =
    serverLedger ??
    buildCoverageLedger({
      notes: final.notes,
      renderedCards: [...painted, ...rail.cards],
      roster: props.queriedLanes,
      unreachable: props.unreachableLanes,
      missed: missedLanes,
      quarantine: (props.quarantine?.lanes ?? []).map((lane) => lane.merchant),
      market: props.country ?? undefined,
      shelfEmpty: painted.length === 0 && rail.cards.length === 0,
      storedShelf: Boolean(final.lastGoodShelf),
    });
  return (
    <CollectionStrip
      stages={props.stages}
      snapshot={null}
      laneTotal={props.laneTotal}
      locale={props.locale}
      stopped={props.stopped}
      frozenAt={props.frozenAt}
      seedCounts={seedCounts}
      missedLanes={missedLanes}
      query={props.query}
      page={props.page}
      country={props.country}
      showOutOfStock={props.showOutOfStock}
      ledger={ledger}
    />
  );
}

/**
 * REEA-1372 — the 1280 rail's server-side first paint. It suspends on the
 * same final stage the ledger paints and seeds the rail with that snapshot's
 * own notes, so the served document carries real collection counts instead of
 * the client-only "0/0 answered" that used to sit above priced cards.
 */
function StageRail(props: {
  stages: Promise<LiveSearchResult>[];
  /** REEA-1478 - the served document ledger fold, for the rail counter. */
  ledgerShelf?: Promise<{ painted: boolean; answered: number; funnel?: LaneFunnel; ledger?: CoverageLedger }>;
  query: string;
  page: number;
  locale?: Locale;
  country: CountryCode | null;
  showOutOfStock: boolean;
  onSelectCountry: (code: CountryCode | null) => void;
  onToggleStock: (next: boolean) => void;
  onRefresh: () => void;
  hiddenByStock?: number;
  hiddenByCountry?: number;
  counts?: RailFilterCounts | null;
}) {
  const final = use(props.stages[props.stages.length - 1]);
  const ledger = use(props.ledgerShelf ?? EMPTY_LEDGER);
  const seedSnap: RailSnapshot = {
    notes: final.notes,
    responders: final.responders,
    settled: final.settled,
  };
  // REEA-1478 - the rail's answered figure is the same ledger fold the strip
  // prints; a zero-primary page answers through its recovery shelf.
  const ledgerAnswered =
    props.ledgerShelf && ledger.painted
      ? ledger.answered
      : ledgerMerchantsOf(final, props.query, props.page, props.country, props.showOutOfStock, false).length;
  return <ResultsRailFor {...props} seedSnap={seedSnap} ledgerAnswered={ledgerAnswered} />;
}

function StageAppend(props: {
  stages: Promise<LiveSearchResult>[];
  index: number;
  query: string;
  page: number;
  country: CountryCode | null;
  showOutOfStock: boolean;
  renderStartMs?: number;
  locale?: Locale;
  /** REEA-965 — per-query metrics id; rides the {...props} spread into FlushBlock. */
  queryId?: string;
  /** REEA-1255 — server-resolved origin for the card share's PDP URL; rides
   *  the same spread into FlushBlock. */
  shareOrigin?: string;
  /** REEA-1141 — productIds painted by every earlier flush in this chain. */
  paintedIds?: ReadonlySet<string>;
  /** REEA-1709 — the served funnel promise (the ONE definition the strip, the
   *  rail and the coverage line cite). */
  ledgerShelf?: Promise<{ painted: boolean; answered: number; funnel?: LaneFunnel; ledger?: CoverageLedger }>;
}) {
  const { stages, index, page, country, showOutOfStock } = props;
  const snap = use(stages[index]);
  const visible = stagedView(snap, props.query, page, country, showOutOfStock);
  const paintedIds = props.paintedIds ?? EMPTY_PAINTED_IDS;
  // REEA-1141 — a cached replay is superseded by the live fan-out running
  // behind this response; painting it would duplicate the live shelf. It
  // contributes no cards and does not claim ids in the baseline, so the live
  // stage paints the newest version of those products (AC-3).
  const replay = snap.replay === true;
  // REEA-1207 — the same cumulative budget the metrics fold uses, so the
  // painted shelf and the counter can never describe different populations.
  // REEA-1238 — a category shelf's intermediate flush is comparison-only and
  // the final flush spends the remaining slots on the comparison-led shelf;
  // the fold (paintedShelfCardsAcrossStages) applies the identical policy.
  const budget = shelfCardBudget(props.query);
  // REEA-1238 — comparison-first for every query class; the final flush may
  // add one single on a category shelf and two on the wider exact-model page.
  // REEA-1275 — the seed LEAD flush paints the exact-model card immediately
  // (the shopper asked for THIS model; the merge may never land inside the
  // budget), and a wider exact-model shelf may also paint ONE early single in
  // an intermediate flush. The category shelf keeps the comparison-only rule.
  // The metrics fold (paintedShelfCardsAcrossStages) applies the identical
  // policy.
  const seedLead = snap.seedLead === true;
  const isFinalFlush = index === stages.length - 1;
  const fresh = freshCardsForFlush(visible, paintedIds, replay, budget, {
    comparisonFirst: true,
    finalFlush: isFinalFlush,
    singleTail: budget === CATEGORY_SHELF_CARDS ? 1 : 2,
    leadFlush: seedLead,
    // REEA-1450 — the Kuwait-first floor on the results page. No foreign-only
    // card claims a streaming slot (the floor skips them unconditionally), and
    // the final flush paints them into the labelled band below every in-market
    // card. An in-market single keeps its bounded early-paint window so the
    // first card still lands early; `inMarketFirst` is HOME_MARKET because the
    // tier is fixed to the company's home market, not the viewer's market pill.
    marketFloor: true,
    inMarketFirst: HOME_MARKET,
    earlySingles: budget === CATEGORY_SHELF_CARDS ? 0 : 1,
    // REEA-1430 — the hero band paints first, and this block's ranks continue
    // the document sequence (AC-4) instead of restarting at 1 per flush.
    heroFirst: true,
  });
  // REEA-1450 — the document rank continues across the append-only flushes
  // (AC-4: `data-rank` is unique within the painted document). The foreign-only
  // band on the final flush continues after the in-market cards of this block.
  const rankBase = paintedIds.size;
  // REEA-1450 — the zero-in-market statement is a document-level fact: the
  // page says "No Kuwait retailer carries this" only when the run's whole
  // painted shelf carries no in-market card. It rides the final flush, which
  // is the first block to paint anything when every card is foreign-only.
  const zeroInMarket = isFinalFlush && marketTierSummary(visible).zeroInMarket;
  const nextPaintedIds = paintedIdsAfter(paintedIds, fresh);
  // REEA-222: badge ownership follows the first flush that actually RENDERS
  // cards, not index 0 blindly. When the earliest snapshots are empty under
  // the country/stock selections (or a replay that paints nothing), the whole
  // page used to render without any Best-price badge.
  // REEA-1275 — the seed LEAD is a cached single, so it must not claim the
  // Best-price badge before any retailer has answered: the first LIVE flush
  // that paints cards owns it.
  const badgeOwner = !seedLead && fresh.length > 0 && paintedIds.size === 0;
  // REEA-835/847 — the Kuwait batch is still pending for THIS render when
  // more answers may still land: any intermediate flush (later stages are
  // still streaming), or a finalized-at-budget snapshot (`settled === false`,
  // whose follow-up feed may still fold Kuwait rows in). A settled converged
  // snapshot keeps the current flag rules byte-for-byte (AC4) — if the four
  // Kuwait-primary merchants genuinely answered without offers, the Best-price
  // flag on the fallback offer is the honest settled state. Whether the flag
  // slot actually withholds is decided on the CARD (ProductResultCard): zero
  // Kuwait-primary offers rendered (the snapshot flag), OR the flagged offer
  // itself is non-KWD — a Kuwait-primary merchant answering does not make an
  // interim SAR/EGP lead a Kuwait best price (REEA-847 cold-query repro).
  const kuwaitBatchPending = index < stages.length - 1 || snap.settled === false;
  const kuwaitPendingStatus = snap.kuwaitPendingStatus === true;
  // REEA-1068 D3 — a first flush that landed empty used to leave the card
  // region BLANK until the final stage resolved (QA measured up to ~11 s on
  // `zzzzqqq`): the index-0 boundary swapped its named-slot ghost out for
  // nothing, and every later append boundary kept `fallback={null}`. While
  // NOTHING has painted and a later stage is still in flight, keep the same
  // named-slot ghost in the reserve, so the shopper sees "still checking"
  // geometry instead of an empty band until the honest empty state lands.
  const shelfStillEmpty = paintedIds.size === 0 && fresh.length === 0;
  // REEA-1472 — the accessory band paints in the SAME commit as the final
  // flush that finishes the shelf. As a sibling Suspense boundary after the
  // grid it streamed in while the shelf was still the 192px first-flush ghost,
  // then was pushed ~3,300px down when the cards painted (CLS 0.25–0.34 on AR
  // 1280). Inside this boundary the band's first paint coincides with the last
  // card's, so it never moves and the shelf above it is never pushed. The
  // band is read from the same final snapshot the converged view uses, and a
  // zero-primary page keeps its own recovery band (StageEmptyState).
  const finalSections =
    isFinalFlush && props.query.length > 0
      ? stagedSections(snap, props.query, props.country, props.showOutOfStock)
      : null;
  // REEA-1709 — the labelled more/similar rail: the candidates the shelf trim
  // kept as `more` render as real cards below the primary shelf instead of
  // being discarded. It lands with the final flush (the stage that carries the
  // candidate payload) and pages the combined order 20 at a time, so page 2 is
  // the next 20 products on a cold load.
  const railPainted = paintedIds.size + fresh.length;
  // A page > 1 paints no primary shelf slice (the primary set is smaller than
  // one page), so the rail is the whole page body there: do not gate it on
  // `railPainted`.
  const railPlan =
    isFinalFlush &&
    props.query.length > 0 &&
    (railPainted > 0 || page > 1 || (snap.moreCandidates?.length ?? 0) > 0)
      ? similarRailPage(
          snap,
          props.query,
          page,
          props.country,
          props.showOutOfStock,
          page === 1 ? railPainted : 0,
        )
      : null;
  const next = index + 1 < stages.length ? (
    <Suspense fallback={shelfStillEmpty ? <StagedGridGhost /> : null}>
      <StageAppend {...props} index={index + 1} paintedIds={nextPaintedIds} />
    </Suspense>
  ) : null;

  return (
    <>
      <FlushBlock
        products={fresh}
        bestAt={badgeOwner ? 0 : -1}
        kuwaitBatchPending={kuwaitBatchPending}
        kuwaitPendingStatus={kuwaitPendingStatus}
        rankBase={rankBase}
        isFinalFlush={isFinalFlush}
        zeroInMarket={zeroInMarket}
        {...props}
      />
      {finalSections && finalSections.primary.length > 0 ? (
        <AccessoryBand
          items={finalSections.accessory}
          locale={props.locale}
          queryId={props.queryId}
        />
      ) : null}
      {railPlan && railPlan.cards.length > 0 ? (
        <SimilarRail
          plan={railPlan}
          funnelShelf={props.ledgerShelf}
          query={props.query}
          page={page}
          country={props.country}
          showOutOfStock={props.showOutOfStock}
          locale={props.locale}
          queryId={props.queryId}
          renderStartMs={props.renderStartMs}
          shareOrigin={props.shareOrigin}
        />
      ) : null}
      {next}
    </>
  );
}

function countryLabel(country: CountryCode | null, t: ReturnType<typeof getStrings>): string {
  if (country === "SA") return t.countrySA;
  if (country === "EG") return t.countryEG;
  return t.countryKW;
}

/* REEA-1069 — Direction A results heading (REEA-1055 §3, AC4).
   ONE h1 carrying the query echo (never the count), at --rc-text-h1
   (28/32px), deliberately smaller than the card price (32/40px): the price
   wins the hierarchy. The count and the live-collection stamp ride the meta
   subline below. The status legend sits once under this heading. */
function ResultsHead({
  query,
  country,
  locale,
  children,
}: {
  query: string;
  country: CountryCode | null;
  locale?: Locale;
  /** The hint slot sits DIRECTLY under the h1 (REEA-332 item 2). */
  children?: ReactNode;
}) {
  const t = getStrings(locale ?? clientLocale());
  const label = countryLabel(country, t);
  // The query is a bidi-isolated Latin/Arabic token inserted at the template's
  // {q} slot, so the Arabic sentence keeps its designed order
  // (أسعار iPhone 15 في الكويت) instead of a prepended echo.
  const [before, after] = t.resultsHeading.split("{q}");
  return (
    <div className="rc-results-head" data-results-headline="true">
      <h1>
        {query ? (
          <>
            {before}
            <bdi>{query}</bdi>
            {(after ?? "").replace("{country}", label)}
          </>
        ) : (
          fill(t.resultsHeadingAll, { country: label })
        )}
      </h1>
      {children}
    </div>
  );
}

/* The meta subline under the heading: count + retailer offers + the live
   collection age. It streams with the final snapshot, while the h1 above is
   already on screen (design loading state: heading renders immediately, only
   the shelf is busy). */
function ResultsSubline({
  stage,
  query,
  page,
  country,
  showOutOfStock,
  renderStartMs,
  locale,
}: {
  stage: Promise<LiveSearchResult>;
  query: string;
  page: number;
  country: CountryCode | null;
  showOutOfStock: boolean;
  renderStartMs?: number;
  locale?: Locale;
}) {
  const snap = use(stage);
  const visible = stagedView(snap, query, page, country, showOutOfStock);
  // REEA-1156 D11 — a zero-visible set still gets its real count line, even
  // while the snapshot is finalized-at-budget. The lone "." StampGhost used
  // to sit there through collection; the designed empty panel now renders
  // from the same zero state, so the meta line must say "0 results …
  // collected live just now" instead of an invisible placeholder.
  const offers = visible.reduce((n, p) => n + p.offers.length, 0);
  let newest = 0;
  for (const p of visible) for (const o of p.offers) {
    const ms = o.collectedAt ? Date.parse(o.collectedAt) : NaN;
    if (Number.isFinite(ms) && ms > newest) newest = ms;
  }
  // eslint-disable-next-line react-hooks/purity -- baked server clock; fallback only when absent.
  const ageSecs = newest > 0 ? Math.max(0, Math.floor(((renderStartMs ?? Date.now()) - newest) / 1000)) : 0;
  const t = getStrings(locale ?? clientLocale());
  const unit = visible.length === 1 ? t.resultsOne : t.resultsMany;
  const values = {
    n: visible.length,
    unit,
    offers,
    // REEA-1096 D8 — the subline already says "collected live" / `جُمعت مباشرة`,
    // so it takes the bare duration, never the "Checked/حُدِّث" sentence.
    age: ageSecs === 0 ? t.justNow : collectedAgeLabel(locale ?? clientLocale(), ageSecs),
  };
  const [before, after] = t.resultsSubline.split("{q}");
  return (
    <p className="rc-results-meta">
      {fill(before, values)}
      {locale === "ar" ? <bdi>{query || t.allProducts}</bdi> : query || t.allProducts}
      {fill(after ?? "", values)}
    </p>
  );
}

/* Settled form of the meta subline (converged/plain views already hold the
   visible set; the streamed form above resolves its own snapshot). */
function ResultsMeta({
  products,
  query,
  renderStartMs,
  locale,
  inScopeCount,
}: {
  products: NormalizedProduct[];
  query: string;
  renderStartMs?: number;
  locale?: Locale;
  /** REEA-1719 item 1 AC4 — the ONE count line also carries the honest
   *  in-scope total, so the duplicate "N in-scope products for …" sentence
   *  above the shelf is retired without losing the measured figure. */
  inScopeCount?: number;
}) {
  const t = getStrings(locale ?? clientLocale());
  const offers = products.reduce((n, p) => n + p.offers.length, 0);
  let newest = 0;
  for (const p of products) for (const o of p.offers) {
    const ms = o.collectedAt ? Date.parse(o.collectedAt) : NaN;
    if (Number.isFinite(ms) && ms > newest) newest = ms;
  }
  // eslint-disable-next-line react-hooks/purity -- baked server clock; fallback only when absent.
  const ageSecs = newest > 0 ? Math.max(0, Math.floor(((renderStartMs ?? Date.now()) - newest) / 1000)) : 0;
  const values = {
    n: products.length,
    unit: products.length === 1 ? t.resultsOne : t.resultsMany,
    offers,
    age: ageSecs === 0 ? t.justNow : collectedAgeLabel(locale ?? clientLocale(), ageSecs),
  };
  const [before, after] = t.resultsSubline.split("{q}");
  return (
    <p
      className="rc-results-meta"
      data-in-scope-count={inScopeCount != null ? "true" : undefined}
      data-in-scope-total={inScopeCount != null ? inScopeCount : undefined}
    >
      {fill(before, values)}
      {locale === "ar" ? <bdi>{query || t.allProducts}</bdi> : query || t.allProducts}
      {fill(after ?? "", values)}
    </p>
  );
}

/* REEA-1403 — the streamed shell's count/offers/age meta line. It
   suspends on the SAME final snapshot that paints the degraded panel and
   applies the same degraded decision (`degradedRunOf`), so a degraded run never
   paints `0 results for "…"` or the status legend above the panel: the panel is
   the only story from its first paint, in the served document too (no JS or
   hydration needed). Non-degraded runs get the unchanged legend + settled meta
   line; the Suspense fallback keeps the design's collecting shell (legend + the
   "." stamp ghost) until the final flush lands. */
function StageMeta({
  stages,
  query,
  page,
  country,
  showOutOfStock,
  renderStartMs,
  locale,
  queriedTotal,
  queriedLanes,
}: {
  stages: readonly Promise<LiveSearchResult>[];
  query: string;
  page: number;
  country: CountryCode | null;
  showOutOfStock: boolean;
  renderStartMs?: number;
  locale?: Locale;
  queriedTotal?: number;
  queriedLanes?: readonly string[];
}) {
  const snap = use(stages[stages.length - 1]);
  const degraded = degradedRunOf(
    snap,
    query,
    page,
    country,
    showOutOfStock,
    queriedTotal ?? DEFAULT_LANE_TOTAL,
    queriedLanes ?? [],
  );
  if (degraded) return null;
  const visible = stagedView(snap, query, page, country, showOutOfStock);
  // REEA-1472 — the in-scope / exact-model / thin-shelf lines are part of the
  // shelf's above-shelf block in the CONVERGED view. The streamed view used to
  // omit them, so when the follow-up feed converged the page the client added
  // them and pushed the whole shelf down by ~138px (the dominant AR 1280
  // laptop CLS). Rendering them here from the same final snapshot keeps the
  // streamed and converged above-shelf blocks identical, so the convergence
  // swap moves nothing.
  const sections = stagedSections(snap, query, country, showOutOfStock);
  const exactModelCards = exactModelCardsOf(visible, query);
  const exactModelLine =
    isExactModelQuery(query) && exactModelCards.length > 0
      ? {
          count: exactModelCards.length,
          market: marketName(marketViewScope(country) ?? HOME_MARKET, locale),
          noneInMarket: exactModelOnlyOutsideMarket(
            exactModelCards,
            marketViewScope(country) ?? HOME_MARKET,
          ),
        }
      : null;
  const thinShelf = isThinShelf(visible, marketViewScope(country));
  return (
    <>
      {/* REEA-1719 item 1 AC3/AC4 — no status pills above the shelf (the
          legend moved into each card's details disclosure) and ONE count line
          (the in-scope total rides the meta line's data attributes). */}
      <ResultsMeta
        products={visible}
        query={query}
        renderStartMs={renderStartMs}
        locale={locale}
        inScopeCount={sections.primary.length > 0 ? sections.primary.length : undefined}
      />
      {exactModelLine ? (
        <ExactModelCountLine
          count={exactModelLine.count}
          market={exactModelLine.market}
          noneInMarket={exactModelLine.noneInMarket}
          locale={locale}
        />
      ) : null}
      {thinShelf ? <ThinShelfLine query={query} locale={locale} /> : null}
    </>
  );
}

/* REEA-290 — per-query coverage line: which retailers answered this search
   and which did not, stated in plain text right on the results page. The
   sentence derives from the SAME live notes that produced the visible offers
   (coverageLine), so a retailer named as missing is traceable to its own
   failed live fetch — never a static registry. Reads as a plain meta stamp
   like the loading label; spacing/typography polish belongs to the Graphic
   Designer. The streaming boundary rides the FINAL stage (the only snapshot
   where every in-scope retailer has settled), so the sentence describes the
   whole collection while earlier retailers' offers are already painted — a
   late or failed retailer only deepens the line, it never blanks the grid. */
/**
 * REEA-1096 D7 — render one coverage name group with each Latin retailer name
 * in `<bdi class="lat">` (unicode-bidi:isolate + dir=ltr from the .lat token).
 * The separators/summary text reproduce `summarizeNames` byte-for-byte, so the
 * sentence reads identically while bidi can no longer glue names together.
 */
function CoverageNames({ names, ar }: { names: string[]; ar: boolean }) {
  const max = 3;
  const shown = names.length > max ? names.slice(0, max) : names;
  const rest = names.length - shown.length;
  const out: ReactNode[] = [];
  shown.forEach((name, i) => {
    if (i > 0) {
      out.push(
        <span key={`sep-${i}`}>{ar ? " و" : i === shown.length - 1 && rest === 0 ? " and " : ", "}</span>,
      );
    }
    // REEA-1142 AC4 — a lane that answers from another market says so in the
    // coverage sentence ("Danube Home · Saudi Arabia"), so its rows are never
    // read as Kuwait coverage.
    const market = merchantMarketCode(name);
    const marketSuffix = market && market !== "KW" ? ` · ${marketName(market, ar ? "ar" : "en")}` : "";
    out.push(
      <bdi key={`name-${i}`} className="lat">
        {name}
        {marketSuffix ? <span className="rc-market-coverage">{marketSuffix}</span> : null}
      </bdi>,
    );
  });
  if (rest > 0) {
    out.push(<span key="rest">{ar ? ` و${rest} أخرى` : ` and ${rest} more`}</span>);
  }
  return <>{out}</>;
}

function CoverageLine({
  notes,
  products,
  query,
  locale,
  pendingStatus,
  onRefresh,
  unreachableLanes,
  shelfEmpty,
  exactModelCards,
  quarantine,
  market,
  missed,
  ledger,
  className,
}: {
  notes: LiveSearchResult["notes"];
  products: NormalizedProduct[];
  /** REEA-1143 — query shape only ("carries this exact model" wording); the
   *  sentence itself is counts + retailer names, never the query text. */
  query?: string;
  locale?: Locale;
  pendingStatus?: boolean;
  onRefresh?: () => void;
  /** REEA-1078 AC9 — merchants the reachability record names as blocked. */
  unreachableLanes?: readonly string[];
  /** REEA-1247 AC1/AC2 — the primary shelf renders zero offers, so the
   *  painted `products` set may still hold related-band rows that must not be
   *  named under "Prices from" or counted as "carry this". */
  shelfEmpty?: boolean;
  /** REEA-1261 AC-2 — the exact-model cards this shelf renders, so the
   *  "N carry this exact model" number can never exceed the cards that answer
   *  the shopper's product. Absent = the pre-change lane-based count. */
  exactModelCards?: number;
  /** REEA-1312 — the request-time lane quarantine: lanes below the 50% weekly
   *  success floor that also failed this run leave the comparison population
   *  and are named as temporarily unavailable with their re-check date. */
  quarantine?: LaneQuarantine;
  /** REEA-1329 — the market this page speaks for. "N carry this" counts only
   *  distinct carriers in that market; cross-market rows are reported in their
   *  own "ship from abroad" clause. Absent = Kuwait (the served default). */
  market?: CountryCode | null;
  /** REEA-1447 AC-2 — must-carry / zero-success lanes that answered nothing on
   *  this serve: excluded from "N stores checked" and "N failed", counted in
   *  the honest "temporarily unavailable" bucket. */
  missed?: readonly string[];
  /**
   * REEA-1749 — the ONE server-side coverage ledger for this serve. When
   * present the summary and the details block are rendered from it, so they
   * cannot publish a different ANSWERED / CHECKED count than the strip.
   */
  ledger?: CoverageLedger;
  className?: string;
}) {
  const parts = ledger
    ? ledgerParts(ledger, locale, {
        exactModel: isExactModelQuery(query ?? ""),
        shelfEmpty: shelfEmpty === true,
      })
    : coverageParts(
        notes,
        locale,
        products,
        unreachableLanes,
        query,
        shelfEmpty,
        exactModelCards,
        quarantine,
        market,
        missed,
      );
  if (parts.length === 0 && !pendingStatus) return null;
  // REEA-778 — the settled sentence rides the SAME lh-tier box as its
  // StampGhost reserve (one shared deterministic box per locale tier): the
  // swap changes no height, so nothing below moves when the line lands.
  // REEA-793 B2 — has-status mode: the amber cached-chip pill rides the SAME
  // box, and the lh tier grows one step ONLY in this mode (CSS single-owner
  // tiers), so the normal pass stays byte-for-byte. The trailing token is
  // ONE real button — the sole interactive token in the line — and the
  // combined textContent reads byte-equal "…still loading — Refresh".
  const l = locale ?? clientLocale();
  const t = getStrings(l);
  // REEA-1749 AC3 — the summary line is the SAME answered/checked pair the
  // strip prints. It is never "20 of 20 stores answered" above "7 ANSWERED":
  // both read the one ledger.
  const failedCount = ledger ? ledger.failed : notes.filter((n) => Boolean(n.error)).length;
  const storeCount = ledger ? ledger.checked : notes.length;
  const failedRun = failedCount > 0;
  const summaryText = ledger
    ? ledgerSummaryText(ledger, l === "ar" ? "ar" : "en")
    : failedRun
      ? fill(t.coverageSummaryFailed, { failed: failedCount, total: storeCount })
      : fill(t.coverageSummary, { answered: Math.max(0, storeCount - failedCount), total: storeCount });
  return (
    <details
      className={`rc-coverage-details${failedRun ? " is-failed" : ""}${className ? " " + className : ""}`}
      data-coverage-details="true"    >
      <summary className="rc-coverage-summary" data-coverage-summary="true">
        <span>{summaryText}</span>{" "}
        <span className="rc-coverage-more">{t.coverageDetails}</span>
      </summary>
      <p
        className={`meta-stamp coverage-line${pendingStatus ? " has-status" : ""}${className ? " " + className : ""}`}
        style={{ color: "var(--rc-muted)", minHeight: `${coverageLhTier(locale)}lh` }}
        /* REEA-1709 — the coverage surface cites the SAME ledger basis and the
           same ANSWERED number the strip and the rail publish. */
        data-ledger-answered={String(
          ledger
            ? ledger.answered
            : new Set(
                products.flatMap((p) => (p.offers ?? []).map((o) => o.merchant).filter(Boolean)),
              ).size,
        )}
        data-ledger-basis={funnelBasisOf(1)}
      >
        {parts.length > 0 ? (
          <span className="rc-partial">
            <svg width={16} height={16} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" aria-hidden>
              <circle cx="12" cy="12" r="9" />
              <path d="M12 11v5M12 7.8h.01" />
            </svg>
            <span>
              {/* REEA-1096 D7 — every Latin retailer name is a bdi.lat isolate,
                  so Arabic never glues "XciteوBlinkوEureka" into one token. */}
              {parts.map((p, i) =>
                p.kind === "text" ? (
                  <span key={i}>{p.value}</span>
                ) : (
                  <CoverageNames key={i} names={p.names} ar={p.ar} />
                ),
              )}
            </span>
          </span>
        ) : null}
        {pendingStatus ? (
          <span className="cached-chip coverage-status-chip">
            {KUWAIT_PENDING_TEXT[l]}
            {" — "}
            <button type="button" className="coverage-refresh focusable" onClick={onRefresh}>
              {REFRESH_TOKEN[l]}
            </button>
          </span>
        ) : null}
      </p>
    </details>
  );
}

/* REEA-793 B1 — the pending row: a fixed box DIRECTLY UNDER the count line,
   carrying the shipped skeleton pulse-bar motif and the exact honest label.
   No competing price — the Best-price slot stays empty until a real device
   offer renders. Present ONLY when the served snapshot flags it (device-intent
   query, zero device rows, ≥1 accessory rendered); every other pass renders
   nothing and the markup stays byte-for-byte. */
const PENDING_LABEL: Record<Locale, string> = {
  en: "Best device price still loading…",
  ar: "أفضل سعر للجهاز قيد التحميل…",
};
const KUWAIT_PENDING_TEXT: Record<Locale, string> = {
  en: "Kuwait offers still loading",
  ar: "عروض الكويت لا تزال قيد التحميل",
};
const REFRESH_TOKEN: Record<Locale, string> = { en: "Refresh", ar: "تحديث" };

function DeviceLeadPendingRow({ locale }: { locale?: Locale }) {
  const l = locale ?? clientLocale();
  return (
    <div className="pending-row" role="status">
      <span className="skeleton-block pending-row-bar" aria-hidden="true" />
      <span className="pending-row-label" style={{ font: "var(--rc-text-small)", color: "var(--rc-muted)" }}>
        {PENDING_LABEL[l]}
      </span>
    </div>
  );
}

/* Streamed-boundary form of the pending row: resolves with the FINAL stage
   (the same snapshot the flags were derived on at serve time) and renders
   ahead of the stamp boundary, so the pending box sits directly under the
   count line in BOTH views. Null fallback: normal passes add no box. */
function StagePendingRow(props: {
  stages: readonly Promise<LiveSearchResult>[];
  locale?: Locale;
}) {
  const snap = use(props.stages[props.stages.length - 1]);
  if (!snap.deviceLeadPending) return null;
  return <DeviceLeadPendingRow locale={props.locale} />;
}

/**
 * REEA-1403 — the ONE degraded decision. The panel and the honesty lines above
 * it (the status legend and the `N results … collected live` meta line) must
 * flip at the SAME instant: the streamed shell used to suppress those lines
 * only when the client collection effect caught up after hydration (~1-2s), so
 * the served document painted `0 results for "…"` above a degraded panel that
 * was already on screen. Both call sites now derive the flag from the same
 * final snapshot, so the panel is the only story from its first paint — with
 * JS disabled or hydration still pending, too.
 */
function degradedRunOf(
  snap: LiveSearchResult,
  query: string,
  page: number,
  country: CountryCode | null,
  showOutOfStock: boolean,
  queriedTotal: number,
  queriedLanes: readonly string[],
): boolean {
  if (query.length === 0) return false;
  const sections = stagedSections(snap, query, country, showOutOfStock);
  if (sections.primary.length > 0) return false;
  const hidden = hiddenMatchReport(snap.products, query, country, showOutOfStock, page);
  const emptyCase = emptyMatchCase(
    hidden,
    sections.related.length === 0 && collectionFailed(snap.notes),
  );
  return emptyCase.kind === "c" && collectionProgressFrom(snap, queriedTotal, queriedLanes).phase === "degraded";
}

/* REEA-964 — streamed empty-state + related band. Resolves with the FINAL
   stage (the only snapshot where every hop has settled), so the honest empty
   state and the capped related band land in the SERVED document when the run
   settled at zero confident matches. REEA-1068 — a finalized-at-budget zero
   (settled === false) renders it too: every stage that flushed was empty, so
   the served document must not leave the results area blank while the
   follow-up feed is still pending. If late offers arrive, hydration replaces
   the empty state with the cards. */
function StageEmptyState(props: {
  stages: readonly Promise<LiveSearchResult>[];
  query: string;
  page: number;
  country: CountryCode | null;
  showOutOfStock: boolean;
  locale?: Locale;
  /** REEA-965 — per-query metrics id for the band's related_click events. */
  queryId?: string;
  /** REEA-1334 — the page's baked clock / share origin for the shelf cards. */
  renderStartMs?: number;
  shareOrigin?: string;
  /** REEA-1114 AC4 — in-place reveal handlers from the results shell. */
  onRevealOutOfStock?: () => void;
  onRevealAllCountries?: () => void;
  /** REEA-1362 — the dispatched lane list / count the strip reserves. */
  queriedLanes?: readonly string[];
  queriedTotal?: number;
  /** REEA-1362 — degraded-panel retry (throttled 30s). */
  onRefresh?: () => void;
}) {
  const snap = use(props.stages[props.stages.length - 1]);
  // REEA-1430 — the zero-hero statement is about the SHELF THE PAGE PAINTED,
  // not the last snapshot alone. An early flush can paint a hero card the
  // finalized-at-budget snapshot no longer carries (measured live on `ps5`:
  // three PS5 consoles painted, the finalized snapshot held only accessories).
  // Claiming "no exact match" under those painted consoles would contradict
  // the page, so the boundary stands down when the flush chain painted
  // anything. The combined promise is memoised so `use` adopts one stable
  // thenable per served stage list instead of re-suspending every render; it
  // is declared before every early return so the hook order is stable.
  const allSnapsPromise = useMemo(() => Promise.all(props.stages), [props.stages]);
  const allSnaps = use(allSnapsPromise);
  // REEA-1362 — the degraded panel's retry is throttled 30s and announces
  // "Retrying…" while the live run is re-issued. The timer is client-only, so
  // SSR and hydration both start from the enabled button.
  const [retryPending, setRetryPending] = useState(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );
  const onRetry = () => {
    if (retryPending) return;
    setRetryPending(true);
    props.onRefresh?.();
    retryTimer.current = setTimeout(() => setRetryPending(false), 30_000);
  };
  if (props.query.length === 0) return null;
  const sections = stagedSections(snap, props.query, props.country, props.showOutOfStock);
  if (sections.primary.length > 0) return null;
  if (
    paintedShelfFromStagesSync(
      allSnaps,
      props.query,
      props.page,
      props.country,
      props.showOutOfStock,
    ).length > 0
  ) {
    return null;
  }
  // REEA-1334 — the recovery population is the SAME live snapshot's
  // non-primary, query-term-carrying rows (never a second fan-out). When it is
  // non-empty the shelf renders as full cards and the compact REEA-1247 band
  // is suppressed (it would repeat the same rows); otherwise the page keeps
  // the unchanged zero state (AC-4).
  const recoveryCards = recoveryShelfCards(
    snap.products,
    props.query,
    props.country,
    props.showOutOfStock,
  );
  // REEA-1114 — the filter-aware classification reads the SAME final
  // snapshot the section split just read, so the count on the card is
  // exactly the rows this view hid.
  const hidden = hiddenMatchReport(
    snap.products,
    props.query,
    props.country,
    props.showOutOfStock,
    props.page,
  );
  const emptyCase = emptyMatchCase(
    hidden,
    sections.related.length === 0 && collectionFailed(snap.notes),
  );
  const progress = collectionProgressFrom(
    snap,
    props.queriedTotal ?? DEFAULT_LANE_TOTAL,
    props.queriedLanes ?? [],
  );
  const checked = snap.responders?.queried.length ?? progress.counts.total;
  // REEA-1362 / REEA-1384 — degraded only when every DISPATCHED lane reached a
  // terminal error note and no lane answered. Terminality comes from the run's
  // own notes + lane list, never from `snap.settled`: a run finalized at the
  // completion budget carries settled=false even though every lane is already
  // terminal, and that flag used to suppress the degraded panel.
  // REEA-1403 — the SAME helper decides the legend/meta suppression above, so
  // the panel and those lines can never disagree about when the run is degraded.
  const degraded = degradedRunOf(
    snap,
    props.query,
    props.page,
    props.country,
    props.showOutOfStock,
    props.queriedTotal ?? DEFAULT_LANE_TOTAL,
    props.queriedLanes ?? [],
  );
  // REEA-1430 / REEA-1492 — a zero-primary shelf with cards to show states WHY
  // it has no hero ("showing similar items — no exact match"), one statement
  // per shelf, and does not also claim "0 results" over a painted shelf. The
  // decision reads the payload's own intent/scope, never a client guess. A
  // filter-hidden zero keeps its existing filter line; a degraded run keeps the
  // panel as the one story.
  const zeroHero =
    degraded || emptyCase.kind === "b"
      ? null
      : zeroHeroDecision({
          intent: payloadIntentOf(snap.products),
          heroCount: heroCountOf(sections.primary),
          accessoryCount:
            sections.accessory.length +
            recoveryCards.filter((card) => card.productScope === "accessory").length,
          hasCards:
            sections.primary.length +
              sections.accessory.length +
              sections.related.length +
              recoveryCards.length >
            0,
          ...closestHeroFields(
            [
              ...recoveryCards.map((card) => card.product),
              ...sections.accessory,
              ...sections.related,
              ...sections.primary,
            ],
            props.query,
          ),
        });
  return (
    <>
      {degraded ? (
        <DegradedPanel
          total={checked}
          at={snap.collectedAt}
          reasons={degradedReasons(snap)}
          locale={props.locale}
          onRetry={onRetry}
          retryPending={retryPending}
        />
      ) : zeroHero ? (
        <ZeroHeroLine decision={zeroHero} query={props.query} locale={props.locale} />
      ) : (
        <EmptyState
          query={props.query}
          checked={checked}
          country={props.country}
          locale={props.locale}
          tries={snap.attemptedQueries}
          hidden={
            emptyCase.kind === "b"
              ? { filter: emptyCase.filter, count: emptyCase.count }
              : null
          }
          onReveal={
            emptyCase.kind === "b"
              ? emptyCase.filter === "stock"
                ? props.onRevealOutOfStock
                : props.onRevealAllCountries
              : undefined
          }
        />
      )}
      {/* REEA-1247 AC3/AC4 — a zero-primary page has no product, so it cannot
          own "Accessories for this product": the band is replaced by nearest
          in-market matches ("You might also like") from this run's live rows,
          with foreign-only answers kept in their own separated band.
          REEA-1334 — when eligible closest matches exist they render as a
          card shelf instead, so the page is not a dead end.
          REEA-1362 — the degraded state replaces the ledger entirely: no
          prices, no skeletons, no empty card frames. */}
      {degraded ? null : recoveryCards.length > 0 ? (
        <RecoveryShelf
          cards={recoveryCards}
          query={props.query}
          page={props.page}
          country={props.country}
          showOutOfStock={props.showOutOfStock}
          locale={props.locale}
          queryId={props.queryId}
          renderStartMs={props.renderStartMs}
          shareOrigin={props.shareOrigin}
        />
      ) : (
        <ZeroRecovery
          products={[...sections.related, ...sections.accessory]}
          query={props.query}
          locale={props.locale}
          queryId={props.queryId}
        />
      )}
    </>
  );
}

/* REEA-1430 AC-10/AC-11 — the category-word honesty line in the served
   document, above the first streamed card. A category query has no exact
   model, so the page says "Showing similar items — no exact match for “q”"
   and names the closest card even though in-category products lead the hero
   band. Zero-primary pages are owned by StageEmptyState (never painted
   twice); a model query that answered exactly makes no claim. */
function StageZeroHeroNotice(props: {
  stages: readonly Promise<LiveSearchResult>[];
  query: string;
  country: CountryCode | null;
  showOutOfStock: boolean;
  locale?: Locale;
}) {
  const snap = use(props.stages[props.stages.length - 1]);
  if (props.query.length === 0) return null;
  const sections = stagedSections(snap, props.query, props.country, props.showOutOfStock);
  if (sections.primary.length === 0) return null;
  const decision = zeroHeroDecision({
    intent: payloadIntentOf(snap.products),
    heroCount: heroCountOf(sections.primary),
    accessoryCount: sections.accessory.length,
    hasCards:
      sections.primary.length + sections.accessory.length + sections.related.length > 0,
    ...closestHeroFields(
      [...sections.primary, ...sections.accessory, ...sections.related],
      props.query,
    ),
  });
  return decision ? <ZeroHeroLine decision={decision} query={props.query} locale={props.locale} /> : null;
}

/* REEA-1493 — the zero-hero line's first-flush reserve. The honesty line
   lands on the final snapshot ABOVE the first card, so with a null fallback
   its arrival pushed the grid (and the already-painted shelf) down by the
   line's own height — the residual AR 1280 laptop CLS measured at ~0.07 after
   the card/meta/coverage reserves. A category word always states the line
   (AC-10: `zeroHeroDecision` returns the similar-items sentence for every
   category-intent shelf), and that class is readable from the query alone via
   `categoryIntent` — the same pure table the classifier reads — so the
   reserve is deterministic, not a guess. A hidden `p` carrying the settled
   line's font and top margin reserves 2 lines at desktop and 4 at 375, the
   measured settled heights; `visibility:hidden` means no pixels change.
   Model queries with no hero still land the line late (they cannot be told
   apart before the payload answers) and keep their previous, smaller shift. */
function ZeroHeroReserve({ query, locale }: { query: string; locale?: Locale }) {
  if (categoryIntent(query) === null) return null;
  return (
    <p
      className="zero-hero-reserve"
      aria-hidden
      data-zero-hero-reserve="true"
      style={{
        visibility: "hidden",
        font: "var(--rc-text-body)",
        marginTop: "var(--rc-space-3)",
      }}
    >
      .
    </p>
  );
}

/* REEA-1267 — the streamed shell's escape boundary. The converged view
   renders the same line after hydration; this boundary lands it in the SERVED
   document too, above the streamed cards, so a partially hidden shelf states
   the count before the shopper scrolls and QA's fetch-only probe can see it.
   It renders null on a zero shelf: StageEmptyState owns the case-(b) line
   there, so the escape is never painted twice. */
function StageHiddenEscape(props: {
  stages: readonly Promise<LiveSearchResult>[];
  query: string;
  page: number;
  country: CountryCode | null;
  showOutOfStock: boolean;
  locale?: Locale;
  onRevealOutOfStock?: () => void;
  onRevealAllCountries?: () => void;
}) {
  const snap = use(props.stages[props.stages.length - 1]);
  if (props.query.length === 0) return null;
  const sections = stagedSections(snap, props.query, props.country, props.showOutOfStock);
  if (sections.primary.length === 0) return null;
  const hidden = hiddenMatchReport(
    snap.products,
    props.query,
    props.country,
    props.showOutOfStock,
    props.page,
  );
  const filter: HiddenFilter | null =
    hidden.stock > 0 ? "stock" : hidden.country > 0 ? "country" : null;
  if (filter === null) return null;
  const count = filter === "stock" ? hidden.stock : hidden.country;
  return (
    <HiddenMatchesLine
      count={count}
      filter={filter}
      country={props.country}
      locale={props.locale}
      onReveal={filter === "stock" ? props.onRevealOutOfStock : props.onRevealAllCountries}
    />
  );
}

/* REEA-601 — the streamed page paints its rows APPEND-ONLY: each flushed
   boundary keeps its slots, so what is actually on screen is the union of the
   per-stage views in paint order (a cheaper late arrival re-ranks the FINAL
   slice and can push an earlier product below PAGE_SIZE, yet its card stays
   above the fold of the streamed markup). Reading the contributor names off
   the FINAL snapshot alone forks against those rows: late re-ranked merchants
   show rows but no name, and slice-displaced merchants keep a name with zero
   rendered rows (the phantom trailing names REEA-601 reports). So the stamp
   reads the SAME union the blocks paint, derived from the very snapshots the
   boundaries consumed — still live-at-query-time data from the run's own
   fan-out, no second fetch, nothing bundled. */
export function renderedAcrossStages(
  stages: readonly Promise<LiveSearchResult>[],
  query: string,
  page: number,
  country: CountryCode | null,
  showOutOfStock: boolean,
): Promise<NormalizedProduct[]> {
  return Promise.all(
    stages.map((stage) =>
      // REEA-1068 D1 — adopt the stage through Promise.resolve instead of
      // calling `stage.then` directly. The SSR prop layer hands client
      // components React thenables whose `then` returns void; `stage.then(cb)`
      // on one of those returns undefined, so the union below saw no views
      // and the coverage sentence believed NOTHING was rendered (measured on
      // the local production build: 22 stages → 22 undefined views on a
      // 10-card `sony` page). Promise.resolve adopts any thenable and always
      // returns a real Promise, so the painted-row union is what actually
      // painted.
      Promise.resolve(stage).then((snap) => {
        // REEA-1141 — a cached replay is not painted (the live stage paints
        // the newest version of its products), so it must not contribute
        // merchant names to the stamp either: naming a replay-only merchant
        // would fork the sentence against the rows actually on screen.
        if (snap.replay === true) return [];
        // REEA-964 — the painted set is primary slice + related band (both
        // derive from the same confidence partition the render uses), so a
        // merchant visible only through the related band still gets named.
        let view: NormalizedProduct[];
        try {
          const sections = stagedSections(snap, query, country, showOutOfStock);
          view = [
            ...sections.primary.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
            ...sections.related,
          ];
        } catch {
          // REEA-822 DEBUG: production SSR reported a non-iterable stage view here.
          console.error("REA822-DEBUG non-array stagedView; snap=", typeof snap, JSON.stringify(snap)?.slice(0, 400), "args:", typeof query, page, country, showOutOfStock);
          view = [];
        }
        return view;
      }),
    ),
  ).then((views) => {
    const seenIds = new Set<string>();
    const rows: NormalizedProduct[] = [];
    for (const view of views) {
      if (!Array.isArray(view)) {
        // REEA-822 DEBUG: production SSR reports a non-iterable stage view here.
        console.error("REA822-DEBUG non-array stage view:", typeof view, JSON.stringify(view)?.slice(0, 300));
        continue;
      }
      for (const p of view) {
        if (seenIds.has(p.productId)) continue;
        seenIds.add(p.productId);
        rows.push(p);
      }
    }
    return rows;
  });
}

/**
 * REEA-1247 AC1/AC2 — the PRIMARY shelf rows across the streamed stages, i.e.
 * the rows "Prices from …" may vouch for. The painted union above also carries
 * the related band (REEA-964), which is exactly why a zero-offer page used to
 * name related-band merchants under "Prices from" above "0 retailer offers".
 * This companion answers only the shelf question; an empty result means the
 * page has no shelf price, so the coverage sentence switches to the honest
 * zero-offer grammar.
 */
export function renderedShelfAcrossStages(
  stages: readonly Promise<LiveSearchResult>[],
  query: string,
  page: number,
  country: CountryCode | null,
  showOutOfStock: boolean,
): Promise<NormalizedProduct[]> {
  return Promise.all(
    stages.map((stage) =>
      Promise.resolve(stage).then((snap) => {
        if (snap.replay === true) return { rows: [] as NormalizedProduct[], snap };
        try {
          return {
            rows: stagedSections(snap, query, country, showOutOfStock).primary.slice(
              (page - 1) * PAGE_SIZE,
              page * PAGE_SIZE,
            ),
            snap,
          };
        } catch {
          return { rows: [] as NormalizedProduct[], snap };
        }
      }),
    ),
  ).then((views) => {
    const seenIds = new Set<string>();
    const rows: NormalizedProduct[] = [];
    for (const view of views) {
      for (const p of view.rows) {
        if (seenIds.has(p.productId)) continue;
        seenIds.add(p.productId);
        rows.push(p);
      }
    }
    // REEA-1709 — the served document also paints the labelled more/similar
    // rail. Those cards carry offer rows, so a lane whose offer renders there
    // answered on this page; the coverage sentence must read the SAME rendered
    // population or it would keep calling those lanes "similar, none matched"
    // above their own cards. The rail slice is the final stage's page plan.
    const last = views.length > 0 ? views[views.length - 1] : null;
    if (last && last.snap) {
      const rail = similarRailPage(
        last.snap,
        query,
        page,
        country,
        showOutOfStock,
        rows.length,
      );
      for (const p of rail.cards) {
        if (seenIds.has(p.productId)) continue;
        seenIds.add(p.productId);
        rows.push(p);
      }
    }
    return rows;
  });
}

/* REEA-1266 — the machine-readable provisional-shell marker. A served
   results document whose snapshot is NOT settled (`settled === false`) is
   either deferred at the collection admission cap or finalized while hops
   were still in flight: both are "still working", and the follow-up feed
   folds the real answer in behind the response. The /api/health funnel walk
   reads this marker (lib/collect/shell-markers.ts) to tell that state apart
   from a genuinely broken funnel that settled at zero cards, instead of
   answering 503 (cards=0) and turning normal fan-out load into an outage
   signal. `hidden` keeps it out of layout and out of the accessibility tree:
   no shopper-visible change. It rides the same stage snapshot StageCoverage
   already reads, so it lands in the SERVED (first-flush) document. */
function CollectionPendingFlag({ pending }: { pending: boolean }) {
  if (!pending) return null;
  return <span hidden {...{ [COLLECTION_PENDING_ATTR]: COLLECTION_PENDING_VALUE }} />;
}

function StageCoverage(props: {
  stages: readonly Promise<LiveSearchResult>[];
  query: string;
  page: number;
  country: CountryCode | null;
  showOutOfStock: boolean;
  locale?: Locale;
  onRefresh?: () => void;
  /** REEA-1078 AC9 — merchants the reachability record names as blocked. */
  unreachableLanes?: readonly string[];
  /** REEA-1312 — the request-time lane quarantine (coverage population gate). */
  quarantine?: LaneQuarantine;
  /** REEA-1447 — the server-published must-carry / zero-success lane sets. */
  mustCarryLanes?: readonly string[];
  zeroSuccessLanes?: readonly string[];
  /** REEA-1749 — the server-built ONE coverage ledger. */
  ledgerShelf?: Promise<{ painted: boolean; answered: number; funnel?: LaneFunnel; ledger?: CoverageLedger }>;
  /** REEA-1749 — the dispatched roster this serve published. */
  queriedLanes?: readonly string[];
  className?: string;
}) {
  const snap = use(props.stages[props.stages.length - 1]);
  const ledgerShelf = use(props.ledgerShelf ?? EMPTY_LEDGER);
  // REEA-1247 — the shelf truth is separate from the painted union: the union
  // includes related-band rows, which are suggestions, not results.
  // REEA-1709 — and it is the SAME painted population the strip and the rail
  // publish: the budgeted paint chain over this run's own stages PLUS the
  // labelled more/similar rail cards the document renders. Folding the page
  // slice here instead would count a card the budget never painted, which is
  // exactly the three-surfaces-disagree defect this ticket fixes.
  const allSnapsPromise = useMemo(() => Promise.all(props.stages), [props.stages]);
  const allSnaps = use(allSnapsPromise);
  const shelfRows = useMemo(() => {
    const painted = paintedShelfFromStagesSync(
      allSnaps,
      props.query,
      props.page,
      props.country,
      props.showOutOfStock,
    );
    const lastSnap = allSnaps.length > 0 ? allSnaps[allSnaps.length - 1] : null;
    const rail = lastSnap
      ? similarRailPage(
          lastSnap,
          props.query,
          props.page,
          props.country,
          props.showOutOfStock,
          painted.length,
        )
      : { cards: [] as NormalizedProduct[] };
    return [...painted, ...rail.cards];
  }, [allSnaps, props.query, props.page, props.country, props.showOutOfStock]);
  // REEA-574 R1 + REEA-601 — contributor names are recomputed at paint time
  // from the rows the streamed blocks actually render (country / out-of-stock
  // selections included), so a name in the sentence always has ≥1 visible
  // offer row beside it. Notes ride the final stage — the only snapshot where
  // every hop has settled.
  // REEA-1294 AC1/AC2 — the coverage line speaks for the SHELF, not the
  // related band (REEA-964 suggestions are not results). Passing the shelf
  // union here makes "N carry this" count exactly the merchants whose offer
  // rows paint as cards, so the line can never promise a retailer the shelf
  // does not show. The related band keeps its own labelled heading.
  // REEA-1749 — the served document's coverage block reads the ONE
  // server-built ledger (the same object the strip prints). The fallback
  // build keeps unit-test callers (no promise) on the same definition.
  const missedLanes = missedLanesOf(snap, props.mustCarryLanes, props.zeroSuccessLanes);
  const ledger =
    ledgerShelf.ledger ??
    buildCoverageLedger({
      notes: snap.notes,
      renderedCards: shelfRows,
      roster: props.queriedLanes,
      unreachable: props.unreachableLanes,
      missed: missedLanes,
      quarantine: (props.quarantine?.lanes ?? []).map((lane) => lane.merchant),
      market: props.country ?? undefined,
      shelfEmpty: shelfRows.length === 0,
      storedShelf: Boolean(snap.lastGoodShelf),
    });
  return (
    <>
      {/* REEA-1266 — the served shell's own honesty flag for the health probe. */}
      <CollectionPendingFlag pending={snap.settled === false} />
      <CoverageLine
        notes={snap.notes}
        products={shelfRows}
        query={props.query}
        locale={props.locale}
        pendingStatus={snap.kuwaitPendingStatus}
        onRefresh={props.onRefresh}
        unreachableLanes={props.unreachableLanes}
        shelfEmpty={shelfRows.length === 0}
        exactModelCards={exactModelCardCount(shelfRows, props.query)}
        quarantine={props.quarantine}
        market={props.country ?? undefined}
        missed={missedLanes}
        ledger={ledger}
        className={props.className}
      />
    </>
  );
}

/**
 * REEA-1403 — the coverage sentence is the other line the degraded shell must
 * not carry. The converged degraded branch replaces it with the panel, and
 * "none carry this" above a panel that says no retailer answered is the same
 * contradiction the legend/meta suppression exists to avoid. Gating here
 * (rather than inside StageCoverage) lets the decision land on the final
 * snapshot alone, without waiting on the all-stages shelf union.
 */
function StageCoverageGate({
  queriedTotal,
  queriedLanes,
  ...coverage
}: ComponentProps<typeof StageCoverage> & {
  queriedTotal?: number;
  queriedLanes?: readonly string[];
}) {
  const snap = use(coverage.stages[coverage.stages.length - 1]);
  const degraded = degradedRunOf(
    snap,
    coverage.query,
    coverage.page,
    coverage.country,
    coverage.showOutOfStock,
    queriedTotal ?? DEFAULT_LANE_TOTAL,
    queriedLanes ?? [],
  );
  if (degraded) {
    // The visible coverage sentence is replaced by the panel; the hidden
    // provisional marker keeps its pre-existing meaning for /api/health (a
    // degraded run finalized at the budget is still settled=false in the
    // served shell), so the funnel walk behaves exactly as before.
    return <CollectionPendingFlag pending={snap.settled === false} />;
  }
  return <StageCoverage {...coverage} queriedLanes={queriedLanes} />;
}

/**
 * REEA-1447 AC-2 — the dispatched lanes that answered NOTHING on this serve.
 * A lane counts only when (a) its own live note carries an error and (b) the
 * server render named it as must-carry or as a literal-zero lane in today's
 * bucket. Derived from this serve's notes, never a bundled lane list, and live
 * evidence wins: a must-carry lane that answered is never called a miss.
 */
function missedLanesOf(
  snap: LiveSearchResult,
  mustCarry: readonly string[] = [],
  zeroSuccess: readonly string[] = [],
): string[] {
  const policy = new Set([...mustCarry, ...zeroSuccess]);
  const out: string[] = [];
  for (const note of snap.notes ?? []) {
    if (!note.error) continue;
    if (!policy.has(note.merchant)) continue;
    out.push(note.merchant);
  }
  return [...new Set(out)];
}

function StagedResults(props: {
  stages: Promise<LiveSearchResult>[];
  /** REEA-1478 - the exact ledger fold this document paints. */
  ledgerShelf?: Promise<{ painted: boolean; answered: number; funnel?: LaneFunnel; ledger?: CoverageLedger }>;
  query: string;
  /** REEA-1411 AC-3 — the server render's resolved-query record. */
  resolvedQuery?: ResolvedQuery;
  page: number;
  country: CountryCode | null;
  showOutOfStock: boolean;
  onSelectCountry: (code: CountryCode | null) => void;
  onToggleStock: (next: boolean) => void;
  onRefresh: () => void;
  renderStartMs?: number;
  locale?: Locale;
  /** REEA-965 — per-query metrics id from the server render. */
  queryId?: string;
  /** REEA-1078 AC9 — merchants the reachability record names as blocked. */
  unreachableLanes?: readonly string[];
  /** REEA-1312 — the request-time lane quarantine (coverage population gate). */
  quarantine?: LaneQuarantine;
  /** REEA-1255 — server-resolved origin for the share URL. */
  shareOrigin?: string;
  /** REEA-1114 AC4 — in-place reveal handlers from the results shell. */
  onRevealOutOfStock?: () => void;
  onRevealAllCountries?: () => void;

  /** REEA-1359 — lanes this serve dispatched, for the collection strip. */
  laneTotal?: number;
  /** REEA-1362 — the dispatched lane list (COVERAGE_ORDER minus retirements),
   *  so the strip can name the retailer it is still waiting on. */
  queriedLanes?: readonly string[];
  queriedTotal?: number;
  /** REEA-1447 — the must-carry policy merchants the serve knows about. */
  mustCarryLanes?: readonly string[];
  /** REEA-1447 — lanes measured at literal 0% success in today's bucket. */
  zeroSuccessLanes?: readonly string[];
}) {
  const { stages, query, page, country, showOutOfStock, onSelectCountry, onToggleStock, onRefresh, locale } = props;
  const finalPromise = stages[stages.length - 1];
  const [finalSnap, setFinalSnap] = useState<LiveSearchResult | null>(null);
  // REEA-1362 — collection strip state. SSR renders the pending strip (the
  // dispatched store count, REEA-1478) and the suspended strip resolves from
  // the same final stage the ledger paints; every resolved stage deepens the
  // counts until the run settles. No clock is read here: the completion line
  // derives from the snapshot's own collectedAt stamp, so SSR and hydration
  // agree.
  const queriedTotal = props.queriedTotal ?? DEFAULT_LANE_TOTAL;
  // REEA-1362 — the shared strip takes the dispatched denominator under its
  // REEA-1359 name; accept the state library's queriedTotal/queriedLanes too
  // so the same population is used by every render path.
  const laneTotal = props.laneTotal ?? props.queriedTotal ?? props.queriedLanes?.length ?? 0;
  const queriedLanes = props.queriedLanes ?? [];
  const laneKey = queriedLanes.join("|");
  // REEA-1478 — the answered figure is folded from the SAME cards the ledger
  // paints for this page (or the recovery shelf on a zero-primary page), never
  // from the raw responder set. This is the counter/ledger equality contract.
  const ledgerFor = (snap: LiveSearchResult): string[] =>
    ledgerMerchantsOf(snap, query, page, country, showOutOfStock, true);
  const [collection, setCollection] = useState(() => ({
    phase: "collecting" as CollectionPhase,
    counts: { total: queriedTotal, answered: 0, noOffers: 0, collecting: queriedTotal, noResponse: 0, settled: false },
    at: undefined as string | undefined,
    pendingLanes: [...queriedLanes],
  }));
  const [stopped, setStopped] = useState(false);
  const stoppedRef = useRef(false);
  const stopWaiting = () => {
    if (stoppedRef.current) return;
    stoppedRef.current = true;
    setStopped(true);
    setCollection((current) => ({
      ...current,
      phase: "stopped",
      pendingLanes: [],
      at: current.at ?? (props.renderStartMs ? new Date(props.renderStartMs).toISOString() : undefined),
    }));
  };
  useEffect(() => {
    let alive = true;
    (async () => {
      for (const stage of stages) {
        let snap: LiveSearchResult;
        try {
          snap = await stage;
        } catch {
          continue;
        }
        if (!alive) return;
        const progress = collectionProgressFrom(snap, queriedTotal, queriedLanes, ledgerFor(snap));
        if (!stoppedRef.current) {
          setCollection({
            phase: progress.phase,
            counts: progress.counts,
            at: progress.at,
            pendingLanes: progress.pendingLanes,
          });
        }
        if (progress.phase === "complete" || progress.phase === "degraded") return;
        // Yield one task so the partial paint (banner + dashed rows) reaches
        // the screen before the next flush lands; on the live box the stages
        // arrive seconds apart, so this only affects already-resolved batches.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    })();
    return () => {
      alive = false;
    };
    // The stage promises are baked server props; query identity is the reset
    // key for a new search, laneKey the dispatched-population identity. The
    // view identity (page/selection) is a ledger-fold input (REEA-1478), so a
    // selection change re-folds the answered figure from the new ledger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, stages.length, queriedTotal, laneKey, page, country, showOutOfStock]);
  const degradedNow = collection.phase === "degraded";
  // REEA-1362 — the degraded panel's retry is throttled 30s (spec §3.13) and
  // announces Retrying… while the live check is re-issued.
  const [retryPending, setRetryPending] = useState(false);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (retryTimer.current) clearTimeout(retryTimer.current);
    },
    [],
  );
  const retryLiveCheck = () => {
    if (retryPending) return;
    setRetryPending(true);
    onRefresh();
    retryTimer.current = setTimeout(() => setRetryPending(false), 30_000);
  };
  // REEA-437 AC-3 — one-shot flag: the follow-up feed has answered (richer
  // snapshot or "nothing pending"), so a zero at that point is the honest
  // settled answer and the heading may show its real count.
  const [feedDone, setFeedDone] = useState(false);

  // Converge onto the full-ranked snapshot once every stage has settled.
  useEffect(() => {
    let alive = true;
    finalPromise.then(
      (snap) => {
        // REEA-1162 — never downgrade a richer snapshot already folded in
        // (e.g. the follow-up feed's converged answer landed first): the
        // richness test reads offer evidence, not card count.
        if (alive) setFinalSnap((current) => preferRicherSnapshot(current, snap));
      },
      () => {
        /* staged boundaries failed — keep whatever streamed; the served
           snapshot already covers the retailers that answered. */
      },
    );
    return () => {
      alive = false;
    };
  }, [finalPromise]);

  // REEA-398 — late offers fold into the finalized page IN PLACE, no reload.
  // The server run closes the stream on its completion budget; merchants that
  // answer after that keep running behind the response and are handed to the
  // open page by the follow-up feed (/api/results-followup — the SAME run's
  // converged chain, not a second fan-out). One bounded fetch per view: a
  // richer live snapshot replaces the finalized one; a poorer, or absent
  // answer keeps what is already rendered. REEA-1162 — "richer" is measured on
  // the offer evidence the shopper can act on, because the merge pass folds
  // colourways into ONE card: the converged answer legitimately carries FEWER
  // products while carrying MORE offers, and the old products.length test
  // rejected it (the stale forked shelf stayed — the 3/6 merged-card defect).
  // The coverage line re-renders from the merged notes, so a merchant named as
  // "no answer within budget" moves to the answered side exactly when its
  // offers appear.
  const followedQueryRef = useRef<string | null>(null);
  useEffect(() => {
    if (followedQueryRef.current === query) return;
    followedQueryRef.current = query;
    const controller = new AbortController();
    fetch(
      `/api/results-followup?q=${encodeURIComponent(query)}&locale=${locale}`,
      { signal: controller.signal },
    )
      .then((res) => (res.ok ? (res.json() as Promise<LiveSearchResult | null>) : null))
      .then((late) => {
        if (!late || !Array.isArray(late.products)) return;
        setFinalSnap((current) => preferRicherSnapshot(current, late));
      })
      .catch(() => {
        /* feed unavailable — the finalized document already carries every
           offer that landed inside the completion budget */
      })
      .finally(() => setFeedDone(true));
    return () => controller.abort();
    // REEA-1321 — the follow-up feed must answer in the SAME locale the page
    // rendered (an /ar page cannot fold in EN representative titles), so the
    // whitelisted locale rides the request and a locale change re-runs it.
  }, [query, locale]);

  // REEA-37 funnel events fire once per CONVERGED result set (identity with
  // the REEA-186 stock selection included), so partial flushes never emit
  // half-count impression storms. REEA-964: the count is the PRIMARY
  // (confident) set — the related band is not a result.
  const finalSections = finalSnap
    ? stagedSections(finalSnap, query, country, showOutOfStock)
    : null;
  // REEA-1334 — the recovery shelf cards from the SAME converged snapshot the
  // zero state reads. Non-empty only when the exact shelf is empty; the
  // renderer below paints them as full cards instead of a dead end.
  const recoveryCards = finalSnap
    ? recoveryShelfCards(finalSnap.products, query, country, showOutOfStock)
    : [];
  const products = finalSections
    ? finalSections.primary.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE)
    : null;
  // REEA-1735 — the shelf body for page N is the COMBINED-order slice the
  // streamed renderer paints (primary shelf + the serve's more/similar
  // candidates), not the primary partition alone. The measured
  // washing-machine serve carries 4 primary cards and 40 candidates, so
  // slicing `primary` for `?page=2` returned an empty array while the served
  // document (JS off) painted a full 20-card candidate page. `similarRailPage`
  // is the ONE page-slice definition (REEA-1709), so both render paths read it
  // and cannot disagree.
  const railPlan = finalSnap
    ? similarRailPage(
        finalSnap,
        query,
        page,
        country,
        showOutOfStock,
        page === 1 ? (products ?? []).length : 0,
      )
    : null;
  // REEA-1735 — the page is painted when EITHER the primary slice or the
  // combined-order page slice carries cards. A page 2 with an empty primary
  // slice is a full candidate shelf, never a zero-result page.
  const pageHasCards = (products ?? []).length > 0 || (railPlan?.cards.length ?? 0) > 0;
  // REEA-1709 — the coverage sentence speaks for the SAME rendered population
  // the shelf and the labelled rail paint: the primary page slice PLUS the
  // rail cards this document renders. Without the rail here, a lane whose
  // offers paint in the rail was still called "similar items, none matched"
  // above its own card — the three-surfaces-disagree defect.
  const coverageProducts = finalSnap ? [...(products ?? []), ...(railPlan?.cards ?? [])] : [];
  // REEA-1430 — the zero-hero decision for the converged view, from the SAME
  // snapshot the shelf reads. It is computed here so both the empty branch and
  // the card branch state it in one place.
  const finalZeroHero =
    finalSnap && finalSections
      ? zeroHeroDecision({
          intent: payloadIntentOf(finalSnap.products),
          heroCount: heroCountOf(finalSections.primary),
          accessoryCount:
            finalSections.accessory.length +
            recoveryCards.filter((card) => card.productScope === "accessory").length,
          hasCards:
            finalSections.primary.length +
              finalSections.accessory.length +
              finalSections.related.length +
              recoveryCards.length >
            0,
          ...closestHeroFields(
            [
              ...recoveryCards.map((card) => card.product),
              ...finalSections.accessory,
              ...finalSections.related,
              ...finalSections.primary,
            ],
            query,
          ),
        })
      : null;
  // REEA-1201 — the honest in-scope total is the FULL primary shelf, not the
  // page slice; the thin-shelf decision folds the cards this page renders.
  const inScopeCount = finalSections ? finalSections.primary.length : 0;
  // REEA-1261 AC-2 — on a brand+model query the count line counts the
  // exact-model cards THIS page renders, read through the same predicate the
  // shelf ranking uses, so the sentence and the painted shelf cannot drift.
  const exactModelCards = products ? exactModelCardsOf(products, query) : [];
  const exactModelLine =
    products !== null && isExactModelQuery(query) && exactModelCards.length > 0
      ? {
          count: exactModelCards.length,
          market: marketName(marketViewScope(country) ?? HOME_MARKET, locale),
          noneInMarket: exactModelOnlyOutsideMarket(
            exactModelCards,
            marketViewScope(country) ?? HOME_MARKET,
          ),
        }
      : null;
  const thinShelf = products ? isThinShelf(products, marketViewScope(country)) : false;
  // REEA-1114 — the filter-aware count and the empty-state case are derived
  // from the SAME converged snapshot the shelf renders (and the follow-up
  // fold keeps them in step when late offers land). The chip carries the
  // count before the shopper reaches the empty state (AC3); the empty state
  // names the filter and the one-tap reveal (AC1).
  const hiddenReport = finalSnap
    ? hiddenMatchReport(finalSnap.products, query, country, showOutOfStock, page)
    : null;
  const emptyCase =
    finalSnap && finalSections
      ? emptyMatchCase(
          hiddenReport ?? { stock: 0, country: 0 },
          finalSections.related.length === 0 && collectionFailed(finalSnap.notes),
        )
      : null;
  const hiddenByStock = hiddenReport?.stock ?? 0;
  const hiddenByCountry = hiddenReport?.country ?? 0;
  const eventsKey = products
    ? `${query}|${page}|${products.length}|${showOutOfStock ? 1 : 0}`
    : "";
  const sentKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!products || !query || sentKeyRef.current === eventsKey) return;
    sentKeyRef.current = eventsKey;
    trackEvents([
      { type: "search_submitted", query, result_count: products.length },
      ...(products.length === 0 ? [{ type: "zero_results" as const, query }] : []),
      ...products.map((p, i) => ({
        type: "result_impressed" as const,
        query,
        rank: (page - 1) * PAGE_SIZE + i,
        item_id: p.productId,
      })),
      // REEA-965 — offer_rendered/coupon_hit ride the SAME converged-set pass
      // (one emission per rendered card, coupon_hit exactly where the card's
      // coupon module has an offer, so the FR-3.3 ratio can never drift
      // between two snapshots). Fire-and-forget; the transport chunks to the
      // endpoint's per-request cap.
      ...(props.queryId
        ? buildOfferRenderedEvents({ queryId: props.queryId, offers: offerMetricsFor(products, props.country ?? null) })
        : []),
    ]);
  }, [eventsKey, query, page, products, props.queryId]);

  if (finalSnap && finalSections && products) {
    // REEA-1362 — the converged snapshot's own collection truth: the strip's
    // final phase and the degraded decision both derive from the run's notes.
    const finalProgress = collectionProgressFrom(finalSnap, queriedTotal, queriedLanes);
    const finalChecked = finalSnap.responders?.queried.length ?? finalProgress.counts.total;
    // REEA-1384 — the degraded decision reads lane terminality from the run's
    // own notes + dispatched lane list (`collectionProgressFrom`), not the
    // serve's `settled` flag: a run finalized at the completion budget has
    // settled=false while every lane already carries a terminal error note.
    const finalDegraded = emptyCase?.kind === "c" && finalProgress.phase === "degraded";
    // REEA-1447 AC-2 — the lanes this serve dispatched but that answered
    // nothing, from the serve's own notes + the server-published policy sets.
    // They leave the store-count claim and are named above the ledger.
    const missedLanes = missedLanesOf(finalSnap, props.mustCarryLanes, props.zeroSuccessLanes);
    // REEA-1749 — the ONE ledger for this converged view, built from the SAME
    // notes and painted cards every surface below renders. The strip, the
    // summary and the details block all read this object, so they cannot
    // publish different counts for the same run.
    const coverageLedger = buildCoverageLedger({
      notes: finalSnap.notes,
      renderedCards: [...coverageProducts, ...recoveryCards.map((card) => card.product)],
      roster: queriedLanes,
      unreachable: props.unreachableLanes,
      missed: missedLanes,
      quarantine: (props.quarantine?.lanes ?? []).map((lane) => lane.merchant),
      market: country ?? undefined,
      shelfEmpty: coverageProducts.length === 0,
      storedShelf: Boolean(finalSnap.lastGoodShelf),
    });
    // Converged view: full count + empty state, identical to the blocking path.
    // REEA-332 item 2: the count heading rides BOTH branches, so the zero case
    // keeps its heading + hint line exactly where the streamed shell put them —
    // only the body below changes.
    // REEA-437 AC-2/AC-3 — a zero that a finalized-at-budget snapshot states is
    // provisional: the heading keeps its skeleton (and the coverage line keeps
    // naming the pending retailers) until the follow-up feed has answered; the
    // empty state then appears only after the widened retry also came back
    // zero, and names what was tried.
    // REEA-1384 — but a run where every dispatched lane is already terminal is
    // NOT still pending, so the degraded view must not sit behind this gate.
    // `settled=false` keeps its provisional meaning only for the genuinely
    // pending case.
    // REEA-1735 — a page that paints the combined-order slice (page 2+) is not
    // a zero page even when its primary slice is empty, so it must not be
    // parked in the provisional-zero shell (which has no rail).
    const provisionalZero =
      !pageHasCards && finalSnap.settled === false && !feedDone && !finalDegraded;
    if (provisionalZero) {
      // REEA-1156 D11 — a finalized-at-budget zero must NOT unmount the
      // designed empty panel while the follow-up feed is still pending: that
      // was the 375-only blank band (the 1280 pass kept the panel because it
      // converged). The panel is mounted from the same zero state as the
      // settled view, with the partial-response banner above it; the meta
      // line above now carries the real "0 results … collected live just
      // now" instead of the lone "." placeholder.
      return (
        <ResultsErrorBoundary locale={locale}>
      <ResultsLayout
        locale={locale}
        rail={
          <ResultsRailFor
            stages={stages}
            locale={locale}
            country={country}
            showOutOfStock={showOutOfStock}
            onSelectCountry={onSelectCountry}
            onToggleStock={onToggleStock}
            onRefresh={onRefresh}
            hiddenByStock={hiddenByStock}
            hiddenByCountry={hiddenByCountry}
            counts={finalSnap ? filterCountsOf(finalSnap.products) : null}
            ledgerAnswered={
              finalSnap
                ? ledgerMerchantsOf(finalSnap, query, page, country, showOutOfStock, false).length
                : undefined
            }
            mustCarryMiss={missedLanes.length > 0}
          />
        }
      >
          {/* REEA-1266 — the provisional-shell marker rides the converged
              zero view too (a finalized-at-budget zero is provisional by
              definition), so the honesty flag never depends on which render
              branch painted. */}
          <CollectionPendingFlag pending />
          <ResultsStickySearch query={query} locale={locale} country={country} showOutOfStock={showOutOfStock} onSelectCountry={onSelectCountry} onToggleStock={onToggleStock} onRefresh={onRefresh} />
          <SelectionRow country={country} showOutOfStock={showOutOfStock} locale={locale} onSelectCountry={onSelectCountry} onToggleStock={onToggleStock} onRefresh={onRefresh} hiddenByStock={hiddenByStock} hiddenByCountry={hiddenByCountry} counts={filterCountsOf(finalSnap.products)} />
          {finalDegraded ? null : (
            <>
              {/* REEA-1359 / Mizan §4.2 — the 64px collection strip above the
                  headline: the provenance block the old coverage sentence put
                  below the shelf at 375 (R-03). REEA-1362 adds the Stop waiting
                  freeze and the dashed collecting rows beneath it. */}
              <CollectionStrip snapshot={finalSnap} laneTotal={laneTotal} locale={locale} stopped={stopped} frozenAt={stopped ? collection.at : undefined} missedLanes={missedLanes} query={query} page={page} country={country} showOutOfStock={showOutOfStock} ledger={coverageLedger} />
              {collection.phase === "partial" && !stopped ? (
                <WaitingRows lanes={collection.pendingLanes} locale={locale} onStopWaiting={stopWaiting} />
              ) : null}
            </>
          )}
          <ResultsHead query={query} country={country} locale={locale}>
            <Suspense fallback={null}>
            </Suspense>
          </ResultsHead>
          {finalDegraded ? null : (
            <>
              <Suspense fallback={<StampGhost locale={locale} />}>
                <ResultsSubline stage={finalPromise} query={query} page={page} country={country} showOutOfStock={showOutOfStock} renderStartMs={props.renderStartMs} locale={locale} />
              </Suspense>
            </>
          )}
          {/* REEA-1218 AC-3 — the alias disclosure survives the provisional
              zero view too, so a still-converging Arabic query never looks
              like it silently swapped the shopper's language. */}
          <AliasSubstitutionLine query={query} resolvedQuery={props.resolvedQuery} />
          {/* REEA-1270 AC R-2 — the near-miss correction survives this view
              too: a corrected query is named on the provisional zero page as
              well, never silently substituted. */}
          <NearMissCorrectionLine correction={finalSnap.correction} locale={locale} />
          {/* REEA-793 — pending row ahead of the stamp boundary in this view too. */}
          {finalDegraded ? null : (
            <Suspense fallback={null}>
              <StagePendingRow stages={stages} locale={locale} />
            </Suspense>
          )}
          {query.length > 0 ? (
            finalDegraded ? (
              <DegradedPanel
                total={finalChecked}
                at={finalSnap.collectedAt}
                reasons={degradedReasons(finalSnap)}
                locale={locale}
                onRetry={retryLiveCheck}
                retryPending={retryPending}
              />
            ) : (
            <>
              {/* Partial-response banner above the designed panel. */}
              <CoverageLine notes={finalSnap.notes} products={products} query={query} locale={locale} unreachableLanes={props.unreachableLanes} exactModelCards={exactModelCardCount(products, query)} quarantine={props.quarantine} market={country ?? undefined} missed={missedLanes} ledger={coverageLedger} />
              <EmptyState
                query={query}
                checked={finalChecked}
                country={country}
                locale={locale}
                tries={finalSnap.attemptedQueries}
                hidden={
                  emptyCase?.kind === "b"
                    ? { filter: emptyCase.filter, count: emptyCase.count }
                    : null
                }
                onReveal={
                  emptyCase?.kind === "b"
                    ? emptyCase.filter === "stock"
                      ? props.onRevealOutOfStock
                      : props.onRevealAllCountries
                    : undefined
                }
              />
              {recoveryCards.length > 0 ? (
                <RecoveryShelf
                  cards={recoveryCards}
                  query={query}
                  page={page}
                  country={country}
                  showOutOfStock={showOutOfStock}
                  locale={locale}
                  queryId={props.queryId}
                  renderStartMs={props.renderStartMs}
                  shareOrigin={props.shareOrigin}
                />
              ) : (
                <ZeroRecovery
                  products={[...finalSections.related, ...finalSections.accessory]}
                  query={query}
                  locale={locale}
                  queryId={props.queryId}
                />
              )}
            </>
            )
          ) : null}
      </ResultsLayout>
        </ResultsErrorBoundary>
      );
    }
    return (
      <ResultsErrorBoundary locale={locale}>
      <ResultsLayout
        locale={locale}
        rail={
          <ResultsRailFor
            stages={stages}
            locale={locale}
            country={country}
            showOutOfStock={showOutOfStock}
            onSelectCountry={onSelectCountry}
            onToggleStock={onToggleStock}
            onRefresh={onRefresh}
            hiddenByStock={hiddenByStock}
            hiddenByCountry={hiddenByCountry}
            counts={finalSnap ? filterCountsOf(finalSnap.products) : null}
            ledgerAnswered={
              finalSnap
                ? ledgerMerchantsOf(finalSnap, query, page, country, showOutOfStock, false).length
                : undefined
            }
            mustCarryMiss={missedLanes.length > 0}
          />
        }
      >
        {/* REEA-1266 — the served snapshot is still flagged provisional
            (finalized-at-budget), so the document keeps the machine-readable
            marker even after the follow-up feed answered without a richer
            snapshot. REEA-1384 — a terminal all-lane-failure run is not still
            working, so the marker is not claimed for the degraded view. */}
        <CollectionPendingFlag pending={finalSnap.settled === false && !finalDegraded} />
        <ResultsStickySearch query={query} locale={locale} country={country} showOutOfStock={showOutOfStock} onSelectCountry={onSelectCountry} onToggleStock={onToggleStock} onRefresh={onRefresh} />
        <SelectionRow country={country} showOutOfStock={showOutOfStock} locale={locale} onSelectCountry={onSelectCountry} onToggleStock={onToggleStock} onRefresh={onRefresh} hiddenByStock={hiddenByStock} hiddenByCountry={hiddenByCountry} counts={filterCountsOf(finalSnap.products)} />
        {/* REEA-1384 — the strip stays above the degraded panel too: once every
            dispatched lane is terminal it must state the completion line
            (phase degraded), not disappear while the panel explains the
            outage. */}
        <CollectionStrip snapshot={finalSnap} laneTotal={laneTotal} locale={locale} stopped={stopped} frozenAt={stopped ? collection.at : undefined} missedLanes={missedLanes} query={query} page={page} country={country} showOutOfStock={showOutOfStock} ledger={coverageLedger} />
        {collection.phase === "partial" && !stopped ? (
          <WaitingRows lanes={collection.pendingLanes} locale={locale} onStopWaiting={stopWaiting} />
        ) : null}
        <ResultsHead query={query} country={country} locale={locale}>
        </ResultsHead>
        {finalDegraded ? null : (
          <>
            <ResultsMeta
              products={products}
              query={query}
              renderStartMs={props.renderStartMs}
              locale={locale}
              inScopeCount={inScopeCount > 0 ? inScopeCount : undefined}
            />
          </>
        )}
        {/* REEA-1218 AC-3 — the Arabic substitution line sits above the count
            line, so the shopper sees which Latin spelling answered their
            Arabic query before reading the true offer count. */}
        <AliasSubstitutionLine query={query} resolvedQuery={props.resolvedQuery} />
        {/* REEA-1270 AC R-2 — the corrected Latin spelling this run actually
            dispatched, named above the count line. */}
        <NearMissCorrectionLine correction={finalSnap.correction} locale={locale} />
        {/* REEA-1201 AC 7b-1/7b-3 — the honest in-scope count and, when every
            card is single-retailer, the thin-shelf sentence. Both sit above
            the shelf and read the payload's own scope decision.
            REEA-1261 AC-2 — a brand+model query replaces the in-scope sentence
            with the exact-model count, which counts only the cards that answer
            the shopper's exact product and discloses when none is in market. */}
        {finalDegraded ? null : (
          <>
            {exactModelLine ? (
              <ExactModelCountLine
                count={exactModelLine.count}
                market={exactModelLine.market}
                noneInMarket={exactModelLine.noneInMarket}
                locale={locale}
              />
            ) : null}
            {thinShelf ? <ThinShelfLine query={query} locale={locale} /> : null}
            {/* REEA-793 B1 — the pending row sits DIRECTLY UNDER the count line
                in the converged view, before the coverage stamp. */}
            {finalSnap.deviceLeadPending ? <DeviceLeadPendingRow locale={locale} /> : null}
          </>
        )}
        {!pageHasCards && query.length > 0 ? (
          <>
            {/* REEA-1156 D11 — the partial-response banner sits ABOVE the
                designed empty panel on a zero-row page, so the explanation
                precedes the panel instead of leaving a blank band.
                REEA-1068 D1 — on a zero-row page the coverage sentence keeps
                only its failure/empty half (the lanes that errored or
                answered with nothing), so "No match found" is explained
                instead of bare. AC9's unreachable names ride it too.
                REEA-1078 AC9 / REEA-1114 AC2(c) — the existing unreachable
                sentence must still render on a zero-row page: it is the one
                statement that explains why an empty shelf is not a no-match. */}
            {finalDegraded ? (
              <DegradedPanel
                total={finalChecked}
                at={finalSnap.collectedAt}
                reasons={degradedReasons(finalSnap)}
                locale={locale}
                onRetry={retryLiveCheck}
                retryPending={retryPending}
              />
            ) : (
              <>
            <CoverageLine notes={finalSnap.notes} products={coverageProducts} query={query} locale={locale} unreachableLanes={props.unreachableLanes} exactModelCards={exactModelCardCount(products ?? [], query)} quarantine={props.quarantine} market={country ?? undefined} ledger={coverageLedger} />
            {/* REEA-964 — the honest empty state rides the primary position;
                the related band renders BELOW it, clearly not a result.
                REEA-1114 — case (b) names the filter that hid the rows and
                reveals them in place; the spelling copy is case (a) only. */}
            {/* REEA-1430 — a zero-primary shelf that still has cards to show
                states the zero-hero line instead of claiming "0 results" over
                a painted shelf (AC-2 / PM category-word amendment). A
                filter-hidden zero keeps its own line. */}
            {finalZeroHero && emptyCase?.kind !== "b" ? (
              <ZeroHeroLine decision={finalZeroHero} query={query} locale={locale} />
            ) : (
              <EmptyState
                query={query}
                checked={finalChecked}
                country={country}
                locale={locale}
                tries={finalSnap.attemptedQueries}
                hidden={
                  emptyCase?.kind === "b"
                    ? { filter: emptyCase.filter, count: emptyCase.count }
                    : null
                }
                onReveal={
                  emptyCase?.kind === "b"
                    ? emptyCase.filter === "stock"
                      ? props.onRevealOutOfStock
                      : props.onRevealAllCountries
                    : undefined
                }
              />
            )}
            {/* REEA-1247 AC3/AC4 — zero primary shelf: no accessory band on a
                page with no product; nearest in-market matches instead.
                REEA-1334 — eligible closest matches render as a full card
                shelf, so the page is not a dead end. */}
            {recoveryCards.length > 0 ? (
              <RecoveryShelf
                cards={recoveryCards}
                query={query}
                page={page}
                country={country}
                showOutOfStock={showOutOfStock}
                locale={locale}
                queryId={props.queryId}
                renderStartMs={props.renderStartMs}
                shareOrigin={props.shareOrigin}
              />
            ) : (
              <ZeroRecovery
                products={[...finalSections.related, ...finalSections.accessory]}
                query={query}
                locale={locale}
                queryId={props.queryId}
              />
            )}
              </>
            )}
          </>
        ) : (
          <>
            {/* REEA-1267 F-1 — a partially hidden shelf still names the filter,
                the true hidden count and the one-tap reveal, above the cards. */}
            {hiddenByStock > 0 ? (
              <HiddenMatchesLine count={hiddenByStock} filter="stock" country={country} locale={locale} onReveal={props.onRevealOutOfStock} />
            ) : null}
            <CoverageLine notes={finalSnap.notes} products={coverageProducts} query={query} locale={locale} pendingStatus={finalSnap.kuwaitPendingStatus} onRefresh={onRefresh} unreachableLanes={props.unreachableLanes} exactModelCards={exactModelCardCount(products ?? [], query)} quarantine={props.quarantine} market={country ?? undefined} missed={missedLanes} className="rc-coverage-top" ledger={coverageLedger} />
            {/* REEA-1430 — a shelf whose rendered cards are all in-scope (no
                hero) still says so above the first card. */}
            {finalZeroHero ? <ZeroHeroLine decision={finalZeroHero} query={query} locale={locale} /> : null}
            {products.length > 0 ? (
              <ResultsGrid
                products={products}
                query={query}
                page={page}
                country={country}
                showOutOfStock={showOutOfStock} locale={locale}
                renderStartMs={props.renderStartMs}
                queryId={props.queryId}
                shareOrigin={props.shareOrigin}
                /* REEA-835/847 — batch-pending only while the Kuwait batch may
                    still land: a finalized-at-budget snapshot clears when the
                    follow-up feed has answered (the REEA-437 one-shot grammar);
                    a converged snapshot was never pending. The card decides the
                    withhold on its own flagged offer (zero Kuwait-primary
                    rendered, or the lead is non-KWD — REEA-847). */
                kuwaitBatchPending={finalSnap.settled === false && !feedDone}
                kuwaitPendingStatus={finalSnap.kuwaitPendingStatus === true}
                /* REEA-1417 — the qualified best-price label is a shelf fact:
                    every card on this serve knows a must-carry lane is missing. */
                mustCarryMiss={missedLanes.length > 0}
              />
            ) : null}
            {/* REEA-1201 AC 7b-2 — the labelled accessory band sits BELOW the
                primary shelf, never above a primary-scope card. */}
            <AccessoryBand items={finalSections.accessory} locale={locale} queryId={props.queryId} />
            <RelatedBand items={finalSections.related} locale={locale} queryId={props.queryId} />
            {/* REEA-1709 — the labelled more/similar rail on the converged
                view: the candidates the shelf trim kept as `more` render as
                real cards (retailer/price/market/stock), with the page's
                "Show more" link when another page exists.
                REEA-1735 — on page 2+ this rail IS the page body (the primary
                slice is smaller than one page), so it reads the SAME
                combined-order plan the branch decision above used. */}
            <Suspense fallback={null}>
              <SimilarRail
                plan={railPlan ?? similarRailPage(
                  finalSnap,
                  query,
                  page,
                  country,
                  showOutOfStock,
                  page === 1 ? products.length : 0,
                )}
                funnelShelf={props.ledgerShelf}
                query={query}
                page={page}
                country={country}
                showOutOfStock={showOutOfStock}
                locale={locale}
                queryId={props.queryId}
                renderStartMs={props.renderStartMs}
                shareOrigin={props.shareOrigin}
              />
            </Suspense>
          </>
        )}
      </ResultsLayout>
      </ResultsErrorBoundary>
    );
  }

  // Streaming view: append-only flushes; the heading lands with the first
  // flush (REEA-224 item 2 — part of the initial server shell, count-so-far
  // deepening to the final figure on convergence) and only the empty state
  // waits for the converged snapshot, so a partial arrival never reads as
  // "no results".
  // REEA-189: the container is a flex column so flush blocks stack full-width
  // and the block `order` values (Devices 1 / Accessories 2) hold across
  // flushes — late devices still stack above earlier accessories.
  return (
    <ResultsErrorBoundary locale={locale}>
      <ResultsLayout
        locale={locale}
        rail={
          /* REEA-1372 — the 1280 rail's collection counts must be real in the
              served document too. It suspends on the same final stage the
              ledger paints; the fallback claims no count (RailLiveCollection
              hides itself when no lanes are known), so no false "0/0 answered"
              sits above priced cards. */
          <Suspense
            fallback={
              <ResultsRailFor
                locale={locale}
                country={country}
                showOutOfStock={showOutOfStock}
                onSelectCountry={onSelectCountry}
                onToggleStock={onToggleStock}
                onRefresh={onRefresh}
                hiddenByStock={hiddenByStock}
                hiddenByCountry={hiddenByCountry}
                counts={finalSnap ? filterCountsOf(finalSnap.products) : null}
              />
            }
          >
            <StageRail
              stages={stages}
              ledgerShelf={props.ledgerShelf}
              query={query}
              page={page}
              locale={locale}
              country={country}
              showOutOfStock={showOutOfStock}
              onSelectCountry={onSelectCountry}
              onToggleStock={onToggleStock}
              onRefresh={onRefresh}
              hiddenByStock={hiddenByStock}
              hiddenByCountry={hiddenByCountry}
              counts={finalSnap ? filterCountsOf(finalSnap.products) : null}
            />
          </Suspense>
        }
      >
      <ResultsStickySearch query={query} locale={locale} country={country} showOutOfStock={showOutOfStock} onSelectCountry={onSelectCountry} onToggleStock={onToggleStock} onRefresh={onRefresh} />
      <SelectionRow country={country} showOutOfStock={showOutOfStock} locale={locale} onSelectCountry={onSelectCountry} onToggleStock={onToggleStock} onRefresh={onRefresh} hiddenByStock={hiddenByStock} hiddenByCountry={hiddenByCountry} counts={finalSnap ? filterCountsOf(finalSnap.products) : null} />
      {/* REEA-1359 / Mizan §4.2 — the 64px collection strip is part of the
          FIRST paint (0/total ANSWERED · COLLECTING, PARTIAL) and fills in
          as each adapter flush lands, so provenance is above the ledger.
          REEA-1362 adds the Stop waiting freeze and the dashed collecting
          rows beneath it. REEA-1372 — the strip now suspends on the same
          first stage that paints the cards, so the served document carries
          the real counts beside the priced rows instead of a permanent
          0/total that only a client effect could correct.
          REEA-1384 — the strip also renders in the degraded state: once every
          dispatched lane is terminal it states the completion line (phase
          degraded, no PARTIAL/aria-busy) above the degraded panel instead of
          disappearing or sitting at PARTIAL forever. */}
      <Suspense fallback={<CollectionStrip loading laneTotal={laneTotal} locale={locale} />}>
        <StageCollectionStrip
          stages={stages}
          laneTotal={laneTotal}
          locale={locale}
          stopped={stopped}
          frozenAt={stopped ? collection.at : undefined}
          ledgerShelf={props.ledgerShelf}
          query={query}
          page={page}
          country={country}
          showOutOfStock={showOutOfStock}
          mustCarryLanes={props.mustCarryLanes}
          zeroSuccessLanes={props.zeroSuccessLanes}
          queriedLanes={queriedLanes}
          unreachableLanes={props.unreachableLanes}
          quarantine={props.quarantine}
        />
      </Suspense>
      {collection.phase === "partial" && !stopped ? (
        <WaitingRows lanes={collection.pendingLanes} locale={locale} onStopWaiting={stopWaiting} />
      ) : null}
      {/* REEA-1069 — the Direction A h1 renders IMMEDIATELY from the query
          (design loading state: heading on screen, only the shelf busy); the
          count/offers/age subline streams with the final snapshot in the SAME
          lh-tier reserve the previous heading slot used, so nothing below
          moves when it lands. */}
      <ResultsHead query={query} country={country} locale={locale}>
        <Suspense fallback={null}>
        </Suspense>
      </ResultsHead>
      {/* REEA-1218 AC-3 — render the alias disclosure in the INITIAL streamed
          shell too, not only after convergence, so the served document already
          carries it for QA and the shopper sees it before the shelf lands. */}
      <AliasSubstitutionLine query={query} resolvedQuery={props.resolvedQuery} />
      {/* REEA-1362 — the count/legend/coverage lines are suppressed in the
          degraded state: the degraded panel is the one story on screen (no
          "0 results" wording, no "none carry this" contradiction).
          REEA-1403 — the suppression is applied INSIDE the suspended segment
          (`StageMeta`), from the same final snapshot that paints the panel, so
          it holds from the panel's first paint instead of waiting for the
          client collection effect to flip `degradedNow` (~1-2s after
          hydration). `degradedNow` still covers the converged path. */}
      {degradedNow ? null : (
        <>
        <Suspense
          fallback={
            <>
              {/* REEA-1472 — the meta block's own reserve, so its late lines
                  do not push the already painted shelf. */}
              <MetaGhost />
            </>
          }
        >
          <StageMeta
            stages={stages}
            query={query}
            page={page}
            country={country}
            showOutOfStock={showOutOfStock}
            renderStartMs={props.renderStartMs}
            locale={locale}
            queriedTotal={queriedTotal}
            queriedLanes={queriedLanes}
          />
        </Suspense>
      {/* REEA-793 — the pending-row boundary is REORDERED AHEAD of the stamp
          boundary so the pending box lands directly under the count line in
          the streamed view as well; normal passes render null and add nothing. */}
      <Suspense fallback={null}>
        <StagePendingRow stages={stages} locale={locale} />
      </Suspense>
      {/* REEA-1267 F-1 — a partially hidden shelf names the filter, the true
          hidden count and the one-tap reveal in the served document, above the
          cards (the converged view renders the same line in the same slot). */}
      <Suspense fallback={null}>
        <StageHiddenEscape
          stages={stages}
          query={query}
          page={page}
          country={country}
          showOutOfStock={showOutOfStock}
          locale={locale}
          onRevealOutOfStock={props.onRevealOutOfStock}
          onRevealAllCountries={props.onRevealAllCountries}
        />
      </Suspense>
      <Suspense fallback={<StampGhost locale={locale} />}>
        {/* REEA-1403 — the coverage sentence is suppressed in the degraded
            shell too (the panel already lists the per-retailer reasons), from
            the same final snapshot, so no "none carry this" line sits above
            the panel. */}
        <StageCoverageGate
          stages={stages}
          query={query}
          page={page}
          country={country}
          showOutOfStock={showOutOfStock}
          locale={locale}
          onRefresh={onRefresh}
          unreachableLanes={props.unreachableLanes}
          quarantine={props.quarantine}
          className="rc-coverage-top"
          queriedTotal={queriedTotal}
          queriedLanes={queriedLanes}
          mustCarryLanes={props.mustCarryLanes}
          zeroSuccessLanes={props.zeroSuccessLanes}
          ledgerShelf={props.ledgerShelf}
        />
      </Suspense>
        </>
      )}
      {degradedNow ? null : (
      <>
      {/* REEA-1430 AC-10/AC-11 — the category-word line lands ABOVE the first
          streamed card in the served document, not only after hydration. It
          renders null on a zero-primary page (StageEmptyState owns that line)
          and on a model query that answered exactly. */}
      <Suspense fallback={<ZeroHeroReserve query={query} locale={locale} />}>
        <StageZeroHeroNotice
          stages={stages}
          query={query}
          country={country}
          showOutOfStock={showOutOfStock}
          locale={locale}
        />
      </Suspense>
      <div className="rc-results-grid flex min-w-0 flex-col items-stretch gap-4" aria-busy={collection.phase === "collecting" || collection.phase === "partial" ? "true" : undefined} style={{ marginTop: "var(--rc-space-8)" }}>
        {/* REEA-970 — the first-flush boundary now carries the named-slot
            ghost: while stage 0 is in flight the card region paints the
            retailers' named skeleton slots (StagedGridGhost) instead of the
            blank band the null fallback left. Later append boundaries keep
            fallback={null} — they append below already-painted content. */}
        <Suspense fallback={<StagedGridGhost locale={locale} />}>
          <StageAppend
            stages={stages}
            index={0}
            query={query}
            page={page}
            country={country}
            showOutOfStock={showOutOfStock} locale={locale}
            renderStartMs={props.renderStartMs}
            queryId={props.queryId}
            shareOrigin={props.shareOrigin}
            ledgerShelf={props.ledgerShelf}
          />
        </Suspense>
      </div>
      </>
      )}
      {/* REEA-1472 — the accessory band is no longer a sibling boundary here:
          it renders inside the final flush boundary (StageAppend), so it can
          never paint before the shelf settles. */}
      {/* REEA-964 — streamed honest empty state + capped related band: land in
          the served document when the final stage settles at zero confident
          matches; render null on every confident-match pass. */}
      <Suspense fallback={null}>
        <StageEmptyState
          stages={stages}
          query={query}
          page={page}
          country={country}
          showOutOfStock={showOutOfStock}
          locale={locale}
          queryId={props.queryId}
          renderStartMs={props.renderStartMs}
          shareOrigin={props.shareOrigin}
          onRevealOutOfStock={props.onRevealOutOfStock}
          onRevealAllCountries={props.onRevealAllCountries}
          queriedLanes={queriedLanes}
          queriedTotal={queriedTotal}
          onRefresh={onRefresh}
        />
      </Suspense>
      </ResultsLayout>
    </ResultsErrorBoundary>
  );
}

function ResultsInner(props: {
  query?: string;
  /** REEA-1411 AC-3 — the server render's resolved-query record. */
  resolvedQuery?: ResolvedQuery;
  page?: number;
  products?: NormalizedProduct[];
  suggestions?: NormalizedProduct[];
  country?: CountryCode | null;
  showOutOfStock?: boolean;
  stages?: Promise<LiveSearchResult>[];
  /** REEA-1478 - the served document ledger fold, for the strip counter. */
  ledgerShelf?: Promise<{ painted: boolean; answered: number; funnel?: LaneFunnel; ledger?: CoverageLedger }>;
  renderStartMs?: number;
  locale?: Locale;
  queryId?: string;
  unreachableLanes?: readonly string[];
  /** REEA-1312 — the request-time lane quarantine (coverage population gate). */
  quarantine?: LaneQuarantine;
  shareOrigin?: string;
  /** REEA-1270 AC R-2 — the near-miss correction the server dispatch applied. */
  correction?: LiveSearchResult["correction"];

  /** REEA-1359 — lanes this serve dispatched, for the collection strip. */
  laneTotal?: number;
  /** REEA-1362 — the dispatched lane list / count for the state library. */
  queriedLanes?: readonly string[];
  queriedTotal?: number;
  /** REEA-1447 — the must-carry policy merchants the serve knows about. */
  mustCarryLanes?: readonly string[];
  /** REEA-1447 — lanes measured at literal 0% success in today's bucket. */
  zeroSuccessLanes?: readonly string[];
}) {
  const searchParams = useSearchParams();
  // REEA-1714 — the document's probe tag, used for the address-bar echo the
  // filter chips write (so a filter change does not silently drop the tag).
  const probe = useProbeTag();
  // REEA-279: one resolution per view — prop first (server-resolved), then
  // the client chain (cookie → browser hint → "en"); every child receives
  // this value explicitly, so SSR markup and hydration always agree.
  const locale = props.locale ?? clientLocale();
  // REEA-1362 — one denominator for every render path (the shared strip uses
  // the REEA-1359 name; the state library's props are accepted as aliases).
  const laneTotal = props.laneTotal ?? props.queriedTotal ?? props.queriedLanes?.length ?? 0;
  const router = useRouter();
  // AC-U4 (REEA-13): malformed/oversized params degrade safely before use.
  const query = props.query ?? sanitizeSearchQuery(searchParams.get("q")) ?? "";
  const urlPage = props.page ?? sanitizePage(searchParams.get("page"));
  // REEA-170: the server-resolved selection wins; otherwise read the URL, then
  // the remembered choice (same-tab slot, then the REEA-280 preference cookie)
  // so a returning tab keeps its filter without re-selecting.
  // REEA-280: the last layer is the coarse browser-language hint — it mirrors
  // what the server derives from Accept-Language on the live path, so the
  // static-host fallback starts on the same market default. A null default
  // still means "All" = unchanged behavior.
  const browserHint =
    typeof navigator === "undefined"
      ? null
      : countryFromAcceptLanguage(navigator.language ?? undefined);
  // REEA-1177 AC 6d-2 — the URL chain reads `?market=` first, then the
  // legacy `?c=`; explicit ALL is the null selection. The server-resolved
  // prop always wins, and with no selection the default is Kuwait (home).
  const urlMarket = sanitizeMarket(searchParams.get("market"));
  const urlLegacyMarket = sanitizeMarket(searchParams.get("c"));
  const resolvedCountry =
    props.country !== undefined
      ? props.country
      : urlMarket !== null
        ? (urlMarket === "ALL" ? null : urlMarket)
        : urlLegacyMarket !== null
          ? (urlLegacyMarket === "ALL" ? null : urlLegacyMarket)
          : recallCountry() ?? browserHint ?? "KW";
  // REEA-186/REEA-1177 AC 6d-2 — same resolution chain for stock: server
  // value wins, then `?stock=in|all`, then the legacy `?oos=`, then the
  // remembered choice; default is hide out-of-stock listings.
  const resolvedOos =
    props.showOutOfStock !== undefined
      ? props.showOutOfStock
      : sanitizeStockParam(searchParams.get("stock")) ??
        sanitizeShowOutOfStock(searchParams.get("oos")) ??
        recallShowOutOfStock() ??
        false;

  // REEA-291 AC4 — the selections are CLIENT-side filters over the loaded
  // payload: the pills/toggle re-render the view from the staged/plain props
  // with no navigation and no refetch. The in-place override lives until the
  // served view's identity changes (new query, new page, or a refreshed
  // server resolution after the explicit Refresh action), then the
  // server-resolved chain takes over again from the URL / remembered
  // preference. The override starts from the SAME values the server resolved,
  // so hydration matches the served markup.
  const viewKey = `${query}|${urlPage}|${resolvedCountry ?? ""}|${resolvedOos ? 1 : 0}`;
  const [selectionOverride, setSelectionOverride] = useState<{
    key: string;
    country: CountryCode | null;
    showOutOfStock: boolean;
  } | null>(null);
  const overridden = selectionOverride !== null && selectionOverride.key === viewKey;
  const country = overridden ? selectionOverride.country : resolvedCountry;
  const showOutOfStock = overridden ? selectionOverride.showOutOfStock : resolvedOos;
  // Selection changes reset to page 1 — the filtered set is a different
  // result set (same rule the old link targets carried).
  const page = overridden ? 1 : urlPage;

  // Selection handlers: filter the loaded payload immediately (AC4) and keep
  // the URL echo in sync for sharing / a later reload — history.pushState
  // updates the address without navigation or network round-trip.
  // REEA-1322 AC2 — pushState (not replaceState) so Back/Forward have real
  // entries to restore the filter state from; the popstate listener below
  // re-reads the address and re-applies it. The echo keeps the CURRENT
  // pathname, so an /ar/results page stays Arabic instead of silently
  // switching to the bare EN address.
  const selectionHref = (nextCountry: CountryCode | null, nextOos: boolean): string => {
    const href = buildResultsHref(query, 1, nextCountry, nextOos, probe);
    const queryIndex = href.indexOf("?");
    const search = queryIndex >= 0 ? href.slice(queryIndex) : "";
    const pathname =
      typeof window !== "undefined" ? window.location.pathname : "/results";
    return `${pathname}${search}`;
  };
  const applySelection = (nextCountry: CountryCode | null, nextOos: boolean) => {
    setSelectionOverride({ key: viewKey, country: nextCountry, showOutOfStock: nextOos });
    if (typeof window !== "undefined") {
      window.history.pushState(null, "", selectionHref(nextCountry, nextOos));
    }
  };
  // REEA-1322 AC2 — Back/Forward restore the filter state the address
  // declares. REEA-1616 — the re-resolution must start from the ADDRESS, not
  // from the props of the original render: a forward entry that omits
  // `market`/`stock` names the DEFAULT view, which the server resolves through
  // the persisted market preference (cookie → Accept-Language → KW) and the
  // in-stock default. The previous handler fell back to `resolvedCountry`
  // (the initial URL's SA), so Forward left the Saudi chip pressed while the
  // address said Kuwait and the shelf contradicted the address bar. Both
  // helpers are the SAME chain the server route runs, so a restored entry
  // renders exactly what a reload of that address renders.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPopState = () => {
      const params = new URLSearchParams(window.location.search);
      const nextCountry = resolveResultsMarket(
        params.get("market"),
        params.get("c"),
        readMarketCookieRaw(),
        typeof navigator !== "undefined" ? navigator.language ?? null : null,
      );
      const nextOos = resolveResultsStock(params.get("stock"), params.get("oos"));
      setSelectionOverride({
        key: viewKey,
        country: nextCountry,
        showOutOfStock: nextOos,
      });
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, [viewKey]);
  const onSelectCountry = (code: CountryCode | null) => applySelection(code, showOutOfStock);
  const onToggleStock = (next: boolean) => applySelection(country, next);
  // REEA-1114 AC4 — the empty state's one-tap reveal. It rides the SAME
  // in-place selection path as the chips (client state + URL echo, no
  // navigation, no second collection), keeps the query, and records the
  // choice for the next search exactly like the chip's own click.
  const onRevealOutOfStock = () => {
    rememberShowOutOfStock(true);
    applySelection(country, true);
  };
  const onRevealAllCountries = () => {
    rememberCountry(null);
    applySelection(null, showOutOfStock);
  };
  // REEA-291 AC4 — the ONLY full live re-fetch path: stamps the one-shot
  // refresh cookie, then re-runs the server collection for this query even
  // inside the ≤60 s memo window (AC5), so collection timestamps update while
  // the in-place selections above never hit the network.
  // REEA-439 — the request also rides a UNIQUE URL (`?_r=` stamp), so the
  // bounded shared edge entry never answers the Refresh: a unique URL is a
  // guaranteed miss and the live walk re-runs with newer scrapedAt. Plain
  // repeats keep the current address and may answer warm inside the window.
  const onRefresh = () => {
    markLiveRefresh();
    if (typeof window !== "undefined") {
      router.replace(withRefreshBypass(window.location.href, Date.now()));
      return;
    }
    router.refresh();
  };

  const staged = props.stages && props.stages.length > 0 ? props.stages : null;

  const matched = staged || props.products ? [] : query ? searchProducts(query, PRODUCTS) : [];
  const allProducts = staged
    ? []
    : props.products ?? (matched.length > 0 ? matched.map((m) => m.product) : PRODUCTS);
  const served = staged || props.products
    ? allProducts // server already paginated
    : allProducts.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  // The server filters offers BEFORE grouping, so everything derived
  // (counts, cheapest-first, alternatives) already honors the selection; this
  // pass is idempotent there and is the whole filter on the static-host
  // catalog fallback. Same for the stock selection (REEA-186); REEA-822 adds
  // the exact-SKU keep so the fallback path matches the staged view's rule.
  // REEA-964: the confidence partition rides the SAME filtered set on the
  // fallback path — primary results vs the capped related band — so the
  // static-host view obeys the two-section contract too.
  const plainSections = shelfSectionsFromProducts(served, query, country, showOutOfStock);
  // REEA-1334 — the same recovery shelf on the static/blocking fallback path,
  // from the same selection-filtered set the primary partition just read.
  const plainRecoveryCards = recoveryShelfCards(served, query, country, showOutOfStock);
  const products = plainSections.primary;
  const matchCount = products.length;
  const zero = query.length > 0 && matchCount === 0;
  // REEA-1430 — the same zero-hero decision on the static/blocking fallback,
  // from the same payload fields (a pre-classifier catalogue makes no claim).
  const plainZeroHero = zeroHeroDecision({
    intent: payloadIntentOf(served),
    heroCount: heroCountOf(plainSections.primary),
    accessoryCount:
      plainSections.accessory.length +
      plainRecoveryCards.filter((card) => card.productScope === "accessory").length,
    hasCards:
      plainSections.primary.length +
        plainSections.accessory.length +
        plainSections.related.length +
        plainRecoveryCards.length >
      0,
    ...closestHeroFields(
      [
        ...plainRecoveryCards.map((card) => card.product),
        ...plainSections.accessory,
        ...plainSections.related,
        ...plainSections.primary,
      ],
      query,
    ),
  });
  // REEA-1201 — same honest count/thin-shelf decisions on the fallback path.
  const plainInScopeCount = plainSections.primary.length;
  // REEA-1261 AC-2 — the same exact-model count on the fallback path, from
  // the same predicate, so both render paths state the same number.
  const plainExactModelCards = exactModelCardsOf(products, query);
  const plainExactModelLine =
    isExactModelQuery(query) && plainExactModelCards.length > 0
      ? {
          count: plainExactModelCards.length,
          market: marketName(marketViewScope(country) ?? HOME_MARKET, locale),
          noneInMarket: exactModelOnlyOutsideMarket(
            plainExactModelCards,
            marketViewScope(country) ?? HOME_MARKET,
          ),
        }
      : null;
  const plainThinShelf = isThinShelf(products, marketViewScope(country));
  // REEA-1478 — the blocking/static fallback paints cards from this payload
  // with no live run behind it. The strip's seed is folded from those same
  // painted cards, so it can never claim "0 answered" above them.
  const plainLedgerMerchants = ledgerMerchantsOf(
    { products: allProducts },
    query,
    page,
    country,
    showOutOfStock,
  );
  const plainLedgerCounts = {
    answered: plainLedgerMerchants.length,
    noOffers: Math.max(0, laneTotal - plainLedgerMerchants.length),
    collecting: 0,
    noResponse: 0,
    total: laneTotal,
    settled: true,
  };
  // REEA-1114 — the static-host fallback path obeys the same filter-aware
  // empty state: a zero that a filter hid names the filter and reveals the
  // rows in place instead of blaming the spelling.
  const plainHidden = hiddenMatchReport(served, query, country, showOutOfStock, page);
  const plainEmptyCase = emptyMatchCase(plainHidden, false);
  // REEA-37: funnel instrumentation — search_submitted (+ zero_results) and
  // result_impressed fire once per (query, page, result-set). Dedup key is
  // component-local memory only; nothing is persisted client-side. The stock
  // selection is part of the result-set identity (REEA-186): toggling shows or
  // hides listings, so impressions of the new set must not be deduped away.
  // The staged path owns its own converged-set events (StagedResults below).
  const eventsKey = `${query}|${page}|${matchCount}|${showOutOfStock ? 1 : 0}`;
  const sentKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (staged || !query || sentKeyRef.current === eventsKey) return;
    sentKeyRef.current = eventsKey;
    trackEvents([
      { type: "search_submitted", query, result_count: matchCount },
      ...(zero ? [{ type: "zero_results" as const, query }] : []),
      ...products.map((p, i) => ({
        type: "result_impressed" as const,
        query,
        rank: (page - 1) * PAGE_SIZE + i,
        item_id: p.productId,
      })),
      // REEA-965 — offer_rendered/coupon_hit on the same converged-set pass
      // as the plain path's impressions (see the staged-path twin above).
      ...(props.queryId
        ? buildOfferRenderedEvents({ queryId: props.queryId, offers: offerMetricsFor(products, props.country ?? null) })
        : []),
    ]);
  }, [staged, eventsKey, query, page, zero, matchCount, products, props.queryId]);

  if (staged) {
    return (
      <StagedResults
        stages={staged}
        ledgerShelf={props.ledgerShelf}
        query={query}
        resolvedQuery={props.resolvedQuery}
        page={page}
        country={country}
        showOutOfStock={showOutOfStock} locale={locale}
        onSelectCountry={onSelectCountry}
        onToggleStock={onToggleStock}
        onRefresh={onRefresh}
        renderStartMs={props.renderStartMs}
        queryId={props.queryId}
        unreachableLanes={props.unreachableLanes}
        quarantine={props.quarantine}
        shareOrigin={props.shareOrigin}
        onRevealOutOfStock={onRevealOutOfStock}
        onRevealAllCountries={onRevealAllCountries}

        laneTotal={props.laneTotal}
        queriedLanes={props.queriedLanes}
        queriedTotal={props.queriedTotal}
        mustCarryLanes={props.mustCarryLanes}
        zeroSuccessLanes={props.zeroSuccessLanes}
      />
    );
  }

  return (
    <ResultsErrorBoundary locale={locale}>
      <ResultsLayout
        locale={locale}
        rail={
          <ResultsRailFor
            products={products}
            ledgerAnswered={plainLedgerMerchants.length}
            locale={locale}
            country={country}
            showOutOfStock={showOutOfStock}
            onSelectCountry={onSelectCountry}
            onToggleStock={onToggleStock}
            onRefresh={onRefresh}
            hiddenByStock={plainHidden.stock}
            hiddenByCountry={plainHidden.country}
            counts={products ? filterCountsOf(products) : null}
          />
        }
      >
      <ResultsStickySearch query={query} locale={locale} country={country} showOutOfStock={showOutOfStock} onSelectCountry={onSelectCountry} onToggleStock={onToggleStock} onRefresh={onRefresh} />
      <SelectionRow country={country} showOutOfStock={showOutOfStock} locale={locale} onSelectCountry={onSelectCountry} onToggleStock={onToggleStock} onRefresh={onRefresh} hiddenByStock={plainHidden.stock} hiddenByCountry={plainHidden.country} counts={products ? filterCountsOf(products) : null} />
      <CollectionStrip snapshot={null} laneTotal={laneTotal} locale={locale} seedCounts={plainLedgerCounts} query={query} page={page} country={country} showOutOfStock={showOutOfStock} />
      <ResultsHead query={query} country={country} locale={locale}>
      </ResultsHead>
      <ResultsMeta
        products={products}
        query={query}
        renderStartMs={props.renderStartMs}
        locale={locale}
        inScopeCount={plainInScopeCount > 0 ? plainInScopeCount : undefined}
      />
      {/* REEA-1218 AC-3 — the same Arabic substitution disclosure on the
          static-host / blocking fallback path. */}
      <AliasSubstitutionLine query={query} resolvedQuery={props.resolvedQuery} />
      {/* REEA-1270 AC R-2 — the near-miss correction disclosure on the
          fallback path too. */}
      <NearMissCorrectionLine correction={props.correction} locale={locale} />
      {/* REEA-1201 AC 7b-1/7b-3 — honest count and thin-shelf sentence on the
          fallback path too, from the same scope-aware partition.
          REEA-1261 AC-2 — the exact-model sentence wins on a brand+model
          query, exactly as on the staged path. */}
      {plainExactModelLine ? (
        <ExactModelCountLine
          count={plainExactModelLine.count}
          market={plainExactModelLine.market}
          noneInMarket={plainExactModelLine.noneInMarket}
          locale={locale}
        />
      ) : null}
      {plainThinShelf ? <ThinShelfLine query={query} locale={locale} /> : null}
      {zero ? (
        <>
          {plainZeroHero && plainEmptyCase.kind !== "b" ? (
            <ZeroHeroLine decision={plainZeroHero} query={query} locale={locale} />
          ) : (
            <EmptyState
              query={query}
              checked={props.queriedTotal ?? DEFAULT_LANE_TOTAL}
              country={country}
              locale={locale}
              hidden={
                plainEmptyCase.kind === "b"
                  ? { filter: plainEmptyCase.filter, count: plainEmptyCase.count }
                  : null
              }
              onReveal={
                plainEmptyCase.kind === "b"
                  ? plainEmptyCase.filter === "stock"
                    ? onRevealOutOfStock
                    : onRevealAllCountries
                  : undefined
              }
            />
          )}
          {plainRecoveryCards.length > 0 ? (
            <RecoveryShelf
              cards={plainRecoveryCards}
              query={query}
              page={page}
              country={country}
              showOutOfStock={showOutOfStock}
              locale={locale}
              queryId={props.queryId}
              renderStartMs={props.renderStartMs}
              shareOrigin={props.shareOrigin}
            />
          ) : (
            <ZeroRecovery
              products={[...plainSections.related, ...plainSections.accessory]}
              query={query}
              locale={locale}
              queryId={props.queryId}
            />
          )}
        </>
      ) : (
        <>
          {/* REEA-1267 F-1 — the same escape on the static-host fallback. */}
          {plainHidden.stock > 0 ? (
            <HiddenMatchesLine count={plainHidden.stock} filter="stock" country={country} locale={locale} onReveal={onRevealOutOfStock} />
          ) : null}
          {plainZeroHero ? <ZeroHeroLine decision={plainZeroHero} query={query} locale={locale} /> : null}
          <ResultsGrid
            products={products}
            query={query}
            page={page}
            country={country}
            showOutOfStock={showOutOfStock} locale={locale}
            renderStartMs={props.renderStartMs}
            queryId={props.queryId}
            shareOrigin={props.shareOrigin}
          />
          <AccessoryBand items={plainSections.accessory} locale={locale} queryId={props.queryId} />
          <RelatedBand items={plainSections.related} locale={locale} queryId={props.queryId} />
          {/* REEA-1709 — the same labelled rail on the blocking/static
              fallback, from the same payload's candidate set. */}
          <Suspense fallback={null}>
            <SimilarRail
              plan={similarRailPage(
                { products: allProducts },
                query,
                page,
                country,
                showOutOfStock,
                page === 1 ? products.length : 0,
              )}
              query={query}
              page={page}
              country={country}
              showOutOfStock={showOutOfStock}
              locale={locale}
              queryId={props.queryId}
              renderStartMs={props.renderStartMs}
              shareOrigin={props.shareOrigin}
            />
          </Suspense>
        </>
      )}
      </ResultsLayout>
    </ResultsErrorBoundary>
  );
}
