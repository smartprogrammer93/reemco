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
import { storeDecision } from "./source-map";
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
  /** Stops the pass between batches on a deploy restart; it resumes next start. */
  signal?: AbortSignal;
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
  source_pairs: { retailer: string; path: string }[] | null;
  latest_path: string | null;
  latest_retailer: string | null;
  gtin: string | null;
}

/**
 * The store offer whose path wins the product's department: a weighted vote
 * over every offer (a specific leaf weighs 3, a bucket 1, a store default 0.5),
 * the title's strong class breaking a tie. Deterministic by retailer and path,
 * so two runs on the same offers cannot flip the department.
 */
function chooseOfferPath(pairs: { retailer: string; path: string }[] | null): {
  retailer: string | null;
  path: string | null;
} {
  if (!pairs || pairs.length === 0) return { retailer: null, path: null };
  const weights = new Map<string, { department: string; weight: number; retailer: string; path: string }>();
  for (const pair of pairs) {
    const decision = storeDecision(pair.retailer, pair.path);
    if (!decision) continue;
    const weight = decision.broad ? 1 : decision.fromDefault ? 0.5 : 3;
    const key = `${decision.department}|${pair.retailer}|${pair.path}`;
    const current = weights.get(key);
    weights.set(key, {
      department: decision.department,
      weight: (current?.weight ?? 0) + weight,
      retailer: pair.retailer,
      path: pair.path,
    });
  }
  const ranked = [...weights.values()].sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    if (a.retailer !== b.retailer) return a.retailer.localeCompare(b.retailer);
    return a.path.localeCompare(b.path);
  });
  return { retailer: ranked[0]?.retailer ?? null, path: ranked[0]?.path ?? null };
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
       and coalesce(p.category_source, '') <> 'manual'
     order by p.id
     limit $2
  )
  select p.id, p.title_en, p.brand,
         src.pairs as source_pairs,
         src.latest as latest_path,
         gtin.value as gtin,
         src.latest_retailer as latest_retailer
    from pending
    join products p on p.id = pending.id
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
    const decided = rows.map((row) => {
      // The majority of the product's offers decides the path (review finding
      // 5), not the newest one.
      const chosen = chooseOfferPath(row.source_pairs);
      const retailerSlug = chosen.retailer ?? row.latest_retailer;
      const sourceCategory = chosen.path ?? row.latest_path;
      const enrichment = enrichItem({
        title: row.title_en,
        brandField: row.brand,
        gtin: row.gtin,
        retailerSlug,
        retailerName: retailerSlug,
        sourceCategory,
      });
      if (enrichment.category === "other") result.other += 1;
      else result.categorised += 1;
      return {
        id: row.id,
        displayTitle: enrichment.displayTitle,
        category: enrichment.category === "other" ? "" : enrichment.category,
        categorySource: enrichment.categorySource,
        sourceCategory,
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
