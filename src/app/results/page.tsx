import { ResultsHeader } from "@/components/results/ResultsHeader";
import { readRetailerName } from "@/lib/catalog/store-read";
import { catalogDb } from "@/lib/catalog/db";
import { ResultsBody } from "@/components/results/ResultsBody";
import { ResultsSkeleton } from "@/components/results/ResultsSkeleton";
import { buildResultsView, parseResultsParams, type ResultsParams } from "@/lib/results/view";
import ResultsPageViewBeacon from "@/components/ResultsPageViewBeacon";
import ResultsStructuredData from "@/components/ResultsStructuredData";
// REEA-1689 — the explicit PARTIAL stamp a degraded serve paints above the
// last-good shelf (shelf time, age, missing lanes, same-query re-check).
import { cache, Suspense } from "react";
// REEA-1955 — the head is sent by the loading shell before the page body, so
// the first-row media preload is emitted from generateMetadata via React's
// preload, which the framework hoists into the real head.
import { preload } from "react-dom";
import { getResultsSource } from "@/lib/results/data";
import { departmentLabel, isDepartmentSlug } from "@/lib/department-copy";
import type { LiveSearchStages } from "@/lib/results/snapshot";
import { COLD_RECORDING_CAP_MS, recordSearchOutcome, searchOutcomeFromSnapshot, serveOutcomeOf } from "@/lib/metrics";
// REEA-1237 (PM scope extension) — per-week aggregate {term, count} rows for
// the zero-offer / filtered-empty Pareto. Aggregate-only, shopper serves only.
import { recordQueryTerm } from "@/lib/query-terms";
// REEA-1099 — the ONE results-page shelf card definition the renderer uses;
// the comparison-depth counter folds over this same set.
import { resultsShelfCards } from "@/lib/results-shelf";
// REEA-1451 — the Kuwait-answer and coupon-coverage fold, computed from the
// SAME shelf slice the renderer paints (lib/coverage-metrics.ts), so the
// weekly coverage numbers can never describe a different population.
import { couponCoverageOf, kuwaitAnswerOf } from "@/lib/coverage-metrics";
// REEA-1334 — the zero-exact-match recovery shelf population, folded from the
// SAME served snapshot the renderer paints (no second fan-out, no query text).
import { recoveryShelfCards } from "@/lib/recovery-shelf";
// REEA-1141 AC-4 — the served streamed shelf's paint chain and its duplicate
// fold: the SAME helpers the StageAppend boundaries run, so the counter can
// never describe a different population than the page painted.
import { paintedShelfCardsAcrossStages, duplicateCardsOf } from "@/lib/results-shelf";
// REEA-1114 AC6 — the false-empty numerator: the SAME filter-aware
// classification the empty state renders, folded into one aggregate counter.
import { hiddenShelfMatches } from "@/lib/hidden-matches";
import { MARKET_COOKIE, resolveResultsMarket } from "@/lib/country";
import {
  countCrossMarketOffers,
  HOME_MARKET,
  marketViewScope,
  scopeProductsByMarket,
} from "@/lib/market";
import { getStrings, LOCALE_COOKIE, resolveUiLocale } from "@/lib/i18n";
import { urlLocaleOf } from "@/lib/i18n-server";
import { buildResultsMeta } from "@/lib/results-meta";
import { buildQueryShareCard, shareCardMetadata } from "@/lib/social-card";
import { siteOrigin } from "@/lib/site-origin";
import { localeAlternates } from "@/lib/locale-url";
// REEA-1322 — the ONE canonical/search contract for a filtered results view.
import { canonicalResultsSearch } from "@/lib/canonical-url";
import { sanitizeSearchQuery, sanitizePage } from "@/lib/search-params";
// REEA-1411 AC-3 — the query-level alias record rides the served payload so a
// probe can name the alias hit instead of inferring it from the render.
import { filterProductsByStock, resolveResultsStock } from "@/lib/stock";
import { appendEvents } from "@/lib/event-store";
import { isBotUserAgent } from "@/lib/bot-ua";
// REEA-1463 — explicit probe-serve identification. A smoke/QA harness labels
// its request (header or reserved `?probe=1`); the predicate never guesses a
// User-Agent, and the label is folded into the aggregate `probe_serves`
// counter instead of being recorded as shopper demand.
import { PROBE_HEADER, isProbeLabel, probeLabelOf } from "@/lib/probe";
// REEA-1714 — the URL-borne probe tag this serve carries, threaded to every
// internal link and search form so results → PDP → next search stays tagged.
import { carriedProbe } from "@/lib/probe-carry";
import { buildRenderEvents } from "@/lib/metrics-events";
// REEA-1395 — the results document gets the app sheet as a hashed external
// asset (one <link>, no stylesheet body). /results deliberately keeps globals
// alone; surfaces.css stays on the surface routes.
import "../globals.css";
import { partitionByConfidence } from "@/lib/confidence";
import { exactSkuKeep } from "@/lib/relevance";
import { randomUUID } from "node:crypto";
import type { Metadata } from "next";
import { after } from "next/server";
import { cookies, headers } from "next/headers";

type ResultsSearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

/**
 * The metadata preload and the page body both need the same catalog answer, and
 * they run concurrently in one request. React's cache keeps it ONE read per
 * request (the same guard the store page learned), so the head preload does not
 * pay a second scan and both sides see the same first cards.
 */
const resultsSourceFor = cache((query: string, dept: string | null, store: string | null) =>
  getResultsSource(query, { dept, store }),
);

/**
 * REEA-400 — each results query is its own indexed landing surface: the
 * title carries the query ("<query> prices in <country> - Reemco"; Arabic:
 * "أسعار <query> في الكويت - ريمكو") plus a short matching description.
 * Composition is the pure buildResultsMeta helper on the same request-time
 * signals the page body already reads (rc_locale / rc_market cookies, the
 * coarse Accept-Language hint, `?q=` / `?c=`); the empty-query fallback keeps
 * a market-scoped title instead of a bare "Results" shell. Replaces the old
 * static `metadata` object — one export per segment (generate-metadata docs).
 */
export async function generateMetadata({
  searchParams,
}: {
  searchParams: ResultsSearchParams;
}): Promise<Metadata> {
  const params = await searchParams;
  const query = sanitizeSearchQuery(params.q) ?? "";
  const hint = await readPreferenceHint();
  const country = resolveResultsMarket(params.market, params.c, hint.cookie, hint.acceptLanguage);
  // REEA-448 G2 — the query text is the third link of the chain: with no
  // cookie and no Accept-Language header, an Arabic-script query decides the
  // session, so "آيفون" gets the Arabic title template instead of the mixed
  // "آيفون prices in Kuwait - Reemco".
  // REEA-1321 — the URL prefix wins over the cookie preference chain.
  const locale = hint.urlLocale ?? resolveUiLocale(hint.localeCookie, hint.acceptLanguage, query);
  const meta = buildResultsMeta({ query, country, locale });
  // REEA-1168 AC-3 — the query surface keeps ONE canonical shape: /results?q=
  // (never the /search duplicate). REEA-1322 — a non-default FILTERED view is
  // self-canonical: the canonical now carries the explicit `market` and
  // `stock` selections (and page 2+ names its page), so a copied address
  // declares the view it reproduces instead of canonicalising back to the
  // unfiltered shelf. The pinned defaults (KW, in-stock) are omitted, invalid
  // or unknown values are ignored, and the reserved `sort`/`verified`/
  // `coupons` params never enter the canonical. The query keeps the site's
  // canonical `%20` encoding (the sitemap/canonical form; `+` decodes to the
  // same query, so the encoding is not a different view).
  const canonicalSearch = canonicalResultsSearch({
    q: params.q,
    page: params.page,
    market: params.market,
    c: params.c,
    stock: params.stock,
    oos: params.oos,
    // REEA-1714 AC4 — accepted and ignored; the tag never enters the canonical.
    probe: params.probe,
  });
  // REEA-1321 — self-referencing canonical per locale plus the reciprocal
  // en/ar/x-default set: AR canonicalises to /ar/results..., never to the EN
  // URL (which made Google treat AR as a duplicate of EN), and both locales
  // advertise the same alternates so the pair is reciprocal.
  const alternates = localeAlternates({
    locale,
    origin: siteOrigin(),
    path: "/results",
    search: canonicalSearch,
  });
  // REEA-1398 — the search shelf is the landing page for shared links, so it
  // carries the same OG/Twitter set as home/category/PDP. The card is built
  // from the SAME query/locale-scoped title and description above (never a
  // generic site-wide card) and its image is the existing `/api/og` pending
  // state: the head is emitted before the live fan-out lands, so blocking on
  // the collection here would cost the first-card budget. No amount is
  // asserted — "Collecting live prices" is the honest claim at head time.
  const card = buildQueryShareCard({
    locale,
    origin: siteOrigin(),
    canonicalUrl: alternates.canonical,
    title: meta.title,
    description: meta.description,
    name: query || getStrings(locale).allProducts,
  });
  // The route's loading shell sends the head before the page body runs, so a
  // preload rendered by the page lands behind the grid chunk. Resolve the same
  // memoized catalog answer here and put the first row's media in the real
  // head: the stored photo, or the category illustration a card paints when
  // the catalog has no photo. A failed read must never fail the head.
  try {
    const deptParam = Array.isArray(params.dept) ? params.dept[0] : params.dept;
    const deptKey = (deptParam ?? "").trim().toLowerCase();
    const deptScope = isDepartmentSlug(deptKey) ? deptKey : null;
    const storeParam = Array.isArray(params.store) ? params.store[0] : params.store;
    const storeScope = (storeParam ?? "").trim();
    const source = await resultsSourceFor(query, deptScope, storeScope || null);
    const snapshot = await source.final.catch(() => null);
    if (snapshot) {
      const view = buildResultsView(
        snapshot,
        {
          ...parseResultsParams(params, resolveResultsStock(params.stock, params.oos)),
          query,
          page: sanitizePage(params.page),
        },
        locale,
        Date.now(),
        undefined,
        carriedProbe(Array.isArray(params.probe) ? params.probe[0] : params.probe),
      );
      const media = view.cards
        .slice(0, 2)
        .map((row) => row.imageSrc ?? row.fallbackSrc)
        .filter((src): src is string => typeof src === "string");
      for (const src of new Set(media)) preload(src, { as: "image", fetchPriority: "high" });
    }
  } catch {
    /* the preload is an accelerator; a failed read must not fail the head */
  }
  return {
    title: meta.title,
    description: meta.description,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
    // Every query is its own URL, so an indexable /results would mint an
    // unbounded set of thin pages. The page stays crawlable (follow) so the
    // product links inside it are discovered; the sitemap no longer submits it.
    robots: { index: false, follow: true },
    ...shareCardMetadata(card),
  };
}

/**
 * The results page renders the catalog's own answer: one scoped search read,
 * no retailer fan-out and no live-scrape fallback. Every offer carries its
 * fetched-at time, so freshness chips show true ages that keep aging after
 * render. The header (h1) is the first paint; the grid streams behind it from
 * the same snapshot.
 */
export const dynamic = "force-dynamic";
// Ceiling for the whole render. A catalog read is fast, but the page still
// streams its body behind the header, so keep the documented headroom tier.
export const maxDuration = 45;

/** Request-time preference layers (REEA-280). Both reads are request-time
 *  APIs, so on a prerendered/static host they fall back silently to the
 *  pre-feature "All" default instead of failing the shell render. */
async function readPreferenceHint(): Promise<{
  cookie: string | undefined;
  localeCookie: string | undefined;
  acceptLanguage: string | null;
  userAgent: string | null;
  /** REEA-1463 — the explicit probe label (never a UA guess). */
  probe: boolean;
  /** REEA-1713 — the raw documented probe header value, so the page can tell
   *  the synthetic label (`1`) from the human label (`human`). */
  probeHeader: string | null;
  /** REEA-1321 — the locale the URL states (/ar...), which wins over cookies. */
  urlLocale: "en" | "ar" | undefined;
}> {
  try {
    const cookieStore = await cookies();
    const headersList = await headers();
    return {
      cookie: cookieStore.get(MARKET_COOKIE)?.value,
      localeCookie: cookieStore.get(LOCALE_COOKIE)?.value,
      acceptLanguage: headersList.get("accept-language"),
      // REEA-965 — read for the shared bot-traffic decision only (FR-3.2);
      // the UA string itself is never stored on any event.
      userAgent: headersList.get("user-agent"),
      // REEA-1463 — the explicit probe label, read from the documented header
      // only. A probe is a known caller; the UA string is not consulted for
      // this decision. REEA-1713 — the raw value rides too, because `human`
      // is a different population from the synthetic `1`.
      probe: isProbeLabel(headersList.get(PROBE_HEADER)),
      probeHeader: headersList.get(PROBE_HEADER),
      // REEA-1321 — the URL prefix is the source of truth (the proxy sets
      // x-locale only for /ar...), so a prefixed request renders AR even when
      // rc_locale says EN (AC3), and a bare request keeps the cookie chain.
      urlLocale: urlLocaleOf(headersList),
    };
  } catch {
    return { cookie: undefined, localeCookie: undefined, acceptLanguage: null, userAgent: null, probe: false, probeHeader: null, urlLocale: undefined };
  }
}

export default async function ResultsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const params = await searchParams;
  // REEA-283 — one clock reading per server render. It rides the streamed
  // props and hydration reuses the serialized value, so the freshness chip's
  // minute figure is identical in the served HTML and after hydration.
  // eslint-disable-next-line react-hooks/purity -- intentional single clock read per server render (REEA-283); hydration reuses the serialized value.
  const renderStartMs = Date.now();
  const query = sanitizeSearchQuery(params.q) ?? "";
  // REEA-965 — per-query-execution random id (FR-3.1): generated once per
  // render, rides the streamed props so client click events join the same
  // query execution's server-side search_performed. It is the ONLY
  // identifier any v1 event carries — no user/session/IP/fingerprint field
  // exists in the schema (AC-8). randomUUID is deterministic-per-call, not a
  // render-output clock, so no purity directive is needed here.
  const queryId = randomUUID();
  const page = sanitizePage(params.page);
  // The department scope the shopper picked (`?dept=grocery`): it rides the
  // catalog read, every paging link and the next-batch endpoint, so paging,
  // sort, facets, infinite scroll and Back all keep it.
  const deptParam = Array.isArray(params.dept) ? params.dept[0] : params.dept;
  const deptKey = (deptParam ?? "").trim().toLowerCase();
  const dept = isDepartmentSlug(deptKey) ? deptKey : null;
  // The store scope (`?store=<slug>`): a department page's store chip and the
  // store facet both address a retailer by identity, and the catalog read
  // resolves it — the page never matches a display name against a slug.
  const storeParam = Array.isArray(params.store) ? params.store[0] : params.store;
  const store = (storeParam ?? "").trim();
  // A store scope must say WHOSE catalogue it is: the heading used to read
  // "All products" over a store's rows. One indexed name lookup, and a store
  // page link, before the header paints.
  let storeName: string | null = null;
  if (store) {
    try {
      storeName = await readRetailerName(catalogDb(), store);
    } catch {
      storeName = null;
    }
  }
  // REEA-170 — optional country selection (`?c=`); null keeps today's behavior.
  // REEA-280 — with no explicit param the default is the persisted market
  // choice from the language-preference cookie, then the coarse
  // Accept-Language hint (ar-KW/en-KW → KW), so a Kuwait shopper lands on
  // KWD-first local offers instead of a mixed KWD/SAR/EGP list. One tap on a
  // pill overwrites the hint and persists across sessions.
  const hint = await readPreferenceHint();
  // REEA-1463 — one explicit probe decision for this serve: the documented
  // header, or the reserved `?probe=1` parameter for a shell/curl probe. The
  // UA predicate is a separate, unchanged signal (bot_serves); a probe label
  // wins over it for the Pareto/zero-offer exclusion, so a browser-UA probe
  // cannot enter shopper demand.
  // REEA-1713 — the explicit label is now a TAXONOMY, not a boolean:
  // `synthetic` (`1`/`true`/`yes`) keeps the REEA-1463 treatment unchanged,
  // while `human` is a REAL PERSON — counted in the shopper population and in
  // the labelled `human_probe` accumulator, and never in `probe_serves`.
  const probeParam = Array.isArray(params.probe) ? params.probe[0] : params.probe;
  const probeLabel = probeLabelOf(hint.probeHeader, probeParam);
  const probeHuman = probeLabel === "human";
  const probeServe = probeLabel === "synthetic";
  // REEA-1714 — carry the raw tag (not the probe PREDICATE) through the flow.
  // The predicate above stays owned by REEA-1463/REEA-1713; this value is only
  // the URL token, so `probe=human` is preserved on every internal link.
  // Absent → null, so an untagged visit never gains one (AC3).
  const probe = carriedProbe(probeParam);
  // REEA-1703 — one bot decision per serve, read BEFORE the fan-out. A crawler
  // reads the completed document, not a progressive paint, so its run skips
  // the per-retailer intermediate snapshots (see collapseStages in
  // lib/results/snapshot.ts). The same fact still rides the metrics fold
  // below; the UA string itself is never stored.
  // REEA-1713 — the explicit HUMAN label BEATS the bot-UA predicate. A real
  // browser whose UA trips the bot gate must not vanish from the probe
  // population; the label is a request fact, the UA is a guess. Bot precedence
  // still wins for the synthetic label (a curl-driven `?probe=1` is a bot
  // serve today — unchanged).
  const botServe = isBotUserAgent(hint.userAgent) && !probeHuman;
  const country = resolveResultsMarket(params.market, params.c, hint.cookie, hint.acceptLanguage);
  // REEA-279 — the same request-time read resolves the chrome locale: the
  // rc_locale cookie wins, then the coarse Accept-Language hint, then the
  // Arabic-script query text (REEA-448 G2), then "en" — the same call the
  // metadata above makes, so chrome and title never fork on locale.
  // REEA-1321 — same precedence as the metadata: a /ar URL renders Arabic
  // even when the cookie says EN, so chrome and title never fork on locale.
  const locale = hint.urlLocale ?? resolveUiLocale(hint.localeCookie, hint.acceptLanguage, query);
  // REEA-186 — stock selection (`?oos=1` shows out-of-stock listings).
  // Default hides them; the view applies it BEFORE slicing the catalog rows so
  // counts and pages match the visible set.
  const showOutOfStock = resolveResultsStock(params.stock, params.oos);

  // One catalog read for the whole page: the country/stock selections are
  // render-time filters over that already-loaded answer, so changing a toggle
  // needs no second round-trip. The serve clock: read once, before the read,
  // so the after() tail can band this serve's latency and its time to first
  // card. Only the band is stored; the raw value never leaves the counter fold.
  // eslint-disable-next-line react-hooks/purity -- intentional single clock read per server render; not a render output.
  const fanoutStartMs = Date.now();
  // The catalog is the only source. One scoped read, no retailer fan-out and
  // no lane retirement / lane-health store read on the request path.
  const staged = await resultsSourceFor(query, dept, store || null);
  // REEA-1307 — shopper-visible TTV: the catalog answer resolves on the
  // microtask queue, so this clock is the read's own latency. A serve whose
  // answer carries no card leaves it null and records no sample.
  const firstCardFlushRef: { atMs: number | null } = { atMs: null };
  const seededStaged: LiveSearchStages = staged;
  const servedStaged: LiveSearchStages = {
    ...seededStaged,
    stages: seededStaged.stages.map((stage) =>
      stage.then((snap) => {
        if (firstCardFlushRef.atMs === null && snap.products.length > 0) {
          firstCardFlushRef.atMs = Date.now();
        }
        return snap;
      }),
    ),
  };
  const parsedResultsParams = parseResultsParams(params, showOutOfStock);
  const resultsParams: ResultsParams = {
    ...parsedResultsParams,
    query,
    page,
  };
  // REEA-1860 — the first card's photo is the results LCP element. React only
  // discovered it when the streamed grid chunk landed (~2.4 s on the served
  // head), so its request started behind the render-blocking sheet. The
  // catalog answer is already resolved here, so hoist ONE image preload into
  // the initial head: the photo loads alongside the sheet instead of after it.
  // A live/degraded serve whose first photo is still a retailer URL skips it.
  // A catalog answer resolves on the microtask queue, so a 50 ms bound keeps
  // the preload (the shell pays nothing measurable) while a live/degraded
  // fan-out that is still collecting simply skips it.
  const preloadSnap = await Promise.race([
    servedStaged.final.catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 50)),
  ]);
  // The LCP element is the first row's media. At 375 px the grid paints two
  // cards in that row and equal-size plates paint in DOM order, so the later
  // card's media is the paint the clock names. Each card renders its stored
  // photo, or the category illustration when the catalog has no photo, and
  // that illustration is just as late as a photo if it is only discovered when
  // the grid streams. Preload both cards' media. The built view is handed to
  // the body below, so the grid renders from it instead of building the same
  // view a second time on the critical path.
  const preloadView = preloadSnap
    ? buildResultsView(preloadSnap, resultsParams, locale, renderStartMs, undefined, probe)
    : null;
  const lcpImageSrcs = (preloadView?.cards ?? [])
    .slice(0, 2)
    .map((card) => card.imageSrc ?? card.fallbackSrc)
    .filter((src): src is string => typeof src === "string")
    .filter((src, index, all) => all.indexOf(src) === index);
  // Aggregate search counters, folded from the ONE catalog snapshot this page
  // served. There is no fan-out to keep alive: the answer is already final.
  after(async () => {
    // eslint-disable-next-line react-hooks/purity -- deferred after() tail, not render output.
    const afterEntryMs = Date.now();
    const served = await seededStaged.final.then(
      (s) => s,
      () => null,
    );
    // eslint-disable-next-line react-hooks/purity -- deferred after() tail, not render output.
    const capClockMs = Date.now();
    const recordedMs =
      seededStaged.serveKind === "warm"
        ? afterEntryMs
        : Math.min(capClockMs, fanoutStartMs + COLD_RECORDING_CAP_MS);
    if (!query) return;
    const pageSnap = served;
    const shelfCards = pageSnap
      ? resultsShelfCards(pageSnap, query, 1, country, showOutOfStock)
      : [];
    const kuwaitAnswer = kuwaitAnswerOf(shelfCards);
    const couponCoverage = couponCoverageOf(shelfCards, country);
    const crossMarketOffers = shelfCards.reduce(
      (n, p) => n + countCrossMarketOffers(p.offers, marketViewScope(country)),
      0,
    );
    const servedShelfEmpty = served
      ? resultsShelfCards(served, query, 1, country, showOutOfStock).length === 0
      : false;
    const recoveryCards = served
      ? recoveryShelfCards(served.products, query, country, showOutOfStock)
      : [];
    const recoveryShelfRendered = servedShelfEmpty && recoveryCards.length > 0;
    const servedHidden = served
      ? hiddenShelfMatches(served.products, query, 1, country, showOutOfStock).cards.length
      : 0;
    const runHidden = pageSnap
      ? hiddenShelfMatches(pageSnap.products, query, 1, country, showOutOfStock).cards.length
      : 0;
    const filteredEmpty = servedShelfEmpty && servedHidden === 0 && runHidden > 0;
    const filterHidden = shelfCards.length === 0 && runHidden > 0;
    const paintedCards = await paintedShelfCardsAcrossStages(
      servedStaged.stages,
      query,
      1,
      country,
      showOutOfStock,
    );
    const duplicateCards = duplicateCardsOf(paintedCards);
    const snapshotOutcome = pageSnap
      ? searchOutcomeFromSnapshot(pageSnap, shelfCards, HOME_MARKET)
      : { zeroOffers: false, offersByRetailer: {} };
    await recordSearchOutcome({
      ...snapshotOutcome,
      serveOutcome: serveOutcomeOf(served, served),
      serveKind: seededStaged.serveKind,
      serveLatencyMs: Math.max(0, recordedMs - fanoutStartMs),
      firstCardFlushMs:
        firstCardFlushRef.atMs === null
          ? undefined
          : Math.max(0, firstCardFlushRef.atMs - fanoutStartMs),
      adapterAttempts: {},
      adapterFailures: {},
      filteredEmpty,
      filterHidden,
      duplicateCards,
      zeroExactMatch: servedShelfEmpty,
      recoveryShelf: recoveryShelfRendered,
      crossMarketOffers,
      botServe,
      probeServe,
      humanProbe: probeHuman,
      locale,
      kuwaitAnswer,
      cardsWithCoupon: couponCoverage.cardsWithCoupon,
      couponExpectedNoRender: couponCoverage.couponExpectedNoRender,
    });
    if (!botServe && !probeServe) {
      await recordQueryTerm(query, {
        zeroOffer: snapshotOutcome.zeroOffers === true,
        filteredEmpty,
      });
    }
  });

  // REEA-965 — server-side v1 render events (R2 spec FR-3): one
  // search_performed per query execution, zero_result_shown when the primary
  // result set is empty. Emitted in the after() tail — the document is
  // already sent, so the sink can never delay render (AC-9, and E8: a
  // failing sink is logged nowhere the shopper can see). Bot/health-check
  // traffic is excluded by the shared UA definition (FR-3.2) so the
  // zero-result rate reflects humans. resultCount reads the fullest answer
  // the page ended with (converged, else the served snapshot) after the SAME
  // country/stock filters the client applies to the visible set — the total
  // across pages, since resultCount is the query's primary result count, not
  // one page slice. The primary/related split rides the SAME confidence
  // partition the client renders (REEA-964's stagedSections chain, mirrored
  // here on the pure lib pieces) — the metrics count what the page counts,
  // so zero_result_shown fires exactly when the page shows the empty state.
  after(async () => {
    // REEA-1463 — a labelled probe emits no server-side render event either:
    // its search_performed / zero_result_shown is synthetic traffic, not a
    // shopper read. The bot-UA gate is unchanged and still applies.
    if (!query || botServe || probeServe) return;
    try {
      const snap = (await seededStaged.converged.then(
        (s) => s,
        () => null,
      )) ?? (await seededStaged.final.then(
        (s) => s,
        () => null,
      ));
      const sections = snap
        ? partitionByConfidence(
            query,
            filterProductsByStock(
              scopeProductsByMarket(snap.products, marketViewScope(country)),
              showOutOfStock,
              exactSkuKeep(query),
            ),
          )
        : { primary: [], related: [] };
      const events = buildRenderEvents({
        queryId,
        query,
        primaryCount: sections.primary.length,
        relatedCount: sections.related.length,
      });
      if (events.length > 0) await appendEvents(events);
    } catch {
      // Fire-and-forget (E8): a metrics write failure must never surface.
    }
  });

  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6 md:px-8">
      {lcpImageSrcs.map((src) => (
        <link key={src} rel="preload" as="image" href={src} fetchPriority="high" />
      ))}
      {/* REEA-1168 / REEA-1212 — Product/Offer JSON-LD for the offers this run
          actually painted. It folds the SAME staged promises ResultsClient
          paints through the renderer's own paint chain (no second fan-out, no
          client fetch, no admission change); the shell/heading flushes first
          and the script lands in the served document when the run finalizes.
          Empty when nothing is visible. */}
      <Suspense fallback={null}>
        <ResultsStructuredData
          stages={servedStaged.stages}
          query={query}
          country={country}
          locale={locale}
          nowMs={renderStartMs}
          page={page}
          showOutOfStock={showOutOfStock}
        />
      </Suspense>
      {/* REEA-1237 — the shopper CTR basis: one client page-view beacon per
          served results page, keyed on this render's per-query random id so a
          serve counts exactly once and a new render (new query / refresh)
          counts again. The server records `searches` only when a query is
          present, so the beacon mirrors that population. Renders nothing.
          REEA-1463 — a SYNTHETIC labelled probe is not a shopper page beacon.
          REEA-1713 — the HUMAN probe IS a real person: its beacon fires with
          the explicit label (and beats the bot-UA gate for that event), so
          `human_probe.n` counts browser-executed sessions on the same basis as
          `shopper_serves`. */}
      {query ? (
        <ResultsPageViewBeacon
          serveKey={queryId}
          probe={probeServe}
          humanProbe={probeHuman}
        />
      ) : null}
      <ResultsHeader
        query={query}
        locale={locale}
        dept={dept}
        departmentName={dept ? departmentLabel(dept, locale) : null}
        storeSlug={store || null}
        storeName={storeName}
      />
      {/* The grid, facets and sorts stream in behind a fixed header: the H1 is
          the first paint (LCP), and the eight-card body replaces the skeleton
          without shifting it. The body reads the same finalized snapshot the
          rest of the page folds. */}
      <Suspense fallback={<ResultsSkeleton locale={locale} />}>
        <ResultsBody
          final={servedStaged.final}
          view={preloadView}
          params={resultsParams}
          locale={locale}
          nowMs={renderStartMs}
          probe={probe}
        />
      </Suspense>
    </div>
  );
}
