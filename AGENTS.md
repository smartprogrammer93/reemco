<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Working in this repo

Reemco is a Kuwait price-comparison site. It is being rebuilt catalog-first under the Recovery Plan (Paperclip PROGRAM issue REEA-1769).

## Layout (target)
- `src/app/`: Next.js routes (shopper pages, `/api/*`, `/admin/*`).
- `src/components/`: the design-system components (spec in `docs/design/`).
- `src/lib/retailers/<retailer>/`: one ingester per retailer (`ingest.ts`, `parse.ts`, `fixtures/`, `parse.test.ts`) behind the `RetailerSource` interface.
- `src/lib/catalog/`, `src/lib/match/`, `src/lib/search/`, `src/lib/images/`: catalog, matching, search and image service.
- `docs/`: `design/`, `specs/`, `queries/`, `scoreboard.md`, `retailers.md`.

## Before you push
1. `git fetch && git rebase origin/main`
2. `npm run lint`. `scripts/push-main.sh` runs the gate's type check (`npx next typegen && npx tsc --noEmit`) itself and refuses to push on an error.
3. Tests for what you touched: `npx vitest run <paths>`. Run the full suite (`NODE_ENV=test npm run test`) only if you changed shared code.
4. A change to a status code, redirect, header, cookie or caching: `npm run build && npx next start -p 3100`, then `curl -sI` the routes and check the status and `Location`. Each push costs a merge plus a deploy (15–25 min), so don't use production to find out. The full ladder (unit → local build → offline data run → production) is in the working-rules skill, A7.

## Run the site locally with data
`next start` without a catalog renders empty states, so page and routing work was tested on production. `scripts/local-db.mjs` starts a real Postgres (PGlite + `pglite-socket`) on `127.0.0.1:5433`, applies the real migrations and loads the committed gate fixture (about 2,000 real products across every department). Keep it running in one shell:

    node scripts/local-db.mjs
    DATABASE_URL=postgres://postgres@127.0.0.1:5433/postgres npm run build
    DATABASE_URL=postgres://postgres@127.0.0.1:5433/postgres npx next start -p 3100

`--snapshot N` loads up to N active products per department from `/opt/paperclip/snapshots/latest/` (real production rows; `product_stats` and the department coverage views are rebuilt from the loaded offers). `--data-dir DIR` keeps the database between runs and `--reset` reloads it. The socket server queues queries across 10 connections, so the app's `pg` pool works unchanged; do not lower the pool to 1. Every migration applies on PGlite unchanged, including the two `-- no-transaction` `CREATE INDEX CONCURRENTLY` files and the `pg_trgm`/tsvector search migration; `REFRESH MATERIALIZED VIEW CONCURRENTLY` works too, so there is no local-only shim. This is dev tooling: no production code path imports PGlite.

## Rules work (`src/lib/enrich`, `src/lib/match`, search ranking)
A rules change that is checked by deploying it, waiting for the catalog backfill (40–60 min for 384K products) and reading a fresh random sample finds about 15 new misses per round. Each round costs about an hour, and the next sample shows 15 different ones. Work offline instead, and deploy when the offline numbers pass:
1. **A fixed evaluation set, built once and reused.** Export the classification inputs (id, titles, store, store category paths, current department/category) for a large stratified set, a few thousand products per department, into a file in your task dir. Use the same set every round. The whole production catalog is at `/opt/paperclip/snapshots/latest/` in every agent container: read-only gzip JSON lines per table (products, offers, raw_offers with each store's own item, retailers, categories, product_identities, aliases), refreshed nightly. Its README.md shows how to stream it in Node. Read it instead of paging through production's API, and don't copy it into the repo. `scripts/fixtures/gate-catalog.sql.gz` (about 2,000 real products) is the small committed alternative.
2. **Run old and new rules over it locally.** Import the enrich/match functions in a small script (`npx tsx`), write one decision per product, and diff the base version against your change. Review **only the products whose decision changed**: usually a few hundred, judged once, instead of a new random 300 every round.
3. **Keep every judgement as a test case.** Every product you judged, right or wrong, goes into the regression corpus with its expected answer (`src/lib/enrich/rules.test.ts` and similar). Fixed misses can't come back, and nothing is judged twice. Keep the correct ones too: they catch over-broad rules (e.g. a `powder` makeup rule taking washing powder).
4. **One version per round.** Gather the misses from a large offline set, fix them together, and ship one rules version. Not three versions an hour apart.
5. **Production is the acceptance check.** Draw the fresh random production sample the ticket asks for once, after the offline numbers pass. Don't sleep through a backfill inside a run: start it, checkpoint, and measure in the next run.
6. Rule patterns: a title token can only veto a store path when it is the product's head noun (the noun the title is about), not anywhere in the title. Brand names (`Toys`, `Apple`), homonyms (`ring` binder, `flat` sheet, `pump`, `trainer`, `brief`, `powder`) and bundles (`cross trainer + air fryer`) need an exclusion and a test.

## Known pitfalls
Each of these cost an agent a full deploy cycle to learn. Read them before you design a fix in that area, and add a new one in the same commit when you learn it.
- **A route with `loading.tsx` has already sent `200` before the page runs.** `redirect()` or `notFound()` in the page body or in `generateMetadata` can't change the status; the client gets a 200 shell. (`src/app/results/` has one, and product pages learned the same lesson.) Make status decisions in `src/proxy.ts`, which runs before rendering. Keep the decision in a small function that takes its lookups as parameters, so it can be unit-tested without a database.
- **`src/proxy.ts` imports must stay in its own graph.** `next typegen` failed with `Cannot find module './src/lib/departments'` when the proxy imported a module that imports through the `@/` alias (`department-copy` → `@/lib/departments`). Import from `./lib/...` modules that use relative imports, and run `npx next typegen` after changing the proxy's imports.
- **`npx next start -H 127.0.0.1` breaks `/ar`.** The proxy rewrites `/ar…` to an absolute URL; with `-H` the request host differs from the rewrite host, Next treats it as external and drops the `x-locale: ar` request header, so `/ar` renders English. Start with the documented `npx next start -p 3100` (no `-H`).
- **PGlite is a single backend.** The local socket server queues queries from the app's 10 connections, so concurrent local requests serialize: it proves rendering and correctness, not latency. A long query blocks the next one.
- **A retailer slug can be a legacy alias.** Xcite keeps the original URL after a rename: the Royal Oud perfume (SKU 199308) is served at `/mont-blanc-emblem-100-ml/p`, and that page publishes the Royal Oud title and SKU. The storefront's own search links to it, and a title-derived slug soft-404s (HTTP 200, no `__NEXT_DATA__` product), so the index slug is the correct offer URL even when it reads like another product. Verify a store link by the landing SKU, never by the slug text.
- **A 404 image never replays its error event after hydration.** An `<img>` whose source 404s during the initial HTML parse fails before React hydrates, so the `onError` fallback never runs and the shopper keeps an empty box. Check `complete && naturalWidth === 0` from a ref callback and swap in the category illustration (the product gallery does this).
- **A colour word can be a product's name.** `offers.suspect` (`db/migrations/0022_offer_suspect.sql`) strips colours, sizes and units before comparing a store title with the product title, because "LuLu White Rice" and "LuLu White Vinegar" share "white". But "Kim Kardashian Gold" is named after a colour, so a strict token rule called the KD 10.000 "For Her" offer a different product and demoted it below a KD 8.800 out-of-stock listing. The aggressive half of the guard (an offer priced above a corroborated one) therefore needs a pg_trgm similarity escape; without it, legitimately worded offers are suppressed. Keep a test for both sides.
- **Re-scoring `offers.suspect` leaves `product_stats` stale.** The category, department, store, deals, similar and variant shelves read the aggregates, not `offers`, so a deploy that changes the flag must rebuild `product_stats` in the same migration step (`scripts/migrate.mjs` does it when `0023` is applied). The ingest path already re-scores and re-aggregates inside the same write.
- **A closed `<dialog>` is still a `[role="dialog"]`.** `HeaderMenu` and `ShareMenu` render their `<dialog role="dialog" aria-modal="true">` while closed, so a `body:has([role="dialog"])` rule matches on every page and silently hides fixed chrome (it hid the phone tab bar on all 20 audit pages). Gate modal-only rules on `dialog[open]`; the filter sheet is the one non-native modal (`div[role="dialog"][aria-modal="true"]`) and is only rendered while open.
- **A container's env is fixed at creation, so never persist live state in it.** The proxy's `REEMCO_APP_UPSTREAM` env was set when the container was created; a deploy switches slots with `caddy reload` and never recreates the proxy, so a restart fell back to the stopped slot. Live slot state is persisted by Caddy's autosave plus `caddy run --resume` (compose.prod.yml); `deploy.sh` recreates the proxy once if its running command drifts from compose, retries and verifies each switch against Caddy's live admin dial (one `docker exec` can fail while the proxy restarts), and leaves the new slot running if a rollback switch fails. Any future switch state must live in a file/volume, not in an env var read at container start.
- **`generateMetadata` and the page run concurrently in one request.** Both await the same search params and start their own read, so a page that reads its listing in both places ran the whole scan twice on a cold cache (14.8 s on `/store/boutiqaat`). Wrap the shared read in React `cache()` keyed by the path and the serialized query, and give the catalog shelf an in-flight map so concurrent misses share one scan.
- **`/api/health` is the cheap public liveness answer; the funnel walk is `/api/health/deep` and is loopback-only.** The public route answers from module state only (build stamp), so an outside caller cannot amplify it or drive it to 503 and fail a deploy. The deep route accepts only a loopback Host plus a loopback forwarded address (a forged Host alone is not enough), and verify.sh/health-probe.sh call it on the active slot's loopback port. If you add a health probe, use the cheap route for availability and the deep route only from the host.
- **`State.Running` is true during Docker's restart back-off, so it is not proof of life.** A crash-looping ingest worker looked healthy to every later deploy that only read `Running`. Check `State.Health` (the ingest service has a healthcheck on its 15 s heartbeat) and the `RestartCount` delta against the baseline in `/etc/reemco/ingest-source.sha` via `infra/scripts/ingest-liveness.sh`; a worker that restarted within the last 10 minutes and above its baseline is crash-looping.
- **A public POST must not rewrite a live alert from an address alone.** `POST /api/alerts` stages a change to a confirmed or unsubscribed row in `pending_*`; only the signed confirm link from the email applies it. A pending row is not live and may be edited directly. The same rule keeps a bare POST from re-subscribing an unsubscribed address without the link.

## Push and deploy
- `bash scripts/push-main.sh` is the only way to land a change: `main` is protected, and plain `git push` has no credential. Rebase on `origin/main` first. The script opens a pull request, and the deploy checks (lint, typecheck, tests, page-weight, LCP) run on it. It waits about 5–10 minutes: green → merged automatically, and the deploy follows; red → the failing checks and log lines are printed and the pull request stays open (one per ticket, `land/<issue>`), so fix, commit, rebase and run it again: it updates the same pull request, which merges itself once green. It waits up to 8 minutes; if checks are still running it exits 4, so run `bash scripts/push-main.sh --status` later to read the result. On red, read the printed failures and fix the code: never toggle auto-merge, re-run checks or merge by hand. A red change never reaches `main`. If it can't push at all (auth/network), it attaches a git bundle to your Paperclip issue (then mention the DevOps Engineer).
- Every push to `main` runs CI and deploys production (`.github/workflows/deploy-selfhosted.yml`). `GET /__commit.txt` shows the served commit. A red `main` is fixed first, by whoever broke it.
- Commit identity: `smartprogrammer93 <smartprogrammer@windowslive.com>`.

## Rules
- Kuwait stores and KWD (3 decimals) only on shopper surfaces.
- No retailer fetches in the request path: ingesters fill the catalog.
- Keep files under ~800 lines, prefer deleting to adding, and put no ticket numbers in code comments or CSS.
- No new monitors, ledgers, stamps, deploy holds or process gates.

## Migrations
- `deploy.sh` applies `db/migrations` with the new ingest image **before the new app slot starts** (`scripts/migrate.mjs`). The worker re-runs the same runner at startup as a safety net. Never add a migration that only the new build can read: the previous tag is the rollback target and the old slot keeps serving until the switch.
- **Expand, deploy, contract.** A schema change that the running build cannot tolerate goes out in steps: deploy 1 adds the column/table/index (additive, both builds work), deploy 2 ships the code that uses it, deploy 3 drops or renames the old shape. One deploy never adds a `not null` column without a default, renames a column the old build reads, or removes a table in use.
- A file whose first line is `-- no-transaction` runs outside a transaction, for `CREATE INDEX CONCURRENTLY`. It must be ONE idempotent statement (`IF NOT EXISTS`); a failed bookkeeping insert re-runs it. The runner sets a 5 s lock_timeout and retries, so a migration waits out a live ingest transaction. It also runs with `statement_timeout = 0` and checks `pg_index.indisvalid` after every file: a concurrent build cancelled by a timeout would otherwise be recorded as applied and never rebuilt. An invalid index is dropped and the deploy fails so the next run rebuilds it.

**Added by the board after a server check on 2026-12-06:**
5. **Disk: DONE by the board** in commit 3cbe247 (`Prune old images and build cache on host`, the last step of deploy-selfhosted.yml: keeps the running image, the tags in image-tag.env and the newest 5; keeps 48 h of build cache). Keep that step when you restructure the workflow.
6. **Zombie Chromium:** the app container shows ~19 defunct chromium processes (headless lanes in the request path). Add an init process (`init: true` in compose, or tini) so they are reaped. The lanes themselves leave the request path in P0.1/P1.5.
7. **AI crawlers:** GPTBot and Reflectionbot made ~16% of requests, mostly `/results`. Add `robots.txt` rules disallowing `/results`, `/ar/results`, `/search` and `/api/` for AI crawlers (keep product/category pages crawlable for search engines), plus a Caddy per-IP rate limit on `/results` and `/api/` (e.g. 30/min) that exempts nothing but health checks.
Acceptance additionally: 0 zombie processes after a day, and a robots.txt that is live.
8. **Serve-rate cap:** `deploy.sh` defers any deploy beyond 2 serves per trailing hour ("DEFERRED — 3 serve events in the trailing hour (cap 2)", run 47607129233). With 7 agents shipping, this alone delays fixes by up to an hour. Remove it (keep the GitHub concurrency group). Also make the funnel smoke check only what shoppers need; assertions about internal adapter registries (like step 7, which rolled back the correct Kuwait-only change 71be837) don't belong in a deploy gate.
