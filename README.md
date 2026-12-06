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
  `/api/deploys`, `/api/lane-health`, `/api/echo`, `/api/image`, `/api/events`.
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
2. runs the blocking page-weight budget gate (`npm run page-weight`). The
   published budget is **640,000 bytes** for the served
   `/results?q=iphone+17+pro` document at 375 px. The gate builds the app,
   starts a real server with the committed shelf fixture, turns the live tiers
   off and measures the document — it is **deterministic and offline**, and it
   fails on a duplicate or missing stylesheet as well as on excess bytes;
3. asserts the compose hardening invariants, syncs `infra/` to `/opt/reemco`,
   builds the image on the box from the exact pushed tree and deploys the
   pinned commit tag;
4. verifies the public surface from outside the box: the `/__commit.txt` stamp
   must equal the deployed commit, all four security headers must be present,
   `X-Powered-By` must be absent, `/api/health` must be healthy, the funnel
   smoke suite must pass and the memory-headroom gate must hold.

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

### Deploy parity

`/__commit.txt` must match `origin/main`. The acceptable lag is 15 minutes;
`npm run parity` prints the canonical `PARITY:` line and exits non-zero when
behind. The scheduled stamp-parity workflow alerts on a breach. `infra/README.md`
documents the on-box operations, backups and restore drill.

## Add a retailer

1. **Pick the source.** Prefer a structured public endpoint (Shopify
   `products.json`, SAP OCC, Woo Store API, Magento GraphQL), then the retailer's
   own sitemaps/JSON-LD, and only then a low-rate headless Chromium fetch.
2. **Write the ingester, not a request-path lane.** Under the target layout it
   lives in `src/lib/retailers/<retailer>/{ingest.ts, parse.ts, fixtures/,
   parse.test.ts}` behind the shared `RetailerSource` interface
   (`listProducts()`, `getProduct()`, `refreshOffer()`). Until that split lands,
   add the parser next to the existing collectors in `src/lib/collect/` and keep
   the fetch out of the shopper request path.
3. **Emit images.** `image_urls[]` is mandatory: an adapter contract test fails
   if a fixture product has no image. Never ship a card with an empty image box.
4. **Fixture-test the parser.** Commit a trimmed real response under `fixtures/`
   and assert title, price (KWD 3dp), stock, URL and image. No live network in
   the test.
5. **Configure politeness.** Per-retailer concurrency, requests/minute, backoff
   on 429/5xx, an honest `User-Agent`, robots.txt. Record the source, method and
   rate limit in `docs/retailers.md`.
6. **Kuwait only.** Reject non-KWD prices and non-Kuwait storefronts before they
   reach a shopper surface.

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
- Commit small and push with `scripts/push-main.sh` — it is the one push path
  for every lane (idempotent, fast-forward only, bundles on failure). A red
  `main` is fixed before anything else.
- Every commit must use this identity so GitHub attributes it to a real account:

  ```sh
  git config user.name  "smartprogrammer93"
  git config user.email "smartprogrammer@windowslive.com"
  ```

  Never commit with `@reemco.dev`, `.local` or other non-GitHub emails.
