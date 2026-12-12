/**
 * Types for the normalized product data feed.
 * The Scraping/Data Engineer's feed must produce JSON matching these shapes;
 * see src/lib/feed.ts for the loader.
 */

import type { UnitPrice } from "@/lib/catalog/pack";

/**
 * REEA-963 R1 §4 — the per-offer sanity annotation computed at query time
 * over the render cohort (all offers the adapters returned for one query
 * execution). `status: "ok"` offers carry no reason; flagged offers stay
 * visible but render a "price needs verification" affordance and are
 * excluded from every rollup and best-price claim (spec FR-1.3/FR-1.4).
 */
export type SanityReason =
  | "outlier_high"
  | "outlier_low"
  | "currency_mis_map"
  | "unclassified_variant"
  | "price_unavailable"
  /**
   * REEA-1646 (R5) — the offer is below 0.6× the cross-retailer median for the
   * SAME canonical product and a later read has not confirmed the price yet.
   * It stays visible, labelled, and is excluded from the crown/rollups until
   * a second read confirms it (lib/collect/price-plausibility.ts).
   */
  | "below_market_median";

export interface OfferSanity {
  status: "ok" | "flagged";
  /** Present when status is "flagged". */
  reason?: SanityReason;
  /** price / cohort-median ratio in KWD space; absent when no median was computed. */
  ratioToMedian?: number;
}

/**
 * REEA-1177 (Bet 6a) — the one reconciling price statement for an offer:
 * listed − appliedDiscount = effective. `kind` names what the discount is:
 * a was-price markdown the retailer itself carries, or a coupon. `effective`
 * is null when the discount is conditional (percent/cap/minimum) and the
 * applied value is unknown — the UI must then not subtract a face value.
 * Figures are in the offer's own native currency; `effectivePrice` on the
 * offer carries the KWD-space ordering figure.
 */
export interface PriceComposition {
  listed: number;
  appliedDiscount: number | null;
  effective: number | null;
  kind: "was_price" | "coupon";
}

export interface PriceOffer {
  merchant: string;
  /** The catalog's retailer slug, when the row came from the catalog. It is
   *  the store's identity for the store facet and the store-scoped read; a
   *  live row carries only `merchant`. */
  retailerSlug?: string;
  price: number;
  currency: string; // ISO 4217, e.g. "USD"
  /**
   * REEA-1177 AC 6a-1 — the KWD-space amount the shopper pays at checkout.
   * Ranking, the "from" price and the card headline use this one figure.
   */
  effectivePrice?: number | null;
  /** REEA-1177 AC 6a-1 — listed − appliedDiscount = effective, with kind. */
  priceComposition?: PriceComposition;
  /**
   * REEA-1142 AC3 — the market the listing's own storefront serves, derived
   * from its currency by the adapter tag (KW→KWD, SA→SAR, EG→EGP). Every
   * live offer carries this tag so the renderer can mark a cross-market row
   * explicitly instead of silently treating it as local stock. Absent on
   * feeds that predate the tag; the renderer then derives it from currency.
   */
  market?: string;
  url: string;
  inStock: boolean;
  /**
   * REEA-1891 — the store page sells several variants and this listing cannot
   * be bound to one of them. It keeps its own row, but never sets the card's
   * headline "from" price.
   */
  variantUnconfirmed?: boolean;
  wasPrice?: number; // optional was-price for the F2 savings pill
  /**
   * REEA-1070 AC7 — the named savings baseline for this offer's "Save"
   * figure: struck − current (±0.01) plus the retailer/listed price it is
   * measured against. Absent when the listing carries no compare-at price
   * that exceeds the current price; the UI then renders no savings claim.
   */
  savings?: import("@/lib/savings").OfferSavings;
  /**
   * REEA-963 — the query-time sanity verdict for THIS offer (the cohort pass
   * in lib/ingest/price-sanity.ts). Absent on surfaces that never ran the
   * pass (catalog feed seeds, suggestion pills).
   */
  sanity?: OfferSanity;
  /**
   * REEA-167 §2 condition grade of this listing ("renewed-grade-b", …),
   * present only when it differs from `new`. Grades keep their own rows with
   * visible badges and their own prices; never averaged into the new set.
   */
  grade?: string;
  /**
   * REEA-281 AC-1 — the retailer's own product image for THIS listing, when
   * its contract carries one. Absent when the feed carries no image; result
   * rows then render text-only (the graceful fallback), never a placeholder.
   */
  image?: string;
  /**
   * REEA-486 AC-6 — the listing's own qualifier beyond the merged card
   * title ("Japanese Version", "eSIM"), so folding several spellings of one
   * model into one card never loses what distinguishes a row inside it.
   * Absent when the listing says nothing beyond the card title.
   */
  label?: string;
  /**
   * REEA-486 AC-2 — ISO stamp of the moment THIS retailer's answer landed in
   * the live run, so each row's freshness is traceable to its own hop, not
   * just to the card's completion stamp. Absent on catalog-fallback rows.
   */
  collectedAt?: string;
  /**
   * REEA-1070 AC10 — the same collection moment as epoch milliseconds, so
   * EN/AR clients humanise it ("just now / 4 min ago" / `حُدِّث قبل دقيقتين`)
   * against their own clock instead of receiving a preformatted "0s ago".
   */
  collectedAtEpochMs?: number;
  /**
   * REEA-510 — true when the row was replayed from the retailer's ≤24 h
   * last-seen snapshot after its LIVE pass stayed silent for the query.
   * Flagged rows sort below every live row and render their snapshot
   * collection clock ("collected HH:MM"), so a filled column never reads as
   * a fresh answer. The live path stays primary: a fresh live answer replaces
   * the snapshot automatically on the next query.
   */
  fromSnapshot?: boolean;
  /**
   * The offer's own warranty statement, when the catalog knows it. Absent on
   * rows that never carry one (a grocery offer, a live row the catalog has
   * not stamped): the card then shows no warranty label.
   */
  warranty?: string;
  /**
   * KD per kg / litre / 100 ml / 100 pieces for THIS listing's own pack, when
   * the catalog parsed one. Absent when the listing states no pack or the
   * value falls outside its category's plausible band.
   */
  unitPrice?: UnitPrice;
  /** The pack label this offer's own title or structured size states. */
  packLabel?: string;
}

export interface Coupon {
  /**
   * REEA-1466 — stable metadata id of the retailer-published record this
   * coupon came from (e.g. `xcite:<discountId>`, `eureka:gift-coupon:<itid>`).
   * A record carrying one is a REAL fetched coupon, never a derived was-price
   * entry. Aggregate metadata only — no user/session/query identifier.
   */
  id?: string;
  code: string | null;
  description: string;
  discount: string; // human-readable, e.g. "10% off" or "$5 off"
  expiresAt: string | null; // ISO 8601
  /**
   * REEA-760 — the issuing retailer, stamped onto the record by the hop that
   * delivered it (live-at-query-time attribution). Records without one fall
   * back to the card's cheapest ANSWERING merchant at render time — never a
   * guess beyond what the served rows carry.
   */
  merchant?: string;
  /**
   * REEA-1466 — the retailer's own terms text, verbatim (EN side of the
   * record). Rendered beside the code so the shopper can judge redeemability.
   */
  terms?: string;
  /** REEA-1466 — the same terms as published in Arabic, when the retailer
   *  serves them (Xcite publishes both; Eureka's type label is localized). */
  termsAr?: string;
  /** REEA-1466 — the exact retailer URL the record was fetched from. */
  sourceUrl?: string;
  /** REEA-1466 — ISO time the record was fetched. Shown on the coupon line;
   *  older than 24 h renders stale and never claims a live discount. */
  fetchedAt?: string;
  /**
   * REEA-1466 — true only when the discount is deterministic for a SINGLE
   * unit of THIS product (fixed amount, or a percentage with a computable
   * cap). False/absent means the coupon is qualified: it renders its terms
   * and never changes the comparison/effective price.
   */
  deterministic?: boolean;
}

export interface ProductVariation {
  id: string;
  label: string; // e.g. "64GB / Black"
  priceDelta: number; // relative to the base offer
  /**
   * REEA-963 FR-3.3 — true when every offer classified into this variant
   * family was flagged by the sanity pass: the chip renders the "price needs
   * verification" warning state instead of a price (no price can be claimed
   * from flagged members only).
   */
  needsVerification?: boolean;
}

export interface ProductAlternative {
  productId: string;
  title: string;
  /**
   * KWD-space numeric of the referenced item's cheapest visible offer
   * (REEA-254 item B, REEA-604). Every comparison — cheaper-alternatives
   * membership, ordering and the rail's "from" line — reads this ONE
   * converted figure; it is never a raw native amount.
   */
  fromPrice: number;
  /**
   * REEA-1236 — ISO 4217 code of the offer `fromPrice` was derived from. The
   * rail must state whether the printed figure is native or converted: a
   * SAR-sourced entry renders "≈KD 267.57", never a bare native amount under
   * a KD label. Absent on legacy snapshots (treated as KWD-native).
   */
  fromCurrency?: string;
  /**
   * REEA-1236 — that same offer's own effective figure in `fromCurrency`.
   * Used only for the honest fallback: when the reference conversion has no
   * factor for the code (REEA-195 pass-through) or the render guard rejects
   * a suspicious converted figure, the rail prints this native amount with
   * its own currency symbol instead of a KD label.
   */
  fromNativePrice?: number;
  /**
   * REEA-1360 reopen (REEA-1343) — the referenced item's own retailer image,
   * when the served record carries one. The alternatives ledger renders it
   * through the existing /api/image proxy in a 64px thumb; absent means the
   * renderer shows the product monogram tile (never a stock photo).
   */
  image?: string;
}

/** A single normalized product record from the feed. */
export interface NormalizedProduct {
  productId: string;
  /** The catalog's readable product slug — the canonical `/product/<slug>`
   *  address, when this record came from the catalog. Cards and share links
   *  use it instead of the UUID, so a shared link opens the indexed page
   *  directly instead of redirecting from an id. */
  slug?: string;
  title: string;
  /** The catalog's Arabic title, when the source published one. An Arabic
   *  results page shows it instead of the English title. */
  titleAr?: string;
  /** The catalog's own listing condition, when it is not a new single item. */
  condition?: "pre-owned" | "refurbished" | "bundle";
  brand: string;
  image?: string;
  offers: PriceOffer[];
  coupons: Coupon[];
  variations: ProductVariation[];
  alternatives: ProductAlternative[];
  /**
   * REEA-592 (REEA-575 spec R2) — the capped secondary "Pairs with" row:
   * complementary accessory items of this card's product, cheapest-first,
   * max 3 entries. Optional: an empty or absent list renders NOTHING (R4),
   * so feed seeds and older snapshot records stay valid without it.
   */
  pairsWith?: ProductAlternative[];
  /**
   * ISO 8601 timestamp of the scrape that produced this record (REEA-65 §4.1).
   * Mapped 1:1 from the feed's existing `scraped_at` metadata — no new data is
   * collected. Missing/undefined renders "Verification date unknown".
   */
  scrapedAt?: string;
  /**
   * REEA-1070 AC10 — the same scrape moment as epoch milliseconds so the
   * EN/AR UI can humanise the collection timestamp itself ("just now /
   * 4 min ago" / `حُدِّث قبل دقيقتين`), never a preformatted "0s ago".
   */
  scrapedAtEpochMs?: number;
  /**
   * REEA-540 Bet A — the results-list confidence line: min/max of the
   * merchant-day observations the last-seen store kept for this query
   * (REEA-510 rows) inside the rolling 14-day window. Computed SERVER-side
   * when the snapshot is built (src/lib/seen-range.ts); absent when the
   * window holds fewer than 3 distinct observation days — the card then
   * renders nothing. The detail view keeps its hierarchy and never shows it.
   */
  seenRange?: SeenRange;
  /**
   * REEA-1200 / REEA-1201 (Bet 7A) — the payload's own scope decision for this
   * card, computed server-side by the relevance gate. The shopper-facing UI
   * only READS this value: primary/variant cards form the shelf, accessory
   * cards ride the labelled accessory band, consumable cards the related band.
   * Never derive it client-side — absent on feeds that predate the gate, and
   * the renderer then falls back to the existing confidence partition.
   */
  productScope?: ProductScope;
  /**
   * REEA-1200 — why the relevance gate kept this card. Machine-readable so the
   * verify ticket can classify without guessing. The UI never re-derives it.
   */
  matchReason?: MatchReason;
  /**
   * REEA-1238 AC 7B-2b — set server-side by the category shelf classification
   * when this card compares retailers ACROSS markets (an identity merge that
   * joined a Kuwait lane with a labelled cross-market row, e.g. the pinned
   * Panadol pack at Danube Home SA + BinSina). The market-scoped render keeps
   * the other-market rows tagged for such a card so the merge is visible on
   * ONE card (REEA-1142 labels the rows); the headline, the "from" figure and
   * the in-market depth count still read the selected market only. Absent on
   * ordinary cards and on feeds that predate the flag.
   */
  comparisonAcrossMarkets?: boolean;
  /**
   * REEA-1450 — the Kuwait-first market tier, computed SERVER-side from this
   * card's own offer rows (lib/market-tier.ts) and stamped on every served
   * snapshot path. `in_market` = at least one Kuwait retailer with an offer
   * row; `foreign_only` = none. The shopper-facing UI only READS this value:
   * it renders `data-market-tier`, orders every `in_market` card above every
   * `foreign_only` card, and puts the foreign-only cards in their labelled
   * band. Never derive the tier client-side — absent on feeds that predate the
   * floor, and the renderer then re-derives it with the same pure predicate.
   */
  marketTier?: MarketTier;
  /**
   * REEA-1589 — the number of distinct KUWAIT-SERVING lanes whose offers this
   * card carries, computed SERVER-side from the fetched offer merchants (the
   * same lane-country definition the match floor's shelf assembly uses). This
   * is a different question from `data-in-market-retailers-kw` (which counts
   * storefront-market Kuwait rows): a Kuwait-serving lane may price in AED/SAR
   * while its rows are labelled honestly as foreign prices. Published so a
   * panel can measure the match-floor criterion ("≥2 Kuwait lanes on one
   * card") from the served payload without guessing, and so the renderer never
   * derives it client-side. Absent on feeds that predate the field.
   */
  kwServingRetailers?: number;
  /**
   * The catalog's own category for this product. The card and its facets report
   * this value; a live row (which has no catalog category) leaves it absent and
   * the renderer falls back to its title classifier. One notion of category:
   * the database one wherever the catalog knows it.
   */
  categorySlug?: string;
  /** The department the catalog category derives to (`/d/<dept>`), or absent
   *  for a live row or an Other product. */
  department?: string;
  /** Structured attributes the catalog published (net weight, size, storage),
   *  so a card's pack/unit-price read uses the retailer's own statement. */
  specs?: Record<string, string>;
  /**
   * REEA-1913 — a card that groups one model + storage across its colours.
   * `variantCount` is the number of colours the card stands for; the card
   * paints the cheapest colour and opens that colour's page. Absent when the
   * row is one colour (or a live row that never folded).
   */
  variantCount?: number;
  colourOptions?: string[];
  /**
   * The catalog's own family identity for this row, when it came from the
   * catalog: the matcher's `family_id` / `family_key` are hints the results
   * view folds one model family card with. Absent on live rows.
   */
  familyId?: string | null;
  familyKey?: string | null;
  /**
   * REEA-1430 — the query intent the serve-time classifier resolved for this
   * card's query. Payload-carried so the renderer, the EN and the AR page read
   * ONE server decision instead of each guessing client-side.
   */
  intent?: QueryIntent;
  /**
   * REEA-1430 — what this card IS relative to that intent (`hero` answers the
   * query, `in_scope` is a same-family variant, `accessory` a companion
   * product, `related` affinity only). The banding and the zero-hero honesty
   * line read this field; the UI never re-derives it.
   */
  scope?: CardScope;
  /**
   * REEA-1709 — the shelf slot this candidate was kept in by the serve-time
   * match/keep step. `primary` (or absent, on feeds that predate the field) is
   * the comparison-led shelf; `more` is a candidate the shelf assembly could
   * not spend a slot on but the run DID return — it renders in the labelled
   * "more/similar" rail instead of being discarded before render. Stamped
   * SERVER-side so the rail, the funnel fold and the counters read one
   * decision; never derived client-side.
   */
  shelfSlot?: "primary" | "more";
}

/**
 * REEA-1450 — the two market tiers a results card can carry. Exported here so
 * the stamping module, the shelf chain and the card read ONE enum.
 */
export type MarketTier = "in_market" | "foreign_only";

/**
 * REEA-1200 (Bet 7A-1) — what the card is relative to the queried product:
 * `primary`/`variant` are in scope (the shelf); `accessory` rides the labelled
 * accessory band; `consumable` is a consumable-class item that is not the
 * product (the related band). Exported so the gate, the shelf chain and the
 * probe read ONE enum.
 */
export type ProductScope = "primary" | "accessory" | "consumable" | "variant";

/**
 * REEA-1430 — the query intent the serve-time classifier resolved for the
 * shopper's query. `model` names one product model ("iphone 15"), `category`
 * names a product aisle ("laptop", "air fryer"; "ps5" is a platform, so it is
 * a category), `accessory` names a companion product ("screen protector"),
 * `brand` names a brand only ("sony"), and `generic` is everything else.
 * Server-side and payload-carried so EN and AR render the same bands.
 */
export type QueryIntent = "model" | "category" | "accessory" | "brand" | "generic";

/**
 * REEA-1430 — what one served card IS relative to the query intent:
 * `hero` answers the query (the exact model, or a product of the queried
 * category), `in_scope` is a same-family/other-variant product, `accessory`
 * is a companion product, and `related` is affinity only. The shelf bands and
 * the zero-hero honesty line read this field; the UI never re-derives it.
 */
export type CardScope = "hero" | "in_scope" | "accessory" | "related";

/**
 * REEA-1200 (Bet 7A-1) — why the card matched: the query's own identity
 * (`query_token`), its brand/family (`brand_family`), the retailer's ranking
 * under the queried class without token evidence (`storefront_ranked`), or
 * affinity only (`related`). A `related` card never fills a primary slot
 * (AC 7a-6), even when its scope reads primary/variant.
 */
export type MatchReason = "query_token" | "brand_family" | "storefront_ranked" | "related";

/** REEA-540 Bet A — one endpoint: the native figure and its scraped currency. */
export interface SeenRange {
  min: { price: number; currency: string };
  max: { price: number; currency: string };
  /**
   * REEA-1167 — true when exactly one scoped observation survived the
   * product/market fold. The card then renders "First seen: <price>" (a
   * single observation is honest) instead of a 14-day range.
   */
  firstSeen?: boolean;
}

export interface SearchResult {
  query: string;
  products: NormalizedProduct[];
}
