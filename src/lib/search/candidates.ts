/**
 * Candidate rows for catalog search (Recovery Plan §3.1, §5.3 item 2).
 *
 * The SQL that decides WHICH catalog products a query may consider. It is kept
 * apart from the ranker so the relaxation ladder can read one more candidate
 * source (a category listing, a browse shelf) without duplicating the ranker.
 *
 * Every source answers from Reemco's own Postgres catalog: no retailer fetch,
 * no live fan-out. The freshness window is applied in SQL so an offer older
 * than 48 h can never reach a card.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import type { SearchQuery } from "./query";

/** Offers older than this never count for a search card (plan §3.1). */
export const SEARCH_OFFER_MAX_AGE_HOURS = 48;

/** Candidate rows the SQL may hand the ranker. */
export const SEARCH_CANDIDATE_LIMIT = 400;

/**
 * A model query is crowded out by accessories: the catalog carries dozens of
 * cases, rings, grips and keyboards that repeat the phone's title, and a
 * 400-row candidate window can stop before the 512 GB / 1 TB variants. The
 * model intent therefore reads a deeper candidate set; the ranker still caps
 * the served cards at `SEARCH_RESULT_LIMIT`.
 */
export const SEARCH_MODEL_CANDIDATE_LIMIT = 2000;

export interface CandidateRow {
  id: string;
  slug: string;
  title_en: string;
  /** The cleaned shopper title, when the catalog decided one. */
  display_title: string;
  accessory: boolean;
  title_ar: string | null;
  brand: string | null;
  category_slug: string | null;
  family_id: string | null;
  popularity: number | string;
  attributes: Record<string, string> | null;
  fts_rank: number | string;
  trgm_sim: number | string;
  identity_hit: boolean;
}

const CANDIDATE_COLUMNS = `p.id, p.slug, p.title_en, coalesce(p.display_title, p.title_en) as display_title, p.accessory, p.title_ar, p.brand,
            c.slug as category_slug, p.family_id, p.popularity, p.attributes`;

/**
 * Exact candidates: full-text and identity lookup only. The trigram fallback
 * is a SECOND query, run only when this one is empty, so a typo can still
 * answer without letting a fuzzy neighbour pollute a query the index can
 * answer exactly (an "iphone 17 pro" search must not return an iPhone 15 Pro
 * merely because the strings are similar).
 */
export async function exactCandidateRows(
  db: CatalogDb,
  query: SearchQuery,
  brandFilter: string | null,
  candidateLimit: number,
): Promise<CandidateRow[]> {
  const params: unknown[] = [];
  const bind = (value: unknown): string => {
    params.push(value);
    return `$${params.length}`;
  };
  const hasFts = query.tsquery.length > 0;
  const tsParam = hasFts ? bind(query.tsquery) : "";
  const ftsCondition = hasFts ? `p.search_vector @@ to_tsquery('simple', ${tsParam})` : "false";
  const ftsRank = hasFts ? `ts_rank(p.search_vector, to_tsquery('simple', ${tsParam}))` : "0";
  // The identity lookup is a correlated subquery over every matching row, so
  // it is only worth running when the query actually carries a model code. A
  // query without one states the clause as a constant `false`: an empty
  // `= any($n)` made the planner keep its row estimate at ~106k and choose a
  // sequential scan of 192k products (7.3 s) over the GIN index, and gating it
  // on a boolean parameter still left the planner probing product_identities
  // once per match, which is the generic term search's dominant cost.
  const modelParam = query.modelTokens.length > 0 ? bind(query.modelTokens) : "";
  const identity = query.modelTokens.length > 0
    ? `exists (
    select 1 from product_identities i
     where i.product_id = p.id and i.normalized = any(${modelParam}::text[])
  )`
    : "false";
  const brandParam = bind(brandFilter);
  const brandGuard = `(${brandParam}::text is null or lower(p.brand) = lower(${brandParam}) or lower(p.brand) like lower(${brandParam}) || ' %')`;
  const { rows } = await db.query<CandidateRow>(
    `select ${CANDIDATE_COLUMNS},
            ${ftsRank} as fts_rank,
            0::float as trgm_sim,
            ${identity} as identity_hit
       from products p
       left join categories c on c.id = p.category_id
      where p.status = 'active'
        and (${ftsCondition} or ${identity})
        and ${brandGuard}
      order by
        (${ftsRank} * 8 + case when ${identity} then 2 else 0 end) desc,
        p.id
      limit ${bind(candidateLimit)}`,
    params,
  );
  return rows;
}

/** Typo/transliteration fallback: trigram similarity only. */
export async function trigramCandidateRows(
  db: CatalogDb,
  query: SearchQuery,
  brandFilter: string | null,
): Promise<CandidateRow[]> {
  if (query.normalized.length < 3) return [];
  const brandGuard = `($2::text is null or lower(p.brand) = lower($2) or lower(p.brand) like lower($2) || ' %')`;
  const { rows } = await db.query<CandidateRow>(
    `select ${CANDIDATE_COLUMNS},
            0::float as fts_rank,
            similarity(p.search_text, $1) as trgm_sim,
            false as identity_hit
       from products p
       left join categories c on c.id = p.category_id
      where p.status = 'active'
        and p.search_text % $1
        and ${brandGuard}
      order by similarity(p.search_text, $1) desc, p.id
      limit $3`,
    [query.normalized, brandFilter, Math.min(SEARCH_CANDIDATE_LIMIT, 120)],
  );
  return rows;
}

/** True when the search index columns have not been applied yet (the app can
 *  start a few seconds before the ingest worker runs the migration). */
export function isMissingSearchSchema(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === "42703" || code === "42P01") return true;
  const message = error instanceof Error ? error.message : String(error ?? "");
  return /search_vector|search_text|does not exist/i.test(message);
}

/**
 * The deploy-window fallback: an ILIKE read over the same product columns when
 * `0007_search.sql` has not been applied yet. The app slot starts before the
 * ingest worker migrates, and this keeps the results page fast (never the live
 * fan-out) until the index lands. Once the columns exist this path is unused.
 */
export async function legacyCandidateRows(
  db: CatalogDb,
  query: SearchQuery,
  brandFilter: string | null,
  candidateLimit: number,
): Promise<CandidateRow[]> {
  const tokens = [...new Set(query.tokens.filter((token) => token.length >= 2))].slice(0, 6);
  if (tokens.length === 0) return [];
  const tokenConditions = tokens.map(
    (_, index) =>
      `(p.title_en ilike '%' || $${index + 1} || '%' or coalesce(p.title_ar, '') ilike '%' || $${index + 1} || '%' or coalesce(p.brand, '') ilike '%' || $${index + 1} || '%')`,
  );
  const modelParam = tokens.length + 1;
  const brandParam = tokens.length + 2;
  const limitParam = tokens.length + 3;
  const identity = `exists (
    select 1 from product_identities i
     where i.product_id = p.id and i.normalized = any($${modelParam}::text[])
  )`;
  const brandGuard = `($${brandParam}::text is null or lower(p.brand) = lower($${brandParam}) or lower(p.brand) like lower($${brandParam}) || ' %')`;
  const { rows } = await db.query<CandidateRow>(
    `select ${CANDIDATE_COLUMNS},
            0::float as fts_rank, 0::float as trgm_sim,
            ${identity} as identity_hit
       from products p
       left join categories c on c.id = p.category_id
      where p.status = 'active'
        and ((${tokenConditions.join(" and ")}) or ${identity})
        and ${brandGuard}
      order by p.popularity desc, p.id
      limit $${limitParam}`,
    [...tokens, query.modelTokens, brandFilter, candidateLimit],
  );
  return rows;
}

export async function candidateRows(
  db: CatalogDb,
  query: SearchQuery,
  brandFilter: string | null,
  candidateLimit: number,
  /** False when the caller already has a narrower reading to try next (a
   *  relaxation rung, or a brand the synonym table resolved): the trigram read
   *  is a whole-catalog similarity scan, and repeating it per rung is what
   *  made a zero query cost seconds. */
  allowTrigram = true,
): Promise<CandidateRow[]> {
  try {
    const exact = await exactCandidateRows(db, query, brandFilter, candidateLimit);
    if (exact.length > 0 || !allowTrigram) return exact;
    return await trigramCandidateRows(db, query, brandFilter);
  } catch (error) {
    if (isMissingSearchSchema(error)) return legacyCandidateRows(db, query, brandFilter, candidateLimit);
    throw error;
  }
}

/** The store shelf: every catalog product with a fresh in-stock offer from one
 *  retailer. A store with an empty lane answers zero, never another store's
 *  product. */
export async function storeCandidateRows(
  db: CatalogDb,
  retailerId: string,
  now: Date,
  candidateLimit: number,
): Promise<CandidateRow[]> {
  const { rows } = await db.query<CandidateRow>(
    `select ${CANDIDATE_COLUMNS},
            0::float as fts_rank, 0::float as trgm_sim, false as identity_hit
       from products p
       left join categories c on c.id = p.category_id
      where p.status = 'active'
        and exists (
          select 1 from offers o
            join retailers r on r.id = o.retailer_id
           where o.product_id = p.id
             and o.in_stock
             and o.price_available
             and r.id = $1
             and o.fetched_at > $2::timestamptz - interval '${SEARCH_OFFER_MAX_AGE_HOURS} hours'
        )
      order by p.popularity desc, p.id
      limit $3`,
    [retailerId, now.toISOString(), candidateLimit],
  );
  return rows;
}

/** The category listing for a shelf word: products the catalog placed in that
 *  category and can sell now. This is the answer a generic query gets instead
 *  of "no exact match". */
export async function categoryCandidateRows(
  db: CatalogDb,
  categorySlug: string,
  now: Date,
  candidateLimit: number,
  retailerId: string | null,
): Promise<CandidateRow[]> {
  const { rows } = await db.query<CandidateRow>(
    `select ${CANDIDATE_COLUMNS},
            0::float as fts_rank, 0::float as trgm_sim, false as identity_hit
       from products p
       join categories c on c.id = p.category_id
      where p.status = 'active'
        and c.slug = $1
        and exists (
          select 1 from offers o
            join retailers r on r.id = o.retailer_id
           where o.product_id = p.id
             and o.in_stock
             and o.price_available
             and r.enabled and r.country = 'KW' and r.currency = 'KWD'
             and ($2::uuid is null or r.id = $2::uuid)
             and o.fetched_at > $3::timestamptz - interval '${SEARCH_OFFER_MAX_AGE_HOURS} hours'
        )
      order by p.popularity desc, p.id
      limit $4`,
    [categorySlug, retailerId, now.toISOString(), candidateLimit],
  );
  return rows;
}

/** The browse shelf: every product the catalog can sell right now, most-viewed
 *  first. The last resort for a query whose words the catalog does not carry —
 *  a shopper sees real Kuwait offers, never an empty page. */
export async function browseCandidateRows(
  db: CatalogDb,
  now: Date,
  candidateLimit: number,
): Promise<CandidateRow[]> {
  const { rows } = await db.query<CandidateRow>(
    `select ${CANDIDATE_COLUMNS},
            0::float as fts_rank, 0::float as trgm_sim, false as identity_hit
       from products p
       left join categories c on c.id = p.category_id
      where p.status = 'active'
        and exists (
          select 1 from offers o
            join retailers r on r.id = o.retailer_id
           where o.product_id = p.id
             and o.in_stock
             and o.price_available
             and r.enabled and r.country = 'KW' and r.currency = 'KWD'
             and o.fetched_at > $1::timestamptz - interval '${SEARCH_OFFER_MAX_AGE_HOURS} hours'
        )
      order by p.popularity desc, p.id
      limit $2`,
    [now.toISOString(), candidateLimit],
  );
  return rows;
}
