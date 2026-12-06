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

### Old per-query search lanes

The six per-query Shopify search hops are superseded by these catalog
ingesters. They stay in `COLLECTORS` (and stay tested) until the catalog search
path serves results (REEA-1787), so shoppers do not lose those stores in the
gap; then the lane dispatch is removed. The ingesters already stop the
per-query 429 pressure: one sweep is tens of requests per store, paced.

### Not built

- **Carrefour Kuwait** — MAF closed all stores and the site on 16 Sep 2025.
- **Cari** — exited Kuwait.
- **6thStreet** — now AIVI (Wave 2).
