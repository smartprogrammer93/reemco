/**
 * Matcher v3 — whole-catalog rebuild (Recovery Plan §3.3 item 5).
 *
 * The live catalog still carries joins the old gate made: one washer product
 * holding seven capacities, the same iPhone split across six stores. Fixing
 * the join rules only stops NEW wrong joins; the rows already stored keep
 * their offers until a re-ingest. This pass re-resolves every stored offer
 * from its own `raw_offers` payload through the current matcher, in ONE
 * transaction, so readers see the old catalog until the rebuild commits and
 * the new catalog after it — never an empty shelf.
 *
 * Incremental ingest keeps the rebuilt catalog correct afterwards: every new
 * offer goes through the same resolver.
 *
 * The rebuild is idempotent by `matcher_state.version`; the worker runs it
 * once per matcher version.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import type { RawProduct } from "@/lib/retailers/types";
import { matchAttributes } from "./attributes";
import { autoResolveRuleDecided } from "./review";
import { resolveCatalogProduct } from "@/lib/match/resolve";

/** Bump when the join rules change in a way that must re-resolve the catalog. */
export const MATCHER_VERSION = 3;

const STATE_ID = "catalog";
const BATCH = 250;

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
  error?: string;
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
  /** Products whose offers state more than one screen size or pack size. */
  size_mix: number;
  /** Products holding both a bundle and a single item. */
  bundle_mix: number;
}

interface StateRow {
  version: number;
  report: RematchReport | null;
}

export async function matcherState(db: CatalogDb): Promise<StateRow | null> {
  const { rows } = await db.query<{ version: number; report: RematchReport | null }>(
    "select version, report from matcher_state where id = $1",
    [STATE_ID],
  );
  return rows[0] ?? null;
}

/** Run the rebuild when the stored catalog predates the current matcher. */
export async function runMatcherRematchIfNeeded(
  db: CatalogDb,
  options: { log?: (message: string, data?: Record<string, unknown>) => void; force?: boolean } = {},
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
 *  storages, model numbers, screen/pack sizes or bundle states. */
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
             or count(distinct nullif(axes->>'pack', '')) > 1
        ) x) as size_mix,
       (select count(*)::int from (
          select product_id from offers
           group by product_id
          having count(distinct (axes->>'bundle')) > 1
        ) x) as bundle_mix`,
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

/**
 * Re-resolve every stored offer. One transaction: the archive, the rebuild and
 * the swap commit together, so a shopper never sees a half-built catalog.
 */
export async function rematchCatalog(
  db: CatalogDb,
  options: { log?: (message: string, data?: Record<string, unknown>) => void } = {},
): Promise<RematchReport> {
  const log = options.log ?? (() => {});
  const startedAt = new Date();
  const before = await counts(db);
  let items = 0;
  let skipped = 0;
  let errors = 0;
  let firstError = "";
  let lastRetailer = "00000000-0000-0000-0000-000000000000";
  let lastExternal = "";

  // The "running" marker is written outside the rebuild transaction so a
  // crashed rebuild is retried on the next worker start instead of looking
  // like a completed one.
  await db.query(
    `insert into matcher_state (id, version, ran_at, report)
     values ($1, $2, now(), $3::jsonb)
     on conflict (id) do update set version = excluded.version, ran_at = now(), report = excluded.report`,
    [STATE_ID, MATCHER_VERSION, JSON.stringify({ status: "running", version: MATCHER_VERSION })],
  );

  try {
    await db.transaction(async (tx) => {
      // Every stored product is hidden from the candidate lookup while the
      // rebuild runs; createProduct reuses the row with the same slug and
      // reactivates it, so PDP ids stay stable for unchanged products.
      await tx.exec("update products set status = 'archived'");
      await tx.exec("delete from product_identities");
      await tx.exec("delete from aliases");
      await tx.exec("delete from review_queue where status = 'pending'");

      const processItem = async (row: RawRow, raw: RawProduct): Promise<void> => {
        const resolved = await resolveCatalogProduct(tx, { retailerId: row.retailer_id, runId: null }, raw);
        const axes = JSON.stringify(matchAttributes(raw.title).axes);
        await tx.query(
          `update offers set product_id = $1, axes = $2::jsonb, updated_at = now()
            where retailer_id = $3 and external_id = $4`,
          [resolved.productId, axes, row.retailer_id, row.external_id],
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

      let batchIndex = 0;
      for (;;) {
        const { rows } = await tx.query<RawRow>(
          `select distinct on (ro.retailer_id, ro.external_id)
                  ro.retailer_id, ro.external_id, ro.payload
             from raw_offers ro
             join offers o
               on o.retailer_id = ro.retailer_id and o.external_id = ro.external_id
            where (ro.retailer_id, ro.external_id) > ($1::uuid, $2::text)
            order by ro.retailer_id, ro.external_id, ro.fetched_at desc
            limit $3`,
          [lastRetailer, lastExternal, BATCH],
        );
        if (rows.length === 0) break;
        batchIndex += 1;
        // A batch-level savepoint keeps the rebuild from accumulating one
        // subtransaction per offer (220k subxids slow every later query). A
        // failing item rolls the batch back and retries each row individually.
        const batchSavepoint = `rematch_batch_${batchIndex}`;
        await tx.exec(`savepoint ${batchSavepoint}`);
        let batchFailed = false;
        let batchItems = 0;
        let batchSkipped = 0;
        for (const row of rows) {
          lastRetailer = row.retailer_id;
          lastExternal = row.external_id;
          const raw = rawFromPayload(row.payload);
          if (!raw) {
            batchSkipped += 1;
            continue;
          }
          try {
            await processItem(row, raw);
            batchItems += 1;
          } catch (error) {
            batchFailed = true;
            const message = error instanceof Error ? error.message : String(error);
            if (!firstError) firstError = `${row.retailer_id}/${row.external_id}: ${message}`;
            log("rematch-batch-failed", { batch: batchIndex, error: message });
            break;
          }
        }
        if (!batchFailed) {
          await tx.exec(`release savepoint ${batchSavepoint}`);
          items += batchItems;
          skipped += batchSkipped;
        } else {
          await tx.exec(`rollback to savepoint ${batchSavepoint}`);
          for (const row of rows) {
            const raw = rawFromPayload(row.payload);
            if (!raw) {
              skipped += 1;
              continue;
            }
            const savepoint = `rematch_item_${batchIndex}_${items + errors}`;
            await tx.exec(`savepoint ${savepoint}`);
            try {
              await processItem(row, raw);
              await tx.exec(`release savepoint ${savepoint}`);
              items += 1;
            } catch (error) {
              errors += 1;
              const message = error instanceof Error ? error.message : String(error);
              if (!firstError) firstError = `${row.retailer_id}/${row.external_id}: ${message}`;
              log("rematch-item-failed", {
                retailer: row.retailer_id,
                external: row.external_id,
                error: message,
              });
              await tx.exec(`rollback to savepoint ${savepoint}`);
            }
          }
        }
        if (items % 5000 < BATCH) log("rematch-progress", { items, skipped, errors });
      }

      // Price history follows its offer to the rebuilt product.
      await tx.exec(
        `update price_history ph
            set product_id = o.product_id
           from offers o
          where ph.offer_id = o.id and ph.product_id <> o.product_id`,
      );
      // An offer whose payload was unusable keeps its old product alive.
      await tx.exec(
        `update products p set status = 'active'
          where p.status = 'archived'
            and exists (select 1 from offers o where o.product_id = p.id)`,
      );
      await tx.exec(
        `delete from products p
          where p.status <> 'active'
            and not exists (select 1 from offers o where o.product_id = p.id)`,
      );
    });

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
    };
    await db.query(
      `insert into matcher_state (id, version, ran_at, report)
       values ($1, $2, now(), $3::jsonb)
       on conflict (id) do update set version = excluded.version, ran_at = now(), report = excluded.report`,
      [STATE_ID, MATCHER_VERSION, JSON.stringify(report)],
    );
    log("rematch-done", { before, after, items, skipped, errors, violations, autoResolved });
    return report;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    await db.query(
      `update matcher_state set report = $2::jsonb where id = $1`,
      [STATE_ID, JSON.stringify({ status: "failed", version: MATCHER_VERSION, error: message })],
    );
    log("rematch-failed", { error: message });
    throw error;
  }
}
