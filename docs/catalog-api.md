# Catalog read APIs — product, offers, price history, deals, categories

**Plan:** §5.3 items 3–4 · **Program:** REEA-1769 · **Owner:** Fullstack

These are the read APIs the new product, deals and category screens consume. They
read Reemco's own catalog in Postgres; no retailer is fetched on the request
path. Every offer traces to a `source_url` and a `fetched_at`, and every
"was" price traces to a `price_history` observation.

## Data rules (enforced by the code, not the renderer)

- **Kuwait only, KWD only, 3 decimals.** Only retailers with `country = 'KW'`,
  `currency = 'KWD'` and `enabled` are read. Every amount is a 3-decimal string
  (`"279.000"`); totals are exact integer-fils arithmetic.
- **Freshness.** An offer older than 48 h is returned with `stale: true`, but it
  never sets the best price, the best total or a deal's current price.
- **Validated was-price.** A `was` amount exists only when Reemco observed the
  higher price itself: a `price_history` row for the same offer, within 30 days,
  strictly before the observation that set the current price. A retailer's
  compare-at price (`offers.was_price_kwd`) is never used. Every deal carries
  `wasObservationId` and `dropObservationId` (the `price_history` rows), so the
  claim can be checked directly.
- **Nothing is invented.** No offer, no history point and no "was" line is
  fabricated. Empty catalog → empty list, never a placeholder row.
- **Guidance is deterministic.** The PDP verdict compares the current lowest
  fresh listed price with the observed 90-day minimum and median: `good` when
  within 2 % of the observed minimum, `fair` when at or below the median,
  `high` when above it, `unknown` until 14 days of history exist.

## Endpoints

All routes are `GET`, `runtime = "nodejs"`, and return `{ "ok": true, ... }` or
`{ "ok": false, "error": "..." }` with a 4xx/5xx status. `503` means the catalog
database is not configured on this host. Responses carry a short shared cache
(`s-maxage`), so a catalog read never blocks on a retailer.

| Route | Purpose |
|---|---|
| `/api/catalog/products/<id-or-slug>` | Product detail: gallery, specs, every Kuwait offer sorted by total including delivery, best offer, freshness and history summary. |
| `/api/catalog/products/<id-or-slug>/price-history[?days=30\|90\|365]` | Our own price observations in the 30/90/365-day windows, with min/max/average and the buy guidance. Default returns all three windows. |
| `/api/catalog/deals[?limit=1-100&category=<slug>&min_drop_pct=0-100]` | Validated price drops, one row per product, biggest first, with the category chips that have drops. Default `min_drop_pct` is 5. |
| `/api/catalog/categories` | Curated categories with product/offer counts and the lowest current price. |
| `/api/catalog/categories/<slug>[?limit=1-100]` | One category and its top products ranked by number of Kuwait stores, then popularity. |

Server components should import the same functions the routes call
(`src/lib/catalog/product-read.ts`, `history-read.ts`, `deals-read.ts`,
`categories-read.ts`) instead of making an HTTP round-trip to themselves.

### `GET /api/catalog/products/<id-or-slug>`

```json
{
  "ok": true,
  "product": {
    "id": "…", "slug": "honor-magic-9-…", "titleEn": "Honor Magic 9", "titleAr": null,
    "brand": "Honor", "status": "active",
    "category": { "slug": "phones", "nameEn": "Phones", "nameAr": "الهواتف" },
    "specs": { "storage": "512 GB", "color": "Silver" }
  },
  "gallery": [{ "id": "…", "url": "https://…", "stored": false, "sourceUrl": "https://…", "retailerSlug": "blink", "position": 0 }],
  "offers": [{
    "id": "…", "retailer": { "slug": "blink", "name": "Blink" },
    "sourceUrl": "https://blink.com.kw/products/…", "fetchedAt": "2026-12-20T10:00:00.000Z",
    "priceKwd": "279.000", "deliveryFeeKwd": "2.000", "deliveryKnown": true,
    "deliveryEta": null, "totalKwd": "281.000", "inStock": true, "stale": false,
    "warrantyType": "official", "paymentMethods": ["knet"],
    "wasPriceKwd": "349.000", "wasObservedAt": "2026-12-15T09:00:00.000Z", "dropPercent": 20
  }],
  "bestOfferId": "…", "bestTotalKwd": "281.000",
  "offerCount": 4, "inStockOfferCount": 3, "storeCount": 2,
  "freshness": { "latestOfferAt": "…", "freshOffers": 4, "staleOffers": 0 },
  "history": { "firstObservedAt": "…", "lastObservedAt": "…", "observationCount": 12, "days": 41, "collecting": false }
}
```

- Offers are ordered by what the shopper pays: fresh in-stock by `totalKwd`
  ascending, then stale in-stock (real age in `fetchedAt`/`stale`), then
  out-of-stock. `bestOfferId` is the lowest total among fresh in-stock offers.
- `deliveryKnown: false` means the store does not state a delivery fee; the
  total then equals the listed price, and the row should say so rather than
  show a dash.
- `gallery.url` is the stored WebP path once the image worker has it, else the
  source URL. `retailerSlug` feeds "Image via <retailer>" on the PDP.
- `history.collecting` is `true` below 14 days of observations: the page shows
  "We are still collecting prices for this product" and no trend line.

### `GET /api/catalog/products/<id-or-slug>/price-history`

```json
{
  "ok": true,
  "productId": "…",
  "currentLowestKwd": "279.000",
  "windows": [
    { "days": 90, "points": [{ "observedAt": "…", "priceKwd": "349.000", "retailerSlug": "blink", "retailerName": "Blink" }],
      "minKwd": "279.000", "maxKwd": "349.000", "averageKwd": "314.000" }
  ],
  "summary": { "firstObservedAt": "…", "lastObservedAt": "…", "observationCount": 12, "days": 41, "collecting": false },
  "guidance": { "verdict": "good", "currentVsMinPercent": 0, "currentVsMedianPercent": -11 }
}
```

- `points` is the lowest price we observed at each observation event, replayed
  as-of that event; an offer that was observed out of stock drops out of the
  series. Nothing is interpolated.
- `averageKwd` is the mean of the plotted points (the chart's dashed average).
- The chart is LTR in both languages and only plots `points`; `guidance` is
  copy the server localises from `verdict` and the two percentages.

### `GET /api/catalog/deals`

```json
{
  "ok": true,
  "generatedAt": "2026-12-20T12:00:00.000Z",
  "catalogUpdatedAt": "2026-12-20T10:00:00.000Z",
  "total": 214,
  "drops": [{
    "product": { "id": "…", "slug": "…", "titleEn": "Honor Magic 9", "titleAr": null, "brand": "Honor",
                 "category": { "slug": "phones", "nameEn": "Phones", "nameAr": "الهواتف" } },
    "offer": { "id": "…", "retailer": { "slug": "blink", "name": "Blink" }, "sourceUrl": "…",
               "fetchedAt": "…", "priceKwd": "279.000", "deliveryFeeKwd": "2.000",
               "totalKwd": "281.000", "warrantyType": "official" },
    "imageUrl": "…",
    "wasPriceKwd": "349.000", "wasObservedAt": "2026-12-15T09:00:00.000Z", "wasObservationId": "18479",
    "dropObservedAt": "2026-12-20T10:00:00.000Z", "dropObservationId": "18501",
    "dropPercent": 20
  }],
  "categories": [{ "slug": "phones", "nameEn": "Phones", "nameAr": "الهواتف", "count": 42 }]
}
```

- One row per product: its biggest validated drop. `total` is the honest count
  of the validated set (after the category filter) before `limit`, for the
  "View all N drops" button.
- `dropPercent` is `1 − now/was` rounded to a whole percent; the UI's badge
  must match that arithmetic.
- `dropObservedAt` is when we observed the current price (the real "Drop seen
  …" time); a drop older than 48 h keeps its real relative time.
- `categories` lists only categories with at least one validated drop, so a
  chip never filters to an empty list.
- Check a row directly:

```sql
select id, price_kwd, observed_at from price_history
 where id in (<wasObservationId>, <dropObservationId>);
```

### `GET /api/catalog/categories` and `/api/catalog/categories/<slug>`

```json
{
  "ok": true,
  "categories": [
    { "slug": "phones", "nameEn": "Phones", "nameAr": "الهواتف", "parentSlug": null,
      "productCount": 3120, "offerCount": 4410, "minPriceKwd": "0.450" }
  ]
}
```

```json
{
  "ok": true,
  "category": { "slug": "phones", "nameEn": "Phones", "nameAr": "الهواتف", "parentSlug": null,
                "productCount": 3120, "offerCount": 4410, "minPriceKwd": "0.450" },
  "products": [{ "id": "…", "slug": "…", "titleEn": "…", "titleAr": null, "brand": "…",
                 "storeCount": 4, "offerCount": 7, "lowestTotalKwd": "279.000", "imageUrl": "…" }],
  "total": 2871
}
```

- Categories are the curated rows seeded by `db/migrations/0002_categories_seed.sql`
  (the same slugs the browse surfaces and home tiles already serve). Counts are
  catalog-derived: `productCount` counts active products linked to the
  category, `offerCount` counts fresh in-stock Kuwait offers. A category with
  no products stays in the list with zero counts — it is navigation, not a
  fabricated listing.
- Product ranking is by number of Kuwait stores, then popularity, then title —
  never a hand-picked list. `total` counts products with a fresh in-stock
  offer.
- Ranking and the per-product counters read `product_stats`, the derived
  aggregate the ingest path writes for the offers it stores
  (`db/migrations/0011_product_stats.sql`, `lib/catalog/product-stats.ts`).
  Each row carries the observation behind its cheapest fresh price, and the
  reads require that observation to be inside the 48 h window, so an expired
  offer never sets a price. A matcher rebuild rebuilds the table after its swap.
- `GET /api/catalog/stats` is a reporting read (catalog and per-retailer
  counters). It is memoized for 60 s and keeps answering the last payload
  while it refreshes; the payload carries its own `generated_at`, so a stale
  answer is labelled. A cold computation is 10–40 s; a repeat is under a
  second.
- `GET /api/catalog/audit` is a **board-only** diagnostic behind the same Basic
  credential as `/admin/*` (user `reemco`, password in `/etc/reemco/app.env`;
  `scripts/probe-match.mjs` sends it from `ADMIN_USER`/`ADMIN_PASSWORD`). It
  returns the integrity counts, multi-store and single-store samples and the
  price extremes, and it runs whole-catalog `order by random()` queries (about
  17 s / 260 KB), so an anonymous caller gets a 401 challenge before any work.

## Bank-card offers and retailer coupons

Plan §5.4. A promotion is a **published term**, not a price. It never creates an
offer and never moves `priceKwd`/`totalKwd`; it is shown beside the offers of
the store it names, while it applies.

Schema (`db/migrations/0007_promotions.sql`):

- `bank_card_offers`: `bank` (nbk, kfh, boubyan, gulf_bank, other), the
  eligible `card_label`, optional `card_network`, the `retailer_id` it applies
  at, `discount_kind` (percent/fixed), `discount_value`, `up_to`,
  `min_spend_kwd`, `max_discount_kwd`, EN/AR terms, the validity window,
  `source_url`, `fetched_at`, `validated_at`, `status`.
- `retailer_coupons`: the same rule columns plus the `code` (null for an
  auto-applied promotion) and EN/AR description. A coupon enters the catalog
  only after we read it from the retailer's own page; `validated_at` is that
  read.

Rules enforced in `src/lib/promotions/apply.ts`, shared by the API and the PDP:

- A record applies only while `status = 'active'` and inside its stated window.
- The minimum spend is checked against **this offer's price**.
- A percentage with a stated cap yields the exact saving in fils (rounded
  down); a fixed amount never exceeds the price.
- `up_to` without a cap yields no figure — the row states the ceiling ("up to
  15%") instead of inventing an amount.
- A bank campaign stays applicable until its stated end date and carries its
  read time as a "checked" stamp. A coupon has to have been read within 24 h to
  claim a saving.
- A promotion matches its store by catalog slug or the store name the offer row
  carries; a near-miss name never borrows another store's term.
- Writes go through `src/lib/promotions/write.ts` (`upsertBankCardOffer`,
  `upsertCoupon`), which rejects a non-KWD amount, a percent outside 0–100, a
  relative `source_url` or an unknown retailer.

The product read carries the applicable rows on each offer:

```json
"promotions": [{
  "id": "…", "kind": "bank_card",
  "line": "NBK card · 5% (−KD 50.000)",
  "savingKwd": "50.000", "minSpendKwd": "1000.000",
  "termsEn": "5% off Xcite purchases from KD 1,000 to KD 10,000 under the NBK Al Manzel Program.",
  "sourceUrl": "https://www.nbk.com/kuwait/nbk-rewards/search-offers.html",
  "fetchedAt": "2026-12-06T20:00:00.000Z", "stale": false
}]
```

The PDP (`src/app/product/[productId]/page.tsx`) reads the same rows and renders
the applicable bank-card/coupon line under the store wordmark on each offer row,
linked to `sourceUrl` with the terms as its title. A row shows at most one
bank-card offer and one coupon (the best applicable of each).

Seeded on the deploy that adds the tables, from the banks' own public pages:
NBK × Xcite (Al Manzel Program: 5% KD 1,000–10,000, 10% above KD 10,000), KFH ×
Alpha Store (up to 15%, to 31 Dec 2026), Gulf Bank × LuLu (LuLu Prepaid Cashback
Card, up to 5%), and Boubyan × JYSK (5%, lands when JYSK is ingested). The
promotions loader refreshes them with `fetched_at`/`validated_at`; the seed SQL
selects each retailer by slug, so a fresh catalog that has not ingested a store
gets no dangling row.

## Evidence on production

```sh
BASE=https://ns539626.ip-144-217-72.net
curl -s -H "User-Agent: Reemco-Fullstack/1.0" "$BASE/api/catalog/deals?limit=5" | jq '{total, drops: [.drops[] | {title: .product.titleEn, now: .offer.priceKwd, was: .wasPriceKwd, pct: .dropPercent, wasObs: .wasObservationId}]}'
curl -s -H "User-Agent: Reemco-Fullstack/1.0" "$BASE/api/catalog/categories" | jq '.categories[] | {slug, productCount, offerCount}'
```

The acceptance check for the deals rule is: every `wasPriceKwd` returned has a
`wasObservationId` that resolves in `price_history` within 30 days of
`dropObservedAt`, and no row comes from `offers.was_price_kwd`.

## Not in these APIs

- Search, facets and sorts live in the catalog search API
  (`GET /api/catalog/search?q=…`, see `docs/search.md`).
- WebP renditions are produced by the image worker (REEA-1783); until it lands,
  `gallery.url`/`imageUrl` carry the retailer's source URL and `stored` is
  `false`.
- Category mapping of retailer taxonomy onto the curated slugs is matcher work
  (REEA-1784). Until a product is linked, it has no `category` and does not
  appear on a category page; its offers and price history are unaffected.
