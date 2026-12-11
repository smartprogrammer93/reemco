# Reemco

Reemco is a price-comparison site for Kuwaiti shoppers: search for a product and
see the price, availability, coupons, variations and cheaper alternatives across
Kuwait retailers (Xcite, Eureka, Best Al-Yousifi, Sultan Center, Lulu, the small
Shopify stores and more).

- **Production:** https://ns539626.ip-144-217-72.net — the company's dedicated
  self-hosted server. It is the only production host. Vercel is retired
  (`reemco.vercel.app` answers HTTP 402 `DEPLOYMENT_DISABLED`); never deploy to
  it or cite it as evidence.
- **Served build:** `GET /__commit.txt` and `GET /api/health` attest the build
  that is actually serving. Quote that stamp whenever you rely on live behaviour.

## Data policy (Recovery Plan, 2026-12-06)

Offers come from Reemco's own product catalog, populated by scheduled
per-retailer ingesters that fetch from the retailers' live public sources, plus
an optional bounded on-view refresh. Every offer carries its source URL and
fetched-at time; an offer older than 48 h never counts as "best price". **Never
hand-write, invent or bundle offer data.** Kuwait only: never show a non-Kuwait
store or a non-KWD price on a shopper surface.

## Architecture

### What runs today

- `src/app/` — Next.js 16 App Router: home, `/search`, `/results`, `/product`,
  `/c`, `/deals`, `/price-drops`, plus the operational routes `/api/health`,
  `/api/deploys`, `/api/lane-health`, `/api/memory`, `/api/image`, `/api/events`.
- `src/lib/collect/live-search.ts` — the current live fan-out. Every shopper
  query dispatches one request-path scrape per retailer lane under a short
  clock. That is the root cause of the rate limits, timeouts and missing images
  the Recovery Plan calls out; it is being replaced by the catalog below.
- `src/lib/collect/` — per-lane parsers, lane health, KV/Redis cache, the
  browser-clearance tier and canonical-product matching.
- `infra/compose.prod.yml` — the production stack: the Next.js app container, a
  Redis cache and Caddy as the TLS proxy. `infra/Caddyfile` owns headers and the
  503 page; `infra/scripts/` owns deploy, verify, rollback, backup and the
  probes that run on the box.

### Catalog target (Recovery Plan §3.1)

```
retailer sources ──► per-retailer ingesters (scheduled, rate-limited)
                       │ normalize → KWD 3dp, GTIN/MPN/model, brand, category,
                       │ image URLs, stock, delivery, warranty
                       ▼
                PostgreSQL catalog (retailers, raw_offers, products,
                product_identities, offers, price_history, images, aliases)
                       │ matcher (identities + aliases + review queue)
                       ▼
                search index (Postgres FTS/pg_trgm or Meilisearch)
                       ▼
   Next.js app — catalog reads only, plus a bounded async on-view refresh
   of the top offers. Image service stores once and serves resized WebP.
```

Ingesters run as a separate worker/queue (`reemco-ingest`), never in the request
path. Heavy ingest is scheduled for Kuwait night (00:00–06:00 AST) because the
box's CPU is shared with serving. Every ingester respects robots.txt, uses an
honest Reemco `User-Agent`, and applies per-retailer concurrency and backoff.

### Catalog ingestion (landed)

The catalog schema and the ingestion framework from §3.1/§3.5 are in the repo:

- **Schema and migrations:** `db/migrations/0001_catalog.sql` creates
  `retailers`, `raw_offers`, `products`, `product_identities`, `offers`,
  `price_history`, `images`, `categories`, `aliases`, plus `ingest_runs` and
  `ingest_jobs`. `npm run migrate` (needs `DATABASE_URL`) applies pending files
  once and records them in `schema_migrations`. The deploy runs that runner with
  the new image **before the new app slot starts**, so a build never serves
  against the previous schema; the worker also re-runs it at startup as a safety
  net. A migration must stay backward compatible with the build that is still
  serving (expand, deploy, contract — see `AGENTS.md`), and a file whose first
  line is `-- no-transaction` runs outside a transaction for
  `CREATE INDEX CONCURRENTLY`. The schema enforces Kuwait-only retailers, KWD
  `numeric(12,3)` prices, a source URL and fetched-at on every offer, and one
  global identity per GTIN/MPN so the same SKU cannot belong to two products.
- **Retailer interface:** `src/lib/retailers/types.ts` defines
  `RetailerSource` (`listProducts()`, `getProduct()`, `refreshOffer()`) with
  identity-first `RawProduct`/`RawOffer` shapes. A new ingester implements it in
  `src/lib/retailers/<slug>/` and registers in
  `src/lib/retailers/registry.ts`.
- **Politeness:** `src/lib/retailers/polite-fetch.ts` is the only HTTP client an
  ingester may use. It enforces per-retailer concurrency, requests/minute and
  minimum gap, reads and honors robots.txt (disallow and crawl-delay), sends an
  honest `ReemcoBot/1.0` User-Agent, and backs off exponentially with
  `Retry-After` on 429/5xx. Presets live in
  `src/lib/retailers/politeness.ts`.
- **Scheduler and worker:** `src/lib/catalog/scheduler.ts` enqueues a daily full
  sweep per enabled retailer and an hourly refresh of the top SKUs (top 20% by
  `products.popularity`, filled by view/alert tracking; 0 until then) into
  `ingest_jobs`. `src/lib/retailers/worker.ts` claims jobs with
  `FOR UPDATE SKIP LOCKED`, runs the source, and writes the catalog.
  `scripts/ingest-worker.mjs` is the `reemco-ingest` entry point
  (`--schedule`, `--max N`, `--loop --every S`; `DATABASE_URL=pglite://memory`
  for a local proof).
- **Run logging:** every attempt writes an `ingest_runs` row with status,
  counters (items, products created/matched, offers upserted, price changes,
  images, HTTP 429/5xx) and up to 50 errors. `/admin/ingest` reads these.
- **Reference implementation:** `src/lib/retailers/blink/` reads Blink's Shopify
  `products.json` catalog (250 products per page, one request every 2.5-3 s),
  emits images, KWD 3dp prices, MPNs from manufacturer-style SKUs, and is
  covered by fixture tests and a full-sweep/refresh test on an in-process
  Postgres (`@electric-sql/pglite`).
- **Tests:** `src/lib/catalog/*.test.ts` and `src/lib/retailers/*.test.ts` run
  the real migrations and SQL against PGlite. `REEMCO_LIVE_INGEST=1` also runs
  the real Blink sweep and a refresh.

## Run it locally

Requires Node.js 22 and npm.

```sh
npm ci
npm run dev          # http://localhost:3000
```

Useful checks (offline against fixtures or a local build):

```sh
npm run lint
npm run test         # vitest, fixture-driven; no live retailer fetches
npm run build        # production build
npm run smoke        # funnel smoke; set SMOKE_BASE_URL to point it at a host
```

Environment is injected, never committed: Redis/KV credentials (optional
locally — the app falls back to a local file store), `EVENTS_DIR`,
`REEMCO_SITE_ORIGIN`, and the deploy-only values listed in
`infra/*.env.example`.

## Deploy

There is exactly one deploy path: push to `main` and let
`.github/workflows/deploy-selfhosted.yml` run. It:

1. installs dependencies and runs the blocking build gate (`npm run lint` and
   the full test suite) on the GitHub runner — a red gate never touches the box;
2. runs the blocking page-weight budget gate (`npm run page-weight`). It
   restores the committed gate catalog (`scripts/fixtures/gate-catalog.sql.gz`,
   a ~2,000-product sample of the production catalog across every department)
   into the runner's disposable Postgres, then measures home, `/d/electronics`,
   `/d/electronics/phones`, `/results?q=iphone` and a seeded product page **as
   served** at 375 px. Measured with the committed gate catalog on 2026-12-10:
   233,022 / 98,100 / 108,797 / 157,459 / 104,891 bytes; the published budgets
   are 252,000 bytes for home, 115,000 bytes for a department, 124,000 bytes
   for a category, 176,000 bytes for search and 115,000 bytes for a product
   page (~10 % headroom). The 2026-12-11 change that serialises the
   client-read strings (one locale, 204 keys, 7.7 KB) into the RSC payload
   instead of shipping both dictionaries in the shared JS chunk moved those
   bytes from the bundle into the document; these budgets carry that shift,
   and the JS chunk no longer carries the Arabic table. The department page grew when it started painting the
   home product card with real photos; the product page carries the photo-first
   gallery and compact offers. Before
   this the gate ran with no database, so it measured the empty catalog's
   states: the real home was 222 KB against a 120 KB budget and nothing failed. The measurement is
   deterministic and offline: the seeded catalog is committed, the live
   clearance/relay/Xcite tiers are off, and the gate fails on a duplicate or
   missing stylesheet as well as on excess bytes;
3. runs the blocking mobile LCP gate (`npm run lcp`) against the same seeded
   catalog and the same five surfaces, in Chromium at 375×812 with Fast 4G
   emulation (1.6 Mbps down / 750 kbps up / 150 ms RTT) and 4× CPU throttle,
   five fresh-context runs per surface, and fails when a surface's p75 exceeds
   the plan §1 Week 10 target of 2,000 ms. Measured on CI against the gate
   catalog on 2026-12-09: 1,080 / 1,076 / 856 / 1,684 / 1,004 ms — every
   surface inside the target. The local build
   measures the checked-out tree as a regression tripwire; the live p75 is
   measured on the box with `node scripts/lcp-gate.mjs --base https://<host>
   --runs 5` and posted on the performance ticket;
4. asserts the compose hardening invariants, syncs `infra/` to `/opt/reemco`,
   builds the image on the box from the exact pushed tree and deploys the
   pinned commit tag;
5. verifies the public surface from outside the box: the `/__commit.txt` stamp
   must equal the deployed commit, all four security headers must be present,
   `X-Powered-By` must be absent, `/api/health` must be healthy, the funnel
   smoke suite must pass and the memory-headroom gate must hold.

**Gate catalog.** `scripts/fixtures/gate-catalog.sql.gz` is a `pg_dump
--inserts` of a disposable `reemco_gate` database holding a stratified
production sample (285 active products per department, their offers, images,
price history and stats, plus all retailers and categories; there are no user
tables in it). `node scripts/gate-catalog.mjs` restores it into the runner's
disposable Postgres; `npm run page-weight` and `npm run lcp` read the product
route from that catalog. Regenerate it only when the catalog's shape changes
materially: create `reemco_gate` from the migrations, copy the sample into it
(the exact SQL is in `/etc/reemco/NOTES.md`), and dump it with `pg_dump
--no-owner --no-privileges --inserts reemco_gate | gzip`. The seeded sizes are
the budgets; a regeneration that moves them is a reviewable diff.

Cache headers on the catalog surfaces are the plan §5.1 stale-while-revalidate
policy: `public, max-age=0, s-maxage=60, stale-while-revalidate=60` with the
locale cookie/Accept-Language Vary, served through Caddy's `encode zstd gzip`.
Catalog images are stored once and served from `/img/<sha>.webp` with
`Cache-Control: public, max-age=31536000, immutable`; the same-origin
`/api/image` fallback answers a hit with the same one-year immutable policy and
only a miss with a short 30 s window.

Static assets are served with content-hashed filenames and
`Cache-Control: public, max-age=31536000, immutable`, so a redeploy never
revalidates the stylesheet or JS chunks.

### Rollback

Every deploy ships with a tested rollback path: run the same workflow with
`rollback_sha` set to the previous known-good commit. It redeploys the cached
prior artifact (or rebuilds it from that exact commit if the cache was pruned)
and passes the same verification gate. On the box the equivalent is
`infra/scripts/rollback.sh`; `deploy.sh` also auto-rolls-back when its own
verify step fails. A rollback run deliberately skips lint/tests — an emergency
rollback must not be blocked by a gate that is red on main.

### Secrets

`DEPLOY_SSH_KEY`, `DEPLOY_HOST`, `DEPLOY_USER`, `DEPLOY_KNOWN_HOSTS` are GitHub
Actions secrets; the public address lives in the `PROD_BASE_URL` repo variable.
Secrets are injected as environment only — never baked into the image, never
committed, never echoed into logs.

### Deploy verification

A deploy is done only when the served `/__commit.txt` equals the pushed commit,
the security headers are present and the funnel smoke passes. The workflow rolls
back automatically on a failed health check. `infra/README.md` documents the
on-box operations, backups and restore drill.

## Add a retailer

1. **Pick the source.** Prefer a structured public endpoint (Shopify
   `products.json`, SAP OCC, Woo Store API, Magento GraphQL), then the retailer's
   own sitemaps/JSON-LD, and only then a low-rate headless Chromium fetch.
   Kuwait only: if the storefront prices in another currency, it does not ship
   to the catalog yet.
2. **Write the ingester, never a request-path lane.** Create
   `src/lib/retailers/<slug>/{source.ts, parse.ts, fixtures/, parse.test.ts}`.
   `source.ts` exports a `RetailerSource` (`listProducts()`, `getProduct()`,
   `refreshOffer()`) built on `src/lib/retailers/types.ts`. `listProducts()` is
   an async iterable that streams the catalog; `refreshOffer()` re-reads one
   offer for the hourly refresh. Register it in
   `src/lib/retailers/registry.ts`.
3. **Use the polite fetcher.** Every request goes through the `ctx.fetch`
   handed to the source (which enforces the retailer's politeness config); never
   call global `fetch`. Declare the retailer's preset in
   `src/lib/retailers/politeness.ts` (or tune it in `source.ts`) and record the
   source, method and rate limit in `docs/retailers.md`.
4. **Emit images and identities.** `imageUrls[]` is mandatory: an adapter
   contract test fails if a fixture product has no image. Emit GTIN/MPN/model
   identities when the source publishes them; a retailer's own SKU goes in with
   `scope: "retailer"` so it never joins across stores. Price is a 3-decimal KWD
   string, never a float.
5. **Fixture-test the parser.** Commit a trimmed real response under
   `fixtures/` and assert title, price (KWD 3dp), stock, source URL, identities
   and image. No live network in the default test run.
6. **Prove it end to end.** Add the source to the worker test and run it
   against PGlite (`src/lib/retailers/worker.test.ts` pattern): a full sweep
   writes products/offers/images, and a refresh appends `price_history`.
   `REEMCO_LIVE_INGEST=1` runs the real Blink sweep.
7. **Run it.** `npm run migrate` creates the schema; `npm run ingest` (or
   `node scripts/ingest-worker.mjs --loop`) drains `ingest_jobs`. The scheduler
   picks up an enabled retailer automatically; disable one with
   `update retailers set enabled = false where slug = '<slug>'`.

## Repository layout

- `src/app/` — routes and API handlers.
- `src/lib/` — catalog, matching, search, display, deploy ledger, metrics.
- `src/lib/collect/` — retailer collectors and lane machinery.
- `scripts/` — only scripts that CI, the deploy path or tests call.
- `infra/` — compose, Caddy, Dockerfile, systemd units and the on-box ops
  scripts; `infra/README.md` is the operations runbook.
- `docs/` — retailer notes and measurement bases.

## Contributing rules

- Kuwait only; never show a non-KW store or a non-KWD price on a shopper
  surface.
- Fetch politely, from ingesters only, never from the request path.
- Prefer deleting code to adding it. Keep files under ~800 lines.
- Commit small and land with `scripts/push-main.sh` — it is the one push path
  for every lane. `main` is protected: the script opens a pull request, the
  deploy checks run on it, and it merges only when the `gate` check is green
  (one `land/<issue>` pull request per ticket that stays open while red checks are fixed; idempotent; bundles on an auth failure). A red `main` is fixed before
  anything else.
- Every commit must use this identity so GitHub attributes it to a real account:

  ```sh
  git config user.name  "smartprogrammer93"
  git config user.email "smartprogrammer@windowslive.com"
  ```

  Never commit with `@reemco.dev`, `.local` or other non-GitHub emails.
