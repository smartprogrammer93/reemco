# Kuwait retailer sources

Recovery Plan §4 — every retailer's public source, ingestion method and rate
limit, recorded here so the catalog pipeline is auditable. Ingesters live in
`src/lib/retailers/<retailer>/` behind the shared `RetailerSource` contract
from REEA-1779 (`listProducts()`, `getProduct()`, `refreshOffer()`). The
ingester declares its `PolitenessConfig`; the ingest worker's `ctx.fetch`
enforces it, and `src/lib/retailers/registry.ts` is what the scheduler reads.

## Wave 1 — Shopify storefronts (REEA-1780)

All six are Shopify stores that publish their catalog at `/products.json`.
Captured from the live storefronts on 2026-12-06.

| Retailer | Domain | Source | Method | Rate limit | robots.txt | Catalog probe |
|---|---|---|---|---|---|---|
| Blink | blink.com.kw | `/products.json?limit=250&page=N` | Structured JSON | 1 request / 2.5 s, concurrency 1 | `/products.json` allowed | ≥10,000 products (40-page probe cap), 100% image, 100% SKU, 0 barcodes, 2 retried 429s |
| Wibi | wibi.com.kw | `/products.json?limit=250&page=N` | Structured JSON | 1 request / 2.5 s, concurrency 1 | `/products.json` allowed | ≥10,000 products (40-page probe cap), 99.9% image, 100% SKU, 0 barcodes, 0 429s |
| Zayoom | zayoom.com | `/products.json?limit=250&page=N` | Structured JSON | 1 request / 2.5 s, concurrency 1 | `/products.json` allowed | 5,211 products, 100% image, 100% SKU, 0 barcodes, 0 429s |
| Astore | astorekw.com | `/products.json?limit=250&page=N` | Structured JSON | 1 request / 6 s, concurrency 1 | `/products.json` allowed | 1,525 products, 99.9% image, 100% SKU, 0 barcodes; 91 429s at 2.5 s pacing, so the gap is widened |
| Switch | switch.com.kw | `/products.json?limit=250&page=N` | Structured JSON | 1 request / 2.5 s, concurrency 1 | `/products.json` allowed | 282 products, 100% image, 100% SKU, 0 barcodes, 0 429s |
| Quadra Stores | quadrastores.com | `/products.json?limit=250&page=N` | Structured JSON | 1 request / 2.5 s, concurrency 1 | `/products.json` allowed | 3,198 products, 99.7% image, 100% SKU, 0 barcodes, 0 429s |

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
crawler)`). `robots.txt` is evaluated before the first catalog request. A
429/5xx answer gets a bounded retry with `Retry-After` and exponential backoff;
other 4xx answers are surfaced without retrying.

The production worker keeps one polite fetcher per retailer for the life of the
process, so the rate budget and 2.5 s minimum gap carry across jobs and ticks.
The scheduler runs the Shopify full sweep hourly (Recovery Plan §3.2) and caps
the per-SKU refresh queue at 300 jobs an hour so the queue drains inside the
hour instead of bursting through the retailer's limit.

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
live endpoints on 2026-12-06. The two Cloudflare-fronted storefronts are read
through the box's headless Chromium (the plan's source order 3); the rest use a
platform or retailer API, sitemap or schema.org JSON.

| Retailer | Domain | Source | Method | Rate limit | robots.txt | Catalog probe |
|---|---|---|---|---|---|---|
| Alpha Store | alphastore.com.kw | `/wp-json/wc/store/v1/products` | Woo Store API JSON | 1 request / 2.5 s, 20/min, concurrency 1 | `/wp-json/` allowed; the `?per_page=` rule does not match the API path | 2,952 products (`x-wp-total`); first 100 rows 100% image, 100% SKU, 100% priced; `orderby=` answers 403, so the sweep uses the default order |
| Jarir Kuwait | jarir.com/kw-en | Constructor `browse/group_id/all` | Structured JSON (the storefront's own search provider) | 1 request / 2 s, 20/min, concurrency 1 | Constructor host is outside the storefront zone | 10,000 items on the browse feed, 100% image, 100% MPN/GTIN on the captured page |
| Sultan Center | sultan-center.com | `mobile/api/menu` + `mobile/api/products` | App API JSON, category-scoped | 1 request / 2.5 s, 20/min, concurrency 1 | `Disallow:` empty | 146 leaf categories; 13,833 catalog rows (the app's own total); category sample 100 rows, 99% image, 100% SKU |
| Lulu Kuwait | gcc.luluhypermarket.com | storefront nav + listing/product pages (sitemap fallback) | Headless Chromium | 1 request / 8 s, 6/min, concurrency 1 | `User-agent: *` allows the storefront; the WAF blocks some datacenter egresses | nav → listing cards; the captured listing page carries a photo and a 3-decimal KWD price per card |
| Next Store | nextstore.com.kw | category nav + listing pages + product JSON-LD | Headless Chromium | 1 request / 6 s, 10/min, concurrency 1 | Magento `Disallow` list only | no sitemap (404); 12 priced cards per listing page, 100% image on the captured page; PDP JSON-LD carries name, image, KWD price, availability and MPN |
| Nest | neststores.com | `/products.json?limit=250&page=N` | Shopify JSON | 1 request / 2.5 s, 20/min, concurrency 1 | Shopify `Allow: /` for public product/collection pages | 297 items on the first page, 100% image, 100% SKU |

Source notes:

- **Alpha Store:** the Store API publishes `prices.price` in minor units
  (`currency_minor_unit: 3`), so `6900` is stored as `6.900` KWD. Apple part
  numbers (e.g. `AP2MW2Q3`) become global MPNs; other SKUs stay retailer-scoped.
  The Store API intermittently answers HTTP 403 from some egresses; the
  ingester retries once after a pause and surfaces a persistent block in the
  run error. The catalog keeps its last fresh offers until the next successful
  sweep (documented per plan §4).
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
- **Lulu Kuwait:** the enumeration degrades: the storefront's own nav, then
  the configured top-level routes, then the XML sitemap's listing URLs, then
  the sitemap's product pages. Each page read is best-effort, so one renderer
  death does not lose the sweep; if nothing paints, the run records the exact
  page and error. The fallback is bounded (10 listing pages, 5 product pages)
  so a blocked sweep stops and records it. The fixture comes from a live page captured through the
  storefront's own render. The box's ingest Chromium launches, but the heavy
  Lulu HTML pages can close the renderer mid-navigation (`Target page, context
  or browser has been closed`) even with the app's proven arg set, 6 GiB and
  256 MiB of shared memory; the XML sitemap pages read fine. If the listing
  pages also fail, Lulu is a documented post-launch block, and the
  parser/fixtures are ready for the moment the browser paints them.
- **Next Store:** no sitemap; the storefront's own category navigation is the
  enumeration, and the listing page's toolbar distinguishes a category from a
  product page. The product page's JSON-LD supplies the identifier and
  availability; the listing card has no stock marker, so the refresh is what
  corrects it. The box's Chromium launches, but Cloudflare answers HTTP 403 to
  the whole zone from the box's IP (`Sorry, you have been blocked`), so the
  ingester records that block explicitly; Next Store is a documented
  post-launch block.
- **Nest:** a Shopify storefront; the platform's `/products.json` is the
  structured source the plan prefers over a sitemap walk.

The registry now carries 15 Kuwait catalog ingesters: the six Shopify stores
from REEA-1780, these six, and Xcite, Eureka and Best Al-Yousifi (landed in
parallel).

### Relays removed

The Jina reader (`r.jina.ai`) and microlink (`api.microlink.io`) hops are gone
from the collector: the Next Store, Lulu, Ounass and Nest lanes now answer
through the challenge handshake and the local Chromium tier only, and the
`/api/echo` relay cell was removed with the tier. The Lulu and Next Store
ingesters never used a relay — they read the storefront directly through the
browser.

### Not built

- **Carrefour Kuwait** — MAF closed all stores and the site on 16 Sep 2025.
- **Cari** — exited Kuwait.
- **6thStreet** — now AIVI (Wave 2).
