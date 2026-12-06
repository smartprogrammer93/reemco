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
