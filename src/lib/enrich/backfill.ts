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
import { decideProduct, offerPathVote } from "./eval";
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
  /** Stops the pass between batches on a deploy restart; it resumes next start. */
  signal?: AbortSignal;
}

export interface BackfillResult {
  /** Products the rules pass decided (any category, including Other). */
  decided: number;
  /** Rows whose stored decision changed and were rewritten. */
  changed: number;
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
  source_pairs: { retailer: string; path: string }[] | null;
  latest_path: string | null;
  latest_retailer: string | null;
  gtin: string | null;
  display_title: string | null;
  category_slug: string | null;
  category_source: string | null;
  source_category: string | null;
  accessory: boolean;
  brand_source: string | null;
  enriched_version: number;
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
  with pending as (
    select p.id
      from products p
     where p.enriched_version < $1
       and p.status <> 'archived'
       and coalesce(p.category_source, '') <> 'manual'
     order by p.id
     limit $2
  )
  select p.id, p.title_en, p.brand,
         p.display_title, c.slug as category_slug,
         p.category_source, p.source_category, p.accessory,
         p.brand_source, p.enriched_version,
         src.pairs as source_pairs,
         src.latest as latest_path,
         gtin.value as gtin,
         src.latest_retailer as latest_retailer
    from pending
    join products p on p.id = pending.id
    left join categories c on c.id = p.category_id
    left join lateral (
      select jsonb_agg(distinct jsonb_build_object(
               'retailer', r.slug,
               'path', coalesce(
                 nullif(ro.payload->>'categorySlug', ''),
                 nullif(ro.payload->'attributes'->>'category', ''),
                 nullif(ro.payload->'attributes'->>'categories', ''),
                 nullif(ro.payload->'attributes'->>'product_type', ''),
                 nullif(ro.payload->'attributes'->>'category_path', ''),
                 nullif(ro.payload->'attributes'->>'level_3', ''),
                 nullif(ro.payload->'attributes'->>'level_2', ''),
                 nullif(ro.payload->'attributes'->>'level_1', '')
               )
             )) as pairs,
             (array_agg(coalesce(
                 nullif(ro.payload->>'categorySlug', ''),
                 nullif(ro.payload->'attributes'->>'category', ''),
                 nullif(ro.payload->'attributes'->>'categories', ''),
                 nullif(ro.payload->'attributes'->>'product_type', ''),
                 nullif(ro.payload->'attributes'->>'category_path', ''),
                 nullif(ro.payload->'attributes'->>'level_3', ''),
                 nullif(ro.payload->'attributes'->>'level_2', ''),
                 nullif(ro.payload->'attributes'->>'level_1', '')
               ) order by ro.fetched_at desc))[1] as latest,
             (array_agg(r.slug order by ro.fetched_at desc))[1] as latest_retailer
        from offers o
        join raw_offers ro
          on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
        join retailers r on r.id = o.retailer_id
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
    ) src on true
    left join lateral (
      select pi.value from product_identities pi
       where pi.product_id = p.id and pi.kind = 'gtin'
       limit 1
    ) gtin on true
   -- The version bump drives the pass; a store's tree change is picked up
   -- at the next rules version (review finding 3: the old per-minute
   -- path-diff rescanned the whole catalog; a dirty flag is the follow-up).
   order by p.id`;

const OTHER_SQL = `
  select p.id, p.title_en, p.source_category,
         r.slug as retailer_slug, r.name as retailer_name, p.accessory
    from products p
    left join lateral (
      select o.retailer_id from offers o where o.product_id = p.id limit 1
    ) anyretailer on true
    left join retailers r on r.id = anyretailer.retailer_id
   where p.enriched_version = $1
     and p.status <> 'archived'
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
            -- Classification v2 (review finding 2): a rules pass that now says
            -- Other clears a wrong title_rule/retailer_path category, so a
            -- homonym fix can move a product out of a bad shelf. Only curated
            -- (manual) and model (llm) decisions keep their stored category.
            category_id = case
              when nullif(v.category_slug, '') is null then
                case when coalesce(p.category_source, '') in ('manual','llm')
                     then p.category_id else null end
              else c.id
            end,
            category_source = case
              when nullif(v.category_slug, '') is null then
                case when coalesce(p.category_source, '') in ('manual','llm')
                     then p.category_source else 'other' end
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

/** True when the stored row already carries this decision. A rules bump then
 *  rewrites only the rows whose answer moved, and marks the rest current
 *  without touching their columns. */
function decisionUnchanged(
  row: PendingRow,
  decision: ReturnType<typeof decideProduct>,
): boolean {
  return (
    row.display_title === decision.displayTitle &&
    row.category_slug === (decision.category ?? null) &&
    row.category_source === decision.source &&
    row.source_category === decision.path &&
    row.accessory === decision.accessory &&
    row.brand === decision.brand &&
    row.brand_source === decision.brandSource
  );
}

/** Mark unchanged rows current in one statement; their decision stays. */
async function markCurrent(db: CatalogDb, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  await db.query(
    `update products set enriched_version = $1
      where id = any($2::uuid[]) and enriched_version < $1`,
    [ENRICHMENT_VERSION, ids],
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
    // A restart stops between batches; the next start continues from the
    // oldest un-enriched products.
    if (options.signal?.aborted) {
      result.incomplete = true;
      return;
    }
    if (deadline !== null && options.now!() > deadline) {
      result.incomplete = true;
      return;
    }
    const { rows } = await db.query<PendingRow>(PENDING_SQL, [ENRICHMENT_VERSION, options.batchSize]);
    if (rows.length === 0) return;
    const changed: RuleDecision[] = [];
    const unchanged: string[] = [];
    for (const row of rows) {
      // The majority of the product's offers decides the path (review finding
      // 5), not the newest one. decideProduct is the same function the offline
      // evaluator runs over the snapshot.
      const decision = decideProduct({
        title: row.title_en,
        brandField: row.brand,
        gtin: row.gtin,
        sourcePairs: row.source_pairs,
        latestPath: row.latest_path,
        latestRetailer: row.latest_retailer,
      });
      if (decision.category === null) result.other += 1;
      else result.categorised += 1;
      if (decisionUnchanged(row, decision)) {
        unchanged.push(row.id);
        continue;
      }
      changed.push({
        id: row.id,
        displayTitle: decision.displayTitle,
        category: decision.category ?? "",
        categorySource: decision.source,
        sourceCategory: decision.path,
        accessory: decision.accessory,
        brand: decision.brand,
        brandSource: decision.brandSource,
        version: ENRICHMENT_VERSION,
      });
    }
    result.decided += rows.length;
    result.changed += changed.length;
    result.batches += 1;
    await writeRuleDecisions(db, changed);
    await markCurrent(db, unchanged);
    options.log?.("enrichment: rules batch", {
      batch: batch + 1,
      decided: rows.length,
      changed: changed.length,
      unchanged: unchanged.length,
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
  signal?: AbortSignal,
): Promise<void> {
  if (limit <= 0 || signal?.aborted) return;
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
      if (signal?.aborted) return;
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
    changed: 0,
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
    await runModelPass(db, classifier, options.llmLimit ?? 400, result, options.log, options.signal);
  }
  return result;
}
