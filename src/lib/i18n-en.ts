/**
 * The English shopper strings. Split out of lib/i18n.ts so the CLIENT graph
 * can carry one locale's table instead of both: the layout passes the current
 * locale's table down as a prop, and only the English table stays as the
 * no-provider fallback (unit tests, error boundaries). Arabic never enters the
 * client bundle; it arrives in the RSC payload for an Arabic document.
 */
export const en = {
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
  footerLegal: "© 2026 Reemco · All prices in Kuwaiti dinar.",
  footerPriceDrops: "Price drops",
  // Affiliate programmes are deferred until after launch, so the chrome makes
  // no commission claim: the line states only where the prices come from.
  footerDisclosure: "Prices come from Kuwait stores and are checked on a schedule.",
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
    "Stores didn’t answer this time — showing the prices from your search. Try again to check.",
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
  verifyNoPrice: "The store had no usable price for this listing.",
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
  ctaBestLead: "Best total price",
  ctaArrow: "→",
  pricesSectionAria: "Prices and availability by store",
  pricesHeading: "Prices at stores · excl. delivery",
  colourOptionsAria: "Colour options",
  variationsLabel: "Variations",
  // REEA-836 AC3 — disclosure label above the untouched retailer title string.
  originalTitleLabel: "Title at the store",
  alternativesLabel: "Alternatives",
  pairsWithLabel: "Pairs with",
  devicesLabel: "Devices",
  accessoriesLabel: "Accessories",
  retailersOne: "store",
  retailersMany: "stores",
  fromWord: "from",
  offerOne: "offer",
  offerMany: "offers",
  storesWord: "stores",
  timedOut: "Timed out",
  failedLabel: "Failed",
  retry: "Retry",
  retryCollection: "Try again",
  collectNow: "Check now",
  collectAgain: "Check again",
  startingLive: "Checking prices…",
  idleLive: "Prices are up to date.",
  liveCollectionAria: "Price checking",
  collectingAria: "Checking prices",
  liveStamp: "LIVE",
  checkingStores: "Checking stores…",
  checkingStore: "Checking {x}…",
  collectionComplete: "Prices checked",
  collectionFailed: "We couldn’t check the prices",
  pricesInLead: "Prices in",
  pricesInTail: ". Prices are checked for this product only.",
  viewAtRetailer: "View at store →",
  cachedLead: "Last checked — updated",
  showingCachedLead: "Showing the last prices we checked — checked",
  staleNote: "(stale)",
  liveResultsLead: "Results · collected",
  collectedWord: "collected",
  dateUnknown: "date unknown",
  justNow: "just now",
  liveWord: "just checked",
  cachedWord: "checked earlier",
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
  shareWaLink: "Price comparison:",
  shareWaNotStocked: "not stocked in Kuwait right now. Compare alternatives:",
  // REEA-1361 (Mizan §3.10) — the share sheet/popover. EN copy is pinned by
  // the spec: title, row labels, LIVE LINK marker, the reopen note and the
  // copy confirmation. `shareMenuAria` is the 40x40 trigger's accessible name.
  shareMenuAria: "Share",
  shareSheetTitle: "Share this comparison",
  shareRowNative: "Share…",
  shareRowCopy: "Copy link",
  shareRowWhatsApp: "WhatsApp",
  shareRowX: "X",
  shareNote: "The link shows the current prices.",
  shareCopiedToast: "Link copied. It shows the current prices.",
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
  retailerCountOne: "1 store",
  retailerCountTwo: "2 stores",
  retailerCountMany: "{n} stores",
  retailerCountFew: "{n} stores",
  emptyTitle: "Nothing matched “{q}”.",
  emptyBody:
    "Try a shorter name, a model number, or a category. We do not invent results to fill the page.",
  // REEA-1362 — state library copy (Mizan spec §3.13). Counts are 8px mono
  // in the strip; the note states the arrival rule so a partial page never
  // reads as a finished comparison.
  collectionHeading: "Checking prices",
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
  waitingRow: "Checking…",
  degradedTitle: "No store answered this time",
  degradedCopy:
    "We checked {n} retailers at {time}. Nothing is shown rather than a stale price.",
  retryLiveCheck: "Check again",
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
  zeroInMarketStatement: "No Kuwait store carries this — showing Saudi prices",
  // REEA-1458 — the same statement on a shelf whose foreign-only cards are not
  // all Saudi storefronts (Egypt-only or a mixed foreign set). It must not keep
  // claiming Saudi prices beside an Egyptian row while the band heading above it
  // already generalises; both lines are chosen by ONE shared detection
  // (`foreignOnlyCardsAreSaudiOnly` in lib/market-tier.ts). The Saudi case keeps
  // the exact AC-1/AC-2 copy above, byte-for-byte.
  zeroInMarketStatementMixed:
    "No Kuwait store carries this — showing prices from abroad",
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
  exactModelCountOne: "1 store carries this exact model",
  exactModelCountDual: "{n} stores carry this exact model",
  exactModelCountFew: "{n} stores carry this exact model",
  exactModelCountMany: "{n} stores carry this exact model",
  exactModelNoneInMarketOne: "1 store carries this model · none in {market}",
  exactModelNoneInMarketDual: "{n} stores carry this model · none in {market}",
  exactModelNoneInMarketFew: "{n} stores carry this model · none in {market}",
  exactModelNoneInMarketMany: "{n} stores carry this model · none in {market}",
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
  allOffersLead: "← All offers for this product",
  aboutTitle: "About Reemco",
  aboutWhatLabel: "WHAT WE DO",
  aboutWhatBody:
    "Reemco is a price-comparison site for shopping in Kuwait. Search one product and see its price, stock, delivery and warranty across Kuwait stores in one list. Kuwait only, in Kuwaiti dinar.",
  aboutWhoLabel: "WHO WE COMPARE",
  // The roster is read from the catalog on the About page; this is only the
  // honest line for a moment when no store has a fresh price.
  aboutWhoEmpty: "No store has a fresh price right now.",
  aboutFreshLabel: "HOW FRESH PRICES ARE",
  aboutFreshBody:
    "Prices are checked at each Kuwait store on a schedule, not when you search. Every offer shows when its price was last checked, and a price older than 48 hours never counts as the best price.",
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
  contactLead: "Questions, corrections, or a store we should add? Email us.",
  contactReply: "We aim to reply within one business day.",
  contactInclude: "Include the product name and the store you saw.",
  // REEA-400 — per-query results-page metadata: the title carries the query so
  // each query becomes its own indexed landing surface. {q} query, {country}
  // resolved market label; empty queries substitute allProducts for {q}.
  metaTitle: "{q} prices in {country} - Reemco",
  metaDescription:
    "Compare prices, stock and delivery for {q} across {country} stores. Every offer shows when its price was last checked.",
  // REEA-1168 — Product/Offer JSON-LD copy. {title} product, {country} market,
  // {n} fresh offers, {price}/{cur} cheapest claimable offer. The EN name is
  // the retailer's own product title; the AR name carries the localized
  // "prices in <market>" phrase so the Arabic page emits Arabic structured
  // data instead of an English-only name.
  jsonLdProductName: "{title}",
  jsonLdProductDescription:
    "Prices for {title} in {country} from {n} stores, starting at {price} {cur}.",
  jsonLdProductDescriptionOne:
    "Prices for {title} in {country} from 1 store, starting at {price} {cur}.",
  // REEA-1189 — per-product page metadata. {title} product, {country} market.
  productMetaTitle: "{title} prices in {country} - Reemco",
  productMetaDescription:
    "Compare prices, stock and retailer offers for {title} in {country}. Every offer comes from a Kuwait store, with the total price and when we last checked it.",
  // REEA-1069 — Direction A "Shelf" chrome (design pack REEA-1055).
  brandHomeAria: "Reemco home",
  wordmark: "reemco",
  navCompare: "Compare",
  navDeals: "Deals",
  priceSpread: "Price range",
  primaryNav: "Primary",
  navCategories: "Categories",
  navDepartments: "Departments",
  kicker: "MIZAN · THE CALIBRATED MARKET",
  datelineLive: "LIVE",
  colophonCompare: "Compare",
  colophonShop: "Shop",
  colophonCompany: "Company",
  colophonHelp: "Help",
  colophonLanguage: "Language",
  colophonCoverage: "Coverage",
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
  statusVerifiedTip: "Cross-checked against the store’s page during this check.",
  statusUnverifiedTip: "From the store, not yet cross-checked. Treat as indicative.",
  statusStaleTip: "Collected more than 24 hours ago. Re-check before you buy.",
  savingsBaseline: "vs {x} listed price",
  /* REEA-1359 / Mizan §3.3 item 4 — the ledger entry's best-price block label
     is 8px mono and explicitly names the effective figure. */
  bestEffectivePriceLabel: "Best total price",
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
  collectionAllAnswered: "ALL {total} STORES CHECKED · {time}",
  collectionNote: "Prices appear as stores answer. Nothing is guessed.",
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
  sortBestEffective: "SORT · LOWEST TOTAL PRICE",
  filtersTrigger: "Filters ({n})",
  filtersSheetTitle: "Filters",
  filtersSheetApply: "Apply",
  filtersSheetStock: "In stock only",
  filtersSheetRefresh: "Check prices again",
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
  offersTableAria: "All offers by store",
  tableRetailer: "Store",
  tablePrice: "Price",
  tableStock: "Stock",
  tableStatus: "Status",
  tableChecked: "Checked",
  productCollected: "Checked {age} · {n} stores",
  productCollectedOne: "Checked {age} · 1 store",
  productRetailersAnswered: "{n} stores answered",
  /* REEA-1360 — the product surface's Mizan grammar (spec §3.6/§3.8/§3.9/
     §3.11/§4.3). Every string is a literal, resolved server-side and passed
     down, so EN/AR never diverge at render time. */
  bestEffectivePrice: "Best total price",
  bestFinePrint: "Prices are checked at each store; every offer shows when.",
  belowNextBest: "below next best",
  imageVia: "Photo from {x}",
  noImageFromRetailer: "No photo from the store",
  bestLivePrice: "Best price",
  collectingLiveOffers: "Checking prices",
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
  couponUnverified: "Code not confirmed by the store",
  couponExpires: "Ends {x}",
  lowestLiveOffer: "Lowest price",
  collectingCta: "Checking…",
  couponApplied: "{x} coupon applied at checkout",
  homeRetailersTitle: "Stores checking now",
  homeLiveNote: "last answer {age}",
  retailerLive: "live",
  retailerNoResponse: "no response",
  retailersMore: "+{n} more checked",
  // REEA-1358 H-05 — the 375 cell is 107px after the Warm v1 margin, so the
  // summary cell names only the count; its status label carries "checked".
  retailersMoreShort: "+{n} more",
  homeDropsTitle: "Price drops right now",
  homeDropsNote: "Updated in the last minute",
  homeAllDrops: "All price drops",
  homeDropsEmptyTitle: "No price drops in the last hour",
  homeDropsEmptyNote:
    "We checked every store just now. Nothing moved yet — the next check runs when you open a product.",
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
    "We check the price at every store, apply coupons that work at checkout, and rank by the price you actually pay. The lowest total price always wins — no paid placement.",
  trustBest: "Lowest total price ranks first, always",
  trustCoupons: "Coupons applied before ranking",
  trustProvenance: "Every price shows when it was last checked",
  trustAffiliate: "Affiliate commission never changes the order",
  homeModuleLoading: "Checking stores…",
  homeModuleNoResponse: "No store answered just now.",
  homeChecked: "Checked",
  homePartialNote: "Some stores are still answering — showing the prices that arrived.",
  emptyRetailersAsked: "We asked every store just now.",
  errorRetailersTitle: "We couldn’t reach the stores",
  errorRetailersBody:
    "No prices are shown rather than an old price. Try again in a moment.",
  tryAgain: "Try again",
  footerHowCompare: "How we compare",
  marketLine: "Kuwait · prices in KWD",
  // REEA-448 G1: home-page chrome pair. The results templates localize through
  // buildResultsMeta; the home pair rides the same table so the ar session no
  // longer keeps the English <title>/description under lang="ar".
  homeTitle: "Reemco — compare prices across Kuwait stores",
  homeDescription:
    "Compare prices, delivery and stock from Kuwait stores. Every offer shows when its price was last checked.",
  // REEA-1335 — server-rendered share-preview copy. One contract for the
  // og:/twitter: tags and the /api/og card: an amount is asserted only when
  // the painted shelf holds a live offer; a pending shelf says so instead.
  // AR keeps the amount in an LTR isolate (U+2066/U+2069) followed by د.ك.
  ogSiteName: "Reemco",
  ogTitleWithPrice: "{title} — {price} · Reemco",
  ogTitlePending: "{title} · Reemco",
  ogDescription:
    "{n} stores compared in Kuwait · {age} · prices from {min} to {max}",
  ogDescriptionOne: "1 store compared in Kuwait · {age}",
  ogDescriptionNoSpread: "{n} stores compared in Kuwait · {age}",
  ogCollecting: "Prices checked at each store",
  ogImageAlt: "{title} — prices in Kuwait",
  /** The branded browse card's alt: the page name and the site, no price claim. */
  ogBrandImageAlt: "{title} — Reemco",
  ogImageBestLabel: "Best effective price",
  ogImageRetailers: "{n} stores compared in Kuwait",
  ogImageRetailersOne: "1 store compared in Kuwait",
  ogImageSpread: "Price spread",
  ogImageMarket: "KUWAIT · KWD",
  ogImagePending: "Prices checked at each store",
};
