/**
 * Whole-catalog enrichment backfill (Recovery Plan R2.2 item 5).
 *
 * Runs from the ingest worker, never from a page request. It walks products
 * whose stored enrichment version is older than the current rules, decides a
 * category from the retailer's own tree, then from the title, and finally asks
 * the bounded cached model for what is left. It is resumable: a restart
 * continues at the next un-enriched product, and a rules revision only
 * revisits rows with an older version.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { ENRICHMENT_VERSION } from "./taxonomy";
import { enrichItem } from "./rules";
import { decisionKey, type CategoryClassifier } from "./llm";

export interface BackfillOptions {
  /** Products decided per database round trip. */
  batchSize?: number;
  /** Stop after this many batches (the whole catalog fits in a few hundred). */
  maxBatches?: number;
  /** Model calls per run; the rest wait for the next tick. */
  llmLimit?: number;
  /** Wall-clock budget for the rules pass, so a restart stays bounded. */
  maxMs?: number;
  classifier?: CategoryClassifier | null;
  log?: (message: string, data?: Record<string, unknown>) => void;
  now?: () => number;
}

export interface BackfillResult {
  /** Products the rules pass decided (any category, including Other). */
  decided: number;
  categorised: number;
  other: number;
  batches: number;
  /** Products the model pass asked about and how many it placed. */
  llmAsked: number;
  llmCategorised: number;
  /** True when the rules pass ran out of budget before the catalog was done. */
  incomplete: boolean;
}

interface PendingRow {
  id: string;
  title_en: string;
  brand: string | null;
  source_category: string | null;
  gtin: string | null;
  retailer_slug: string | null;
  retailer_name: string | null;
}

interface OtherRow {
  id: string;
  title_en: string;
  source_category: string | null;
  retailer_slug: string | null;
  retailer_name: string | null;
  accessory: boolean;
}

const PENDING_SQL = `
  select p.id, p.title_en, p.brand,
         src.path as source_category,
         gtin.value as gtin,
         r.slug as retailer_slug, r.name as retailer_name
    from products p
    left join lateral (
      select coalesce(
               nullif(ro.payload->>'categorySlug', ''),
               nullif(ro.payload->'attributes'->>'category', ''),
               nullif(ro.payload->'attributes'->>'categories', ''),
               nullif(ro.payload->'attributes'->>'product_type', ''),
               nullif(ro.payload->'attributes'->>'category_path', ''),
               nullif(ro.payload->'attributes'->>'level_3', ''),
               nullif(ro.payload->'attributes'->>'level_2', ''),
               nullif(ro.payload->'attributes'->>'level_1', '')
             ) as path, o.retailer_id
        from offers o
        join raw_offers ro
          on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
       where o.product_id = p.id
         and coalesce(
               nullif(ro.payload->>'categorySlug', ''),
               nullif(ro.payload->'attributes'->>'category', ''),
               nullif(ro.payload->'attributes'->>'categories', ''),
               nullif(ro.payload->'attributes'->>'product_type', ''),
               nullif(ro.payload->'attributes'->>'category_path', ''),
               nullif(ro.payload->'attributes'->>'level_3', ''),
               nullif(ro.payload->'attributes'->>'level_2', ''),
               nullif(ro.payload->'attributes'->>'level_1', '')
             ) is not null
       order by ro.fetched_at desc
       limit 1
    ) src on true
    left join lateral (
      select o.retailer_id from offers o where o.product_id = p.id limit 1
    ) anyretailer on true
    left join retailers r on r.id = coalesce(src.retailer_id, anyretailer.retailer_id)
    left join lateral (
      select pi.value from product_identities pi
       where pi.product_id = p.id and pi.kind = 'gtin'
       limit 1
    ) gtin on true
   where (
           p.enriched_version < $1
           -- A store's own tree can change (a new breadcrumb, a new aisle):
           -- follow the source path, not only the rules revision.
           or (src.path is not null and p.source_category is distinct from src.path)
         )
     and coalesce(p.category_source, '') <> 'manual'
   order by p.id
   limit $2`;

const OTHER_SQL = `
  select p.id, p.title_en, p.source_category,
         r.slug as retailer_slug, r.name as retailer_name, p.accessory
    from products p
    left join lateral (
      select o.retailer_id from offers o where o.product_id = p.id limit 1
    ) anyretailer on true
    left join retailers r on r.id = anyretailer.retailer_id
   where p.enriched_version = $1
     and p.category_id is null
     and p.category_source = 'other'
   order by p.id
   limit $2`;

interface RuleDecision {
  id: string;
  displayTitle: string;
  category: string;
  categorySource: string;
  sourceCategory: string | null;
  accessory: boolean;
  brand: string | null;
  brandSource: string;
  version: number;
}

/** The rules pass owns every enrichment column for these products. */
async function writeRuleDecisions(db: CatalogDb, rows: RuleDecision[]): Promise<void> {
  if (rows.length === 0) return;
  const params: unknown[] = [];
  const tuples: string[] = [];
  for (const [index, row] of rows.entries()) {
    const base = index * 9;
    tuples.push(
      `($${base + 1},$${base + 2},$${base + 3},$${base + 4},$${base + 5},$${base + 6},$${base + 7},$${base + 8},$${base + 9})`,
    );
    params.push(
      row.id,
      row.displayTitle,
      row.category,
      row.categorySource,
      row.sourceCategory ?? "",
      row.accessory,
      row.brand ?? "",
      row.brandSource,
      row.version,
    );
  }
  await db.query(
    `update products p
        set display_title = v.display_title,
            -- A category the catalog already had is never cleared by a rules
            -- pass that finds nothing: it was curated or source-decided, and a
            -- regression to Other would shrink a browse page for no reason.
            category_id = coalesce(c.id, p.category_id),
            category_source = case
              when c.id is null and p.category_id is not null
                then coalesce(p.category_source, 'manual')
              else v.category_source
            end,
            source_category = nullif(v.source_category, ''),
            accessory = v.accessory::boolean,
            brand = nullif(v.brand, ''),
            brand_source = v.brand_source,
            enriched_version = v.version::int,
            updated_at = now()
       from (values ${tuples.join(",")}) as v(
              id, display_title, category_slug, category_source, source_category,
              accessory, brand, brand_source, version)
       left join categories c on c.slug = v.category_slug::text
      where p.id = v.id::uuid
        -- A row selected because its store's own path changed must be
        -- writable even when its rules version is already current.
        and (
          p.enriched_version < v.version::int
          or p.source_category is distinct from nullif(v.source_category, '')
        )
        and coalesce(p.category_source, '') <> 'manual'`,
    params,
  );
}

/** The model pass owns only the category columns; the rules pass already wrote
 *  the brand and display title. */
async function writeModelDecisions(
  db: CatalogDb,
  rows: { id: string; category: string; accessory: boolean }[],
): Promise<void> {
  if (rows.length === 0) return;
  const params: unknown[] = [];
  const tuples: string[] = [];
  for (const [index, row] of rows.entries()) {
    const base = index * 4;
    tuples.push(`($${base + 1},$${base + 2},$${base + 3},$${base + 4})`);
    params.push(row.id, row.category, row.accessory, ENRICHMENT_VERSION);
  }
  await db.query(
    `update products p
        set category_id = c.id,
            category_source = 'llm',
            accessory = v.accessory::boolean,
            enriched_version = v.version::int,
            updated_at = now()
       from (values ${tuples.join(",")}) as v(id, category_slug, accessory, version)
       left join categories c on c.slug = v.category_slug::text
      where p.id = v.id::uuid
        and coalesce(p.category_source, '') <> 'manual'`,
    params,
  );
}

/** Run the rules pass over every product with an older enrichment version. */
async function runRulesPass(
  db: CatalogDb,
  options: Required<Pick<BackfillOptions, "batchSize" | "maxBatches">> & BackfillOptions,
  result: BackfillResult,
): Promise<void> {
  const deadline = options.now ? options.now() + (options.maxMs ?? 15 * 60 * 1000) : null;
  for (let batch = 0; batch < options.maxBatches; batch += 1) {
    if (deadline !== null && options.now!() > deadline) {
      result.incomplete = true;
      return;
    }
    const { rows } = await db.query<PendingRow>(PENDING_SQL, [ENRICHMENT_VERSION, options.batchSize]);
    if (rows.length === 0) return;
    const decided = rows.map((row) => {
      const enrichment = enrichItem({
        title: row.title_en,
        brandField: row.brand,
        gtin: row.gtin,
        retailerSlug: row.retailer_slug,
        retailerName: row.retailer_name,
        sourceCategory: row.source_category,
      });
      if (enrichment.category === "other") result.other += 1;
      else result.categorised += 1;
      return {
        id: row.id,
        displayTitle: enrichment.displayTitle,
        category: enrichment.category === "other" ? "" : enrichment.category,
        categorySource: enrichment.categorySource,
        sourceCategory: row.source_category,
        accessory: enrichment.accessory,
        brand: enrichment.brand,
        brandSource: enrichment.brandSource,
        version: ENRICHMENT_VERSION,
      };
    });
    result.decided += rows.length;
    result.batches += 1;
    await writeRuleDecisions(db, decided);
    options.log?.("enrichment: rules batch", {
      batch: batch + 1,
      decided: rows.length,
      categorised: result.categorised,
      other: result.other,
    });
  }
}

async function runModelPass(
  db: CatalogDb,
  classifier: CategoryClassifier,
  limit: number,
  result: BackfillResult,
  log?: BackfillOptions["log"],
): Promise<void> {
  if (limit <= 0) return;
  const { rows } = await db.query<OtherRow>(OTHER_SQL, [ENRICHMENT_VERSION, limit]);
  if (rows.length === 0) return;

  const keys = rows.map((row) => decisionKey(row.title_en, row.source_category));
  const cached = await db.query<{
    key: string;
    category_slug: string | null;
    accessory: boolean;
  }>(
    `select key, category_slug, accessory
       from enrichment_decisions where key = any($1::text[])`,
    [keys],
  );
  const cachedByKey = new Map(cached.rows.map((row) => [row.key, row]));

  const updates: { id: string; category: string; accessory: boolean }[] = [];
  const pending: { row: OtherRow; key: string; titleKey: string }[] = [];
  for (const [index, row] of rows.entries()) {
    const hit = cachedByKey.get(keys[index]);
    if (hit) {
      updates.push({ id: row.id, category: hit.category_slug ?? "", accessory: hit.accessory });
    } else {
      pending.push({
        row,
        key: keys[index],
        titleKey: row.title_en.toLowerCase().replace(/\s+/g, " ").trim(),
      });
    }
  }

  let cursor = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const job = pending[cursor];
      cursor += 1;
      if (!job) return;
      const answer = await classifier.classify({
        title: job.row.title_en,
        sourceCategory: job.row.source_category,
        retailer: job.row.retailer_name,
      });
      result.llmAsked += 1;
      if (!answer) continue;
      await db.query(
        `insert into enrichment_decisions (key, title_key, category_slug, accessory, confidence, model)
         values ($1, $2, $3, $4, $5, $6)
         on conflict (key) do update
           set category_slug = excluded.category_slug,
               accessory = excluded.accessory,
               confidence = excluded.confidence,
               model = excluded.model`,
        [
          job.key,
          job.titleKey,
          answer.category === "other" ? null : answer.category,
          answer.accessory,
          answer.confidence,
          classifier.model,
        ],
      );
      updates.push({
        id: job.row.id,
        category: answer.category === "other" ? "" : answer.category,
        accessory: answer.accessory,
      });
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, pending.length) }, () => worker()));

  await writeModelDecisions(db, updates);
  for (const update of updates) if (update.category) result.llmCategorised += 1;
  log?.("enrichment: model batch", {
    asked: result.llmAsked,
    cached: rows.length - pending.length,
    placed: updates.filter((update) => update.category).length,
  });
}

/**
 * Enrich the catalog. The rules pass always runs; the model pass runs only
 * when a classifier is configured, so a box without a local model leaves the
 * unmapped products in the honest Other bucket.
 */
export async function backfillEnrichment(
  db: CatalogDb,
  options: BackfillOptions = {},
): Promise<BackfillResult> {
  const result: BackfillResult = {
    decided: 0,
    categorised: 0,
    other: 0,
    batches: 0,
    llmAsked: 0,
    llmCategorised: 0,
    incomplete: false,
  };
  const batchSize = Math.max(1, Math.min(options.batchSize ?? 500, 2000));
  const maxBatches = Math.max(1, options.maxBatches ?? 400);
  await runRulesPass(db, { ...options, batchSize, maxBatches }, result);
  const classifier = options.classifier === undefined ? null : options.classifier;
  if (classifier) {
    await runModelPass(db, classifier, options.llmLimit ?? 400, result, options.log);
  }
  return result;
}
