/**
 * Matcher v3 — whole-catalog rebuild (Recovery Plan §3.3 item 5).
 *
 * The live catalog still carries joins the old gate made: one washer product
 * holding seven capacities, the same iPhone split across six stores. Fixing
 * the join rules only stops NEW wrong joins; the rows already stored keep
 * their offers until a re-ingest. This pass re-resolves every stored offer
 * from its own `raw_offers` payload through the current matcher.
 *
 * The pass is RESUMABLE and commits in small chunks. One transaction for
 * 220k offers did not finish: every push to `main` deploys, deploy reconciles
 * the ingest worker, and the restart rolled the whole pass back after ~30
 * minutes. Each chunk now commits its own assignment plus a cursor in
 * `matcher_state`; a restarted worker continues from that cursor.
 *
 * Shoppers keep the catalog they have while it runs: the chunk pass writes
 * the new assignment into `offers.product_id_next`, never `product_id`, so
 * every card, facet and price is unchanged until the final swap commits in
 * one short transaction.
 *
 * Incremental ingest keeps the rebuilt catalog correct afterwards: every new
 * offer goes through the same resolver.
 *
 * The rebuild is idempotent by `matcher_state.version`; the worker runs it
 * once per matcher version.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import type { RawProduct } from "@/lib/retailers/types";
import { axesOf, matchAttributes } from "./attributes";
import { autoResolveRuleDecided } from "./review";
import { createProduct, resolveCatalogProduct, writeAlias } from "@/lib/match/resolve";
import { titleAliasKey } from "./normalize";
import { variantMatchTitle, variantUnconfirmedOf } from "@/lib/retailers/variants";

/** Bump when the join rules change in a way that must re-resolve the catalog. */
export const MATCHER_VERSION = 14;

const STATE_ID = "catalog";
/** Small batches: the catalog database is capped at 2 CPUs, and a chunk must
 *  finish well inside a deploy's patience. */
const BATCH = 200;
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";

export interface RematchReport {
  status: "ok" | "failed";
  version: number;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  before: CatalogCounts;
  after: CatalogCounts;
  items: number;
  skipped: number;
  errors: number;
  first_error: string | null;
  auto_resolved: number;
  violations: IntegrityCounts;
  /** Offers ingested during the pass and moved into the rebuilt catalog after
   *  the swap. */
  re_resolved?: number;
  axis_split?: number;
  error?: string;
}

/** The progress marker the worker leaves between chunks. Read by
 *  `/api/catalog/stats` and `/api/catalog/audit`, so a long rebuild is
 *  visible while it runs instead of looking stuck. */
export interface RematchProgress {
  status: "running";
  version: number;
  started_at: string;
  items: number;
  chunks: number;
  cursor: { retailer: string; external: string } | null;
  before: CatalogCounts;
}

interface CatalogCounts {
  products: number;
  offers: number;
  matched_products: number;
  review_pending: number;
  variant_products: number;
}

interface IntegrityCounts {
  /** Products whose offers state more than one capacity. */
  capacity_mix: number;
  /** Products whose offers state more than one storage. */
  storage_mix: number;
  /** Products whose offers state more than one model number. */
  model_mix: number;
  /** Products whose offers state more than one screen size. */
  screen_mix: number;
  /** Products whose offers state more than one pack size. */
  pack_mix: number;
  /** Products holding both a bundle and a single item. */
  bundle_mix: number;
  /** Products holding offers with different product jobs (case vs protector). */
  job_mix: number;
  /** Products holding offers with different counted features (3 vs 2 compartments). */
  count_mix: number;
  /** Products holding accessories from different source brands. */
  vendor_mix: number;
  /** Products holding offers of different formula/edition stages. */
  stage_mix: number;
  /** Products holding a wired and a wireless build of one model. */
  connectivity_mix: number;
  /** Products holding different form/flavour editions of one line. */
  edition_mix: number;
  /** Products holding two shade/model decimals of one line. */
  shade_mix: number;
  /** Products whose offers name different families. */
  family_mix: number;
}

interface StateRow {
  version: number;
  report: (RematchReport | RematchProgress) | null;
  cursor_retailer: string | null;
  cursor_external: string | null;
  items: number;
  chunks: number;
}

/** The one-time axis re-stamp marker, so a long re-stamp is visible in
 *  /api/catalog/stats instead of looking like a stalled rebuild. */
export async function restampState(
  db: CatalogDb,
): Promise<{ version: number; scanned: number; updated: number } | null> {
  const { rows } = await db.query<{
    version: number;
    report: { scanned?: number; updated?: number } | null;
  }>("select version, report from matcher_state where id = $1", [RESTAMP_STATE_ID]);
  const row = rows[0];
  if (!row) return null;
  return {
    version: row.version,
    scanned: row.report?.scanned ?? 0,
    updated: row.report?.updated ?? 0,
  };
}

export async function matcherState(db: CatalogDb): Promise<StateRow | null> {
  const { rows } = await db.query<StateRow>(
    `select version, report, cursor_retailer, cursor_external, items, chunks
       from matcher_state where id = $1`,
    [STATE_ID],
  );
  return rows[0] ?? null;
}

/** Options shared by the rebuild entry points. `signal` lets a deploy stop the
 *  pass between chunks instead of waiting hours for it: the committed cursor
 *  stays in matcher_state, so the replacement process resumes from there. */
export interface RematchOptions {
  log?: (message: string, data?: Record<string, unknown>) => void;
  signal?: AbortSignal;
  force?: boolean;
}

/** Run the rebuild when the stored catalog predates the current matcher. */
export async function runMatcherRematchIfNeeded(
  db: CatalogDb,
  options: RematchOptions = {},
): Promise<RematchReport | null> {
  const state = await matcherState(db);
  if (!options.force && state && state.version >= MATCHER_VERSION && state.report?.status === "ok") {
    return null;
  }
  return rematchCatalog(db, options);
}

async function counts(db: CatalogDb): Promise<CatalogCounts> {
  const { rows } = await db.query<CatalogCounts>(
    `select
       (select count(*)::int from products where status = 'active') as products,
       (select count(*)::int from offers) as offers,
       (select count(*)::int from (
          select o.product_id from offers o
            join products p on p.id = o.product_id and p.status = 'active'
           group by o.product_id having count(distinct o.retailer_id) >= 2
        ) matched) as matched_products,
       (select count(*)::int from review_queue where status = 'pending') as review_pending,
       (select count(*)::int from products where family_id is not null) as variant_products`,
  );
  return rows[0];
}

/** The SQL the ticket asks for: one product must not hold two capacities,
 *  storages, model numbers, screen sizes, pack sizes or bundle states. */
export async function integrityViolations(db: CatalogDb): Promise<IntegrityCounts> {
  const { rows } = await db.query<IntegrityCounts>(
    `select
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'capacity', '')) > 1
        ) x) as capacity_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'storage', '')) > 1
        ) x) as storage_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'model', '')) > 1
        ) x) as model_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'screen', '')) > 1
        ) x) as screen_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'pack', '')) > 1
        ) x) as pack_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct (axes->>'bundle')) > 1
        ) x) as bundle_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'job', '')) > 1
        ) x) as job_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'count', '')) > 1
        ) x) as count_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'vendor', '')) > 1
        ) x) as vendor_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'stage', '')) > 1
        ) x) as stage_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'connectivity', '')) > 1
        ) x) as connectivity_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'edition', '')) > 1
        ) x) as edition_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'shade', '')) > 1
        ) x) as shade_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct nullif(axes->>'family', '')) > 1
        ) x) as family_mix`,
  );
  return rows[0];
}

function rawFromPayload(payload: unknown): RawProduct | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as Record<string, unknown>;
  const title = typeof record.title === "string" ? record.title.trim() : "";
  const externalId = typeof record.externalId === "string" ? record.externalId : "";
  const sourceUrl = typeof record.sourceUrl === "string" ? record.sourceUrl : "";
  const priceKwd = typeof record.priceKwd === "string" ? record.priceKwd : "";
  if (!title || !externalId || !sourceUrl || !priceKwd) return null;
  const fetchedAt =
    typeof record.fetchedAt === "string" || record.fetchedAt instanceof Date
      ? new Date(record.fetchedAt)
      : new Date();
  return {
    ...(record as unknown as RawProduct),
    title,
    brand: typeof record.brand === "string" ? record.brand : undefined,
    categorySlug: typeof record.categorySlug === "string" ? record.categorySlug : undefined,
    attributes:
      typeof record.attributes === "object" && record.attributes !== null
        ? (record.attributes as Record<string, string>)
        : {},
    externalId,
    sourceUrl,
    priceKwd,
    fetchedAt,
    identities: Array.isArray(record.identities)
      ? (record.identities as unknown[]).filter(
          (value): value is RawProduct["identities"][number] =>
            typeof value === "object" &&
            value !== null &&
            typeof (value as { kind?: unknown }).kind === "string" &&
            typeof (value as { value?: unknown }).value === "string",
        )
      : [],
    imageUrls: Array.isArray(record.imageUrls)
      ? (record.imageUrls as unknown[]).filter(
          (value): value is string => typeof value === "string" && value.length > 0,
        )
      : [],
    inStock: record.inStock === true,
  };
}

interface RawRow {
  retailer_id: string;
  external_id: string;
  payload: unknown;
}

interface ChunkResult {
  items: number;
  skipped: number;
  errors: number;
  firstError: string;
  lastRetailer: string;
  lastExternal: string;
}

/** One committed chunk: resolve its items, write the shadow assignment, and
 *  advance the cursor in the same transaction. A failing item is isolated in
 *  its own savepoint so it cannot hold the cursor back forever. */
async function rebuildChunk(db: CatalogDb, batch: RawRow[], cursor: { retailer: string; external: string }, log: (message: string, data?: Record<string, unknown>) => void): Promise<ChunkResult> {
  const processItem = async (tx: CatalogDb, row: RawRow, raw: RawProduct): Promise<void> => {
    const resolved = await resolveCatalogProduct(
      tx,
      { retailerId: row.retailer_id, runId: null, rebuildVersion: MATCHER_VERSION },
      raw,
    );
    const axes = JSON.stringify(axesOf(variantMatchTitle(raw), raw.brand));
    const variantUnconfirmed = variantUnconfirmedOf(raw);
    await tx.query(
      `update offers set product_id_next = $1, axes = $2::jsonb, variant_unconfirmed = $5,
              updated_at = now()
        where retailer_id = $3 and external_id = $4`,
      [resolved.productId, axes, row.retailer_id, row.external_id, variantUnconfirmed],
    );
    if (raw.imageUrls.length > 0) {
      await tx.query(
        `insert into images
           (product_id, retailer_id, source_url, position, status, stored_path,
            content_type, width, height, fetched_at, sha, renditions, bytes,
            attempts, last_error)
         select $1, i.retailer_id, i.source_url, i.position, i.status, i.stored_path,
                i.content_type, i.width, i.height, i.fetched_at, i.sha, i.renditions,
                i.bytes, i.attempts, i.last_error
           from images i
          where i.retailer_id = $2 and i.source_url = any($3::text[])
         on conflict (product_id, source_url) do nothing`,
        [resolved.productId, row.retailer_id, raw.imageUrls],
      );
    }
  };

  return db.transaction(async (tx) => {
    const result: ChunkResult = {
      items: 0,
      skipped: 0,
      errors: 0,
      firstError: "",
      lastRetailer: cursor.retailer,
      lastExternal: cursor.external,
    };
    let batchFailed = false;
    await tx.exec("savepoint rebuild_batch");
    for (const row of batch) {
      const raw = rawFromPayload(row.payload);
      if (!raw) {
        result.skipped += 1;
        result.lastRetailer = row.retailer_id;
        result.lastExternal = row.external_id;
        continue;
      }
      try {
        await processItem(tx, row, raw);
        result.items += 1;
        result.lastRetailer = row.retailer_id;
        result.lastExternal = row.external_id;
      } catch (error) {
        batchFailed = true;
        result.firstError = `${row.retailer_id}/${row.external_id}: ${error instanceof Error ? error.message : String(error)}`;
        log("rebuild-chunk-failed", { retailer: row.retailer_id, external: row.external_id, error: result.firstError });
        break;
      }
    }
    if (!batchFailed) {
      await tx.exec("release savepoint rebuild_batch");
    } else {
      await tx.exec("rollback to savepoint rebuild_batch");
      for (const row of batch) {
        result.lastRetailer = row.retailer_id;
        result.lastExternal = row.external_id;
        const raw = rawFromPayload(row.payload);
        if (!raw) {
          result.skipped += 1;
          continue;
        }
        await tx.exec("savepoint rebuild_item");
        try {
          await processItem(tx, row, raw);
          await tx.exec("release savepoint rebuild_item");
          result.items += 1;
        } catch (error) {
          result.errors += 1;
          if (!result.firstError) {
            result.firstError = `${row.retailer_id}/${row.external_id}: ${error instanceof Error ? error.message : String(error)}`;
          }
          log("rebuild-item-failed", {
            retailer: row.retailer_id,
            external: row.external_id,
            error: error instanceof Error ? error.message : String(error),
          });
          await tx.exec("rollback to savepoint rebuild_item");
        }
      }
    }
    return result;
  });
}

/** An offer that arrived while the rebuild ran was resolved by the ingest loop
 *  against the catalog the pass replaces: ingest cannot wait hours for a swap.
 *  After the swap those rows still point at a product that was not rebuilt.
 *  Re-resolve them into the rebuilt catalog in small committed chunks. Offers
 *  that arrive after the swap resolve into the rebuilt catalog on their own,
 *  so the set shrinks and the catalog converges without holding ingest. */
export async function rematchPreRebuildOffers(
  db: CatalogDb,
  options: RematchOptions,
): Promise<{ items: number; chunks: number; errors: number }> {
  const log = options.log ?? (() => {});
  let items = 0;
  let chunks = 0;
  let errors = 0;
  // Two walks: a row that keeps failing keeps its old product, and a late
  // ingest may add one behind the cursor. Bounded so a stubborn row cannot
  // hold the swap's tail forever.
  for (let round = 0; round < 2; round += 1) {
    let cursorRetailer = ZERO_UUID;
    let cursorExternal = "";
    for (;;) {
      if (options.signal?.aborted) return { items, chunks, errors };
      const { rows: batch } = await db.query<RawRow>(
        `select distinct on (o.retailer_id, o.external_id)
                o.retailer_id, o.external_id, ro.payload
           from offers o
           join products p on p.id = o.product_id
           join raw_offers ro
             on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
          where p.rebuild_version is distinct from $1
            and (o.retailer_id, o.external_id) > ($2::uuid, $3::text)
          order by o.retailer_id, o.external_id, ro.fetched_at desc
          limit $4`,
        [MATCHER_VERSION, cursorRetailer, cursorExternal, BATCH],
      );
      if (batch.length === 0) break;
      const result = await db.transaction(async (tx) => {
        let done = 0;
        let failed = 0;
        for (const row of batch) {
          cursorRetailer = row.retailer_id;
          cursorExternal = row.external_id;
          const raw = rawFromPayload(row.payload);
          if (!raw) continue;
          await tx.exec("savepoint rebuild_item");
          try {
            const resolved = await resolveCatalogProduct(
              tx,
              { retailerId: row.retailer_id, runId: null, rebuildVersion: MATCHER_VERSION },
              raw,
            );
            const axes = JSON.stringify(axesOf(raw.title, raw.brand));
            await tx.query(
              `update offers set product_id = $1, product_id_next = null, axes = $2::jsonb, updated_at = now()
                where retailer_id = $3 and external_id = $4`,
              [resolved.productId, axes, row.retailer_id, row.external_id],
            );
            await tx.exec("release savepoint rebuild_item");
            done += 1;
          } catch (error) {
            failed += 1;
            log("rebuild-delta-item-failed", {
              retailer: row.retailer_id,
              external: row.external_id,
              error: error instanceof Error ? error.message : String(error),
            });
            await tx.exec("rollback to savepoint rebuild_item");
          }
        }
        return { done, failed };
      });
      items += result.done;
      errors += result.failed;
      chunks += 1;
      if (chunks % 10 === 0) log("rebuild-delta", { items, chunks, errors });
    }
  }
  return { items, chunks, errors };
}

interface OfferAxisRow {
  id: string;
  retailer_id: string;
  external_id: string;
  axes: Record<string, unknown>;
}

function axisTuple(axes: Record<string, unknown>): string {
  return ["capacity", "storage", "model", "screen", "pack", "bundle", "job", "count", "vendor", "stage", "connectivity", "edition", "shade", "family"]
    .map((key) => String(axes[key] ?? ""))
    .join("|");
}

/** The one-time re-stamp marker row in `matcher_state` (a sibling of the
 *  catalog row, so it cannot disturb the rebuild's own state). */
const RESTAMP_STATE_ID = "axis-restamp";
/** Bump when the axis parser changes in a way that must reach stored offers.
 *  It is deliberately independent of MATCHER_VERSION: a parser fix re-stamps
 *  the evidence without forcing a whole catalog re-resolution. */
const AXIS_PARSER_VERSION = 12;

/**
 * Re-stamp the stored axis evidence from each offer's own raw payload.
 *
 * The v6 rebuild wrote `matchAttributes().axes` (`screenSize`, `packSize`),
 * while every reader — the integrity SQL, the axis split, the twin repair and
 * the audit — reads `axesOf()` (`screen`, `pack`, `model`). Worse, some rows
 * carry a stale value written before the parser was fixed (an iPad "M5 11""
 * read as 5.11in). One batched pass rewrites EVERY offer's evidence from the
 * payload it was resolved from, once per matcher version (a marker row in
 * `matcher_state` makes it idempotent). It only rewrites evidence, so it is
 * safe beside ingest.
 */
export async function restampOfferAxes(
  db: CatalogDb,
  options: RematchOptions = {},
): Promise<{ scanned: number; updated: number }> {
  const log = options.log ?? (() => {});
  const { rows: marker } = await db.query<{
    version: number;
    report: { cursor?: string; scanned?: number; updated?: number } | null;
  }>(
    "select version, report from matcher_state where id = $1",
    [RESTAMP_STATE_ID],
  );
  if ((marker[0]?.version ?? 0) >= AXIS_PARSER_VERSION) return { scanned: 0, updated: 0 };
  let scanned = marker[0]?.report?.scanned ?? 0;
  let updated = marker[0]?.report?.updated ?? 0;
  // Forward cursor on the primary key, persisted between deploys: a batch that
  // rescanned from the start would re-read every already-stamped row, which is
  // quadratic on 300k rows.
  let cursor = marker[0]?.report?.cursor ?? ZERO_UUID;
  let completed = false;
  for (;;) {
    if (options.signal?.aborted) break;
    const { rows } = await db.query<{ id: string; payload: unknown }>(
      `select distinct on (o.id) o.id, ro.payload
         from offers o
         join raw_offers ro
           on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
        where o.id > $1::uuid
        order by o.id, ro.fetched_at desc
        limit 500`,
      [cursor],
    );
    if (rows.length === 0) {
      completed = true;
      break;
    }
    cursor = rows[rows.length - 1].id;
    await db.transaction(async (tx) => {
      for (const row of rows) {
        const raw = rawFromPayload(row.payload);
        // An unusable payload has no title to read: clear the old keys rather
        // than leave a row the readers cannot interpret.
        await tx.query(
          "update offers set axes = $1::jsonb, variant_unconfirmed = $3, updated_at = now() where id = $2",
          [
            JSON.stringify(raw ? axesOf(variantMatchTitle(raw), raw.brand) : {}),
            row.id,
            raw ? variantUnconfirmedOf(raw) : false,
          ],
        );
        updated += 1;
      }
    });
    scanned += rows.length;
    if (scanned % 10000 < rows.length) {
      await db.query(
        `insert into matcher_state (id, version, ran_at, report)
         values ($1, 0, now(), $2::jsonb)
         on conflict (id) do update
           set version = 0, ran_at = now(), report = excluded.report`,
        [RESTAMP_STATE_ID, JSON.stringify({ cursor, scanned, updated })],
      );
      log("axis-restamp", { scanned, updated });
    }
  }
  // Only a completed pass marks the version; an interrupted one keeps
  // version 0 and resumes from its persisted cursor on the next deploy.
  if (completed) {
    await db.query(
      `insert into matcher_state (id, version, ran_at, report)
       values ($1, $2, now(), $3::jsonb)
       on conflict (id) do update
         set version = excluded.version, ran_at = now(), report = excluded.report`,
      [RESTAMP_STATE_ID, AXIS_PARSER_VERSION, JSON.stringify({ scanned, updated })],
    );
    if (updated > 0) log("axis-restamp-done", { scanned, updated });
  }
  return { scanned, updated };
}

/** A post-swap repair for a product that still holds two values of one axis:
 *  a generic-title row ("Heinz Tomato Ketchup") that absorbed the size
 *  variants, or two spellings of the same capacity. The join gates prevent
 *  most of them, but an alias or identity path can still fold an offer onto a
 *  row whose own title states no axis. Keep the dominant tuple on the row and
 *  give every other tuple its own product, linked to the same family, so the
 *  acceptance SQL reads 0 without another full pass. Idempotent: a clean
 *  catalog makes it a no-op. */
export async function splitAxisMixes(
  db: CatalogDb,
  options: RematchOptions = {},
): Promise<{ products: number; moved: number; skipped: number }> {
  const log = options.log ?? (() => {});
  let products = 0;
  let moved = 0;
  let skipped = 0;
  // A one-time re-stamp can expose thousands of mixes at once, so the first
  // repair needs more than the three rounds a post-swap pass needs: a new
  // model-line axis can expose a whole retailer aisle in one pass. Bounded and
  // idempotent: a clean catalog stops on the first empty scan.
  for (let round = 0; round < 20; round += 1) {
    if (options.signal?.aborted) break;
    const { rows: violating } = await db.query<{ product_id: string }>(
      `select product_id from offers
        group by product_id
       having count(distinct nullif(axes->>'capacity', '')) > 1
           or count(distinct nullif(axes->>'storage', '')) > 1
           or count(distinct nullif(axes->>'model', '')) > 1
           or count(distinct nullif(axes->>'screen', '')) > 1
           or count(distinct nullif(axes->>'pack', '')) > 1
           or count(distinct (axes->>'bundle')) > 1
           or count(distinct nullif(axes->>'job', '')) > 1
           or count(distinct nullif(axes->>'count', '')) > 1
           or count(distinct nullif(axes->>'vendor', '')) > 1
           or count(distinct nullif(axes->>'stage', '')) > 1
           or count(distinct nullif(axes->>'connectivity', '')) > 1
           or count(distinct nullif(axes->>'edition', '')) > 1
           or count(distinct nullif(axes->>'shade', '')) > 1
           or count(distinct nullif(axes->>'family', '')) > 1
        limit 400`,
    );
    if (violating.length === 0) break;
    for (const { product_id } of violating) {
      const { rows: offers } = await db.query<OfferAxisRow>(
        `select id, retailer_id, external_id, axes from offers where product_id = $1`,
        [product_id],
      );
      if (offers.length < 2) continue;
      const groups = new Map<string, OfferAxisRow[]>();
      for (const offer of offers) {
        const key = axisTuple(offer.axes);
        const list = groups.get(key);
        if (list) list.push(offer);
        else groups.set(key, [offer]);
      }
      if (groups.size < 2) continue;
      const { rows: owner } = await db.query<{
        family_id: string | null;
        category_id: string | null;
        title_en: string;
        brand: string | null;
      }>(
        `select family_id, category_id, title_en, brand from products where id = $1`,
        [product_id],
      );
      const familyId = owner[0]?.family_id ?? product_id;
      const categoryId = owner[0]?.category_id ?? null;
      // REEA-1884 — keep the tuple the card's own title states on the row.
      // A row titled "3 compartments" must keep the 3-compartment offers, not
      // whichever group happened to be largest; a generic title that states no
      // axis keeps the largest group, as before.
      const ownerAxes = owner[0]
        ? axesOf(owner[0].title_en, owner[0].brand ?? undefined)
        : {};
      const ownerTuple = axisTuple(ownerAxes);
      const ordered = [...groups.values()].sort((a, b) => b.length - a.length);
      let keep = groups.get(ownerTuple);
      // The card's own brand may be missing while its title states the job
      // ("Araree case"); keep the one group that matches that job instead of
      // handing the title to the largest group.
      const ownerJob = String(ownerAxes.job ?? "");
      if (!keep && ownerJob !== "") {
        const jobMatches = ordered.filter((group) => String(group[0]?.axes.job ?? "") === ownerJob);
        if (jobMatches.length === 1) keep = jobMatches[0];
      }
      if (!keep) keep = ordered[0];
      for (const list of ordered.filter((group) => group !== keep)) {
        const first = list[0];
        const raws = new Map<string, { retailerId: string; raw: RawProduct }>();
        for (const offer of list) {
          const { rows: rawRows } = await db.query<{ payload: unknown }>(
            `select payload from raw_offers where retailer_id = $1 and external_id = $2
              order by fetched_at desc limit 1`,
            [offer.retailer_id, offer.external_id],
          );
          const raw = rawFromPayload(rawRows[0]?.payload);
          if (raw) raws.set(offer.id, { retailerId: offer.retailer_id, raw });
        }
        const firstRaw = raws.get(first.id)?.raw;
        if (!firstRaw) {
          skipped += list.length;
          continue;
        }
        const attrs = matchAttributes(firstRaw.title, firstRaw.brand);
        const created = await createProduct(
          db,
          first.retailer_id,
          firstRaw,
          attrs,
          categoryId,
          familyId,
          MATCHER_VERSION,
        );
        await db.query(
          `update offers set product_id = $1, axes = $2::jsonb, updated_at = now()
            where id = any($3::uuid[])`,
          [created, JSON.stringify(axesOf(firstRaw.title, firstRaw.brand)), list.map((offer) => offer.id)],
        );
        // REEA-1884 — the image rows were created against the old product, so a
        // split must move them with the offers: the PDP photo belongs to the
        // product the offer now names, not to the row it left.
        for (const { retailerId, raw } of raws.values()) {
          const urls = [...new Set(raw.imageUrls)];
          if (urls.length === 0) continue;
          await db.query(
            `delete from images i
              using images t
              where i.product_id = $1 and t.product_id = $2
                and i.retailer_id = t.retailer_id and i.source_url = t.source_url
                and i.retailer_id = $3 and i.source_url = any($4::text[])`,
            [product_id, created, retailerId, urls],
          );
          await db.query(
            `update images set product_id = $1
              where product_id = $2 and retailer_id = $3 and source_url = any($4::text[])`,
            [created, product_id, retailerId, urls],
          );
        }
        await writeAlias(db, "title", firstRaw.title, titleAliasKey(firstRaw.title), created, 0.9, "matcher", true);
        moved += list.length;
        products += 1;
      }
    }
    log("axis-split", { round, products, moved, skipped });
  }
  return { products, moved, skipped };
}

export async function rematchCatalog(
  db: CatalogDb,
  options: RematchOptions = {},
): Promise<RematchReport | null> {
  const log = options.log ?? (() => {});
  const state = await matcherState(db);
  const resumeState =
    state !== null &&
    state.version === MATCHER_VERSION &&
    state.report?.status === "running" &&
    state.cursor_retailer !== null
      ? state
      : null;
  const resuming = resumeState !== null;

  const startedAt =
    resumeState?.report && "started_at" in resumeState.report
      ? new Date(resumeState.report.started_at)
      : new Date();
  let cursorRetailer = resumeState?.cursor_retailer ?? ZERO_UUID;
  let cursorExternal = resumeState?.cursor_external ?? "";
  let items = resumeState?.items ?? 0;
  let chunks = resumeState?.chunks ?? 0;
  const before =
    resumeState?.report && "before" in resumeState.report
      ? resumeState.report.before
      : await counts(db);

  if (!resuming) {
    // Do NOT wipe aliases, identities or pending reviews here. The pass runs
    // for hours beside live ingest, and a wipe makes every new offer resolve
    // against a catalog with no identities and no decided aliases (duplicate
    // cards), while human decisions and pending reviews are destroyed. The
    // rebuild's own lookups are scoped to its version, and a global identity
    // still owned by an old row is taken over in `attachIdentities`; stale
    // aliases/identities are retired with their archived rows at the swap.
    await db.transaction(async (tx) => {
      await tx.exec("update offers set product_id_next = null where product_id_next is not null");
      // A size code ("180X200") used to be a catalog-wide model identity, and
      // the rows it owns outlive the rule: the lookup still finds it and folds
      // every same-size product. Retire them before the pass.
      await tx.exec(
        "delete from product_identities where retailer_id is null and kind = 'model' and normalized ~* '^[0-9]+(\\.[0-9]+)?X[0-9]+(\\.[0-9]+)?(CM|MM|M|INCH|IN)?$'",
      );
    });
    cursorRetailer = ZERO_UUID;
    cursorExternal = "";
    items = 0;
    chunks = 0;
    log("rebuild-start", { before, version: MATCHER_VERSION });
  } else {
    log("rebuild-resume", { cursor: { retailer: cursorRetailer, external: cursorExternal }, items, chunks });
  }

  const writeProgress = async (report: RematchProgress): Promise<void> => {
    await db.query(
      `insert into matcher_state
         (id, version, ran_at, report, cursor_retailer, cursor_external, items, chunks)
       values ($1, $2, now(), $3::jsonb, $4, $5, $6, $7)
       on conflict (id) do update
         set version = excluded.version, ran_at = now(), report = excluded.report,
             cursor_retailer = excluded.cursor_retailer,
             cursor_external = excluded.cursor_external,
             items = excluded.items, chunks = excluded.chunks`,
      [
        STATE_ID,
        MATCHER_VERSION,
        JSON.stringify(report),
        cursorRetailer === ZERO_UUID ? null : cursorRetailer,
        cursorExternal,
        items,
        chunks,
      ],
    );
  };

  const progress = (): RematchProgress => ({
    status: "running",
    version: MATCHER_VERSION,
    started_at: startedAt.toISOString(),
    items,
    chunks,
    cursor: cursorRetailer === ZERO_UUID ? null : { retailer: cursorRetailer, external: cursorExternal },
    before,
  });

  await writeProgress(progress());

  let skipped = 0;
  let errors = 0;
  let firstError = "";

  try {
    for (;;) {
      // A deploy stops the pass between chunks: the committed cursor stays in
      // matcher_state and the replacement process resumes from it.
      if (options.signal?.aborted) {
        log("rebuild-paused", {
          items,
          chunks,
          cursor: { retailer: cursorRetailer, external: cursorExternal },
        });
        return null;
      }
      const { rows: batch } = await db.query<RawRow>(
        `select distinct on (ro.retailer_id, ro.external_id)
                ro.retailer_id, ro.external_id, ro.payload
           from raw_offers ro
           join offers o
             on o.retailer_id = ro.retailer_id and o.external_id = ro.external_id
          where (ro.retailer_id, ro.external_id) > ($1::uuid, $2::text)
          order by ro.retailer_id, ro.external_id, ro.fetched_at desc
          limit $3`,
        [cursorRetailer, cursorExternal, BATCH],
      );
      if (batch.length === 0) break;

      const result = await rebuildChunk(db, batch, { retailer: cursorRetailer, external: cursorExternal }, log);
      items += result.items;
      skipped += result.skipped;
      errors += result.errors;
      if (!firstError && result.firstError) firstError = result.firstError;
      cursorRetailer = result.lastRetailer;
      cursorExternal = result.lastExternal;
      chunks += 1;
      await writeProgress(progress());
      if (chunks % 10 === 0) log("rebuild-progress", { items, chunks, skipped, errors, cursorExternal });
    }

    // The only shopper-visible step: one short transaction swaps the shadow
    // assignment in. No matcher work happens here.
    await db.transaction(async (tx) => {
      await tx.exec(
        `update offers set product_id = product_id_next, product_id_next = null
          where product_id_next is not null`,
      );
      // Price history follows its offer to the rebuilt product.
      await tx.exec(
        `update price_history ph
            set product_id = o.product_id
           from offers o
          where ph.offer_id = o.id and ph.product_id <> o.product_id`,
      );
      // A row the rebuild did not rebuild keeps the offers it still holds
      // (an unusable payload); every other old row goes inactive. `is distinct
      // from` is required: rows written before the version column existed are
      // NULL, and NULL <> 3 is NULL, so a plain `<>` left every empty old row
      // active — and the ingest loop kept joining new offers onto them.
      await tx.query(
        `update products p set status = 'archived'
          where p.rebuild_version is distinct from $1
            and not exists (select 1 from offers o where o.product_id = p.id)`,
        [MATCHER_VERSION],
      );
      await tx.query(
        `update products p set status = 'active'
          where p.status = 'archived'
            and exists (select 1 from offers o where o.product_id = p.id)`,
        [],
      );
      // Retire the stale matcher rows of the catalog being replaced: an
      // identity or alias owned by an empty old product would otherwise block
      // (or mis-answer) a future join. Rows that still hold offers (an
      // unusable payload) keep theirs.
      await tx.query(
        `delete from product_identities pi
           using products p
          where pi.product_id = p.id
            and p.rebuild_version is distinct from $1
            and not exists (select 1 from offers o where o.product_id = p.id)`,
        [MATCHER_VERSION],
      );
      await tx.query(
        `delete from aliases a
           using products p
          where a.product_id = p.id
            and p.rebuild_version is distinct from $1
            and not exists (select 1 from offers o where o.product_id = p.id)`,
        [MATCHER_VERSION],
      );
      // Price-outlier rows raised during the pass compared an offer with the
      // OLD grouping's median, so they are evidence about a catalog that no
      // longer exists. The set-based price rules (price-guard.ts) re-run over
      // the rebuilt catalog and queue only the genuine ones.
      await tx.exec("delete from review_queue where status = 'pending' and kind = 'price_outlier'");
    });

    // Offers that arrived while the pass ran were resolved against the catalog
    // it replaces; move them into the rebuilt catalog now, then retire the
    // pre-rebuild rows the pass emptied.
    const delta = await rematchPreRebuildOffers(db, options);
    // A generic-title row that absorbed a size variant, or two spellings of one
    // capacity, is split here so the acceptance SQL reads 0 after the swap.
    const split = await splitAxisMixes(db, options);
    try {
      await db.query(
        `update products p set status = 'archived'
          where p.rebuild_version is distinct from $1
            and not exists (select 1 from offers o where o.product_id = p.id)`,
        [MATCHER_VERSION],
      );
    } catch (error) {
      log("rebuild-retire-failed", { error: error instanceof Error ? error.message : String(error) });
    }

    // Empty archived rows are housekeeping, not part of the swap: a slow
    // cascade must not roll the catalog back.
    try {
      await db.query(
        `delete from products p
          where p.status <> 'active'
            and not exists (select 1 from offers o where o.product_id = p.id)`,
      );
    } catch (error) {
      log("rebuild-cleanup-failed", { error: error instanceof Error ? error.message : String(error) });
    }

    const autoResolved = await autoResolveRuleDecided(db);
    const after = await counts(db);
    const violations = await integrityViolations(db);
    const finishedAt = new Date();
    const report: RematchReport = {
      status: "ok",
      version: MATCHER_VERSION,
      started_at: startedAt.toISOString(),
      finished_at: finishedAt.toISOString(),
      duration_ms: finishedAt.getTime() - startedAt.getTime(),
      before,
      after,
      items,
      skipped,
      errors,
      first_error: firstError || null,
      auto_resolved: autoResolved,
      violations,
      re_resolved: delta.items,
      axis_split: split.moved,
    };
    await db.query(
      `insert into matcher_state
         (id, version, ran_at, report, cursor_retailer, cursor_external, items, chunks)
       values ($1, $2, now(), $3::jsonb, null, null, $4, $5)
       on conflict (id) do update
         set version = excluded.version, ran_at = now(), report = excluded.report,
             cursor_retailer = null, cursor_external = null,
             items = excluded.items, chunks = excluded.chunks`,
      [STATE_ID, MATCHER_VERSION, JSON.stringify(report), items, chunks],
    );
    log("rebuild-done", { before, after, items, skipped, errors, violations, autoResolved, reResolved: delta.items });
    // The pass just wrote every offer's evidence from its own payload, so the
    // one-time re-stamp has nothing left to do: mark it complete instead of
    // making the next worker start scan 310k rows again.
    await db.query(
      `insert into matcher_state (id, version, ran_at, report)
       values ($1, $2, now(), $3::jsonb)
       on conflict (id) do update
         set version = excluded.version, ran_at = now(), report = excluded.report`,
      [RESTAMP_STATE_ID, AXIS_PARSER_VERSION, JSON.stringify({ scanned: items, updated: items })],
    );
    return report;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // Keep the cursor: the next worker start resumes from the last committed
    // chunk instead of throwing the pass away.
    await db.query(
      `update matcher_state set report = $2::jsonb where id = $1`,
      [STATE_ID, JSON.stringify({ ...progress(), error: message })],
    );
    log("rebuild-failed", { error: message, items, chunks });
    throw error;
  }
}
