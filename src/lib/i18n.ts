/**
 * REEA-279 — EN/AR chrome for the Arabic-first Kuwait market.
 *
 * A STATIC string table only: every chrome string is a literal in both
 * languages, chosen at render time by `getStrings`. No machine-translation
 * step ever runs in the query path — the shopper's query, the retailer fan-out
 * and the Arabic title matching are untouched by this module (matching Arabic
 * retailer titles already works via the query itself).
 *
 * Persistence follows the app's existing preference mechanism (REEA-280
 * pattern in country.ts): the choice lives in ONE cookie (`rc_locale`), nothing
 * else — no profile, no fingerprint, no extra storage. Resolution order is the
 * same chain everywhere (REEA-448 order): cookie → coarse Accept-Language
 * hint → Arabic-script query text → "en". The hint
 * is coarse on purpose (only the ar/en language subtag decides; language-only
 * tags map directly, regions are ignored) — guessing beyond the stated browser
 * language would be profiling, not a hint.
 *
 * Hydration contract: server components resolve the locale from the request's
 * cookie/header (resolveRequestLocale) and PASS IT DOWN as a prop; client
 * components render from that prop when present, so the first paint and the
 * hydration pass always agree. The client-side chain (clientLocale) is the
 * fallback for hosts without server resolution (static export, tests).
 *
 * This module stays importable by CLIENT components, so it carries no
 * `next/headers` import — request-time reads live next to the Server
 * Components that use them (see src/lib/i18n-server.ts).
 */

import { COVERAGE_ORDER } from "./collect/coverage";

export type Locale = "en" | "ar";

/** The single language-preference cookie. No other persistent storage. */
export const LOCALE_COOKIE = "rc_locale";
/** A year: a deliberate language choice outlives the session it was made in. */
const LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/* ---- The static string table. -------------------------------------------
   `ar` is typed against the `en` shape, so a missing AR key is a compile
   error, not a silent English fallback. Placeholders: {q} query, {n} count,
   {x} retailer name, {cur} currency code — fill() substitutes them. */

const en = {
  toggleLabel: "العربية",
  toggleAria: "Switch language",
  searchPlaceholder: "Search for a product…",
  searchLabel: "Search for a product",
  // REEA-1358 H-04 — the hero search card's visible 10px mono label.
  searchMarketLabel: "SEARCH THE MARKET",
  searchButton: "Search",
  refresh: "Refresh",
  footerAbout: "About",
  footerPrivacy: "Privacy",
  footerContact: "Contact",
  footerNav: "Footer",
  footerTagline: "Kuwait prices, side by side.",
  footerLegal: "© 2026 Reemco · Prices in Kuwaiti dinar (KWD), 3 decimals.",
  footerPriceDrops: "Price drops",
  // Affiliate programmes are deferred until after launch, so the chrome makes
  // no commission claim: the line states only where the prices come from.
  footerDisclosure: "Prices come from Kuwait stores and are refreshed on a schedule.",
  filterCountryAria: "Filter offers by country",
  filterAll: "All",
  countryKW: "Kuwait",
  countrySA: "Saudi Arabia",
  countryEG: "Egypt",
  showOutOfStock: "Show out-of-stock items",
  inStock: "In stock",
  outOfStock: "Out of stock",
  bestPrice: "Best price",
  // REEA-835 — honest first paint: while the Kuwait retailer batch is still
  // pending, the lead card's flag slot carries this checking state instead of
  // an unqualified "Best price" (an interim international price must never
  // read as a Kuwait best price). Count-free on purpose: the shopper-visible
  // claim stays true whether 0 or 24 Kuwait adapters have answered so far.
  kuwaitChecking: "Checking Kuwait stores…",
  // REEA-1246 AC2 — when only out-of-stock lanes answered, the figure is a
  // disclosed price reference, never a "best price" claim.
  priceReference: "Out of stock — price reference",
  // REEA-1246 AC1 — first paint from a card click is seeded with the shelf's
  // offer set; until this page's own fan-out converges the figure is
  // explicitly provisional (it may still improve).
  pdpProvisional: "Checking more stores — provisional price",
  // REEA-1322 AC5 — the collection failed entirely; the inherited/seed rows
  // stay visible but are labelled degraded, with a retry, never as final.
  pdpDegradedSeed:
    "Retailers didn’t answer this time — showing the prices from your search. Retry to check again.",
  lowestListed: "Lowest listed price",
  // REEA-963 R1 FR-1.3 — the sanity warning affordance: flagged offers stay
  // visible but never read as trustworthy. The badge label is short (inline
  // chip, designer brief: must NOT look like an error state); the per-reason
  // explanation rides the native title attribute (one hover/tap away).
  priceVerifyBadge: "Price needs verification",
  // REEA-1178 AC3 — the possible-mismatch marker on an offer row whose figure
  // is not comparable evidence for this card (flagged, or below a tenth of the
  // cohort median). Short chip text, reason sentence in the title attribute.
  mismatchBadge: "Possible mismatch",
  // REEA-1817 — the hidden bucket an offer >60% below the card median goes to
  // instead of the main offer list. The count is the bucket's own row count.
  mismatchBucket: "Possible mismatch ({n})",
  mismatchBucketAria: "Possible mismatch offers for {x}",
  priceUnavailable: "Price unavailable",
  verifyOutlier:
    "This figure is far from the typical price for this search, so it may not be comparable.",
  verifyCurrency:
    "The currency on this listing could not be verified, so the figure may be misstated.",
  verifyNoPrice: "The retailer served no usable price for this listing.",
  saveLead: "Save",
  effectiveLead: "Effective",
  effectiveTail: "with coupon",
  // REEA-657 Bet 2 (§5.4 chip, accepted spec criterion b): the amber chip
  // text LEADS with the word Coupon — an amount-only badge reads as a second
  // price next to the real one. "Coupon KD 5" / كوبون KD 5.
  couponLead: "Coupon",
  // REEA-760 coupon honesty line (spec eb16258c, ACCEPT REEA-748): chip = code
  // verbatim, else the exact one-step auto-note; attribution + effective lead
  // ride the same locale path as every other chrome string. Latin codes render
  // as-is in both locales.
  couponAutoNote: "auto-applied at checkout",
  couponViaLead: "via",
  couponEffectiveLead: "Effective",
  // REEA-1177 AC 6a-2/6a-6 — the one reconciling price statement: listed −
  // appliedDiscount = effective, or "up to …" when the applied value is
  // conditional and unknown. Figures ride the shared formatter.
  compositionListed: "Listed",
  compositionListedOnly: "Listed {listed} · final price shown at checkout",
  compositionMath: "Listed {listed} − {discount} = You pay {effective}",
  couponAppliedAtCheckout: "Coupon {x} off at checkout",
  couponUpTo: "up to {x} off at checkout",
  // REEA-1466 AC-4 — the coupon record's own fetch time, and the stale state
  // (older than 24 h) that claims no live discount. {x} is the absolute
  // fetch stamp (YYYY-MM-DD HH:MM UTC), never a fabricated moment.
  couponChecked: "Checked {x}",
  couponStaleChecked: "Stale · checked {x}",
  couponSourceLead: "Source",
  // REEA-540 Bet A — confidence-line pair on results cards:
  // "Seen recently: KD 4,099–KD 4,350 · last 14 days".
  seenRecentlyLead: "Seen recently:",
  seenRecentlyWindow: "last 14 days",
  // REEA-1167 — a single scoped observation is honest on its own:
  // "First seen: KD 94.95" (no 14-day window claim).
  firstSeenLead: "First seen:",
  viewAtLead: "View at",
  goToStore: "Go to store",
  // REEA-930 scope 1 — freshness-anchored offer CTA. The age ladder mirrors
  // relativeAge's s/m/h/d buckets but localizes the COPY (the CTA is
  // shopper-facing prose, not the ASCII figure/label space prices ride —
  // REEA-488); the digits themselves stay Latin in both locales, same as
  // freshUpdatedMinutes AR. ctaCheckedLead + localizedAge compose
  // "Checked 12s ago · Xcite" / "تم التحقق قبل 12ث · اكسترا".
  ctaCheckedLead: "Checked",
  ageSec: "{n}s ago",
  ageMin: "{n}m ago",
  ageHour: "{n}h ago",
  ageDay: "{n}d ago",
  // REEA-930 scope 2 — lead-card primary CTA decision line:
  // "Best effective price KD 42.90 → Xcite"; when the figure folds a coupon
  // the existing effectiveTail ("with coupon" / "بالكوبون") names the basis.
  // The arrow flips with the reading direction, matching viewAtRetailer's ←.
  ctaBestLead: "Best effective price",
  ctaArrow: "→",
  pricesSectionAria: "Prices and availability by retailer",
  pricesHeading: "Prices at retailers · excl. delivery",
  colourOptionsAria: "Colour options",
  variationsLabel: "Variations",
  // REEA-836 AC3 — disclosure label above the untouched retailer title string.
  originalTitleLabel: "Original retailer title",
  alternativesLabel: "Alternatives",
  pairsWithLabel: "Pairs with",
  devicesLabel: "Devices",
  accessoriesLabel: "Accessories",
  retailersOne: "retailer",
  retailersMany: "retailers",
  fromWord: "from",
  offerOne: "offer",
  offerMany: "offers",
  storesWord: "stores",
  timedOut: "Timed out",
  failedLabel: "Failed",
  retry: "Retry",
  retryCollection: "Retry collection",
  collectNow: "Collect now",
  collectAgain: "Collect again",
  startingLive: "Starting live collection…",
  idleLive: "Live collection idle.",
  liveCollectionAria: "Live price collection",
  collectingAria: "Collecting live offers",
  liveStamp: "LIVE",
  checkingStores: "Checking live stores…",
  checkingStore: "Checking {x}…",
  collectionComplete: "Collection complete",
  collectionFailed: "Collection failed",
  pricesInLead: "Prices in",
  pricesInTail: ". Collection is scoped to this product only.",
  viewAtRetailer: "View at retailer →",
  cachedLead: "Cached — refreshed at",
  showingCachedLead: "Showing last cached results — collected",
  staleNote: "(stale)",
  liveResultsLead: "Live results · collected",
  collectedWord: "collected",
  dateUnknown: "date unknown",
  justNow: "just now",
  liveWord: "live",
  cachedWord: "cached",
  updatedWord: "updated",
  freshUpdatedMinutes: "Updated {n} minutes ago",
  freshUpdatedMinute: "Updated 1 minute ago",
  freshJustNow: "Updated just now",
  freshUnknown: "Updated date unknown",
  staleSuffix: " · may be outdated",
  staleTitle: "Last verified more than 7 days ago — the price may be outdated.",
  copyLabel: "Copy",
  copyAriaLead: "Copy coupon code",
  // REEA-541 Bet B — share-summary line: lead word before the offer list, the
  // verified word before the freshness bucket label (buildShareSummary).
  shareSummaryAria: "Copy price comparison summary",
  shareBestNowLead: "best now",
  shareVerifiedWord: "verified",
  // REEA-1255 — WhatsApp text+link share on the comparison surface. The
  // strings are pinned by the REEA-1257 spec §5 (visible label, accessible
  // names, states, message templates). Keep them byte-identical to the spec.
  shareWaAriaCard: "Share on WhatsApp",
  shareWaAriaPdp: "Share this comparison on WhatsApp",
  shareWaLabel: "WhatsApp",
  shareWaTitle: "Share on WhatsApp",
  shareWaCopied: "Copied",
  shareWaCopiedAnnounce: "Copied — paste in WhatsApp",
  shareWaCopyFailed: "Copy this message",
  shareWaLoadingAria: "Share when prices load",
  shareWaLead: "Kuwait price check",
  shareWaLink: "Live comparison:",
  shareWaNotStocked: "not stocked in Kuwait right now. Compare alternatives:",
  // REEA-1361 (Mizan §3.10) — the share sheet/popover. EN copy is pinned by
  // the spec: title, row labels, LIVE LINK marker, the reopen note and the
  // copy confirmation. `shareMenuAria` is the 40x40 trigger's accessible name.
  shareMenuAria: "Share",
  shareSheetTitle: "SHARE THIS COMPARISON",
  shareRowNative: "Share…",
  shareRowCopy: "Copy link",
  shareRowWhatsApp: "WhatsApp",
  shareRowX: "X",
  shareLiveLink: "LIVE LINK",
  shareNote: "Shared links reopen with a fresh live collection.",
  shareCopiedToast: "Link copied. Prices stay live at the link.",
  shareCopyFailed: "Couldn't copy — select the link and copy it manually.",
  shareClose: "Close",
  couponMoreSuffix: "more",
  // REEA-1466 AC-4c (PM ruling 2026-12-01) — a coupon-less card renders
  // NOTHING, so the old "No coupon available" placeholder string is gone.
  errorTitle: "Something went wrong",
  errorBody:
    "We couldn't finish loading this page. Check your connection and try again — your search stays put.",
  errorBodyShort: "We couldn't load the results. Check your connection and try again.",
  notFoundTitle: "Page not found",
  notFoundBody:
    "The page you were looking for doesn't exist. Try one of these searches:",
  // REEA-964 FR-1.1 — the empty-state copy is SPEC-PINNED: heading exactly
  // "No match found" (do not reword without PM sign-off), sub-line suggesting
  // rephrasing, then the three editorially chosen example queries (FR-1.1)
  // rendered as pills. The failed query itself lives in the pre-filled retry
  // input (FR-1.2), not in the heading.
  // REEA-1362 — the empty search is a first-class state (Mizan spec §3.13):
  // an 8px mono kicker names the live check, the heading echoes the query, and
  // the copy says plainly that nothing was invented to fill the page. This
  // supersedes the REEA-964 FR-1.1 "No match found" copy on the makeover.
  // REEA-1773 — the zero page keeps the plain "no match" statement; the
  // "N RETAILERS CHECKED LIVE" counter was the run's own plumbing.
  emptyKicker: "NO MATCH",
  // Arabic counted-noun forms retained for the store-count phrase.
  retailerCountOne: "1 retailer",
  retailerCountTwo: "2 retailers",
  retailerCountMany: "{n} retailers",
  retailerCountFew: "{n} retailers",
  emptyTitle: "Nothing matched “{q}”.",
  emptyBody:
    "Try a shorter name, a model number, or a category. We do not invent results to fill the page.",
  // REEA-1362 — state library copy (Mizan spec §3.13). Counts are 8px mono
  // in the strip; the note states the arrival rule so a partial page never
  // reads as a finished comparison.
  collectionHeading: "Collecting live offers",
  collectionCounting: "{answered} / {total} ANSWERED · COLLECTING",
  /* REEA-1478 — the pending first paint states the dispatched denominator only;
     it must never claim "0 answered" while the same document already paints
     priced rows (and it must not say COLLECTING on a settled serve). */
  collectionStores: "{total} STORES",
  /* REEA-1478 — answered-empty lanes (a retailer that answered with no kept
     offer) are not ANSWERED above the ledger; they get their own bucket so the
     counter equals the retailers with a rendered offer row. */
  collectionNoOffers: "{n} NO OFFERS",
  collectionCompleteMixed:
    "{total} CHECKED · {answered} ANSWERED · {noResponse} NO RESPONSE · {time}",
  collectionCompleteMixedOffers:
    "{total} CHECKED · {answered} ANSWERED · {noOffers} NO OFFERS · {noResponse} NO RESPONSE · {time}",
  /* REEA-1478 — a settled serve with no carrier: a terminal count in the same
     fraction grammar as the collecting line, with the clock and no COLLECTING. */
  collectionCompleteZero:
    "{answered} / {total} ANSWERED · {noOffers} NO OFFERS · {noResponse} NO RESPONSE · {time}",
  /* REEA-1447 — a settled strip with a must-carry / zero-success miss: the
     store-count claim excludes the missing lane and names it as MISSING. */
  collectionCompleteMissed:
    "{total} CHECKED · {answered} ANSWERED · {noResponse} NO RESPONSE · {missed} MISSING · {time}",
  collectionCompleteMissedOffers:
    "{total} CHECKED · {answered} ANSWERED · {noOffers} NO OFFERS · {noResponse} NO RESPONSE · {missed} MISSING · {time}",
  collectionStopped: "SHOWING WHAT ARRIVED · {time}",
  stopWaiting: "Stop waiting",
  collectingRow: "COLLECTING",
  waitingRow: "WAITING…",
  degradedTitle: "No retailer answered this time",
  degradedCopy:
    "We checked {n} retailers at {time}. Nothing is shown rather than a stale price.",
  retryLiveCheck: "Retry live check",
  retrying: "Retrying…",
  seeHowWeCompare: "See how we compare",
  staleBestLabel: "BEST AVAILABLE · STALE",
  // REEA-1218 AC-3 — the AR substitution line. When an Arabic query is served
  // under its curated Latin alias, the shelf says so explicitly; it is never a
  // silent substitution. `{alias}` is the dispatched spelling, `{query}` the
  // shopper's original Arabic text.
  aliasSubstitution: "We searched for {alias} instead of “{query}”.",
  // REEA-1270 (Bet 3) AC R-2 — the near-miss correction line. When the typed
  // Latin brand/model token was corrected before dispatch, the shelf names the
  // spelling it actually searched: never a silent substitution. `{to}` is the
  // corrected dispatch spelling.
  nearMissCorrection: "Showing results for “{to}”",
  // REEA-1114 AC1/AC2 — the filter-aware empty state. A zero visible set
  // that an ACTIVE filter hid is not a no-match: name the filter, the count
  // and the one-tap reveal instead of blaming the spelling. `{filter}` is the
  // same label the chip carries ("In stock" / the market name).
  // REEA-1267 F-1 — the ONE-LINE false-empty escape. The line names the
  // filter that hid the matches and the true count; the one-tap "Show all"
  // control is the tail of the same sentence ("… — Show all"). No spelling
  // copy: the query was fine, the filter was the problem.
  hiddenEscapeLine: "{n} {unit} hidden by {filter}",
  hiddenEscapeAction: "Show all",
  emptyHiddenTitle: "{n} {unit} hidden by {filter}",
  matchOne: "match",
  matchMany: "matches",
  emptyHiddenBody:
    "We found them in the live results just now — the {filter} filter is hiding them. Your search stays as it is.",
  emptyShowOutOfStock: "Show out-of-stock",
  emptyShowAllCountries: "Show all countries",
  // REEA-1114 AC3 — the chip count. The full phrase reads at desktop widths;
  // at 375 the CSS keeps the count badge and drops the word so the 3-per-row
  // 44px filter grid never clips (AC5).
  chipHiddenWord: "hidden",
  chipHiddenAria: "{n} hidden by this filter",
  // REEA-1362 — the three suggestion chips are the spec's exact tokens
  // (iPhone 17 / Sony / Phones), identical in EN and AR so the recovery path
  // is the same one-tap query in both languages.
  emptyExample1: "iPhone 17",
  emptyExample2: "Sony",
  emptyExample3: "Phones",
  // FR-1.3 / E6 — the related band under the empty state, and the honest
  // "stores didn't answer" variant (never imply a no-match on an outage).
  relatedNotExactLabel: "Related items — not an exact match",
  relatedChip: "Related",
  // REEA-1247 AC3/AC4/AC5 — the zero-offer recovery surface. The band is
  // relabelled so it never reads as "accessories for a product" that is not on
  // the page; every row names the query term it actually matched, and a
  // foreign-only answer is separated under its own heading instead of being
  // called a Kuwait match.
  youMightAlsoLike: "You might also like",
  closestMatchChip: "Closest match: “{term}”",
  notStockedInKuwait: "Not stocked in Kuwait",
  foreignAlternativesLabel: "Available outside Kuwait",
  // REEA-1450 — the Kuwait-first floor. The foreign-only band below the
  // in-market shelf names the delivery reality instead of letting a Saudi
  // price read as a Kuwait answer; the mixed variant keeps the heading honest
  // when the band carries a non-Saudi market (the per-row market chip names
  // each row's own market either way). The statement renders above the first
  // card only when the query has ZERO in-market cards.
  foreignOnlyBandLabel: "Delivered from Saudi Arabia · customs may apply",
  foreignOnlyBandLabelMixed: "Delivered from abroad · customs may apply",
  foreignOnlyBandAria: "Delivered from Saudi Arabia — not sold in Kuwait",
  foreignOnlyBandAriaMixed: "Delivered from abroad — not sold in Kuwait",
  zeroInMarketStatement: "No Kuwait retailer carries this — showing Saudi prices",
  // REEA-1458 — the same statement on a shelf whose foreign-only cards are not
  // all Saudi storefronts (Egypt-only or a mixed foreign set). It must not keep
  // claiming Saudi prices beside an Egyptian row while the band heading above it
  // already generalises; both lines are chosen by ONE shared detection
  // (`foreignOnlyCardsAreSaudiOnly` in lib/market-tier.ts). The Saudi case keeps
  // the exact AC-1/AC-2 copy above, byte-for-byte.
  zeroInMarketStatementMixed:
    "No Kuwait retailer carries this — showing prices from abroad",
  // REEA-1334 — the zero-exact-match recovery shelf. The header states the
  // honesty contract in one sentence (none carry the exact model), and every
  // card carries the visible stamp plus the payload's own match reason, so a
  // closest match can never read as the exact product.
  recoveryShelfTitle: "None carry this exact model — closest matches",
  notExactMatchStamp: "Not an exact match",
  matchStampVariant: "different variant",
  matchStampSameFamily: "same product family",
  matchStampSameBrand: "same brand",
  matchStampSimilarModel: "similar model",
  matchStampRelated: "similar product",
  // REEA-1709 — the labelled more/similar rail below the primary shelf. It
  // names the category it matched on ("More \u201c{q}\u201d" / "Similar
  // \u201c{q}\u201d \u2014 not an exact match"), carries the count and the store
  // count, and is the rendered home for the candidates the shelf trim used to
  // discard. The basis line is the ONE funnel basis the strip and the rail
  // cite, so the three surfaces publish one definition.
  similarRailMoreTitle: "More \u201c{q}\u201d \u2014 {n} products from {m} stores",
  similarRailNotExactTitle:
    "Similar \u201c{q}\u201d \u2014 not an exact match \u00b7 {n} products from {m} stores",
  similarRailAria: "More products for this search",
  showMoreResults: "Show more",
  showMoreResultsAria: "Show the next {n} results",
  funnelLine: "{candidates} returned \u00b7 {kept} kept in scope \u00b7 {rendered} rendered",
  funnelBasisLabel: "basis: live fan-out notes \u00b7 served page {page}",
  // REEA-1201 (Bet 7A-2) — the honest in-scope count line. The number is the
  // payload's primary-scope card count (never the padded shelf), so the line
  // says "in-scope" and names the query. Arabic carries its own dual/few/other
  // ladder; the English dual/few slots share the plural wording.
  inScopeCountOne: "1 in-scope product for “{q}”",
  inScopeCountDual: "{n} in-scope products for “{q}”",
  inScopeCountFew: "{n} in-scope products for “{q}”",
  inScopeCountMany: "{n} in-scope products for “{q}”",
  // REEA-1261 AC-2 — the exact-model count line. On a brand+model query
  // ("keychron v3 max") the shopper named ONE product, so the line counts the
  // exact-model cards the shelf renders and never a neighbour's padding. When
  // every exact-model card is cross-market only, the line says so instead of
  // letting "1 retailer carries this" read as Kuwait stock.
  exactModelCountOne: "1 retailer carries this exact model",
  exactModelCountDual: "{n} retailers carry this exact model",
  exactModelCountFew: "{n} retailers carry this exact model",
  exactModelCountMany: "{n} retailers carry this exact model",
  exactModelNoneInMarketOne: "1 retailer carries this model · none in {market}",
  exactModelNoneInMarketDual: "{n} retailers carry this model · none in {market}",
  exactModelNoneInMarketFew: "{n} retailers carry this model · none in {market}",
  exactModelNoneInMarketMany: "{n} retailers carry this model · none in {market}",
  // REEA-1201 AC 7b-2 / REEA-1430 — the labelled accessory band. Renamed from
  // "Accessories for this product": on a zero-hero page there is no product to
  // own accessories, so the band states what it actually holds — compatible
  // accessories — and never claims a hero product.
  accessoryBandLabel: "Accessories & compatibility",
  accessoryBandAria: "Accessories & compatibility",
  accessoryChip: "Accessory",
  // REEA-1430 AC-10 — the CEO-approved zero-hero wording names the query. ONE
  // statement per zero-primary shelf: REEA-1492 removed the model-intent
  // accessories clause that repeated the "no exact match" claim inside the
  // same line (served `ps5` stated it twice and read broken). The labelled
  // accessory band below already carries the compatibility claim, so this one
  // sentence owns the no-exact-match statement on every zero-primary shelf.
  zeroHeroSimilarLine: "Showing similar items — no exact match for “{q}”",
  zeroHeroClosest: "Closest match: “{title}”",
  // REEA-1541 AC-2 — the relevance gate found no card of the queried product
  // type, so the line states that instead of naming a product that only
  // shared a token (a tin of popcorn under a microwave query).
  zeroHeroNoSameCategory: "No same-category match.",
  zeroHeroAria: "No exact match",
  // REEA-1201 AC 7b-3 — thin-shelf honesty: every card has one in-market
  // retailer, so the page says no cross-retailer match was found.
  thinShelfLine:
    "No cross-retailer match was found for “{q}” — showing single-retailer offers.",
  // FR-2.1 — the primary section's own DOM landmark, so the two-section
  // separation is machine-checkable (distinct section role/heading).
  primaryResultsAria: "Primary results",
  emptyUnavailable:
    "The stores didn't answer this time — results are temporarily unavailable. Please try again shortly.",
  // REEA-1096 D11 — when collection failed there is no match to claim: the
  // outage gets its own heading instead of "No match found" plus the outage
  // line in the same card.
  emptyUnavailableTitle: "The stores didn’t answer this time",
  // REEA-332: the one hint line under the count heading when the answer is empty.
  emptyHint: "No matches — try a shorter phrase.",
  // REEA-437 AC-2: the empty state names the query forms the live run tried.
  triedForms: "We searched “{tries}”.",
  resultsOne: "result",
  resultsMany: "results",
  resultsForWord: "for",
  allProducts: "all products",
  heroLead: "Find the real",
  heroAccent: "best price",
  heroTail: ".",
  heroSub:
    "Prices, coupons and stock, collected live from every retailer the moment you open a product — compared honestly, never from a stale snapshot.",
  heroCaption:
    "Live collection starts as soon as you pick a product — first offers usually land within half a second, and every price shows when it was collected and by whom.",
  allOffersLead: "← All offers for this product",
  aboutTitle: "About Reemco",
  aboutWhatLabel: "WHAT WE DO",
  aboutWhatBody:
    "Reemco is a price-comparison site for shopping in Kuwait. Search one product and see its price, stock, coupons and cheaper alternatives across retailers in one list. Kuwait-first; KSA and Egypt as secondary.",
  aboutWhoLabel: "WHO WE COMPARE",
  // REEA-468 G4 — the About list IS the live adapter roster: derived from the
  // shared COVERAGE_ORDER (pinned to COLLECTORS by live-search.test.ts) so it
  // equals the merchants that actually answer result pages, and a new adapter
  // batch cannot leave this string behind again.
  aboutWhoBody: `${COVERAGE_ORDER.join(" · ")}.`,
  aboutFreshLabel: "HOW FRESH PRICES ARE",
  aboutFreshBody:
    "Offers are fetched live from each retailer the moment you search, not from a stale snapshot. Every result shows when its price was collected.",
  privacyTitle: "Privacy",
  privacyLead: "In plain language: what Reemco records, and why.",
  privacyRecordLabel: "WHAT WE RECORD",
  privacyRecordBody:
    "Which product was searched, which offers were opened, and which retailer link was clicked. Records are anonymous counts and click-outs — no names, no personal profiles.",
  privacyWhyLabel: "WHY",
  privacyWhyBody:
    "It tells us which searches return good matches and where our results need fixing.",
  privacyLeaveLabel: "WHEN YOU LEAVE",
  privacyLeaveBody:
    "Clicking through opens the retailer's own site. From that click on, the retailer's own privacy policy applies.",
  contactTitle: "Contact",
  contactLead: "Questions, corrections, or a retailer we should add? Email us.",
  contactReply: "We aim to reply within one business day.",
  contactInclude: "Include the product name and the retailer you saw.",
  // REEA-400 — per-query results-page metadata: the title carries the query so
  // each query becomes its own indexed landing surface. {q} query, {country}
  // resolved market label; empty queries substitute allProducts for {q}.
  metaTitle: "{q} prices in {country} - Reemco",
  metaDescription:
    "Compare live prices, coupons and stock for {q} across retailers in {country}. Offers are collected the moment you search — best effective price wins.",
  // REEA-1168 — Product/Offer JSON-LD copy. {title} product, {country} market,
  // {n} fresh offers, {price}/{cur} cheapest claimable offer. The EN name is
  // the retailer's own product title; the AR name carries the localized
  // "prices in <market>" phrase so the Arabic page emits Arabic structured
  // data instead of an English-only name.
  jsonLdProductName: "{title}",
  jsonLdProductDescription:
    "Live prices for {title} in {country}: {n} retailer offers, starting at {price} {cur}.",
  jsonLdProductDescriptionOne:
    "Live prices for {title} in {country}: 1 retailer offer, starting at {price} {cur}.",
  // REEA-1189 — per-product page metadata. {title} product, {country} market.
  productMetaTitle: "{title} prices in {country} - Reemco",
  productMetaDescription:
    "Compare live prices, stock and retailer offers for {title} in {country}. Offers are collected the moment the page loads.",
  // REEA-1069 — Direction A "Shelf" chrome (design pack REEA-1055).
  brandHomeAria: "Reemco home",
  wordmark: "reemco",
  navCompare: "Compare",
  navDeals: "Deals",
  priceSpread: "Price range",
  primaryNav: "Primary",
  navCategories: "Categories",
  kicker: "MIZAN · THE CALIBRATED MARKET",
  datelineLive: "LIVE",
  colophonCompare: "Compare",
  colophonShop: "Shop",
  colophonCompany: "Company",
  colophonHelp: "Help",
  colophonLanguage: "Language",
  colophonCoverage: "Coverage",
  legalLine: "© 2026 REEMCO · PRICES IN KWD",
  menuLabel: "Menu",
  menuClose: "Close menu",
  menuHowCompare: "How we compare",
  toggleAriaTo: "Switch language to {lang}",
  // REEA-1159 — the theme control's accessible name is the STATE ("Dark mode"
  // + aria-pressed), not the action, so a screen reader announces "Dark mode,
  // toggle button, pressed / not pressed" instead of a label that flips under
  // the user. The action hint rides `title` for sighted hover.
  themeLabel: "Dark mode",
  themeLightLabel: "Light mode",
  themeToggleTo: "Switch to {theme} theme",
  themeLight: "light",
  themeDark: "dark",
  filterAria: "Filters and market",
  // REEA-1350 / Mizan §3.15 — the skip link is the first focusable element.
  skipToResults: "Skip to results",
  filterSaudi: "Saudi",
  // REEA-1364 — 1280 rail chrome (results FILTERS/LIVE COLLECTION, product
  // collection log). EN and AR keep the same shape, so the table stays typed.
  railFilters: "Filters",
  railLiveCollection: "Live collection",
  railAnswered: "{n}/{total} answered",
  railCollecting: "{n} collecting",
  railNoResponse: "{n} no response",
  railEmptyAnswer: "{n} answered, no offers",
  railPartial: "Partial",
  railNote: "Counts come from this run's own retailer fan-out.",
  railDisclosure: "How coverage is counted",
  railDisclosureBody: "A retailer counts as answered only when its adapter returned at least one kept offer during this live run. No response means it errored, timed out or missed the completion budget.",
  collectionLogHeading: "Collection log",
  /* REEA-1773 — accessible name for the PDP's one quiet provenance line. */
  productProvenanceAria: "Prices and stores",
  collectionAutoCheck: "Auto-check in 30s · {n} of {total} answered",
  resultsHeading: "{q} prices in {country}",
  resultsHeadingAll: "All products prices in {country}",
  /* REEA-1773 — ONE quiet provenance line for every shopper surface, replacing
     the counters, PARTIAL stamps and coverage explanations. {stores} is a
     pluralised store phrase from storesNoun(), {age} a humanised duration
     ("2 h ago"). */
  storesLine: "Prices from {stores} · updated {age}",
  resultsSubline: "{n} {unit} for “{q}”",
  productsWord: "products",
  retailerOffersWord: "retailer offers",
  legendSummary: "How we check prices",
  statusLegendAria: "Status legend",
  /* REEA-1719 item 1 AC5 — the coverage block is one plain line + a Details
     disclosure; the warning styling is reserved for a FAILED run. */
  coverageDetails: "Details",
  coverageSummary: "{answered} of {total} stores answered",
  coverageSummaryFailed: "{failed} of {total} stores failed",
  offerStatusAria: "Verification status",
  statusVerified: "Verified",
  // REEA-1359 (Mizan Warm §3.4) — the offer-row status cell: green dot + 12px
  // "Live hh:mm", sentence case, never a filled lime chip.
  statusLive: "Live",
  statusUnverified: "Needs verification",
  statusStale: "Stale",
  statusVerifiedTip: "Cross-checked against the retailer’s live page during this collection run.",
  statusUnverifiedTip: "Collected from the retailer, not yet cross-checked. Treat as indicative.",
  statusStaleTip: "Collected more than 24 hours ago. Re-check before you buy.",
  savingsBaseline: "vs {x} listed price",
  bestEffectiveLabel: "best effective price",
  /* REEA-1359 / Mizan §3.3 item 4 — the ledger entry's best-price block label
     is 8px mono and explicitly names the effective figure. */
  bestEffectivePriceLabel: "Best effective price",
  /* REEA-1417 — the qualified label while a must-carry retailer is missing:
     a market-wide "best" claim is unverifiable when Xcite/Jarir/Eureka/Sultan
     Center did not answer, so the card names the responding population. */
  bestPriceAmongResponding: "Best price",
  /* REEA-1359 / Mizan §3.3 item 4 — the delta between this entry's best
     effective price and its next-cheapest offer, 9px mono. */
  priceDeltaBelowNext: "↓ {x} below next best",
  /* REEA-1359 / Mizan §3.3 — the ledger's list label (the <ol> carries rank). */
  searchResultsAria: "Search results",
  /* REEA-1359 / Mizan §3.4 — each entry's offer list label. */
  offersForAria: "Offers for {x}",
  /* REEA-1359 / Mizan §4.2 — the 64px collection strip. */
  collectionAnswered: "{n}/{total} ANSWERED",
  collectionCollecting: "{n} COLLECTING",
  collectionNoResponse: "{n} NO RESPONSE",
  collectionPartial: "PARTIAL",
  collectionAllAnswered: "ALL {total} ANSWERED · {time}",
  collectionNote: "Rows arrive as retailers answer. No price is guessed.",
  /* REEA-1689 — the last-good shelf stamp: the collection could not answer in
     this window, so the page shows the last stored shelf, PARTIAL, with its
     own collection time and age and the lanes that did not answer. {time} is
     Kuwait HH:MM, {age} a duration ("3h ago"), {names} retailer names. */
  partialShelfTitle: "PARTIAL",
  partialShelfBody: "Showing the last prices we collected at {time} ({age}). This window could not refresh them.",
  partialShelfMissing: "Didn't answer: {names}.",
  partialShelfCheckAgain: "Check again",
  /* REEA-1447 / REEA-1417 — the named-miss line above the ledger: a
     must-carry or zero-success retailer that answered nothing on this serve.
     At most two names are printed, then "and N more". */
  mustCarryMissOne: "{x} didn't answer — its prices may be missing",
  mustCarryMissMany: "{names} didn't answer — their prices may be missing",
  mustCarryMissMore: "{n} more",
  /* REEA-1359 / Mizan §4.2 — 375 search row + Filters sheet. */
  sortBestEffective: "SORT · BEST EFFECTIVE",
  filtersTrigger: "Filters ({n})",
  filtersSheetTitle: "Filters",
  filtersSheetApply: "Apply",
  filtersSheetStock: "In stock only",
  filtersSheetRefresh: "Refresh live prices",
  searchRowAria: "Search the market",
  // REEA-1142 — market scope on the live offer set: a cross-market listing
  // names its market on the row ("Saudi price · ≈KD X") and the headline is
  // the selected market's cheapest offer, or the honest no-local-offer line.
  marketPrice: "{market} price",
  marketStock: "{market} stock",
  crossMarketHeadline: "No {market} offer · {marketOther} price from {price}",
  /* REEA-1217 — the interim headline: while the selected market's batch may
     still land, the card cannot claim there is NO local offer. It states the
     foreign price it actually holds and lets the checking state carry the
     uncertainty; the settled form above is used only once the batch answered. */
  crossMarketHeadlinePending: "{marketOther} price from {price}",
  crossMarketLead: "{market} price {price}",
  crossMarketCaveat: "Delivery from {market} · customs may apply",
  checkedLead: "Checked",
  checkedJustNow: "Checked just now",
  offerGo: "Go",
  offerGoTo: "Go to {x}",
  offersTableTitle: "All offers",
  /* REEA-1192 — the pending skeleton has no count yet, so it must not print
     the `{n}` placeholder as an ellipsis ("All offers · … retailers"). */
  offersTableTitlePending: "All offers",
  /* REEA-1096 D6 — the capped shelf card points at the full live offer set on
     the product page; the disclosure carries the blocks outside the accepted
     card anatomy. */
  viewAllOffers: "View all {n} offers",
  cardMoreDetails: "Coupons, accessories & details",
  offersTableAria: "All offers by retailer",
  tableRetailer: "Retailer",
  tablePrice: "Price",
  tableStock: "Stock",
  tableStatus: "Status",
  tableChecked: "Checked",
  productCollected: "Collected live {age} · {n} retailers answered",
  productCollectedOne: "Collected live {age} · 1 retailer answered",
  productRetailersAnswered: "{n} retailers answered",
  /* REEA-1360 — the product surface's Mizan grammar (spec §3.6/§3.8/§3.9/
     §3.11/§4.3). Every string is a literal, resolved server-side and passed
     down, so EN/AR never diverge at render time. */
  bestEffectivePrice: "Best effective price",
  bestFinePrint: "Prices collected live at query time.",
  belowNextBest: "below next best",
  imageVia: "Photo from {x}",
  noImageFromRetailer: "No image from retailer",
  bestLivePrice: "Best live price",
  collectingLiveOffers: "Collecting live offers",
  answeredOf: "{n} of {m} answered",
  autoCheckIn30s: "Auto-check in 30s",
  collectionLog: "Collection log",
  logAnswered: "Answered",
  logNoAnswer: "No answer",
  logCollecting: "Collecting",
  couponHeading: "Coupon · {x}",
  couponsGroup: "Coupons ({n})",
  couponCopy: "Copy code",
  couponCopyAria: "Copy coupon code {x}",
  couponCopied: "Copied",
  couponCopiedAnnounce: "Copied coupon code {x}",
  couponExpired: "Expired",
  couponUnverified: "Code not confirmed by retailer",
  couponExpires: "Ends {x}",
  lowestLiveOffer: "Lowest price",
  collectingCta: "Collecting…",
  couponApplied: "{x} coupon applied at checkout",
  homeRetailersTitle: "Retailers collecting now",
  homeLiveNote: "live per-query collection · last answer {age}",
  retailerLive: "live",
  retailerNoResponse: "no response",
  retailersMore: "+{n} more checked",
  // REEA-1358 H-05 — the 375 cell is 107px after the Warm v1 margin, so the
  // summary cell names only the count; its status label carries "checked".
  retailersMoreShort: "+{n} more",
  homeDropsTitle: "Price drops right now",
  homeDropsNote: "Live · updated in the last minute",
  homeAllDrops: "All price drops",
  homeDropsEmptyTitle: "No price drops in the last hour",
  homeDropsEmptyNote:
    "We checked every retailer live just now. Nothing moved yet — the next collection runs when you open a product.",
  dropLower: "lower than its listed price",
  // REEA-1358 H-06 — the 8px mono delta on the 72px drop row (target sheet
  // wording: "below listed").
  dropBelowListed: "below listed",
  // REEA-1358 H-06 — descriptive alt for the 72px drop thumb (REEA-1287 §4).
  productImageAlt: "{x} — product image",
  homeCategoriesTitle: "Browse by category",
  catPhones: "Phones",
  catLaptops: "Laptops",
  catHomeKitchen: "Home & kitchen",
  catAudio: "Audio",
  homeMethodTitle: "How the price you see is chosen",
  homeMethodBody:
    "We collect every retailer offer live, apply coupons that work at checkout, and rank by the price you actually pay. The best effective price always wins — no paid placement.",
  trustBest: "Best effective price ranks first, always",
  trustCoupons: "Coupons applied before ranking",
  trustProvenance: "Every price shows when it was collected and by whom",
  trustAffiliate: "Affiliate commission never changes the order",
  homeModuleLoading: "Checking retailers live…",
  homeModuleNoResponse: "No retailer answered just now.",
  homeChecked: "Checked",
  homePartialNote: "Some retailers are still answering — showing the live prices that arrived.",
  emptyRetailersAsked: "We asked every retailer just now.",
  errorRetailersTitle: "We couldn’t reach the retailers",
  errorRetailersBody:
    "No prices are being shown rather than showing a stale snapshot. Try again in a moment.",
  tryAgain: "Try again",
  footerHowCompare: "How we compare",
  marketLine: "Kuwait · prices in KWD",
  // REEA-448 G1: home-page chrome pair. The results templates localize through
  // buildResultsMeta; the home pair rides the same table so the ar session no
  // longer keeps the English <title>/description under lang="ar".
  homeTitle: "Reemco Price Compare",
  homeDescription:
    "Prices, coupons and stock, compared honestly across retailers.",
  // REEA-1335 — server-rendered share-preview copy. One contract for the
  // og:/twitter: tags and the /api/og card: an amount is asserted only when
  // the painted shelf holds a live offer; a pending shelf says so instead.
  // AR keeps the amount in an LTR isolate (U+2066/U+2069) followed by د.ك.
  ogSiteName: "Reemco",
  ogTitleWithPrice: "{title} — {price} · Reemco",
  ogTitlePending: "{title} · Reemco",
  ogDescription:
    "{n} retailers compared in Kuwait · {age} · prices from {min} to {max}",
  ogDescriptionOne: "1 retailer compared in Kuwait · {age}",
  ogDescriptionNoSpread: "{n} retailers compared in Kuwait · {age}",
  ogCollecting: "Collecting live prices",
  ogImageAlt: "{title} — live prices in Kuwait",
  ogImageBestLabel: "Best effective price",
  ogImageRetailers: "{n} retailers compared in Kuwait",
  ogImageRetailersOne: "1 retailer compared in Kuwait",
  ogImageSpread: "Price spread",
  ogImageMarket: "KUWAIT · KWD",
  ogImagePending: "Collecting live prices",
};

/** The AR dictionary is checked against the EN shape at compile time. */
const ar: typeof en = {
  toggleLabel: "English",
  toggleAria: "تبديل اللغة",
  searchPlaceholder: "ابحث عن منتج…",
  searchLabel: "ابحث عن منتج",
  searchMarketLabel: "ابحث في السوق",
  searchButton: "بحث",
  refresh: "تحديث",
  footerAbout: "عن ريمكو",
  footerPrivacy: "الخصوصية",
  footerContact: "اتصل بنا",
  footerNav: "تذييل الصفحة",
  footerTagline: "أسعار الكويت، جنبًا إلى جنب.",
  footerLegal: "© 2026 ريمكو · الأسعار بالدينار الكويتي بثلاث خانات عشرية.",
  footerPriceDrops: "انخفاضات الأسعار",
  footerDisclosure: "الأسعار من متاجر كويتية وتُحدَّث وفق جدول منتظم.",
  filterCountryAria: "تصفية العروض حسب البلد",
  filterAll: "الكل",
  countryKW: "الكويت",
  countrySA: "السعودية",
  countryEG: "مصر",
  showOutOfStock: "إظهار العناصر غير المتوفرة",
  inStock: "متوفر",
  outOfStock: "غير متوفر",
  bestPrice: "أفضل سعر",
  // REEA-835 — AR side of the lead-card checking state (EN: "Checking Kuwait
  // stores…"). Pure Arabic renders correctly under the RTL chrome; the
  // ellipsis trails the sentence in the locale's own script.
  kuwaitChecking: "نتحقق من متاجر الكويت…",
  // REEA-1246 AC2 — AR side of the price-reference label (EN above).
  priceReference: "غير متوفر — سعر مرجعي",
  // REEA-1246 AC1 — AR side of the provisional first-paint label (EN above).
  pdpProvisional: "جارٍ فحص متاجر أخرى — سعر مبدئي",
  // REEA-1322 AC5 — AR side of the degraded-seed label (EN above).
  pdpDegradedSeed:
    "لم يستجب المتاجر هذه المرة — نعرض الأسعار التي وصلت من بحثك. أعد المحاولة للتحقق مرة أخرى.",
  lowestListed: "أقل سعر معروض",
  // REEA-963 — AR side of the sanity warning affordance (EN above). The badge
  // stays short; the per-reason sentences ride the title attribute.
  priceVerifyBadge: "السعر يحتاج إلى تحقق",
  // REEA-1178 AC3 — AR side of the possible-mismatch marker.
  mismatchBadge: "احتمال عدم تطابق",
  mismatchBucket: "احتمال عدم تطابق ({n})",
  mismatchBucketAria: "عروض احتمال عدم التطابق لـ {x}",
  priceUnavailable: "السعر غير متوفر",
  verifyOutlier: "هذا الرقم بعيد عن السعر المعتاد لهذا البحث، لذا قد لا يكون قابلًا للمقارنة.",
  verifyCurrency: "لم نتمكن من التحقق من عملة هذا العرض، لذا قد يكون الرقم غير دقيق.",
  verifyNoPrice: "لم يوفر المتجر سعرًا صالحًا لهذا العرض.",
  saveLead: "وفّر",
  effectiveLead: "السعر بعد الخصم",
  effectiveTail: "بالكوبون",
  couponLead: "كوبون",
  // REEA-760 — AR side of the coupon honesty line, verbatim per spec §5.
  couponAutoNote: "تُطبَّق تلقائيًا عند الدفع",
  couponViaLead: "من",
  couponEffectiveLead: "بعد الخصم",
  compositionListed: "المعلن",
  compositionListedOnly: "المعلن {listed} · السعر النهائي يظهر عند الدفع",
  compositionMath: "المعلن {listed} − {discount} = تدفع {effective}",
  couponAppliedAtCheckout: "كوبون {x} خصم عند الدفع",
  couponUpTo: "حتى {x} خصمًا عند الدفع",
  // REEA-1466 AC-4 — AR counterpart of the coupon fetch/stale stamp.
  couponChecked: "تم التحقق {x}",
  couponStaleChecked: "قديم · تم التحقق {x}",
  couponSourceLead: "المصدر",
  // REEA-540 Bet A — AR counterpart of the results-card confidence pair.
  seenRecentlyLead: "شوهد مؤخرًا:",
  seenRecentlyWindow: "آخر 14 يومًا",
  // REEA-1167 — AR counterpart of the single-observation line.
  firstSeenLead: "شوهد لأول مرة:",
  viewAtLead: "افتح لدى",
  goToStore: "إلى المتجر",
  // REEA-930 — AR CTA pair (see the EN block for the composition rules).
  ctaCheckedLead: "تم التحقق",
  ageSec: "قبل {n}ث",
  ageMin: "قبل {n}د",
  ageHour: "قبل {n}س",
  ageDay: "قبل {n}ي",
  ctaBestLead: "أفضل سعر فعلي",
  ctaArrow: "←",
  pricesSectionAria: "الأسعار والتوافر حسب المتجر",
  pricesHeading: "أسعار المتاجر · دون التوصيل",
  colourOptionsAria: "خيارات اللون",
  variationsLabel: "الخيارات",
  // REEA-836 AC3 — disclosure label above the untouched retailer title string.
  originalTitleLabel: "العنوان الأصلي من المتجر",
  alternativesLabel: "بدائل",
  pairsWithLabel: "إكسسوارات مقترحة",
  devicesLabel: "أجهزة",
  accessoriesLabel: "ملحقات",
  retailersOne: "متجر",
  retailersMany: "متاجر",
  fromWord: "ابتداءً من",
  offerOne: "عرض",
  offerMany: "عروض",
  storesWord: "متاجر",
  timedOut: "انتهت المهلة",
  failedLabel: "فشل",
  retry: "إعادة المحاولة",
  retryCollection: "أعد المحاولة",
  collectNow: "ابدأ الجمع",
  collectAgain: "اجمع من جديد",
  startingLive: "جارٍ بدء الجمع المباشر…",
  idleLive: "الجمع المباشر غير نشط.",
  liveCollectionAria: "جمع الأسعار المباشر",
  collectingAria: "جمع العروض المباشرة",
  liveStamp: "مباشر",
  checkingStores: "جارٍ التحقق من المتاجر…",
  checkingStore: "جارٍ التحقق من {x}…",
  collectionComplete: "اكتمل الجمع",
  collectionFailed: "تعذّر جمع الأسعار",
  pricesInLead: "الأسعار بعملة",
  pricesInTail: "، والجمع خاص بهذا المنتج فقط.",
  viewAtRetailer: "افتح لدى المتجر ←",
  cachedLead: "نسخة مخزَّنة — حُدِّثت عند",
  showingCachedLead: "نعرض آخر النتائج المخزَّنة — جُمعت",
  staleNote: "(قديمة)",
  liveResultsLead: "نتائج مباشرة · جُمعت",
  collectedWord: "جُمعت",
  dateUnknown: "وقت غير معروف",
  justNow: "الآن",
  liveWord: "مباشر",
  cachedWord: "مخزَّن",
  updatedWord: "حُدِّث",
  freshUpdatedMinutes: "حُدِّث قبل {n} دقيقة",
  freshUpdatedMinute: "حُدِّث قبل دقيقة",
  freshJustNow: "حُدِّث الآن",
  freshUnknown: "تاريخ التحديث غير معروف",
  staleSuffix: " · قد يكون غير محدَّث",
  staleTitle: "آخر تحقق قبل أكثر من 7 أيام — قد يكون السعر غير محدَّث.",
  copyLabel: "نسخ",
  copyAriaLead: "انسخ رمز الخصم",
  // REEA-541 Bet B: same share-summary slots as EN, one layout for both locales.
  shareSummaryAria: "انسخ ملخص مقارنة الأسعار",
  shareBestNowLead: "أفضل سعر الآن",
  shareVerifiedWord: "تم التحقق",
  // REEA-1255 — AR side of the WhatsApp share, pinned by the REEA-1257 spec §5.
  shareWaAriaCard: "شارك عبر واتساب",
  shareWaAriaPdp: "شارك هذه المقارنة عبر واتساب",
  shareWaLabel: "واتساب",
  shareWaTitle: "شارك عبر واتساب",
  shareWaCopied: "تم النسخ",
  shareWaCopiedAnnounce: "تم النسخ — الصق الرسالة في واتساب",
  shareWaCopyFailed: "انسخ هذه الرسالة",
  shareWaLoadingAria: "شارك عند تحميل الأسعار",
  shareWaLead: "مقارنة أسعار في الكويت",
  shareWaLink: "المقارنة المباشرة:",
  shareWaNotStocked: "غير متوفر في الكويت حالياً. قارن البدائل:",
  // REEA-1361 — AR side of the Mizan §3.10 share sheet (title, rows, note,
  // copy confirmation). The LIVE LINK marker is Arabic text, not uppercased.
  shareMenuAria: "مشاركة",
  shareSheetTitle: "شارك هذه المقارنة",
  shareRowNative: "مشاركة…",
  shareRowCopy: "انسخ الرابط",
  shareRowWhatsApp: "واتساب",
  shareRowX: "X",
  shareLiveLink: "رابط مباشر",
  shareNote: "الروابط المشاركة تُفتح بجمع مباشر جديد.",
  shareCopiedToast: "تم نسخ الرابط. تبقى الأسعار مباشرة على الرابط.",
  shareCopyFailed: "تعذّر النسخ — حدّد الرابط وانسخه يدوياً.",
  shareClose: "إغلاق",
  couponMoreSuffix: "أخرى",
  // REEA-1466 AC-4c — AR counterpart: no placeholder on a coupon-less card.
  errorTitle: "حدث خطأ ما",
  errorBody:
    "تعذّر إكمال تحميل هذه الصفحة. تحقق من اتصالك ثم أعد المحاولة — سيبقى بحثك كما هو.",
  errorBodyShort: "تعذّر تحميل النتائج. تحقق من اتصالك ثم أعد المحاولة.",
  notFoundTitle: "الصفحة غير موجودة",
  notFoundBody: "الصفحة التي تبحث عنها غير موجودة. جرّب إحدى عمليات البحث هذه:",
  // REEA-1362 — AR side of the empty-search state (Mizan §3.13), authored not
  // translated word-for-word: the kicker names the live check, the heading
  // echoes the shopper's query, and the copy promises no invented results.
  emptyKicker: "لا مطابقة",
  retailerCountOne: "متجر واحد",
  retailerCountTwo: "متجرين",
  retailerCountMany: "{n} متجرًا",
  retailerCountFew: "{n} متاجر",
  emptyTitle: "لا شيء يطابق «{q}».",
  emptyBody:
    "جرّب اسمًا أقصر أو رقم موديل أو فئة. نحن لا نخترع نتائج لملء الصفحة.",
  // REEA-1362 — AR state-library copy. Counts stay Latin digits (the shipped
  // mono grammar); the words are Arabic so the strip reads as designed RTL.
  collectionHeading: "جارٍ جمع العروض المباشرة",
  collectionCounting: "{answered} / {total} استجاب · جارٍ الجمع",
  collectionStores: "{total} متجر",
  collectionNoOffers: "{n} بلا عروض",
  collectionCompleteMixed:
    "{total} تم التحقق · {answered} استجاب · {noResponse} بلا رد · {time}",
  collectionCompleteMixedOffers:
    "{total} تم التحقق · {answered} استجاب · {noOffers} بلا عروض · {noResponse} بلا رد · {time}",
  collectionCompleteZero:
    "{answered} / {total} استجاب · {noOffers} بلا عروض · {noResponse} بلا رد · {time}",
  collectionCompleteMissed:
    "{total} تم التحقق · {answered} استجاب · {noResponse} بلا رد · {missed} لم يرد · {time}",
  collectionCompleteMissedOffers:
    "{total} تم التحقق · {answered} استجاب · {noOffers} بلا عروض · {noResponse} بلا رد · {missed} لم يرد · {time}",
  collectionStopped: "نعرض ما وصل · {time}",
  stopWaiting: "إيقاف الانتظار",
  collectingRow: "قيد الجمع",
  waitingRow: "في الانتظار…",
  degradedTitle: "لم يستجب أي متجر هذه المرة",
  degradedCopy:
    "تحققنا من {n} متجرًا عند {time}. لا نعرض شيئًا بدلًا من سعر قديم.",
  retryLiveCheck: "أعد التحقق المباشر",
  retrying: "جارٍ إعادة المحاولة…",
  seeHowWeCompare: "كيف نقارن",
  staleBestLabel: "أفضل سعر متاح · قديم",
  // REEA-1218 AC-3 — the explicit Arabic substitution line, e.g.
  // «بحثنا عن washing machine بدلًا من غسالة».
  aliasSubstitution: "بحثنا عن {alias} بدلًا من «{query}».",
  // REEA-1270 (Bet 3) AC R-2 — the AR side of the near-miss correction line:
  // the spelling the shelf actually searched is named, never substituted
  // silently. `{to}` is the corrected dispatch spelling.
  nearMissCorrection: "عرض النتائج لـ «{to}»",
  // REEA-1114 AC1/AC2 — AR side of the filter-aware empty state. The title
  // follows the AC template "N نتيجة مخفية بسبب <filter>"; the unit is the
  // shipped plural pair so 2+ reads naturally (نتائج).
  // REEA-1267 F-1 — Arabic one-line escape; the action is the sentence tail.
  hiddenEscapeLine: "{n} {unit} مخفية بسبب {filter}",
  hiddenEscapeAction: "أظهر الكل",
  emptyHiddenTitle: "{n} {unit} مخفية بسبب {filter}",
  matchOne: "نتيجة",
  matchMany: "نتائج",
  emptyHiddenBody:
    "وجدناها في النتائج الحية التي جلبناها الآن — فلتر {filter} يخفيها. يبقى بحثك كما هو.",
  emptyShowOutOfStock: "أظهر غير المتوفر",
  emptyShowAllCountries: "أظهر كل الدول",
  chipHiddenWord: "مخفية",
  chipHiddenAria: "{n} مخفية بسبب هذا الفلتر",
  emptyExample1: "iPhone 17",
  emptyExample2: "Sony",
  emptyExample3: "Phones",
  relatedNotExactLabel: "عناصر ذات صلة — ليست مطابقة تامة",
  relatedChip: "ذات صلة",
  // REEA-1247 AC3/AC4/AC5 — the AR side of the zero-offer recovery surface.
  youMightAlsoLike: "قد يعجبك أيضًا",
  closestMatchChip: "أقرب مطابقة: «{term}»",
  notStockedInKuwait: "غير متوفر في الكويت",
  foreignAlternativesLabel: "متوفر خارج الكويت",
  // REEA-1450 — the AR side of the Kuwait-first floor: the foreign-only band
  // heading and the zero-in-market statement. Faithful to the EN sentence (the
  // band names Saudi delivery and customs), never a transliteration.
  foreignOnlyBandLabel: "يُشحن من السعودية · قد تُطبَّق رسوم جمركية",
  foreignOnlyBandLabelMixed: "يُشحن من خارج الكويت · قد تُطبَّق رسوم جمركية",
  foreignOnlyBandAria: "يُشحن من السعودية — غير متوفر في الكويت",
  foreignOnlyBandAriaMixed: "يُشحن من خارج الكويت — غير متوفر في الكويت",
  zeroInMarketStatement: "لا يوجد متجر كويتي يوفّر هذا — نعرض أسعار السعودية",
  // REEA-1458 — the AR side of the mixed-market statement: the shelf's
  // foreign-only cards are Egypt-only or a mix of foreign markets, so the
  // sentence names prices "from abroad" instead of Saudi prices. Faithful to
  // the EN variant, never a transliteration.
  zeroInMarketStatementMixed:
    "لا يوجد متجر كويتي يوفّر هذا — نعرض أسعارًا من خارج الكويت",
  // REEA-1334 — the AR side of the zero-exact-match recovery shelf.
  recoveryShelfTitle: "لا يوجد من يوفّر هذا الطراز بالتحديد — أقرب المطابقات",
  notExactMatchStamp: "ليست مطابقة تامة",
  matchStampVariant: "نسخة مختلفة",
  matchStampSameFamily: "عائلة المنتج نفسها",
  matchStampSameBrand: "العلامة التجارية نفسها",
  matchStampSimilarModel: "طراز مشابه",
  matchStampRelated: "منتج مشابه",
  // REEA-1709 — the AR side of the labelled more/similar rail. It names the
  // category it matched on and states the "not an exact match" honesty only
  // when the exact-match gate rejected the candidates.
  similarRailMoreTitle: "المزيد من \u00ab{q}\u00bb \u2014 {n} منتجات من {m} متاجر",
  similarRailNotExactTitle:
    "منتجات مشابهة ل\u0640\u00ab{q}\u00bb \u2014 ليست مطابقة تامة \u00b7 {n} منتجات من {m} متاجر",
  similarRailAria: "المزيد من المنتجات لهذا البحث",
  showMoreResults: "عرض المزيد",
  showMoreResultsAria: "عرض الـ{n} نتيجة التالية",
  funnelLine: "{candidates} مُرجَعة \u00b7 {kept} محتفظ بها ضمن النطاق \u00b7 {rendered} معروضة",
  funnelBasisLabel: "الأساس: ملاحظات الجلب الحي \u00b7 الصفحة {page}",
  // REEA-1201 (Bet 7A-2) — Arabic plural ladder for the honest count line.
  inScopeCountOne: "منتج واحد ضمن نطاق البحث عن «{q}»",
  inScopeCountDual: "منتجان ضمن نطاق البحث عن «{q}»",
  inScopeCountFew: "{n} منتجات ضمن نطاق البحث عن «{q}»",
  inScopeCountMany: "{n} منتجًا ضمن نطاق البحث عن «{q}»",
  // REEA-1261 AC-2 — the Arabic exact-model ladder.
  exactModelCountOne: "متجر واحد يبيع هذا الموديل بالضبط",
  exactModelCountDual: "متجران يبيعان هذا الموديل بالضبط",
  exactModelCountFew: "{n} متاجر تبيع هذا الموديل بالضبط",
  exactModelCountMany: "{n} متجرًا يبيع هذا الموديل بالضبط",
  exactModelNoneInMarketOne: "متجر واحد يبيع هذا الموديل · لا يوجد عرض في {market}",
  exactModelNoneInMarketDual: "متجران يبيعان هذا الموديل · لا يوجد عرض في {market}",
  exactModelNoneInMarketFew: "{n} متاجر تبيع هذا الموديل · لا يوجد عرض في {market}",
  exactModelNoneInMarketMany: "{n} متجرًا يبيع هذا الموديل · لا يوجد عرض في {market}",
  accessoryBandLabel: "الملحقات والتوافق",
  accessoryBandAria: "الملحقات والتوافق",
  accessoryChip: "ملحق",
  // REEA-1430 AC-10/AC-11 — the Arabic zero-hero wording names the query (one
  // statement per zero-primary shelf, REEA-1492). Translated, not an English
  // leak (AC-6); the query and closest-match title stay bidi-isolated at the
  // call site so the sentence keeps its RTL order.
  zeroHeroSimilarLine: "نعرض عناصر مشابهة — لا يوجد مطابق تام لـ«{q}»",
  zeroHeroClosest: "أقرب مطابقة: «{title}»",
  // REEA-1541 AC-2 — the Arabic side of the relevance gate's no-type verdict.
  zeroHeroNoSameCategory: "لا توجد مطابقة من نفس الفئة.",
  zeroHeroAria: "لا يوجد مطابق تام",
  thinShelfLine:
    "لم نجد مطابقة عبر أكثر من متجر لـ«{q}» — نعرض عروض متجر واحد.",
  primaryResultsAria: "النتائج الأساسية",
  emptyUnavailable:
    "لم تستجب المتاجر هذه المرة — النتائج غير متوفرة مؤقتًا. حاول مرة أخرى بعد قليل.",
  emptyUnavailableTitle: "لم تستجب المتاجر هذه المرة",
  emptyHint: "لا توجد نتائج — جرّب عبارة أقصر.",
  // REEA-437 AC-2: empty state lists the search forms tried live.
  triedForms: "بحثنا في: {tries}.",
  resultsOne: "نتيجة",
  resultsMany: "نتائج",
  resultsForWord: "عن",
  allProducts: "كل المنتجات",
  heroLead: "اعثر على",
  heroAccent: "أفضل سعر",
  heroTail: ".",
  heroSub:
    "الأسعار والكوبونات وحالة التوافر تُجمع مباشرة من كل متجر لحظة فتح المنتج — مقارنة نزيهة، دون اعتماد على لقطات قديمة.",
  heroCaption:
    "يبدأ الجمع المباشر فور اختيار منتجك — تصل أولى العروض عادة خلال ثانية واحدة، ويعرض كل سعر وقت جمعه والمتجر الذي جمعه.",
  allOffersLead: "كل عروض هذا المنتج ←",
  aboutTitle: "عن ريمكو",
  aboutWhatLabel: "ما نفعله",
  aboutWhatBody:
    "ريمكو موقع لمقارنة الأسعار للتسوق في الكويت. ابحث عن منتج واحد وشاهد سعره وتوافره وكوبوناته وبدائله الأرخص عبر المتاجر في قائمة واحدة. الكويت أولا، ثم السعودية ومصر.",
  aboutWhoLabel: "من نقارن بينهم",
  aboutWhoBody: en.aboutWhoBody,
  aboutFreshLabel: "مدى حداثة الأسعار",
  aboutFreshBody:
    "تُجلب العروض مباشرة من كل متجر لحظة بحثك، لا من لقطة قديمة. وتعرض كل نتيجة وقت جمع سعرها.",
  privacyTitle: "الخصوصية",
  privacyLead: "بعبارة بسيطة: ما تسجله ريمكو، ولماذا.",
  privacyRecordLabel: "ما نسجله",
  privacyRecordBody:
    "أي منتج تم البحث عنه، وأي عروض فُتحت، ورابط أي متجر تم النقر عليه. السجلات عبار عن عدادات ونقرات مجهولة الهوية — بلا أسماء وبلا ملفات شخصية.",
  privacyWhyLabel: "لماذا",
  privacyWhyBody:
    "يخبرنا ذلك أي عمليات البحث تعطي نتائج جيدة وأين تحتاج نتائجنا إلى تحسين.",
  privacyLeaveLabel: "عند مغادرتك",
  privacyLeaveBody:
    "النقر على الرابط يفتح موقع المتجر نفسه، ومن تلك اللحظة تسري سياسة خصوصية المتجر نفسه.",
  contactTitle: "اتصل بنا",
  contactLead: "أسئلة أو تصحيحات أو متجر نقترح إضافته؟ راسلنا.",
  contactReply: "نحرص على الرد خلال يوم عمل واحد.",
  contactInclude: "أرفق اسم المنتج والمتجر الذي رأيت فيه السعر.",
  metaTitle: "أسعار {q} في {country} - ريمكو",
  metaDescription:
    "قارن الأسعار والكوبونات وحالة التوافر لـ{q} عبر متاجر {country}. تُجمع العروض لحظة بحثك — أفضل سعر فعلي يفوز.",
  // REEA-1168 — Arabic structured data: the name carries the localized
  // market phrase and the description is Arabic, matching the same Offer
  // freshness rules as the English page.
  jsonLdProductName: "{title} — أسعار في {country}",
  jsonLdProductDescription:
    "أسعار {title} في {country}: {n} عرضًا من المتاجر، تبدأ من {price} {cur}.",
  jsonLdProductDescriptionOne:
    "أسعار {title} في {country}: عرض واحد من المتاجر، يبدأ من {price} {cur}.",
  // REEA-1189 — Arabic per-product page metadata, written in Arabic.
  productMetaTitle: "{title} — أسعار في {country} - ريمكو",
  productMetaDescription:
    "قارن الأسعار والتوافر وعروض المتاجر لـ{title} في {country}. تُجمع العروض لحظة فتح الصفحة.",
  // REEA-1069 — Arabic Direction A "Shelf" chrome, designed in Arabic (not a
  // mirrored afterthought): price order, timestamps, status labels and CTAs
  // follow the signed REEA-1055 RTL checklist.
  brandHomeAria: "ريمكو — الرئيسية",
  wordmark: "ريمكو",
  navCompare: "قارن",
  navDeals: "العروض",
  priceSpread: "مدى الأسعار",
  primaryNav: "التنقل الرئيسي",
  navCategories: "الفئات",
  kicker: "ميزان · السوق المعايَر",
  datelineLive: "مباشر",
  colophonCompare: "قارن",
  colophonShop: "تسوّق",
  colophonCompany: "الشركة",
  colophonHelp: "المساعدة",
  colophonLanguage: "اللغة",
  colophonCoverage: "التغطية",
  legalLine: "© 2026 ريمكو · الأسعار بالدينار الكويتي",
  menuLabel: "القائمة",
  menuClose: "أغلق القائمة",
  menuHowCompare: "كيف نقارن",
  toggleAriaTo: "تبديل اللغة إلى {lang}",
  // REEA-1159 — AR theme chrome, written in Arabic (not a mirrored fallback):
  // named by its state, with the same aria-pressed pair as EN.
  themeLabel: "الوضع الداكن",
  themeLightLabel: "الوضع الفاتح",
  themeToggleTo: "التبديل إلى الوضع {theme}",
  themeLight: "الفاتح",
  themeDark: "الداكن",
  filterAria: "التصفية والسوق",
  // REEA-1350 / Mizan §3.15 — first focusable element, Arabic copy.
  skipToResults: "تخطَّ إلى النتائج",
  filterSaudi: "السعودية",
  // REEA-1364 — واجهة الأعمدة عند 1280.
  railFilters: "التصفية",
  railLiveCollection: "الجمع المباشر",
  railAnswered: "{n}/{total} مستجيب",
  railCollecting: "{n} قيد الجمع",
  railNoResponse: "{n} دون رد",
  railEmptyAnswer: "{n} استجاب بلا عروض",
  railPartial: "جزئي",
  railNote: "الأعداد من توزيع المتاجر لهذا التشغيل نفسه.",
  railDisclosure: "كيف تُحسب التغطية",
  railDisclosureBody: "يُحتسب المتجر مستجيبًا فقط عندما يعيد محوّله عرضًا واحدًا محتفظًا به على الأقل خلال هذا التشغيل المباشر. دون رد يعني خطأ أو مهلة أو تجاوز ميزانية الإكمال.",
  collectionLogHeading: "سجل الجمع",
  productProvenanceAria: "الأسعار والمتاجر",
  collectionAutoCheck: "فحص تلقائي بعد 30 ثانية · {n} من {total} استجاب",
  resultsHeading: "أسعار {q} في {country}",
  resultsHeadingAll: "أسعار كل المنتجات في {country}",
  /* REEA-1773 — {stores} comes from storesNoun(), which owns the Arabic
     plural (1 / 2 / 3–10 / 11+) and the "Kuwait" qualifier. */
  storesLine: "الأسعار من {stores} · حُدِّثت {age}",
  resultsSubline: "{n} {unit} لـ«{q}»",
  productsWord: "منتجات",
  retailerOffersWord: "عروض المتاجر",
  legendSummary: "كيف نتحقق من الأسعار",
  statusLegendAria: "دليل حالات التحقق",
  coverageDetails: "التفاصيل",
  coverageSummary: "استجاب {answered} من {total} متجر",
  coverageSummaryFailed: "تعذّر الوصول إلى {failed} من {total} متجر",
  offerStatusAria: "حالة التحقق",
  statusVerified: "موثّق",
  statusLive: "مباشر",
  statusUnverified: "بحاجة للتحقق",
  statusStale: "قديم",
  statusVerifiedTip: "تم التحقق منه مقابل صفحة المتجر المباشرة أثناء هذا الجمع.",
  statusUnverifiedTip: "جُمع من المتجر ولم يُتحقق منه بعد. تعامل معه كإشارة.",
  statusStaleTip: "جُمع قبل أكثر من 24 ساعة. أعد التحقق قبل الشراء.",
  savingsBaseline: "مقارنةً بسعر {x} المعلن",
  bestEffectiveLabel: "أفضل سعر فعلي",
  /* REEA-1359 / Mizan §3.3 — the Arabic ledger labels (no uppercase in AR). */
  bestEffectivePriceLabel: "أفضل سعر فعلي",
  /* REEA-1417 — the Arabic equivalent of the qualified label. */
  bestPriceAmongResponding: "أفضل سعر",
  priceDeltaBelowNext: "↓ {x} أقل من العرض التالي",
  searchResultsAria: "نتائج البحث",
  offersForAria: "عروض {x}",
  collectionAnswered: "{n}/{total} مجاب",
  collectionCollecting: "{n} قيد الجمع",
  collectionNoResponse: "{n} بلا رد",
  collectionPartial: "جزئي",
  collectionAllAnswered: "كل {total} مجاب · {time}",
  collectionNote: "تصل الصفوف مع رد المتاجر. لا يُخمَّن أي سعر.",
  /* REEA-1689 — AR counterpart of the last-good shelf stamp. */
  partialShelfTitle: "جزئي",
  partialShelfBody: "نعرض آخر الأسعار التي جمعناها في {time} ({age}). تعذّر تحديثها في هذه النافذة.",
  partialShelfMissing: "لم يستجب: {names}.",
  partialShelfCheckAgain: "تحقّق مرة أخرى",
  mustCarryMissOne: "لم يستجب {x} — قد تكون أسعاره غير مضمّنة",
  mustCarryMissMany: "لم يستجب {names} — قد تكون أسعارهم غير مضمّنة",
  mustCarryMissMore: "{n} أخرى",
  sortBestEffective: "الترتيب · أفضل سعر فعلي",
  filtersTrigger: "التصفية ({n})",
  filtersSheetTitle: "التصفية",
  filtersSheetApply: "تطبيق",
  filtersSheetStock: "المتوفر فقط",
  filtersSheetRefresh: "تحديث الأسعار المباشرة",
  searchRowAria: "ابحث في السوق",
  // REEA-1142 — نفس نطاق السوق في النسخة العربية.
  marketPrice: "سعر {market}",
  marketStock: "مخزون {market}",
  crossMarketHeadline: "لا يوجد عرض في {market} · سعر {marketOther} من {price}",
  // REEA-1217 — الصيغة المؤقتة: أثناء التحقق لا يمكن ادّعاء عدم وجود عرض محلي.
  crossMarketHeadlinePending: "سعر {marketOther} من {price}",
  crossMarketLead: "سعر {market} {price}",
  crossMarketCaveat: "التوصيل من {market} · قد تُطبَّق رسوم جمركية",
  checkedLead: "حُدِّث",
  checkedJustNow: "حُدِّث الآن",
  offerGo: "اذهب",
  offerGoTo: "اذهب إلى {x}",
  offersTableTitle: "كل العروض",
  offersTableTitlePending: "كل العروض",
  viewAllOffers: "عرض كل {n} عروض",
  cardMoreDetails: "الكوبونات والإكسسوارات والتفاصيل",
  offersTableAria: "كل العروض حسب المتجر",
  tableRetailer: "المتجر",
  tablePrice: "السعر",
  tableStock: "التوافر",
  tableStatus: "الحالة",
  tableChecked: "وقت الجمع",
  productCollected: "جُمع مباشرةً {age} · استجاب {n} من المتاجر",
  productCollectedOne: "جُمع مباشرةً {age} · استجاب متجر واحد",
  productRetailersAnswered: "استجاب {n} متاجر",
  bestEffectivePrice: "أفضل سعر فعلي",
  bestFinePrint: "الأسعار مجموعة مباشرةً وقت البحث.",
  belowNextBest: "أقل من العرض التالي",
  imageVia: "الصورة من {x}",
  noImageFromRetailer: "لا صورة من المتجر",
  bestLivePrice: "أفضل سعر مباشر",
  collectingLiveOffers: "جارٍ جمع العروض المباشرة",
  answeredOf: "استجاب {n} من {m}",
  autoCheckIn30s: "فحص تلقائي خلال 30 ثانية",
  collectionLog: "سجل الجمع",
  logAnswered: "استجاب",
  logNoAnswer: "لا استجابة",
  logCollecting: "جارٍ الجمع",
  couponHeading: "كوبون · {x}",
  couponsGroup: "الكوبونات ({n})",
  couponCopy: "انسخ الكود",
  couponCopyAria: "انسخ كود الكوبون {x}",
  couponCopied: "تم النسخ",
  couponCopiedAnnounce: "تم نسخ كود الكوبون {x}",
  couponExpired: "منتهي",
  couponUnverified: "الكود غير مؤكد من المتجر",
  couponExpires: "ينتهي {x}",
  lowestLiveOffer: "أقل سعر",
  collectingCta: "جارٍ الجمع…",
  couponApplied: "كوبون {x} يُطبَّق عند الدفع",
  homeRetailersTitle: "متاجر تجمع الآن",
  homeLiveNote: "جمع مباشر لكل بحث · آخر إجابة {age}",
  retailerLive: "مباشر",
  retailerNoResponse: "لا استجابة",
  retailersMore: "+{n} أخرى تم فحصها",
  retailersMoreShort: "+{n} أخرى",
  homeDropsTitle: "انخفاضات الأسعار الآن",
  homeDropsNote: "مباشر · حُدِّث خلال الدقيقة الأخيرة",
  homeAllDrops: "كل انخفاضات الأسعار",
  homeDropsEmptyTitle: "لا انخفاضات خلال الساعة الأخيرة",
  homeDropsEmptyNote:
    "تحققنا من كل متجر مباشرةً الآن. لم يتغير شيء بعد — يبدأ الجمع التالي عند فتح منتج.",
  dropLower: "أقل من سعره المعلن",
  dropBelowListed: "أقل من المعلن",
  productImageAlt: "صورة المنتج: {x}",
  homeCategoriesTitle: "تصفح حسب الفئة",
  catPhones: "هواتف",
  catLaptops: "حواسيب محمولة",
  catHomeKitchen: "المنزل والمطبخ",
  catAudio: "صوتيات",
  homeMethodTitle: "كيف يُختار السعر الذي تراه",
  homeMethodBody:
    "نجمع كل عرض من المتاجر مباشرةً، ونطبق الكوبونات الصالحة عند الدفع، ونرتب حسب السعر الذي تدفعه فعليًا. أفضل سعر فعلي يفوز دائمًا — بلا ترتيب مدفوع.",
  trustBest: "أفضل سعر فعلي يتصدر دائمًا",
  trustCoupons: "تُطبق الكوبونات قبل الترتيب",
  trustProvenance: "كل سعر يوضح وقت جمعه ومن جمعه",
  trustAffiliate: "عمولة الإحالة لا تغير الترتيب",
  homeModuleLoading: "جارٍ التحقق من المتاجر مباشرة…",
  homeModuleNoResponse: "لم يستجب أي متجر الآن.",
  homeChecked: "تم التحقق",
  homePartialNote: "بعض المتاجر لا تزال تستجيب — تُعرض الأسعار المباشرة التي وصلت.",
  emptyRetailersAsked: "سألنا كل متجر الآن.",
  errorRetailersTitle: "تعذّر الوصول إلى المتاجر",
  errorRetailersBody: "لا نعرض أسعارًا بدلًا من عرض لقطة قديمة. حاول مرة أخرى بعد قليل.",
  tryAgain: "أعد المحاولة",
  footerHowCompare: "كيف نقارن",
  marketLine: "الكويت · الأسعار بالدينار الكويتي",
  // REEA-448 G1: Arabic home chrome pair, verbatim from the REEA-440 spec.
  homeTitle: "ريمكو — قارن الأسعار في الكويت",
  homeDescription:
    "قارن الأسعار والكوبونات وحالة التوافر عبر متاجر الكويت. تُجمع العروض لحظة بحثك — أفضل سعر فعلي يفوز.",
  // REEA-1335 — share-preview copy. The amount rides an LTR isolate (the
  // literal U+2066/U+2069 in the template) followed by د.ك, so the RTL
  // sentence never reorders the figure; the age phrase is the shared
  // checkedAgeLabel output.
  ogSiteName: "ريمكو",
  ogTitleWithPrice: "{title} — {price} · ريمكو",
  ogTitlePending: "{title} · ريمكو",
  ogDescription:
    "{n} متاجر في الكويت · {age} · الأسعار من {min} إلى {max}",
  ogDescriptionOne: "متجر واحد في الكويت · {age}",
  ogDescriptionNoSpread: "{n} متاجر في الكويت · {age}",
  ogCollecting: "جارٍ جمع الأسعار المباشرة",
  ogImageAlt: "{title} — أسعار مباشرة في الكويت",
  ogImageBestLabel: "أفضل سعر فعلي",
  ogImageRetailers: "{n} متاجر في الكويت",
  ogImageRetailersOne: "متجر واحد في الكويت",
  ogImageSpread: "مدى الأسعار",
  ogImageMarket: "الكويت · د.ك",
  ogImagePending: "جارٍ جمع الأسعار المباشرة",
};

export type Strings = typeof en;

export function getStrings(locale: Locale): Strings {
  return locale === "ar" ? ar : en;
}

export function localeDir(locale: Locale): "rtl" | "ltr" {
  return locale === "ar" ? "rtl" : "ltr";
}

/** Replace {q}/{n}/{x}/{cur} placeholders in a table value. */
export function fill(tpl: string, values: Record<string, string | number>): string {
  return tpl.replace(/\{(\w+)\}/g, (_, key: string) => String(values[key] ?? ""));
}

/**
 * REEA-1773 — the store phrase for the one quiet provenance line. Arabic needs
 * its own counted-noun forms (متجر واحد / متجرين / 3–10 متاجر / 11+ متجرًا), so
 * the phrase is built here rather than translated word-for-word. Pure in
 * (locale, n): no clock, no locale object, so SSR and hydration agree.
 */
export function storesNoun(locale: Locale, n: number): string {
  const count = Math.max(0, Math.floor(n));
  if (locale === "en") {
    return count === 1 ? "1 Kuwait store" : `${count} Kuwait stores`;
  }
  if (count === 1) return "متجر واحد في الكويت";
  if (count === 2) return "متجرين في الكويت";
  if (count >= 3 && count <= 10) return `${count} متاجر في الكويت`;
  return `${count} متجرًا في الكويت`;
}

/**
 * REEA-1773 — the one quiet line: "Prices from N Kuwait stores · updated
 * 2 h ago". `age` must come from a baked server clock (see relative-time.ts),
 * never from Date.now() inside a client render.
 */
export function storesLineText(locale: Locale, n: number, age: string | null): string {
  const t = getStrings(locale);
  if (n <= 0) return "";
  return fill(t.storesLine, {
    stores: storesNoun(locale, n),
    age: age ?? t.dateUnknown,
  });
}


/**
 * REEA-930 scope 1 — localized short age for offer-CTA freshness lines, the
 * same s/m/h/d bucket ladder as relativeAge but in the locale's copy. Pure
 * and deterministic in (locale, seconds) so SSR and hydration agree when both
 * derive from the same baked clock; negative/NaN inputs never reach here
 * (ageSeconds filters them). Latin digits in both locales, per REEA-488.
 */
export function localizedAge(locale: Locale, seconds: number): string {
  const t = getStrings(locale);
  const s = Math.max(0, Math.floor(seconds));
  const n =
    s < 60 ? s : s < 3600 ? Math.floor(s / 60) : s < 86400 ? Math.floor(s / 3600) : Math.floor(s / 86400);
  return fill(s < 60 ? t.ageSec : s < 3600 ? t.ageMin : s < 86400 ? t.ageHour : t.ageDay, { n });
}


/**
 * REEA-1069 + REEA-1096 D8 — the Arabic duration phrase the signed RTL
 * checklist requires (`قبل دقيقتين` / `قبل 4 دقائق` / `قبل 26 دقيقة`), with
 * the correct dual/plural forms and the `قبل` preposition that was missing.
 */
function arabicAgePhrase(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const unit =
    s < 60 ? ["لحظة", "ثانية", "ثانيتين", "ثوانٍ", "ثانية"]
    : s < 3600 ? ["دقيقة", "دقيقة", "دقيقتين", "دقائق", "دقيقة"]
    : s < 86400 ? ["ساعة", "ساعة", "ساعتين", "ساعات", "ساعة"]
    : ["يوم", "يوم", "يومين", "أيام", "يوم"];
  const n = s < 60 ? s : s < 3600 ? Math.floor(s / 60) : s < 86400 ? Math.floor(s / 3600) : Math.floor(s / 86400);
  if (n === 1) return `قبل ${unit[1]}`;
  if (n === 2) return `قبل ${unit[2]}`;
  if (n >= 3 && n <= 10) return `قبل ${n} ${unit[3]}`;
  return `قبل ${n} ${unit[4]}`;
}

/**
 * REEA-1069 — humanised, locale-correct "checked" age for offer rows
 * (RTL checklist §A.3). English keeps the compact shelf form; Arabic gets the
 * correct dual/plural forms the signed checklist requires:
 * حُدِّث الآن / حُدِّث قبل دقيقتين / حُدِّث قبل 4 دقائق / حُدِّث قبل 26 دقيقة —
 * never "0s ago", never an untranslated fragment.
 */
export function checkedAgeLabel(locale: Locale, seconds: number): string {
  const t = getStrings(locale);
  const s = Math.max(0, Math.floor(seconds));
  if (locale === "en") {
    if (s < 60) return t.checkedJustNow;
    return `${t.checkedLead} ${localizedAge("en", s).replace(/ ago$/, "")} ago`;
  }
  if (s <= 5) return t.checkedJustNow;
  return `${t.checkedLead} ${arabicAgePhrase(s)}`;
}

/**
 * REEA-1747 B — the PDP ledger's CHECKED column already names the field, so its
 * cell carries the bare age ("1m ago" / "قبل دقيقتين") instead of repeating the
 * verb. The full sentence ("Checked 1m ago") measured scrollWidth 96 against a
 * 92px (1280) / 89px (768) track and ellipsised to "Checked 1m a…"; the bare
 * token fits the same 80px minimum track, so the column and the 16px gutter to
 * `.rc-price-sm` stay exactly as designed. Same relative age field in both
 * locales, never "0s ago".
 */
export function checkedAgeBareLabel(locale: Locale, seconds: number): string {
  const t = getStrings(locale);
  const s = Math.max(0, Math.floor(seconds));
  if (locale === "en") {
    if (s < 60) return t.justNow;
    return localizedAge("en", s);
  }
  if (s <= 5) return t.justNow;
  return arabicAgePhrase(s);
}

/**
 * REEA-1096 D8 — the bare age phrase for the results meta line. The meta
 * line already says "collected live" / `جُمعت مباشرة`; concatenating the full
 * checked sentence produced `جُمعت مباشرة حُدِّث 4 دقائق`. This returns just
 * the duration (`4m ago` / `قبل 4 دقائق`), so the sentence reads
 * `جُمعت مباشرة قبل 4 دقائق` and never repeats the verb.
 */
export function collectedAgeLabel(locale: Locale, seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (locale === "en") return localizedAge("en", s);
  return arabicAgePhrase(s);
}

/* ---- Resolution chain: cookie → Accept-Language hint → "en". ------------ */

/** Allowlisted normalize of the cookie value; anything else reads as unset. */
export function normalizeLocaleCookie(raw: unknown): Locale | null {
  if (typeof raw !== "string") return null;
  const v = raw.trim().toLowerCase();
  if (v === "ar") return "ar";
  if (v === "en") return "en";
  return null;
}

/**
 * Coarse Accept-Language hint (mirrors countryFromAcceptLanguage in
 * country.ts): walk the locales in weight order (q descending, stable on
 * equal q) and take the first primary language subtag we serve ("ar"/"en").
 * Region subtags are ignored — the language alone decides the chrome. `null`
 * when the header stated no language we serve (or nothing at all), so the
 * REEA-448 chain can fall through to the query-text step instead of treating
 * "no hint" as a positive "en" answer.
 */
export function hintLocaleFromAcceptLanguage(
  header: string | null | undefined,
): Locale | null {
  if (!header) return null;
  const entries: { locale: Locale | null; q: number; order: number }[] = [];
  header.split(",").forEach((part, order) => {
    const segments = part.trim().split(";");
    const tag = segments[0]?.trim().toLowerCase();
    if (!tag) return;
    let q = 1;
    for (const p of segments.slice(1)) {
      const m = /^q=(\d(?:\.\d+)?)$/i.exec(p.trim());
      if (m) q = Number(m[1]);
    }
    const lang = tag.split("-")[0];
    const locale: Locale | null = lang === "ar" ? "ar" : lang === "en" ? "en" : null;
    entries.push({ locale, q: Number.isFinite(q) ? q : 1, order });
  });
  entries.sort((a, b) => b.q - a.q || a.order - b.order);
  for (const e of entries) if (e.locale) return e.locale;
  return null;
}

/** Back-compatible wrapper over the nullable hint: "en" when no hint. */
export function localeFromAcceptLanguage(
  header: string | null | undefined,
): Locale {
  return hintLocaleFromAcceptLanguage(header) ?? "en";
}

/**
 * REEA-448 G2 step 3: the query text itself is the shopper's own language
 * signal — Arabic-script codepoints (U+0600–U+06FF) decide "ar" when neither
 * the cookie nor Accept-Language stated a preference. This is what stops the
 * mixed "آيفون prices in Kuwait - Reemco" title when no header is sent.
 */
export function localeFromQueryText(
  queryText: string | null | undefined,
): Locale | null {
  if (!queryText) return null;
  return /[\u0600-\u06FF]/.test(queryText) ? "ar" : null;
}

/** The one chain every surface shares (REEA-448 order): stated cookie first,
 *  then a header that starts with ar, then an Arabic-script query text, then
 *  an explicit en header or the "en" default. Per REEA-451 F2 an explicit en
 *  header does NOT block the query-script step: an Arabic query resolves ar
 *  even when Accept-Language says en (or is absent). Same shape as
 *  resolveCountrySelection. */
export function resolveUiLocale(
  cookieRaw: unknown,
  acceptLanguage: string | null | undefined,
  queryText?: string,
): Locale {
  const stated = normalizeLocaleCookie(cookieRaw);
  if (stated) return stated;
  const hint = hintLocaleFromAcceptLanguage(acceptLanguage);
  if (hint === "ar") return hint;
  const fromQuery = localeFromQueryText(queryText);
  if (fromQuery) return fromQuery;
  return hint ?? "en";
}

/** The cookie read behind everything (mirrors readMarketCookie). */
export function readLocaleCookie(): Locale | null {
  if (typeof document === "undefined") return null;
  const match = document.cookie.match(new RegExp(`(?:^|;\\s*)${LOCALE_COOKIE}=([^;]*)`));
  return normalizeLocaleCookie(match?.[1]);
}

/**
 * Client-side chain for hosts without server resolution (static export) and
 * for components rendered without a locale prop (tests). During SSR the same
 * function runs with no document and lands on "en" — that is why server
 * surfaces always pass the resolved locale DOWN as a prop.
 */
export function clientLocale(): Locale {
  const fromCookie = readLocaleCookie();
  if (fromCookie) return fromCookie;
  const nav = typeof navigator !== "undefined" ? navigator.language : undefined;
  return localeFromAcceptLanguage(nav ?? null);
}

/** Toggle writes: the ONLY persistent storage the locale feature keeps. */
export function rememberLocale(locale: Locale): void {
  if (typeof document !== "undefined") {
    document.cookie = `${LOCALE_COOKIE}=${locale}; path=/; max-age=${LOCALE_COOKIE_MAX_AGE}; SameSite=Lax`;
  }
}

/** Test support: deterministic starting point across cases. */
export function resetLocalePrefs(): void {
  if (typeof document !== "undefined") {
    document.cookie = `${LOCALE_COOKIE}=; path=/; max-age=0`;
  }
}

/**
 * Server-side read behind the layout and pages lives in
 * src/lib/i18n-server.ts: request-time `next/headers` reads belong to the
 * Server Components' graph, and every client bundle stays inside this pure
 * module. The chain itself remains resolveUiLocale above, so server and
 * client resolutions stay one shared function.
 */
