# Kuwait retailer sources

Recovery Plan §4 — every retailer's public source, ingestion method and rate
limit, recorded here so the catalog pipeline is auditable. Ingesters live in
`src/lib/retailers/<retailer>/` behind the shared `RetailerSource` contract
from REEA-1779 (`listProducts()`, `getProduct()`, `refreshOffer()`). The
ingester declares its `PolitenessConfig`; the ingest worker's `ctx.fetch`
enforces it, and `src/lib/retailers/registry.ts` is what the scheduler reads.
A store whose edge refuses the box's own address declares `egress: "kw"` and
takes the Kuwait proxy for its requests only (see "Egress map" below); no
process-wide proxy variable is set.

## Wave 1 — Shopify storefronts (REEA-1780)

All six are Shopify stores that publish their catalog at `/products.json`.
Captured from the live storefronts on 2026-12-06.

| Retailer | Domain | Source | Method | Rate limit | robots.txt | Catalog probe |
|---|---|---|---|---|---|---|
| Blink | blink.com.kw | `/products.json?limit=250&page=N` | Structured JSON | 1 request / 5 s, 10/min, concurrency 1 | `/products.json` allowed | ≥10,000 products (40-page probe cap), 100% image, 100% SKU, 0 barcodes, 2 retried 429s |
| Wibi | wibi.com.kw | `/products.json?limit=250&page=N` | Structured JSON | 1 request / 5 s, 10/min, concurrency 1 | `/products.json` allowed | ≥10,000 products (40-page probe cap), 99.9% image, 100% SKU, 0 barcodes, 0 429s |
| Zayoom | zayoom.com | `/products.json?limit=250&page=N` | Structured JSON | 1 request / 5 s, 10/min, concurrency 1 | `/products.json` allowed | 5,211 products, 100% image, 100% SKU, 0 barcodes, 0 429s |
| Astore | astorekw.com | `/products.json?limit=250&page=N` | Structured JSON | 1 request / 8 s, 8/min, concurrency 1 | `/products.json` allowed | 1,525 products, 99.9% image, 100% SKU, 0 barcodes; 91 429s at 2.5 s pacing and another at 6 s, so the gap is widened to 8 s |
| Switch | switch.com.kw | `/products.json?limit=250&page=N` | Structured JSON | 1 request / 5 s, 10/min, concurrency 1 | `/products.json` allowed | 282 products, 100% image, 100% SKU, 0 barcodes, 0 429s |
| Quadra Stores | quadrastores.com | `/products.json?limit=250&page=N` | Structured JSON | 1 request / 5 s, 10/min, concurrency 1 | `/products.json` allowed | 3,198 products, 99.7% image, 100% SKU, 0 barcodes, 0 429s |

Single-product reads re-read the cached `/products.json` page the product was
swept from (the ingester records `handle → page` during the full sweep). That
avoids `/products/<handle>.js`, which Shopify rate-limits hard
(`local_rate_limited`, `Retry-After: 60 s`) and which made every refresh run
burn its four attempts. The `.js` document remains only as a fallback for a
fresh worker process or a product that moved pages. `.js` publishes money in
cents (price × 100); every observed KWD price in the set has a zero third
decimal, so the conversion is exact and the stored amount is normalized to 3
decimals.

Every request carries the worker's honest User-Agent (from the REEA-1779
politeness preset, `ReemcoBot/1.0 (+https://ns539626.ip-144-217-72.net; catalog
crawler)`). `robots.txt` stopped being binding on 2026-12-09 (board decision
with the user), so ingesters no longer fetch it; the rate limits and backoff
below still apply. A
429/5xx answer gets a bounded retry with `Retry-After` and exponential backoff;
other 4xx answers are surfaced without retrying.

The production worker keeps one polite fetcher per retailer for the life of the
process, so the rate budget and 5 s minimum gap carry across jobs and ticks.
The scheduler runs the full catalog sweep once a day, on a per-store slot
derived from the slug so twenty sweeps do not land at once. Between those
sweeps, a Shopify store gets an hourly changed-only sweep with
`updated_at_min` (the `delta` job kind) instead of per-SKU page re-reads; the
daily full sweep remains the correctness backstop. Stores without a changed
feed keep a bounded per-SKU refresh (120 jobs per scheduler tick).

A 403 or a bot-protection page is a stop signal, not a retry: the fetcher
records it, the worker marks the run failed with the last good offers left in
place until they age past 48 h, and the job is not requeued. `/admin/ingest`
shows the last run status, current offers, and the trailing-24 h 429/403
counts per store. No rotating IPs, no UA spoofing, no browser tricks against a
block.

### What the parser emits

One `RawProduct` per sellable variant, per the REEA-1779 catalog contract:

- **Images:** `images[].src` and variant featured images, absolute https.
  Every fixture product has an image; a product without one is still emitted
  with `imageUrls: []` so image coverage stays measurable.
- **Variants:** storage/color/region options mapped into `attributes`, with
  per-variant price, strike-through (only when strictly above the price) and
  stock. `externalId` is `handle:variantId`; a multi-variant product's source
  URL carries the variant.
- **Identities:** manufacturer-looking SKUs become global MPNs, other SKUs stay
  retailer-scoped; GTIN is a global identity only when the published barcode
  validates (GTIN-8/12/13/14 check digit); model comes from an explicit
  `Model:` field or a `- MODEL` title suffix.
- **Delivery / payment / warranty:** read from the retailer's own tags and
  description. Structured tags win (`Delivery Availability: Two to Three Days`,
  `Warranty: One Year`, `Tabby_Enabled`, `hide_cod`, `No COD`, `International
  Buy`). `unknown` is recorded when the retailer says nothing — never invented.

## Wave 1 — electronics and appliance catalogs

Xcite, Eureka and Best Al-Yousifi are the electronics and appliance catalogs.
All three publish a structured source, so none needs HTML scraping or a
browser. Captured from the live endpoints on 2026-12-06.

| Retailer | Domain | Source | Method | Rate limit | robots.txt | Catalog probe |
|---|---|---|---|---|---|---|
| Xcite | xcite.com | storefront Algolia index `xcite_prod_kw_en_main` via `/api/algolia/proxy` for the sweep; product page `__NEXT_DATA__` (`meta.product`) for detail | Structured JSON | 1 request / 2.5 s, concurrency 1 | `/api/algolia/proxy` allowed (robots disallows cart/profile and `addToCart`/inventory only) | 27,961 items, 100% image, 99.7% model number, 0 bad prices, 47 requests |
| Eureka | eureka.com.kw | storefront Algolia index `instant_records` for inventory (price-partitioned: the index paginates only its first 3,000 records); `/list/getsngitmdet?id=…` (its product page's own call) for each item | Structured JSON | 20 item reads in flight, one request start every 50 ms (~11 items/s) | `Allow: /`, no crawl-delay | 4,883 live items (the sitemap lists 7,944 URLs, many stale), 100% image, model + item number from the spec table |
| Best Al-Yousifi | best.com.kw | SAP Commerce OCC `/occ/v2/best/products/search` and `/products/{code}` | Structured JSON | 5 search pages in flight, one request start every 300 ms | `/en/search` disallowed; the ingester reads OCC, not the storefront search | 11,356 items, 100% image, 89% model code, 0 bad prices, 114 requests |

**Why the product pages are not the sweep.** Xcite's sitemap lists ~61k
language URLs (~30k products) at one page each: at a polite rate that is more
than a day per sweep. The storefront's own index answers the same catalog in
~47 paced POSTs (price-partitioned, because the proxy caps a query at 1,000
hits). Eureka's product pages are Angular and carry the title but not
the price, so the item service (the call the page itself makes) is the only
structured detail source. Best's OCC search is the platform endpoint the plan
prefers.

**What each ingester emits**

- **Xcite:** one item per index record (`objectID` is the item SKU), KWD
  3-decimal price, strike-through only when higher, stock from the index
  status, image from the Amplience CDN, brand, model number and category. The
  product-page read adds the GTIN (`eanNumber`), gallery, specification table,
  delivery methods (free standard delivery fee and ETA) and payment/warranty
  terms when the page states them.
  - **Saudi gift cards are dropped at ingest.** The Kuwait index still lists
    Saudi gift cards and region-locked codes priced in SAR (`SAR`, `KSA`,
    `Saudi`, `ريال سعودي`, `السعودية`). A Kuwait shopper cannot redeem them, so
    `parseHits` and `parsePdp` skip them; Kuwaiti gift cards (KWD, no region
    token) stay. `SAR`/`KSA` are unambiguous codes, while the bare word "Saudi"
    only excludes a gift card or digital item (the physical "Saudi Cushion"
    stays). `db/migrations/0022_non_kw_gift_cards.sql` parks the offers already
    stored (`price_available = false`, `price_note = 'non_kw'`) and archives the
    products that held only those offers; the next sweep keeps them out.
  - **Slugs can be legacy aliases.** Xcite keeps the original URL after a
    rename: the Royal Oud perfume (SKU 199308) is served at
    `https://www.xcite.com/mont-blanc-emblem-100-ml/p`, and that page publishes
    the Royal Oud title and SKU. The storefront's own search links to that URL,
    and a title-derived slug soft-404s (HTTP 200 with no product data), so the
    index `slug` is the correct offer URL even when it reads like another
    product. Verify a store link by the landing page's SKU, not by its slug
    text; `refreshOffer` returns null when the page's SKU no longer matches the
    offer's.
- **Eureka:** one item per item-service record, KWD price, strike-through,
  stock quantity, gallery from `productimages/largeimages/`, description and
  the specification table. `Model` and `Item No` become identities; a spec
  `EAN`/`GTIN`/`Barcode` becomes a GTIN only when its check digit validates.
  Warranty type and ETA are read from the published text and stay `unknown`
  when the source does not say.
- **Best Al-Yousifi:** one item per OCC product record, KWD price,
  strike-through, stock status, images served from the OCC host, manufacturer,
  category and classification features. The OCC product code is the retailer
  SKU and, when it is a manufacturer-style code, a global model; a `Model`,
  `EAN` or `GTIN` classification feature wins when present. Delivery modes
  give the fee (free mode) and ETA; warranty stays `unknown` because the OCC
  record publishes only optional paid plans.

### Old per-query search lanes

The per-query Shopify, Xcite, Eureka and Yousifi search hops are superseded by
these catalog ingesters. They stay in `COLLECTORS` (and stay tested) until the
catalog search path serves results (REEA-1787), so shoppers do not lose those
stores in the gap; then the lane dispatch is removed. The ingesters already
stop the per-query pressure: one sweep is tens of requests per store, paced.

## Wave 1 — structured Kuwait sources (REEA-1782)

Six more Kuwait retailers, each on its own structured source. Captured from the
live endpoints on 2026-12-06. Lulu reads the commerce feed behind its
Cloudflare-fronted storefront; Next Store is read through the box's headless
Chromium (the plan's source order 3). The rest use a platform or retailer API,
sitemap or schema.org JSON.

| Retailer | Domain | Source | Method | Rate limit | robots.txt | Catalog probe |
|---|---|---|---|---|---|---|
| Alpha Store | alphastore.com.kw | `/wp-json/wc/store/v1/products` | Woo Store API JSON | 1 request / 6 s, 10/min, concurrency 1, 10 attempts over 20 s-10 min (a 5xx burst must answer inside the 10 min stall watchdog) | `/wp-json/` allowed; the `?per_page=` rule does not match the API path | 2,952 products (`x-wp-total`); first 100 rows 100% image, 100% SKU, 100% priced; `orderby=` answers 403, so the sweep uses the default order |
| Jarir Kuwait | jarir.com/kw-en | Constructor `browse/group_id/all` | Structured JSON (the storefront's own search provider) | 1 request / 2 s, 20/min, concurrency 1 | Constructor host is outside the storefront zone | 10,000 items on the browse feed, 100% image, 100% MPN/GTIN on the captured page |
| Sultan Center | sultan-center.com | `mobile/api/menu` + `mobile/api/products` | App API JSON, category-scoped | 1 request / 2.5 s, 20/min, concurrency 1 | `Disallow:` empty | 146 leaf categories; 13,833 catalog rows (the app's own total); category sample 100 rows, 99% image, 100% SKU |
| Lulu Kuwait | gcc.luluhypermarket.com | storefront commerce API `/list/` + `/product/<pk>/` (JSON) | Structured platform API (`x-currency: kwd`), category-scoped | 1 request / 2 s, 20/min, concurrency 1 | The backend host answers `robots.txt` 404 (allow all); the storefront zone is not touched by the sweep | 23,964 KWD catalog rows (`pagination.total_count`); the backend caps one page walk at 10,000 rows, so the sweep uses 11 category scopes (Grocery split into its 5 published leaves); live sample 24,291 yields / 23,918 unique, 100% priced and GTIN, 99.99% image |
| Next Store | nextstore.com.kw | category nav + listing pages + product JSON-LD | Headless Chromium through the Kuwait egress | 1 request / 6 s, 10/min, concurrency 1 | Magento `Disallow` list only | `/sitemap_index.xml` exists (9,158 product/category URLs) but carries no price; 12 priced cards per listing page, 100% image on the captured page; PDP JSON-LD carries name, image, KWD price, availability and MPN |
| Nest | neststores.com | `/products.json?limit=250&page=N` | Shopify JSON | 1 request / 5 s, 10/min, concurrency 1 | Shopify `Allow: /` for public product/collection pages | 297 items on the first page, 100% image, 100% SKU |

Source notes:

- **Alpha Store:** the Store API publishes `prices.price` in minor units
  (`currency_minor_unit: 3`), so `6900` is stored as `6.900` KWD. Apple part
  numbers (e.g. `AP2MW2Q3`) become global MPNs; other SKUs stay retailer-scoped.
  The Store API intermittently answers HTTP 403 from some egresses; the
  ingester retries once after a pause and surfaces a persistent block in the
  run error. On 2026-12-10 the box's own address answered 403 on the Store API
  while the same request from the Kuwait egress answered 200, so the source
  declares `egress: "kw"`; its photos stay direct (`imageEgress: "direct"`),
  since the box's image fetch works and its 502s are the origin's own burst.
  The catalog keeps its last fresh offers until the next successful sweep
  (documented per plan §4).
- **Jarir Kuwait:** `GTM_final_price` is the running price when it is lower than
  `data.price`; `bar_code1`/`bar_code2` are stored only when the GTIN check
  digit validates; `metadata.mpn` and `metadata.model` become global identities.
  The www storefront answered HTTP 403 (Akamai maintenance) from the run
  egress, so the Constructor feed is the source; product URLs still point at
  `jarir.com/kw-en/...`.
- **Sultan Center:** the reference delivery area is `Salmiya`; the app's
  `mobile/api/products` is category-scoped (`categoryid`), and the menu gives
  the 146 leaf categories. `spclprice` is used only when it is lower than
  `price`.
- **Lulu Kuwait:** the storefront is Cloudflare-fronted, but the commerce feed
  behind it is not. The sweep reads `GET /list/` (250 rows per page) and
  `GET /product/<pk>/` from the backend host the storefront publishes in its
  own page payload, sending the storefront's `x-currency: kwd` header. Without
  that header the backend answers in AED, so the parser rejects a non-KWD
  priced item instead of storing an unconverted price. The backend stops one
  page walk at 10,000 rows, so the sweep walks 11 category scopes and splits
  Grocery (15,087 rows) into its five published leaf categories; the unfiltered
  `total_count` is 23,964. `warranty` months in the product attributes are
  stored as the official warranty (Lulu sells official stock);
  `shipment_type_kwt: Quick` becomes the published same-day service. The
  fixtures are live feed captures, including a GTIN, image, KWD price and
  stock. No headless browser is used for Lulu any more.
- **Next Store:** the storefront's own category navigation is the
  enumeration, and the listing page's toolbar distinguishes a category from a
  product page. The product page's JSON-LD supplies the identifier and
  availability; the listing card has no stock marker, so the refresh is what
  corrects it. The card's photo comes before its title link, so the parser
  reads the whole `<li class="item product product-item">` card: each product
  keeps its own photo and the last card on a page is not left without one. The
  lane is admitted through the Kuwait egress (class (c) in the
  egress map): the box's own address gets Cloudflare's block page on every
  path, and the hardened browser on the board's Kuwait relay renders the
  storefront (200, 200,679 B measured). The source declares `egress: "kw"`.
  A sitemap exists at `/sitemap_index.xml`, but it carries URLs, titles and
  images, not prices, so the browser walk stays the source.
- **Nest:** a Shopify storefront; the platform's `/products.json` is the
  structured source the plan prefers over a sitemap walk.

The registry now carries 25 Kuwait catalog ingesters: the six Shopify stores
from REEA-1780, the six structured sources above, Xcite, Eureka and Best
Al-Yousifi, the five Wave 2a sources, the three Wave 2b sources, and the two
Wave 3 sources below. Twenty-four are enabled for the scheduler. Ubuy Kuwait
stays registered but is disabled because it ships to Kuwait from abroad.

### Stock truth

An offer whose source publishes no availability state is stored with
`stock_unknown = true`, never as in stock. It stays sellable so a shopper can
reach it, but the per-store in-stock share counts known offers only, so
`/api/catalog/stats` reports `stock_signal: "unknown"` and a null share instead
of a fake 100%. An unknown observation never overwrites a state a product-page
refresh already read (the daily listing sweep cannot turn a known
out-of-stock offer back into "in stock").

- **Jarir Kuwait:** the Constructor feed has no availability field, and the
  refresh reads the same feed → unknown.
- **Taw9eel:** the Unbxd record's `availability` flag is read (`1`/`true` in
  stock, `0`/`false` out); the index only lists sellable items, so its 100% is
  the source's own answer. An absent flag is unknown.
- **ACE Hardware:** the filter card's `out-stock` block / "Add to cart" action
  is the state; the product page's `addToCartLink` disabled state is the refresh
  read. A card with neither is unknown.
- **Home Centre:** the category ItemList's schema.org `availability` is read;
  an absent one is unknown.
- **noon Kuwait:** the listing ItemList's `isBuyable` covers only some cards;
  an uncovered card is unknown, and the product page's offer availability is
  the refresh read.
- **Next Store:** the listing card has no stock marker → unknown; the product
  page JSON-LD availability is the refresh read.
- **Sephora Kuwait:** the product page JSON-LD availability is read; an absent
  one is unknown.

## Wave 2a — structured Kuwait sources (REEA-1800)

Five more Kuwait retailers, each on its own structured source. Captured from
the live endpoints on 2026-12-07. Virgin Megastore KW is parked forever below.

| Retailer | Domain | Source | Method | Rate limit | robots.txt | Catalog probe |
|---|---|---|---|---|---|---|
| Taw9eel | taw9eel.com | the storefront's own Unbxd index (`search.unbxd.io`, site `ss-unbxd-prod-taw9eel-ar41461681306069`) | Structured JSON search API | 1 request / 1 s, 60/min, concurrency 1 | the storefront's `Disallow` list covers checkout/customer/admin/wishlist; the Unbxd host is outside the storefront zone | 62,316 products in the index; 100 records/page; sampled rows carry image, SKU, KWD price and availability |
| IKEA Kuwait | ikea.com/kw/en | the storefront's category sitemap (`sitemaps/cat-en-KW_1.xml`) and its listing service (`sik.search.blue.cdtapps.com/kw/en/search?c=listaf`) | Structured JSON listing API | 1 request / 1 s, 60/min, concurrency 1 | `www.ikea.com/robots.txt` allows the storefront; the listing host is outside the storefront zone | 1,060 category URLs; 8,685 products in the listing total; 24/page; sampled article has image, article number and KWD price |
| Home Centre | homecentre.com/kw/en | the storefront's category sitemap (`sitemap_categories.xml`) and schema.org ItemList on each category page | Structured JSON-LD | 1 request / 4 s, 15/min, concurrency 1 | general crawler rules allow category/product pages; cart/checkout/account disallowed | 346 categories; 50 products/page; the product sitemap lists 20,000 URLs; sampled items carry image, price and availability |
| ACE Hardware | acekuwait.com | the storefront's own filter endpoint (`/products/filter/<slug>?page=N`) and product page Open Graph meta | Structured JSON product-card feed | 1 request / 6 s, 10/min, concurrency 1 | no `robots.txt` (the path returns the storefront HTML), so the default allow applies; the filter endpoint is the store's own call | 825 category links; sampled cards carry product id, URL, image and KWD price; the product page carries price, brand and delivery terms |
| Ubuy Kuwait (**disabled — cross-border**) | ubuy.com.kw | the storefront's own product listing API (`getProductListing`), which its search page calls | Structured JSON search API | 1 request / 2 s, 30/min, concurrency 1 | `/getProductListing` and `/product/` allowed; `/tag/`, checkout/customer/wishlist disallowed | 18,986 products (50/page); sampled records carry image, GTIN, stock, KWD price, category and brand |

Source notes:

- **Taw9eel:** the index publishes `sellingPrice` as the running price and
  `price` as the regular price; the strike-through is only stored when the
  regular price is higher. `sku` becomes a global MPN when it looks like a
  manufacturer code, and `productId` stays a retailer-scoped SKU. The
  `estimate_delivery` text is normalized to an ETA when it states hours;
  `inchoo_warranty` is a term, not a provenance, so a bare "1 Year" stays
  `unknown`. The index publishes the store's grey-"9" placeholder under a
  `/placeholder/` path for an item with no photo; the parser drops those URLs
  and the image worker treats the placeholder's content hash as "no image", so
  the product falls back to another store's photo or the category
  illustration.
- **IKEA Kuwait:** the listing service paginates a category with
  `window.offset`; the ingester stops at the category's own `metadata.max` and
  deduplicates articles seen in parent and child categories. The product page's
  schema.org record carries the article SKU, MPN, KWD price and availability
  for the hourly refresh.
- **Home Centre:** the category page's ItemList is the sweep source; `?p=N`
  walks a category that has more than one page. The product page's Product
  record supplies the detail read and the page's own payment copy (for example
  Cash On Delivery). The storefront's edge answers the box's egress with
  Cloudflare's **"Just a moment…"** JS challenge (`server: cloudflare`), so the
  source solves the challenge once in the ingest worker's Chromium, keeps the
  `cf_clearance` cookie the browser earned, and rides that cookie on the cheap
  plain fetches (re-solving when it lapses). The clearance navigation is taken
  on the 60 KB category sitemap, not the JS-heavy homepage, and the launch
  climbs the app container's arg ladder on a crash. The shared browser tier
  (REEA-1863) now renders the category sitemap and the plain fetches ride its
  clearance, so the sweep is live: **4,246 offers / 2,624 products at 100% image
  coverage**, refreshed daily. A refused category page stops only that category
  instead of the whole sweep, and the run fails only when the sitemap or every
  category page is refused, so a regression stays visible in the run log.
- **ACE Hardware:** the filter endpoint needs the storefront's CSRF token; the
  ingester reads it from the home page and re-reads it once if the token
  expires (HTTP 419). The filter card carries the sellable id, URL, image and
  price; the product page adds the brand and the published delivery terms. A
  payment method is recorded only when the page names one. The box's egress
  answered **HTTP 429** to the home page at the first rate, so the sweep is now
  one request every 6 s with a longer backoff.
- **Ubuy Kuwait (disabled):** the storefront's search page loads
  `getProductListing`; the ingester reads the same JSON, so the sweep is about
  380 pages rather than one product page per item. The box's egress answered
  **HTTP 429** to the listing at two requests in flight, so the sweep is one
  request every 2 s. A listing record carries the validated GTIN, the store
  product id, the running and original KWD price, stock, gallery, brand and
  category. The product page's `spconfig_data` is the detail read (one entry per
  variant) and its shipping/payment copy fills those facts. The store ships to
  Kuwait from abroad, so the source is registered with `enabled: false` and the
  scheduler no longer fetches it.

## Wave 2b — noon Kuwait, AIVI and Ooredoo (REEA-1801)

Three more Kuwait storefronts, each read from the source the storefront itself
uses. Captured from the live pages on 2026-12-08. Amazon.ae is excluded as
cross-border and Faces has no Kuwait storefront (see "Excluded — cross-border"
below).

| Retailer | Domain | Source | Method | Rate limit | robots.txt | Catalog probe |
|---|---|---|---|---|---|---|
| noon Kuwait | noon.com/kuwait-en | server-rendered category pages (product cards) + product page schema.org Product | Structured HTML / JSON-LD | 1 request / 3 s, 20/min, concurrency 1 | robots allows the storefront pages and disallows `/_svc/`, so the HTML pages are the source | 15 cards on the captured smartphones page, 100% image and KWD 3-decimal price; the product page carries the offer price, 8 images, model, SKU and availability. A listing read waits for the card selector `[data-qa="plp-product-box"]`: the grid streams 29% into a ~1.2 MB document, so the tier's 8 KB settle returns the head with no cards |
| AIVI | en-kw.aivi.com | the KW storefront's Algolia index `magento_en_kw_products_name_asc` (app `02X7U6O3SI`) | Structured JSON search API | 1 request / 2 s, 20/min, concurrency 1 | the storefront's `Disallow` list covers cart/checkout/account and facet query strings; the Algolia host is outside the storefront zone | 23,467 KW products; 1,000 records/page (6 pages); sampled records carry KWD price, gallery, stock, SKU, variant barcodes, brand and category |
| Ooredoo Kuwait | store.ooredoo.com.kw | the shop's sitemap (`/media/sitemap.xml`) + Magento product pages | Structured sitemap + page data | 1 request / 4 s, 15/min, concurrency 1 | Magento `Disallow` list (catalog, customer, checkout, `/*?`); the sitemap and product pages are allowed | 667 sitemap URLs, 522 single-segment product pages; the captured product page carries the outright KD price (596.000), the photo, stock and SKU |

Source notes:

- **noon Kuwait:** included only because it sells from stock in Kuwait: the KW
  storefront publishes a "noon delivery (KW)" service with `shippingOrigin` KW
  and `shippingDestination` KW ("Domestic delivery across KW"), quotes KWD, and
  its noon Express orders fulfil from Kuwait. The listing card is the
  enumeration; the product page's schema.org Offer is the price and stock read,
  and the offer's own shipping terms supply the fee and ETA. noon is also a
  marketplace, so an offer can be sold by a seller that ships from abroad (the
  captured offer is sold by "Viola-UAE"); the seller name is stored as an
  attribute so every offer stays traceable. The sweep walks the ten electronics
  categories the storefront's own navigation lists, up to 40 pages each, and
  saves its category+page so a restart resumes there. A listing page that
  parses no cards is re-read once: noon's grid streams late in a 1.2 MB
  document, so a card-less read is a truncated capture, not an empty shelf. A
  category's first page still empty after the re-read fails the run instead of
  being recorded as a sweep that stored nothing.
- **AIVI:** the KW index is the one the Kuwait storefront's own search and
  listing pages call. The AE/SA indices carry AED/SAR, and a record priced in
  another currency is rejected instead of converted. The index publishes
  `price` both as a per-country array and, on some records, as a single object
  (`objectID 691306`); both shapes are parsed, and an attribute published as an
  array (e.g. `material: ["Leather"]`) is joined rather than dropped. The
  index paginates at most 6,000 hits for one query, so the sweep reads the 122
  leaf categories it publishes and paginates inside each (a plain query is kept
  as a fallback for a product that sits in no leaf). The variant barcodes in
  `simple_products` are stored as GTINs only when the check digit validates;
  the shop SKU stays a global MPN when it looks like a manufacturer style code.
  Its records still name the retired image host `media.6thstreet.com`, which has
  no DNS record; the storefront's own page preconnects to `media.6media.me`,
  which serves the same catalogue paths (sampled 20/20, image/jpeg). The parser
  rewrites the host and the retired cached path, and the source declares the
  host move as `imageUrlAliases` so the image worker can recover rows stored
  before the rename without re-sweeping 22,521 offers.
- **Ooredoo Kuwait:** the listing cards show the monthly instalment (`KD 35
  /Month`) even on the "Cash" categories, so the card amount is never used as
  the offer price. The product page's own `pprice_gtm` is the outright cash
  price; a page without it (a plan or a service) is skipped. An instalment is
  kept as an `Installment` attribute only when the same product id publishes
  one, so the outright price and the plan price never mix into best price. The
  sitemap also lists landing pages (`plans.html`, `cash.html`,
  `vouchers-streaming.html`, …) that carry `name_gtm`/`pprice_gtm` for one
  featured item; only a page with the product media gallery is an offer, so
  those pages cannot become image-less pseudo-offers.

### Variant binding (REEA-1891)

A storefront that sells one model in several sizes publishes one page that
opens on its default variant. The catalog stores one offer per sellable
variant; the source each ingester reads exposes the variant as follows:

- **Shopify** (Blink, Wibi, Zayoom, Astore, Switch, Quadra, Nest, Chicbom):
  `/products.json` carries each variant's `option1/option2`, price and
  availability. The offer URL is `/products/<handle>?variant=<id>`, which opens
  that variant. The matcher folds the variant title into the title it matches
  on, so a 256 GB variant cannot land on a 512 GB card.
- **Ooredoo:** the product page's Magento swatch `jsonConfig` carries the
  storage × colour child matrix (`optionPrices`, `salableQty`, `images`). The
  ingester emits one offer per child. The page always opens the default child,
  so only that offer is confirmed; the rest are `variant_unconfirmed`.
- **stc:** the detail gateway publishes one configuration per capacity with its
  own price and stock, but the product URL is model-level and opens the first
  capacity. That capacity is confirmed; the rest are `variant_unconfirmed`.
- **Taw9eel:** the Unbxd record carries a configurable SKU's full option set
  (`productOptions`). When the title names no size and the options list several,
  the offer is `variant_unconfirmed`.
- **Zain:** the portlet publishes one price per storage; the product URL is
  model-level, so the default storage is confirmed and the rest are
  `variant_unconfirmed`.
- **Eureka, Best, Lulu, Jarir, Xcite, noon, AIVI, Boutiqaat, Home Centre, ACE,
  IKEA, Sultan, Alpha Store:** the offer URL is the item's own detail page (or
  the title states the variant), so offers stay confirmed.

A `variant_unconfirmed` offer is still stored and listed on the product page
under "Check size at the store", but it never sets a card's or product's
headline "from" price: `product_stats` and the PDP buybox exclude it.

## Wave 3 — Boutiqaat, Bath & Body Works Kuwait and Chicbom (REEA-1809)

Three more Kuwait storefronts, each read from the structured source its own
storefront uses. Captured from the live endpoints on 2026-12-08.

| Retailer | Domain | Source | Method | Rate limit | robots.txt | Catalog probe |
|---|---|---|---|---|---|---|
| Boutiqaat | boutiqaat.com/en-kw | the storefront's server-rendered category listing (`__NEXT_DATA__`, `?limit=1000&page=N`) and product-page payload | Structured page JSON | 1 request / 2 s, 30/min, concurrency 1 | the wildcard-between-slashes rule disallows trailing-slash paths, so every request uses the slash-free URL and follows its 301; the category sitemaps are allowed | 779 KW category URLs; `limit=1000` publishes 1,000 items in one page (a 1,206-item category answered in 2 pages); sampled items carry SKU, title, KWD 3-decimal price, photo and stock |
| Bath & Body Works | bathandbodyworks.com.kw | the storefront's Algolia index `bbw_prod_kw_product_list` (application `6TOQSJY0O6`, the public search-only key its pages ship) | Structured JSON search API | 1 request / 1.5 s, 30/min, concurrency 1 | the Algolia host is outside the storefront zone; the Cloudflare-fronted HTML is not read | 1,171 KW products in the index, 1,000 records/page; sampled hits carry SKU, EN+AR titles, KWD price, gallery, stock, GTIN and style code |
| Chicbom | chicbom.com | the storefront's Shopify `/products.json` feed and public product document | Structured JSON (`shopify_json`) | 1 request / 5 s, 10/min, concurrency 1 | the storefront's Shopify robots.txt allows the catalog paths | 2,330 KW products (Shopify country KW, currency KWD); sampled products carry title, 3-decimal KWD price, gallery and SKU; the catalog includes 41 Huda Beauty items (palettes, concealer, kohl, setting spray) |

Source notes:

- **Chicbom:** a Kuwait beauty storefront on Shopify, priced in KWD and
  delivering inside Kuwait from stock (its shipping policy promises same-day to
  two-day local delivery and lists card, Apple Pay and cash on delivery). It is
  the store that puts Huda Beauty on the shelf: the catalog carries the
  eyeshadow palettes the beauty queries name, with a Shopify CDN photo on every
  item. Shopify publishes the SKU but no barcode here, so the SKU stays a
  retailer-scoped identifier. Warranty provenance is not stated, so it stays
  `unknown` rather than guessed.

- **Boutiqaat:** the Kuwait storefront is a Kuwait retailer that ships from
  stock in Kuwait and quotes KWD; the catalogue is its own page payload, not a
  third-party index. `limit=1000` makes a category page carry 1,000 items, so
  the daily sweep is a few hundred paced page reads instead of one request per
  product. The parser emits one item per sellable SKU with the 3-decimal KWD
  price, the strike-through only when the regular price is higher, the photo
  from the listing (the product page adds the gallery), the stock count and the
  retailer SKU. Boutiqaat publishes no GTIN on these pages, so the SKU stays a
  global MPN when it looks like a manufacturer code and a retailer SKU
  otherwise. Its bank accounts were frozen in a 2025 investigation, so the
  retailer can disappear; the ingester is ready either way. The box's egress
  gets Cloudflare's **HTTP 403** for the category sitemap with both the plain
  ReemcoBot agent and a browser-shaped Reemco agent, while the same request
  answers 200 from the Kuwait egress; the module and fixtures are ready and the
  scheduler retries hourly (see "Post-launch blocks").
- **Bath & Body Works:** Alshaya's Kuwait storefront answers plain clients with
  Cloudflare's "Attention Required" shell (even with a browser user agent), and
  a headless render passes, but the storefront's own search calls a public
  Algolia index that answers plain JSON. The index carries the KW SKU, the
  Arabic title the storefront publishes, the KWD price, the gallery, stock, a
  barcode (stored as a GTIN only when its check digit validates) and the
  manufacturer style code (stored as a global MPN), plus the storefront's
  same-day/express delivery promises. The key below is the search-only key the
  storefront ships to browsers, not a secret. The product page publishes the
  store's own delivery options — standard delivery KWD 2.5, free above KWD 11,
  1-2 days; same-day KWD 3 before 2pm — so the ingester declares the standard
  rule as the store-wide policy.

### Wave 3 — blocked and reference sources

On 2026-12-08 the board parked **H&M Kuwait, Talabat (Mart and Tech Mart),
Virgin Megastore Kuwait and Pottery Barn Kuwait** forever: every egress measured
in REEA-1863, including the Kuwait home line, was refused or unreachable. They
are listed once in "Parked forever" below and are not probed, built, retried or
counted toward a coverage target. Sephora is re-checked at launch.

- **Sephora Kuwait** (`www.sephora.me/kw-en`): plain clients get **HTTP 403**
  from Akamai on every egress, and `/robots.txt` is 403 too; the hardened
  browser through the Kuwait egress reads it (**200**, 3.7 MB), so it is class
  (c) and declares `egress: "kw"`.
- **MOCI price list** (`moci.gov.kw`, "Prices and Types of Food Products —
  Supply"): the government reference for basic goods is a single PDF
  (`https://files.moci.gov.kw/mocisite/assets/content/links/link-1-1.pdf`,
  "Food Supply Items and Their Prices 2026"), not a storefront. It is not a
  store and is not counted in the store numbers; the e-service page is
  `https://e.gov.kw/sites/kgoenglish/Pages/eServices/MOCI/PriceList.aspx`.
  When the grocery comparison surface needs it, the PDF's table can be parsed
  into reference prices; no dependency is added for that today.

### Egress map (measured 2026-12-08, REEA-1863)

Every host below was measured three ways: a plain fetch and the hardened
browser from the production box on its own address, the same pair through the
Kuwait egress, and plain + browser from the agents' run container (Kuwait,
exit `37.34.225.63` — the same exit the egress uses). Plain fetch is
`ReemcoBot/1.0` with `robots.txt` first and paced requests; the browser is the
shared tier in `src/lib/retailers/headless.ts` (matched UA/client hints, hidden
automation signals, per-store persistent context).

| Host | Box plain | Box browser | Box + KW plain | Box + KW browser | Run container plain | Run container browser | Class |
|---|---|---|---|---|---|---|---|
| Home Centre `homecentre.com/kw/en` | 403 challenge | 403 (challenge loop) | 403/200 intermittent | **200 — sitemap 60,267 B, product page 706,878 B, KWD 17.90** | 200 | 200 | (c) |
| Alpha Store `alphastore.com.kw` | **403 bot UA, 200 browser UA (2026-12-11)** | 200 | 200 | 200 | 403 bot UA / 502 browser on a cache MISS | 502 on a cache MISS | (a) with a browser UA |
| Next Store `nextstore.com.kw` | 403 Attention Required | 403 | 403 challenge | **200 — 200,679 B** | 403 | 200 | (c) |
| noon Kuwait `noon.com/kuwait-en` | timeout | 403 Akamai | timeout | **200 — 1,281,570 B** | timeout | 200 | (c)/(d) |
| ACE Hardware `acekuwait.com` | ECONNREFUSED | empty | ECONNREFUSED | **200 — 1,292,561 B** | 429 page + robots | 200 | (c) |
| Boutiqaat `boutiqaat.com/en-kw` | 403 | 403 | 403 | **200** | 200 | 200 | (c) |
| Sephora KW `sephora.me/kw-en` | 403 Akamai | 403 | 403 | 200 — 3,747,469 B | 403 | 200 | (c) |
| H&M KW `hm.com/kw/en` | 403 Akamai | 403 Cloudflare | 403 | 403 Cloudflare | 403 | 403 Cloudflare | (e) |
| Pottery Barn KW `potterybarn.com.kw` | connect timeout | 503 | connect timeout | 503 | connect timeout | renders 183,685 B | (d) |
| Virgin KW `virginmegastore.com.kw` | 503 | 503 | 503 | 503 | 503 | 503 | (e) |
| stc devices `stc.com.kw/en/devices` | 403 Akamai | **200 — 674,740 B** | 403 | 200 | 403 | 200 | (b) |
| Zain shop `zain.com/kw/en/shop` | 307 JS redirect | 307, 52 KB rendered | 307 | 307 | 307 | 307 | (b) |
| Talabat Mart `talabat.com/kuwait` | 403 | 403 | 403 | 403 | 403 | 403 | (e) |

Classes: (a) works now, (b) passes with the hardened browser, (c) blocked by
the box's IP/ASN while another egress passes, (d) network-unreachable, (e)
still blocked from every egress.

**The per-store egress opt-in.** A store whose edge refuses the box's own
address declares `egress: "kw"` on its `RetailerSource`; the polite fetcher then
builds an undici `ProxyAgent` for that store's requests only, and the browser
gets a dedicated context launched with `--proxy-server`. The address comes from
`REEMCO_KW_EGRESS_PROXY` (`http://10.9.0.1:3128` in `infra/compose.prod.yml`,
a WireGuard relay to the board's Kuwait home line). **No process-wide
`HTTPS_PROXY`/`HTTP_PROXY`/`ALL_PROXY` is set**: each opted-in store's requests
and its image-host fetches use the proxy; the database, the app and every other
store keep using the box's own address. If the tunnel is down,
the lane fails with `kw egress unreachable` — it never silently falls back to
the box IP.

Opted in today, from this map: **Home Centre, Next Store, noon Kuwait, ACE
Hardware, Boutiqaat, Sephora KW, Zain KW, Alpha Store**. stc stays direct;
Zain moved to the egress after the box measured a connect timeout to its
origin (`www.kw.zain.com:443`) while the Kuwait egress reads it. Alpha Store
moved on 2026-12-10 after the box's address answered 403 on the Store API and
the Kuwait egress answered 200.

**How their photos are read.** The same stores' image hosts refuse a plain
client. IKEA, ACE and Home Centre declare `imageFetch: "browser"` (and an
`imageConcurrency` of 4): the worker reads their photos through the store's
browser context without spending a request budget on a plain fetch that is
already refused. Boutiqaat declares `needsImageClearance` instead: the worker
solves the CDN's challenge once in the browser, then replays the clearance
cookie on its paced plain fetch (10 photos in flight), because a browser
navigation per photo through the Kuwait egress is slow. Every store that
declares nothing keeps the polite two-in-flight plain fetch. IKEA's photo host
additionally sets `needsImageClearance`; the clearance cookie is kept for the
ingest path.

**Allowlist additions requested from the board** (from the 2026-12-08 Phase 5
box probe): `jysk.com.kw`, `splashfashions.com`, `centrepointstores.com`,
`maxfashion.com`, `babyshop.com`, `mothercare.com.kw`, `almutawaph.com.kw`,
`dabdoob.com`. Those answer 403/405 to the box's own address and 200 to the
Kuwait egress, so they need `egress: "kw"` and a line on the proxy allowlist.
The other Phase 5 candidates (Abyat, Bloomingdale's, Oscar, Basharacare,
Grand Hyper, Kidztopia, Decathlon, Yiaco) answer the box directly and stay
direct; `static.aawweb.com` and `cdn.shopify.com` are reachable from the box,
so the image worker needs no allowlist entry. Boots Kuwait (`kw.boots.com`,
`media.alshaya.com`) and Spirit Pharmacy (`spirit.com.kw`, `dev.spirit.com.kw`)
also answered 200 from the box directly, so both stay direct with no egress.

**REEA-1865 scope (board, 2026-12-08):** Sephora KW, the stc device shop and
the Zain device shop only. H&M, Talabat, Virgin and Pottery Barn are parked
forever (see "Parked forever" below) and are not counted.

**Egress options if the home line is not a long-term answer** (board decides;
nothing bought): the live WireGuard relay is $0 incremental; a Kuwait
residential/ISP proxy pool is ~$3.5–8.5 per GB (≈$15–60/month at our sweep
volume); a single Kuwait static ISP proxy ~$2–5/month; a relay VM in Azure
Kuwait Central ~$15–30/month. A CAPTCHA solver (CapMonster $1–2 per 1,000) only
helps if a challenge turns interactive; it cannot fix the (e) blocks.

**Browser tier root cause (fixed).** The ingest container's Chromium died at
`page.content` with `SIGTRAP` because Skia aborted at
`SkFontMgr_FontConfigInterface.cpp: Not implemented`: the image shipped only
`libsqlite3-0`, so there was no `libfontconfig`, and the `@sparticuz/chromium`
bundle's `fonts.conf` points at Lambda-only paths (`/var/task/fonts`,
`/tmp/fonts`). `infra/Dockerfile` now installs `libfontconfig1`, `fontconfig`,
`fonts-liberation`, `fonts-dejavu-core`, `libnss3`, `libnspr4` (and `xvfb` for
headed mode), and `headless.ts` rewrites `fonts.conf` to include the image's
system fonts plus the extracted directory.


### R3.2 — the six bot-blocked lanes, re-admitted (2026-12-08)

The board's rule change allows a real-browser identity, challenge solving,
clearance cookies and a Kuwait egress; Kuwait-only, per-store pacing,
rate limits and backoff, and no invented data still apply (robots.txt is no
longer binding since 2026-12-09).

| Store | Class | How it reads now | Production (2026-12-09 01:45Z) |
|---|---|---|---|
| Alpha Store | (a) | Woo Store API direct from the box with the browser UA; 6 s gap, 10/min, ten attempts over 20 s-10 min; photos direct | 2,906 offers, 100% image, 0x 403, 0x 5xx; the 2026-12-10 403 was the CDN's crawler-UA rule, not the box's address |
| Home Centre | (c) | category sitemap + product pages through the KW-egress browser | 4,246 fresh offers (fetched 20:47Z), 99.95% image, 16x 403/24 h |
| Boutiqaat | (c) | storefront `__NEXT_DATA__` through the KW-egress browser | 29,796 fresh offers (fetched 01:35Z), 99.8% image, 12x 403/24 h |
| ACE Hardware | (c) | filter endpoint + product pages through the KW-egress browser | 4,404 fresh offers (fetched 20:47Z), 98.9% image, 0x 403, 0x 429 |
| Next Store | (c) | category navigation + product JSON-LD through the KW-egress browser | 564 fresh offers (fetched 23:21Z), 95.7% image, 0x 403, 0x 429 |
| noon Kuwait | (c)/(d) | listing + product pages through the KW-egress browser | 3,798 fresh offers (fetched 01:39Z), 100% image, 0x 403, 0x 429; the 01:26Z sweep finished ok |

Two defects were fixed on the shared tier rather than per store: a persisted
clearance cookie earned on the box's own address is dropped and the page asked
again clean (that is what failed Next Store's first sweep), and a refresh stops
on the first 403 instead of spending one blocked request per SKU (Alpha's 06:04Z
run recorded 162).

The stale-lane scheduler hole was fixed as well: a failed sweep no longer counts
as a recent attempt, so a lane with no fresh offers is swept at the next
scheduler pass instead of waiting for its daily slot. That is what moved Alpha
Store from 35 h stale to a completed 01:06Z sweep.

On 2026-12-09 02:09Z, 20 products per lane were checked card → product page →
store page: **120/120 passed** (same product, price and store). Home Centre,
Boutiqaat and ACE store pages were rendered in Chromium; Alpha Store, Next
Store and noon store pages were read through the free `r.jina.ai` reader because
this container's egress gets Alpha's 502 burst and Next Store's Cloudflare
challenge, while noon's Akamai edge resets HTTP/2. The ingesters themselves read
those pages on the box through the browser tier and the Kuwait egress.

The product photos are fetched by the image worker on the box's own egress, not
through a store's proxy, so the CDN hosts that are missing from the proxy
allowlist do not block photos: Boutiqaat 99.9%, Home Centre 100%, ACE 98.6%,
Alpha 99.6% of offers carry a stored image.

### Excluded — cross-border

The board's 2026-12-08 rule lists only stores that sell to Kuwait shoppers from
inside Kuwait. These are cross-border sellers that ship from abroad; they are
excluded even though they deliver to Kuwait and quote KWD. None is fetched.

- **Amazon.ae** — ships from the UAE; duties are payable by the buyer.
- **Faces** — `www.faces.com/kw-en` answers **HTTP 301** to
  `https://www.faces.ae/en`, so the "Kuwait" storefront is the UAE one and its
  stock ships from the UAE. It is a cross-border exclusion, not a post-launch
  block.
- **Namshi** — ships from the UAE.
- **Ounass** — ships from the UAE (its `.com.kw` domain does not make it a
  Kuwait store).
- **Ubuy Kuwait** — ships from abroad. Registered with `enabled: false` so the
  scheduler stops fetching it; the module and fixtures stay for a later
  re-admission.

### REEA-1865 — the three new Kuwait stores (built 2026-12-08)

The board narrowed REEA-1865 to these three stores on 2026-12-08. Each sells
from inside Kuwait (a Kuwait storefront in KWD, stock delivered from Kuwait).
All three now have a module behind `RetailerSource`, live fixtures and parse
tests; this is the access method each declares:

| Store | Egress | Access method | Source kind |
|---|---|---|---|
| Sephora Kuwait `sephora.me/kw-en` | `egress: "kw"`, photos `imageEgress: "direct"` | Kuwait product sitemap (`sitemap/en-KW/catalog/productSlugsCO-en_KW-*.xml`) → hardened browser per product page → schema.org Product record (KWD price, availability, photo, brand, department). The daily sweep reads a bounded 300-product head; the SKU in the sitemap URL lets it skip offers already stored in the window before paying for a browser navigation, so a deploy-interrupted sweep resumes where it stopped. When Akamai refuses the browser (a plain 403 "Access Denied", not a challenge), the free Jina reader renders the same page from its own browser and returns the HTML with the same record; the reader has its own direct polite fetcher (the store's Kuwait egress does not carry `r.jina.ai`), and the source uses it for the rest of that sweep and tries the browser again on the next one. The photos are on Sephora's global Salesforce CDN; the static Commerce Cloud host answers the box with a red-X placeholder, so the adapter rewrites each photo to the store's image-service host (`img-product.sephora.me/dw/image/v2/BKWK_PRD`), which renders the real photo, and takes `imageEgress: "direct"`; the hourly top-SKU refresh re-reads individual offers. | sitemap |
| stc device shop `stc.com.kw/en/devices` | direct | hardened browser once for the Akamai clearance cookie → `POST /api/client-cred` for the gateway bearer token → `dig-estoreAllDevices` JSON (90 devices, 67 priced) → `b2cSC_getProductDetailPage` per model for each storage's cash price, stock, photos and SKU. Images replay the same clearance cookie. | platform_api |
| Zain device shop `zain.com/kw/en/shop` | `egress: "kw"` | `sitemap_new.xml` plus the shop's category grids (smartphones, tablets, TVs, watches, gaming, laptops, accessories, internet devices) read with the shop's session cookie — the sitemap is stale (its retired product URLs redirect to a brand page), while the grid names the products the shop sells today → product page with the portlet's `cpDefinitionId`, `p_auth` and availability map → `productOptions` for storage/colour → `checkCPInstance` for the cash price, SKU, MPN and GTIN. The box's own address cannot reach the origin (`www.kw.zain.com:443` connect timeout, IPv4 and IPv6 alike), so the store is opted into the Kuwait egress; its photos use the same egress. | sitemap |

The three modules are registered in `src/lib/retailers/registry.ts`; the
click-out allowlist in `src/lib/go.ts` now carries `sephora.me`, `stc.com.kw`
and `zain.com`.

Robots: Zain's `robots.txt` allows all and names its sitemap; Sephora's
`robots.txt` is readable (200) and allows the product paths; stc's
`robots.txt` answers the box with a 403, so the polite fetcher treats it as
"no rules" and the store is paced at 20 requests/min with a 3 s gap.

Sephora's ~18k SKU sitemap is why the sweep is capped: a browser page per SKU
would take most of a day and starve the other browser-tier lanes. The cap is
documented in the module; the hourly refresh keeps the top SKUs fresh.

The rest of the Kuwait-only candidates, for the gap beyond 30 stores:
- **Co-ops**: fragmented per society; the MOCI price list is the reference, not
  a storefront.
- **Samsung Official Store KW**: the storefront identity is unclear
  (`samsung.com/kw` answered 404).
- **Alshaya brands**: Bath & Body Works is ingested through its Algolia index
  above; H&M and Pottery Barn are parked by the board.
- **Al-Babtain**: the site did not respond to the probe.

### Relays removed

The Jina reader (`r.jina.ai`) and microlink (`api.microlink.io`) hops are gone
from the collector: the Next Store, Lulu, Ounass and Nest lanes now answer
through the challenge handshake and the local Chromium tier only, and the
`/api/echo` relay cell was removed with the tier. The Next Store ingester never
used a relay — it reads the storefront directly through the browser; Lulu reads
the commerce feed behind its storefront. Next Store's direct read is served
through the Kuwait egress (see above).

### Not built

- **Carrefour Kuwait** — MAF closed all stores and the site on 16 Sep 2025.
- **Cari** — exited Kuwait.
- **6thStreet** — now AIVI (Wave 2).

## Parked forever (board, 2026-12-08)

These four are out of every candidate, fallback and blocked list. They were
blocked or unreachable from every connection, including the Kuwait home line,
in the REEA-1863 egress map. Do not probe, build, retry or propose them again;
only the board brings one back, and only when the user explicitly asks.

| Store | Evidence (2026-12-08) |
|---|---|
| H&M Kuwait (`hm.com/kw/en`) | 403 Akamai/Cloudflare from every connection, including the Kuwait home line |
| Talabat Mart and Talabat Tech Mart (`talabat.com/kuwait`) | 403 Cloudflare from every connection, including the Kuwait home line |
| Virgin Megastore Kuwait (`virginmegastore.com.kw`) | 503 Akamai on every path, from every connection |
| Pottery Barn Kuwait (`potterybarn.com.kw`) | connect timeout/503; DNS also failed to resolve on a Kuwait-egress probe |

## Department coverage candidates (Phase 5 research, 2026-12-08)

Phase 5 of the departments plan sets a minimum number of major stores per
department. **Counting rule (plan D5):** a store counts for a department when
its in-stock offers in that department are among the top stores for that
department and above the plan's minimum. The plan's Phase 5 tally already
applies it: the hypermarkets' home and beauty ranges clear the minimum (Home 4,
Beauty 3–4), while their pharmacy aisles do not (Pharmacy 0). That is why the
same hypermarkets count for Home but not for Pharmacy. The ticket's "—" for
Beauty is stale: the plan says 3–4, and the catalog has two specialist
storefronts (Bath & Body Works 1,171; Chicbom 4,763) plus the hypermarket beauty
aisles. Specialist-only the count is 2; the gap to 5 is 1–2 under the plan's
rule and 3 specialist-only, and the candidates below close either reading.

The per-retailer offer totals on 2026-12-09 01:45Z (`GET /api/catalog/stats`) are
the cross-check: AIVI 22,521; IKEA 8,767; Lulu 24,371; Sultan Center 14,492;
Taw9eel 63,294; Bath & Body Works 1,171; Chicbom 4,763; Boutiqaat 29,796; Home
Centre 4,246; ACE Hardware 4,404; Alpha Store 2,906 (fresh 01:11Z); noon 3,798;
Next Store 564 — all six re-admitted lanes now carry fresh offers. The API exposes the department on the search path, not as a
per-store table, so the store counts are the plan's tally, not re-derived here.

**How the probe was run.** On 2026-12-08 the agents' run container egresses
from Kuwait (Zain, `37.34.225.63` — the same exit IP as the board's Kuwait
proxy), so the **KW** column is a real Kuwait-egress read: plain `curl` with
`Reemco-PM/1.0`, `robots.txt` first, 2 s gaps, then a headless Chromium render
for the challenged hosts. The Cloudflare result depends on the browser
identity: the default headless UA gets 403 ("Just a moment…"/"Attention
Required!") on Centrepoint, Max, Babyshop and Mothercare; a real Chrome 131 UA
gets 200 on Centrepoint, Max and Babyshop (Mothercare 200 in one run, 403 in
another). The "200 rendered" cells below mean "headless Chromium with a real
Chrome UA from the Kuwait egress on 2026-12-08"; the plain fetch is 403 and the
box is unmeasured. The production box's egress (`144.217.72.236`) is not reachable from the
container, so the **Box** column was measured from the box itself on
2026-12-08 for REEA-1863 (plain `ReemcoBot/1.0`, `robots.txt` first, 2 s
gaps). The hosts the box refuses are the ones that need `egress: "kw"` and a
line on the Kuwait proxy allowlist.

### Gap to the Phase 5 targets

| department | target | today | gap |
|---|---|---|---|
| Electronics (incl. appliances) | 10 | met | — |
| Home & furniture | 5 | 4 (IKEA plus Lulu, Sultan Center, Taw9eel home aisles) | 1 |
| Fashion | 4 | 1 (AIVI) | 3 |
| Beauty | 5 | 3–4 under the plan's tally (2 specialist storefronts: Bath & Body Works 1,171; Chicbom 4,763; plus the hypermarket beauty aisles); specialist-only 2 | 1–2 (3 specialist-only) |
| Grocery | 4 | 3 (Sultan Center, Lulu, Taw9eel) | 1 |
| Pharmacy & health | 3 | 8 (Taw9eel plus the specialists Oscar, Yiaco Med Shop, Al-Mutawa, Boots Kuwait, Spirit Pharmacy, Pharmazone and Metro Pharmacy) | met |
| Toys, kids & more | 3 | 0 specialists (Nest's 794 offers are hospitality, not toys) | 3 |

The ranked lists below close every gap. The first names in each list are the
ones to build; the rest are the fallback order if a source fails its first
sweep.

### Home & furniture — target 5

| # | Store | Kuwait-only check | Site | Likely catalog | Access method | Probe | Build note |
|---|---|---|---|---|---|---|---|
| 1 | Abyat | Kuwait home & furniture chain; homepage `abyat.com/kw/en` is 1.96 MB with 82 `KWD` markers; category payload prices in KWD (`price` fields); Kuwait delivery copy | abyat.com/kw/en | several thousand SKUs (545 in dining & kitchen alone; 2,868 category URLs EN+AR) | JSON API `api.abyat.com` behind the category pages, plus the category page's embedded prices; sitemap `/public/sitemaps/category_0.xml` | KW 200; Box 200 plain (www.abyat.com 2.06 MB) | Cheapest of the two new home sources: one category walk, prices already structured |
| 2 | JYSK Kuwait | Kuwait franchise; product page JSON-LD `priceCurrency: KWD` (5.43 / 1.95 on sampled pages), Kuwait delivery copy | jysk.com.kw | ~5,000 product pages (2 sitemaps, 14,125 URLs; 5,486 under `/sale-4/promotion/<slug>.html`) | Magento sitemap (`/media/sitemap/jysk_sitemap.xml`) + product page JSON-LD; robots allows the catalog | KW 200; Box 405 Human Verification — needs KW egress | Magento, same shape as Al-Mutawa; one product-page read per item |
| 3 | Home Centre Kuwait | Registered; KWD, free delivery (see above) | homecentre.com/kw/en | 346 categories, 20,000 product URLs | category ItemList + product JSON-LD, Cloudflare clearance | KW 200; Box browser 200 through the KW egress | Live: 4,246 offers / 2,624 products at 100% image coverage (REEA-1863 fixed the browser tier) |
| 4 | ACE Hardware Kuwait | Registered; KWD, free delivery over KWD 5 (see above) | acekuwait.com | 825 categories | filter endpoint + product page Open Graph | KW 200; Box 429 (per-IP throttle) | Already built; needs 6 s pacing from the box |
| — | Danube Home | no Kuwait storefront: `/kw/en` answers 404 and the sitemaps are AE/OM only | danubehome.com | — | — | KW 404 | Dropped — the Kuwait branch sells through a UAE storefront |
| — | Marina Home | Kuwait is a store-locator page on the UAE site; no KW online catalog | marinahomeinteriors.com | — | — | KW 200 (locator page) | Dropped — no Kuwait storefront |

### Fashion — target 4

| # | Store | Kuwait-only check | Site | Likely catalog | Access method | Probe | Build note |
|---|---|---|---|---|---|---|---|
| 1 | Bloomingdale's Kuwait | Kuwait department store; product JSON-LD `priceCurrency: KWD` (53.25), KWD/KD/د.ك prices and Kuwait delivery copy | bloomingdales.com.kw | ~90,000 product URLs (9 product sitemaps × 10,000, AR) | sitemap + product page JSON-LD | KW 200; Box 200 plain | Largest single fashion catalog; plain fetch works from Kuwait |
| 2 | Splash Kuwait | Landmark Kuwait fashion chain; product JSON-LD `priceCurrency: KWD`, Kuwait delivery copy | splashfashions.com/kw/en | ~30,000 products (3 product sitemaps × 10,000) | sitemap + product page JSON-LD | KW 200; Box 403 challenge — needs KW egress + browser | Same Landmark platform as Centrepoint; Splash answers plain, so it is the cheap way in |
| 3 | Centrepoint Kuwait | Landmark Kuwait; KWD; Babyshop, Splash, Lifestyle and Shoemart under one storefront | centrepointstores.com/kw/en | 25,000+ products (Landmark's Kuwait launch) | rendered pages; Cloudflare challenge solved by a browser | KW 403 plain / 200 rendered; Box 403 challenge — needs KW egress + browser | Counts as one store; the browser tier already solves it |
| 4 | Max Fashion Kuwait | Landmark Kuwait; KWD | maxfashion.com/kw/en | large (fashion for the family) | rendered pages; Cloudflare challenge | KW 403 plain / 200 rendered; Box 403 challenge — needs KW egress + browser | Fallback if Centrepoint's platform changes |
| 5 | Babyshop Kuwait | Landmark Kuwait kids fashion; KWD | babyshop.com/kw/en | large | rendered pages; Cloudflare challenge | KW 403 plain / 200 rendered; Box 403 challenge — needs KW egress + browser | Kids fashion, also useful for Toys |
| 6 | Boutiqaat | Kuwait marketplace; KWD, ships from Kuwait stock (see above) | boutiqaat.com/en-kw | 779 KW category URLs, 1,000 items per page | Next.js page payload | KW 200; Box 403 | Needs `egress: "kw"` plus the image CDN (REEA-1863) |
| — | Thyabna | Kuwait multi-brand fashion (Ipekyol, Twist, Mayoral) | thyabna.com | unknown | JS-only shell (114-byte response) | KW 200, empty body | Dropped for now — no server-rendered catalog to read |

### Beauty — target 5

| # | Store | Kuwait-only check | Site | Likely catalog | Access method | Probe | Build note |
|---|---|---|---|---|---|---|---|
| 1 | Boutiqaat | Kuwait marketplace; KWD, ships from Kuwait stock (see above) | boutiqaat.com/en-kw | 779 KW category URLs, 1,000 items per page | Next.js page payload | KW 200; Box 403 | Highest beauty yield; needs `egress: "kw"` |
| 2 | Oscar (Royal Pharmacy online) | Royal Pharmacy Kuwait chain; KWD, free delivery in Kuwait | oscarintkw.com | ~12,000 products (24 sitemap files, 12 unique product sitemaps × ~1,000; the `/en/` set repeats the same product IDs) | Shopify `/products.json` (paced; first touch answered 429) + sitemap | KW 200; Box 200 plain | Cheapest new beauty/pharmacy source; Shopify JSON in KWD |
| 3 | Al-Mutawa Pharmacies | Kuwait pharmacy chain; product JSON-LD `priceCurrency: KWD` (4.20), Kuwait delivery copy | almutawaph.com.kw | ~5,000 products (2,216 product URLs of 10,328 sitemap URLs) | Magento sitemap + product JSON-LD | KW 200; Box 405 Human Verification — needs KW egress | Same Magento shape as JYSK |
| 4 | Basharacare | Magento store group "Kuwait Store", base currency KWD, Kuwait website; COD and Apple Pay | basharacare.com/en_kw | ~10,000 products (12 google sitemaps) | sitemap + product JSON-LD | KW 200; Box 200 plain | Cloudflare edge, but plain fetch answered 200 from Kuwait |
| 5 | Sephora Kuwait | Kuwait storefront; KWD | sephora.me/kw-en | large | rendered pages | KW 403 plain and browser (Akamai); Box 403 | Built: KW-egress browser reads the product JSON-LD |
| 6 | Bloomingdale's Kuwait | also carries the beauty hall | bloomingdales.com.kw | part of the ~90,000 | sitemap + product page JSON-LD | KW 200; Box 200 plain | Same sweep as Fashion |
| 7 | The Body Shop Kuwait | Kuwait storefront; KWD | thebodyshop.com.kw | unknown | rendered pages | KW 522 (origin timeout); Box no response (000) — origin down | Blocked — origin is down; re-check |
| — | Bath & Body Works, Chicbom | already ingested (1,171 and 4,763 offers) | — | — | — | — | Count toward the target |
| — | Faces | `faces.com/kw/en` answers 404 and redirects to `faces.ae/en`; the "Kuwait" storefront is the UAE one and its stock ships from the UAE | faces.com | — | — | KW 404 | Dropped — cross-border (also in "Excluded — cross-border") |

### Pharmacy & health — target 3

| # | Store | Kuwait-only check | Site | Likely catalog | Access method | Probe | Build note |
|---|---|---|---|---|---|---|---|
| 1 | Al-Mutawa Pharmacies | Kuwait pharmacy chain; KWD; delivery | almutawaph.com.kw | 6,427 product URLs in the sitemap (2,215 canonical `/catalog/product/view/id/` pages + 4,212 category-path pages; all carry a Google image tag) | Magento sitemap `/media/sitemap/phr_sitemap.xml` + product page JSON-LD (`priceCurrency: KWD`, image, availability) and `data-product-sku` | KW 200; Box 405 Human Verification — needs KW egress (`egress: "kw"`); the photos on prod.aaw.com answer the box directly (`imageEgress: "direct"`) | **Built** (`almutawa`): sitemap + JSON-LD, 1 request / 1.5 s, 40/min, concurrency 2; the store's top-level aisles (vitamins, medications, mom-baby, home-health-care) map to pharmacy-health |
| 2 | Oscar (Royal Pharmacy online) | Kuwait pharmacy chain; KWD; free delivery (shipping-policy footer: "شحن سريع ومجاني جميع الطلبات") | oscarintkw.com (www) | ~12,000 products (24 sitemap files) | Shopify `/products.json?limit=250&page=N` | KW 200; Box 200 plain; the first touch answers 429 `local_rate_limited`, which the polite fetcher's Retry-After backoff rides out | **Built** (`oscar`): the shared Shopify source, 1 request / 5 s, 10/min, concurrency 1; `product_type` is a dosage form mapped in `source-map.ts`; 62% of a 1,029-product sample classifies pharmacy-health |
| 3 | Yiaco Med Shop (Yiaco's Kuwait shop) | Kuwait medical-equipment retailer; KWD; free shipping and delivery (footer) | yiacomedshop.com (yiaco.com is the corporate WordPress site, no catalog) | 164 products | WooCommerce Store API `/wp-json/wc/store/v1/products` | KW 200; Box 200 plain | **Built** (`yiaco-medshop`): the shared Woo Store API parser, 1 request / 3 s, 20/min, concurrency 1; the whole tree maps to pharmacy-health › medical-devices |
| 4 | Boots Kuwait | Kuwait health-and-beauty storefront of Boots Middle East (Alshaya); KWD; delivery across Kuwait | kw.boots.com (`boots.com.kw` does not resolve; the Kuwait storefront is on the `kw.` subdomain) | ~4,400 buyable products in the store's product index (4,413 at the 2026-12-12 probe); the product sitemap lists 9,702 URLs (the rest are not in the buyable index) | The storefront's own public Algolia product index (`bp_prod_kw_product_list`), with its app id, public search key and index name read from `/configs.json` on each run; price-partitioned pages, projected fields; `getProduct`/`refreshOffer` read the index's `getObject` by SKU. The product pages' JSON-LD carries the same price but no department path, so the index is the source | KW 200; Box 200 plain (sitemap, product page, index and photos on media.alshaya.com); no egress | **Built** (`boots`): 1 request / 2.5 s, 20/min, concurrency 1; 16 requests for the full sweep, 100% image, 97.9% GTIN, 100% stock; the store's own `gtm-category` paths map pharmacy-health (pharmacy, wellness, baby) and beauty (makeup, skincare, hair, personal care), and offers/brands/sale/new-in are buckets where the title decides; delivery KWD 2.5 (free above KWD 12), next day, KNET/cards/Apple Pay |
| 5 | Spirit Pharmacy (صيدلية سبيريت) | Kuwait pharmacy chain (Ministry of Health licence 3700016); KWD; free delivery across Kuwait | spirit.com.kw (storefront), dev.spirit.com.kw (its own JSON API host) | 6,305 products in the store's live-search API, of which 2,012 are in stock with a published image | The store's own public JSON API: `/api/v1/live-search` with `locale=en` and `locale=ar` (English and Arabic titles) in 200-item pages, and `/api/v1/products/<id>` for a detail read and refresh. `sitemap.xml` lists only six URLs, so the API is the catalog | KW 200; Box 200 plain (storefront, API and photos on dev.spirit.com.kw); no egress | **Built** (`spirit`): 1 request / 2.5 s, 20/min, concurrency 1; explicit stock and sale price; the store's own category slugs map medicine, devices, mother & baby to pharmacy-health and skincare, hair, oral care to beauty, with best-sellers/offers/price aisles as title-decided buckets; free delivery, 1-2 hours, COD/KNET/Apple Pay/Tabby |
| 6 | Pharmazone | Kuwait pharmacy and beauty storefront; Shopify `Shopify.country = "KW"`, prices in KWD, photos on the Shopify CDN | pharmazone.com (`pharmazone.com.kw` does not resolve) | 15,467 products in `/products.json` (62 pages of 250, then an empty page; the sitemap's 64 shards agree, so no archived handles) | Shopify `/products.json?limit=250&page=N`; the store publishes no `product_type`, so its own tags name the aisle | KW 200; Box 200 plain; Cloudflare answers HTTP 429 with `Retry-After: 60` on a burst, which the polite fetcher's backoff rides out | **Built** (`pharmazone`): the shared Shopify source, 1 request / 5 s, 10/min, concurrency 1, direct egress; the tag set is the store path and maps to pharmacy-health / beauty in `source-map.ts` |
| 7 | Metro Pharmacy | Kuwait pharmacy chain; KWD prices rendered as `KD x.xxx`; photos on its own host | metropharmacy.net | 3,313 product ids on the category tree's first pages (172 categories at `limit=100`) | OpenCart category tree (`index.php?route=product/category&path=<id>&limit=100`) then product pages (`route=product/product&product_id=<id>`); the Google sitemap feed is empty and `/sitemap.xml` is only a partial slice | KW 200; Box 200 plain; no egress needed | **Built** (`metro-pharmacy`): category tree + product pages, 1 request / 2.5 s, 24/min, concurrency 2, direct egress; the breadcrumb path maps to pharmacy-health / beauty |
| — | Al-Muthanna | Kuwait pharmacy chain | almuthanna.com | unknown | — | connection refused | Dropped for now — no site to read |

### Grocery — target 4

| # | Store | Kuwait-only check | Site | Likely catalog | Access method | Probe | Build note |
|---|---|---|---|---|---|---|---|
| 1 | Grand Hyper Kuwait | Kuwait hypermarket; rendered prices in KWD (10.000, 1.790, 0.270), Kuwait delivery copy | kw.grandhyper.com/kw/en | large hypermarket catalog; the sitemap lists pages only | rendered pages (Next.js SPA; no product sitemap) | KW 200 rendered; Box 200 plain (rendered prices) | Fourth grocery store; needs the browser tier because the catalog is client-rendered |
| — | Saveco | no own storefront; sells through Talabat | — | — | — | — | Dropped — no catalog to read |
| — | Co-ops | fragmented per society; the MOCI price list is the reference, not a storefront | — | — | — | — | Dropped |
| — | Carrefour Kuwait | closed all stores and the site on 16 Sep 2025 | — | — | — | — | Dropped |

### Toys, kids & more — target 3

| # | Store | Kuwait-only check | Site | Likely catalog | Access method | Probe | Build note |
|---|---|---|---|---|---|---|---|
| 1 | Dabdoob | Kuwait kids/toy retailer; KW storefront in KWD, "Deliver To: Kuwait City (Capital) - Kuwait", same-day delivery before 7 PM | dabdoob.com/en-KW | ~50,000 product URLs in the KW products sitemap | sitemap + product page JSON-LD (Next.js) | KW 200; Box 403 challenge — needs KW egress + browser | Largest toy catalog; one country sitemap per locale |
| 2 | Kidztopia | Kuwait branded toy store; KWD; delivery | kidztopia.com | 2,564 products (`x-wp-total`) | Woo Store API `/wp-json/wc/store/v1/products` | KW 200; Box 200 plain | Cheapest toy source: one Store API walk |
| 3 | Decathlon Kuwait | Kuwait storefront; KWD; delivery from Kuwait stores | decathlon.com.kw | ~3,000 products (3 product sitemaps × ~1,000) | Shopify `/products.json` (paced; first touch answered 429) + sitemap | KW 200; Box 200 plain | Sports is a Toys subcategory; Shopify JSON |
| 4 | Mothercare Kuwait | Alshaya Kuwait baby/child; KWD | mothercare.com.kw | large | rendered pages; Cloudflare challenge | KW 403 plain / 200 rendered; Box 403 Access Denied — needs KW egress + browser | Fallback |
| 5 | Babyshop Kuwait | Landmark Kuwait kids; KWD | babyshop.com/kw/en | large | rendered pages; Cloudflare challenge | KW 403 plain / 200 rendered; Box 403 challenge — needs KW egress + browser | Fallback; same sweep as Fashion |
| 6 | Nest | already ingested (794 offers); Shopify | neststores.com | 297+ | Shopify products.json | ingested | Hospitality/thermos, not toys; do not count it for the toy target |
| — | Toys R Us Kuwait | Kuwait toy chain | toysrus.com.kw | unknown | — | timeout plain and browser | Dropped for now — host never answers |
| — | Hamleys Kuwait | Kuwait toy chain | hamleys.com.kw | unknown | — | timeout plain and browser | Dropped for now — host never answers |
| — | Sports Corner | sc.boushahrigroup.com is a WordPress landing site (6 pages), no catalog | — | — | — | KW 200 | Dropped — no products on the site |

### Build order for Adapters (after REEA-1865)

1. **Abyat + JYSK** → Home & furniture 6 of 5 (target met).
2. **Bloomingdale's + Splash** → Fashion 3 of 4; add **Centrepoint** (browser tier) for 4 of 4.
3. **Boutiqaat** (with `egress: "kw"`) **+ Oscar + Al-Mutawa + Basharacare** → Beauty 6 specialist storefronts of 5 (target met either way); **Pharmacy 3 of 3** — Oscar, Al-Mutawa, Yiaco Med Shop, Boots Kuwait, Spirit Pharmacy, Pharmazone and Metro Pharmacy are built; `yiaco.com` itself has no catalog.
4. **Grand Hyper** → Grocery 4 of 4.
5. **Dabdoob + Kidztopia + Decathlon** → Toys 3 of 3.

Every candidate above passed the Kuwait-only check (KWD price read, Kuwait
storefront or store group, delivery inside Kuwait) except the ones marked
dropped. No foreign store is used to reach a count.

## Delivery, payment and warranty rules

Every Wave-1 ingester declares a store-wide commercial policy in its
`source.ts` next to its politeness config, and the worker fills that policy into
offers that do not state their own value. The listing always wins where it is
specific: a free-delivery item, an "International warranty" line, a `hide_cod`
tag. Payment methods are the union of the item's and the store's, because a
checkout method belongs to the store, not the cart line — except that an item's
own `hide_cod`/`hide_tabby`/`hide_creditcards` tags remove that method after the
union. A retailer that publishes no standard value leaves the field unset (or
`unknown` for warranty) rather than guessing.

A price-conditional delivery rule follows the offer's price: the stored fee is
0.000 at or above the published threshold and the paid fee below it, so a
Jarir order at 199.900 KD ships free, not for 3 KD.

The rules below were read from the retailers' own pages on 2026-12-07. The
evidence URL is the page each value came from.

| Retailer | Delivery fee | Delivery ETA | Payment methods | Warranty | Evidence |
|---|---|---|---|---|---|
| Blink | 1.000 KD | 1 day | KNET, card, Apple Pay, Tabby, COD | international | [shipping policy](https://blink.com.kw/policies/shipping-policy) (next-day 1 KD; same-day 1.5, 2 h 2.5, 1 h 4.5 KD), [terms](https://blink.com.kw/policies/terms-of-service) (K-NET, Visa/Master, cash, Deema/Taly), footer icons (Apple Pay), `hide_tabby`/`hide_cod` product tags (store default on). Stock is mostly global-version electronics (titles carry "(Global)"). |
| Wibi | not stated | 3 days | KNET, card, Apple Pay, Tabby, COD | official | [terms](https://wibi.com.kw/pages/terms-of-use) §3.1 lists KNET, Apple Pay, COD, credit card, Tabby/Deema/Taly; §7.6 says delivery time and charge vary by area/season/product. The ETA comes from the store's own `Delivery Availability: Two to Three Days` product tag; no single fee is published. Brand warranty via authorised service centres. |
| Zayoom | 0.000 KD (free) | not stated | KNET, card, COD | international | [shipping policy](https://zayoom.com/policies/shipping-policy) has no body; footer states "Cash, K-Net, Visa or MasterCard"; the store advertises free delivery on its app listing. Stock is largely global-version electronics. |
| Astore | 1.000 KD | 1 day | KNET, card, COD | international | [delivery policy](https://astorekw.com/pages/delivery-policy) (next-day 1 KD, 2-hour Xpress 2 KD), footer "Visa - MasterCard - Knet", terms refund table (cash). Products tagged `International Buy`. |
| Switch Electronics | not stated | 1 day | KNET, card | official | [shipping policy](https://switch.com.kw/policies/shipping-policy) (next-day home delivery, charge at checkout), refund clause names Knet/MasterCard/Visa, homepage "Auth. distributor" for Samsung/Oppo/Honor/Nothing/Anker; warranty is a 1-year repair via the authorised agent (Edge International). |
| Quadra Stores | 2.000 KD | 3 days | card, COD | official | [delivery information](https://quadrastores.com/pages/delivery-information) (next 3 working days, COD), [terms](https://quadrastores.com/pages/terms-and-conditions) §6.1 (2 KD inside Kuwait). Components are supplied through the local distributors. |
| Bath & Body Works KW | 2.500 KD, free above 11.000 KD | 1-2 days | KNET, card, Apple Pay, COD | not stated | [product page](https://www.bathandbodyworks.com.kw/en/buy-night-body-wash) "Delivery Options": same day KWD 3 before 2pm; standard KWD 2.5 or free above KWD 11, 1-2 days; Click & Collect. [Payments FAQ](https://www.bathandbodyworks.com.kw/en/help-center/payments) lists KNET, Visa, Mastercard, Apple Pay and cash on delivery. |
| Boutiqaat | not stated in the catalogue payload | not stated | not stated in the catalogue payload | not stated | The storefront's delivery-terms page is client-rendered, so the fields stay unset rather than guessed; the offers keep the listing's own facts. |
| Chicbom | not stated (shown at checkout) | same day to 2 days | card, Apple Pay, COD | not stated | [shipping policy](https://chicbom.com/policies/shipping-policy): express, same-day, next-day or within two days delivery inside Kuwait, with international delivery separately; fees are displayed at checkout. The storefront footer lists Visa, Mastercard, Apple Pay, Google Pay and cash on delivery. No warranty statement, so it stays `unknown`. |
| Xcite | 0.000 KD | 1-2 days | KNET, card, Apple Pay | official | [FAQ](https://www.xcite.com/faq) ("usually free delivery"), [payment policy](https://www.xcite.com/payment-policy) (KNET, Visa, Mastercard, Apple Pay), [warranty](https://www.xcite.com/warranty) (manufacturer/agent service). The 1-2 day standard is the product page's `FreeDelivery` / `deliveryMethod_oneTwoDays` method. |
| Eureka | 1.000 KD below 10.000 KD, free at/above | 2 days | KNET, card, COD | official | [delivery & installation](https://www.eureka.com.kw/Cms/DeliveryAndInstallation) (24-48 working hours; 1 KD only on orders under 10 KD, free at/above 10 KD), [warranty & repair](https://www.eureka.com.kw/Cms/WarrantyAndRepair) ("covered by the Distributor's Warranty"). |
| Best Al-Yousifi | 0.000 KD | 1-2 days | KNET, card, Apple Pay, Deema, Taly | official | [FAQs](https://www.best.com.kw/en/faqs) ("standard delivery is free anywhere in Kuwait", 1-2 working days; KNET/Visa/Mastercard/Apple Pay; Deema/Taly instalments; "at least a 1-year manufacturer warranty"). |
| Alpha Store | 1.000 KD | 1 day | KNET, card, COD | official | [terms](https://alphastore.com.kw/terms-conditions/) (1 KD delivery, normally within 24 hours), [payment & security](https://alphastore.com.kw/payment-security/) (Knet, Visa/Mastercard, cash/card on delivery); Apple Authorized Reseller, one-year supplier warranty via authorised service centres. |
| Jarir Kuwait | 3.000 KD below 20.000 KD, free at/above | not stated | KNET, card, COD, Deema, Taly | official | [shipping](https://www.jarir.com/kw-en/fast-free-shipping-mobile) (3 KD under 20 KD, free above), [FAQ](https://www.jarir.com/kw-en/customer-care/faq), [warranty policy](https://www.jarir.com/kw-en/customer-care/warranty-policy) (manufacturer or official agent warranty, min. one year). |
| Sultan Center | not stated | same day | KNET, card, COD | official | [help & support](https://www.sultan-center.com/cms-page/help-and-support-mobile) (minimum order 5 KD; pay at the door by cash, Knet or credit card; delivery slot chosen at checkout), [disclaimer](https://www.sultan-center.com/cms-page/tsc-disclaimer) (manufacturer's product warranty applies). No single fee is published; grocery orders are same-day. |
| Lulu Kuwait | 0.000 KD | 2 days | KNET, card | official | [FAQ](https://gcc.luluhypermarket.com/en-kw/faq) (delivery generally within 48 working hours, COD not accepted), footer payment icons (Visa, Mastercard, Amex, K-Net), [service & warranty](https://gcc.luluhypermarket.com/en-kw/serviceandwarranty) (authorised agent/distributor warranty). |
| Next Store | not stated | not stated | KNET, card, Tabby, COD | official | Footer accepts KNET, COD, Visa, Mastercard, Amex, Tabby/Deema/Taly; [delivery terms](https://www.nextstore.com.kw/delivery-terms-and-conditions/) give each product its own delivery time and no store-wide fee. No warranty page; official-channel electronics. |
| Nest | 2.000 KD below 35.000 KD, free at/above | 1 day | KNET, card, Tabby | official | [delivery & shipping policy](https://neststores.com/en/pages/delivery-shipping-policy) (2 KD local, free at/above 35 KD, same-day before 2 PM), footer icons (KNet, Visa, Mastercard, Tabby). No store-wide warranty page; official-channel stock. |
| Taw9eel | not stated (area-based) | same day | card, COD | not stated (1-year term on some items) | [product page](https://www.taw9eel.com/apple-iphone-16-pro-max-1-1-1-1-1.html): "الفيزا أو الدفع عند الاستلام" (Visa or COD), "خدمة التوصيل الفوري خلال 4 ساعات" (4-hour express), the index's `estimate_delivery` "خلال 24 ساعة من أيام العمل" and `inchoo_warranty` "1 Year". The warranty is a term, not a provenance; no store-wide delivery fee is published. |
| Oscar | 0.000 KD (free) | not stated | not stated | unknown | [shipping policy](https://www.oscarintkw.com/policies/shipping-policy) footer: "شحن سريع ومجاني جميع الطلبات" (fast, free shipping on all orders). The store publishes no payment or warranty statement, so those stay unset/`unknown`. |
| Al-Mutawa Pharmacies | not stated | per item (`home_delivery_days`; 0 → same day) | Apple Pay, Tabby, Tamara | unknown | [product page](https://www.almutawaph.com.kw/medications/chlorohistol-tablet-20s.html) names Apple Pay, Tabby and Tamara, and the add-to-cart form carries `home_delivery_days`; no store-wide fee or warranty provenance is published. |
| Yiaco Med Shop | 0.000 KD (free) | not stated | not stated | unknown | [storefront footer](https://yiacomedshop.com/): "Free Shipping & Delivery", "Price Match Guarantee", "Certified Medical Supplier". No payment or warranty statement, so those stay unset/`unknown`. |
| Boots Kuwait | 2.500 KD below 12.000 KD, free at/above | next day (orders after 10 pm within 1-2 days) | KNET, card, Apple Pay | unknown | [delivery information](https://kw.boots.com/en/delivery-information): "Delivery charge is KWD 2.5 or free delivery on orders above KWD 12"; same-day is currently unavailable; checkout accepts credit/debit cards, KNET and Apple Pay, cash on delivery is unavailable. No warranty provenance is published. |
| Spirit Pharmacy | 0.000 KD (free) | 1-2 hours | COD, KNET, Apple Pay, Tabby | unknown | [terms and returns](https://spirit.com.kw/page/terms-of-usage-return/): free delivery inside Kuwait by the pharmacy's own vehicles, "من ساعة الى ساعتين" (one to two hours); the home page's services copy lists "عند الاستلام – كي نت – أبل و جوجل باي" (COD, KNET, Apple Pay) and the product payload carries Tabby. No warranty provenance is published. |
| IKEA Kuwait | 1.000 KD parcel (2 KD at 15-30 KD, 3 KD over 30 KD; truck 5 KD) | not stated (checkout) | card (VISA/MasterCard; Apple Pay and deema also) | official | [delivery](https://www.ikea.com/kw/en/customer-service/services/delivery/) (parcel 1 KD under 15 KD, 2 KD 15-30 KD, 3 KD over 30 KD; truck 5 KD), [payment options](https://www.ikea.com/kw/en/customer-service/payment-options/) (VISA, MasterCard, Apple Pay, deema), [guarantee](https://www.ikea.com/kw/en/customer-service/returns-claims/guarantee/) (IKEA's own guarantees, e.g. 10 years on mattresses). |
| Home Centre | 0.000 KD (free) | not stated | card, Tabby, Tamara, COD | not stated | [category page](https://www.homecentre.com/kw/en/c/household-homefragrance) ("✓ Free Delivery ✓ Tabby & Tamara Payments ✓ Warranty"), [shipping help](https://www.homecentre.com/kw/en/helpShipping), [warranty](https://www.homecentre.com/kw/en/warranty); the product description also names Cash On Delivery. The warranty page does not name the provenance. |
| ACE Hardware | free at/above 5.000 KD; fee below is calculated at checkout | not stated (scheduled delivery) | not stated | not stated | [FAQ](https://www.acekuwait.com/page/faq) (shipping charges based on the order value) and [product page](https://www.acekuwait.com/product/set-of-2-ceramic-winter-light-birds-lbhtq) ("Enjoy free shipping on orders over 5 KWD!", "Scheduled delivery"). No payment or warranty statement on the page. |
| Ubuy Kuwait (disabled — cross-border) | not stated (weight-based) | 24 hours express / 48 hours standard | KNET, card (PayPal also) | not stated (Warranty Program page) | [product page](https://www.ubuy.com.kw/product/apple-iphone-17-512gb-lavender-159728?cpid=159738) footer: "Express Shipping Within 24 hours", "Standard Shipping Within 48 hours"; KNET, Visa/Mastercard, PayPal. |
| noon Kuwait | per offer (shipping terms) | per offer | card | not stated | The product page's schema.org Offer carries the shipping rate and delivery time; the captured offer ships free in 5-8 days. noon KW publishes a "noon delivery (KW)" service (shipping origin KW, destination KW). Payment methods are not stated on the product page, so only the card checkout module the storefront loads is recorded. |
| AIVI | 0.000 KD (free delivery) | 2 days | card, COD | not stated | The KW storefront's config (`config.aivi.com/config/v1/default.json`, KW entry) publishes `free_delivery: true`, `promise_sla.standard: 2`, `is_cod_available: true`; the storefront's own city/area is Kuwait/Salmiya. No store-wide warranty statement, so it stays `unknown`. |
| Ooredoo Kuwait | not stated | not stated | KNET, card | not stated | The product page's payment copy names the Tap/KNET gateway and the MyFatoorah card form; no store-wide delivery fee or warranty provenance is published, so those stay unset/`unknown`. The outright cash price is the product page's `pprice_gtm`; instalments stay an attribute. |

Coverage is reported per retailer by `GET /api/catalog/stats`
(`delivery_coverage_pct`, `payment_coverage_pct`, `warranty_coverage_pct`), and
the catalog-wide numbers are under `catalog.commercial_coverage`.

## Placeholder prices ("call for price")

A retailer that cannot price an item sometimes publishes a round sentinel
instead of omitting the field. Those amounts are not prices and must never win
a comparison. The rule is declared per retailer next to its commercial policy
(`RetailerSource.priceRules`) with the evidence that produced it, and the
worker applies it to every parsed item before the catalog write. An offer whose
amount matches a rule is stored with `price_available = false` and
`price_note = 'placeholder'`: it never sets a lowest price, a card price, a
deal, a price alert or JSON-LD, and its placeholder observations are not price
points.

| Retailer | Withheld values | Evidence |
|---|---|---|
| Wibi | 5000.000, 10000.000, 20000.000, 99999.000, 100000.000, 1000000.000 | The production catalog audit on 2026-12-07 found 233 Wibi offers at KD 5,000+: 37 at 100000.000, 5 at 1000000.000, 180 at 10000.000, 4 at 5000.000 and 3 at 20000.000, mostly accessories and workstations marked `available:false`. The odd 5085.000 / 6499.000 / 6900.000 / 10629.000 prices are real (Mac Studio, PowerEdge). |
| Sultan Center | any amount below 0.010 | The app publishes 0.001 for unpriced lines. The 15 offers under KD 0.050 found on 2026-12-07 are real grocery lines (water 0.025-0.040, snacks 0.030-0.045) and stay published. |
| Lulu Kuwait | any amount below 0.010 | The commerce feed publishes 0.001 for unpriced lines. The 3 offers under KD 0.050 found on 2026-12-07 are real grocery lines (water 0.035, candy 0.045) and stay published. |

A shared floor of 0.010 applies to every retailer without a declared rule, so
a stray grocery 0.001 cannot reach a shopper surface without suppressing the
real 0.025-0.045 water and snack lines.

The second rule is catalog evidence, not a declaration: an offer far above or
far below the other stores' offers for the same product (6x high, 0.4x low) or
outside its category's observed 10th–90th percentile by 10x is stored with
`price_available = false` and queued as the existing `price_outlier` review
(`/admin/match`). It stays withheld until a human accepts the price. The
backfill runs on ingest-worker start and re-applies both rules to the catalog
that was stored before them.
