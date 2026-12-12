/**
 * The match review queue behind `/admin/match` (plan §3.3 items 4 and 6).
 *
 * The queue is the matcher's own `review_queue` table (db/migrations/
 * 0002_matcher.sql): joins the matcher could not prove, conflicting identities,
 * offers far below the card median, variants that share no identity and newly
 * seen brands all land there with the evidence that produced them. This module
 * only reads pending rows and records the human decision; it never invents
 * catalog data.
 *
 * Accepting a `conflict` applies the join the matcher refused (the two products
 * become one). Rejecting a `join` splits the incoming listing back off. Every
 * decision also writes a title alias with confidence 1, so the matcher resolves
 * the same pair the same way on the next run instead of queuing it again.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { carryImageProvenance } from "@/lib/catalog/image-provenance";
import { productSlug } from "@/lib/catalog/ingest";
import { titleAliasKey } from "@/lib/match/normalize";

export const REVIEW_LIMIT = 50;

export type ReviewDecision = "accepted" | "rejected";

export interface ReviewItem {
  id: string;
  kind: string;
  title: string;
  candidateTitle: string | null;
  retailer: string | null;
  productId: string | null;
  candidateProductId: string | null;
  productSlug: string | null;
  candidateSlug: string | null;
  confidence: number | null;
  reason: string;
  evidence: Record<string, unknown> | null;
  createdAt: string;
}

export interface AliasRow {
  id: string;
  kind: string;
  alias: string;
  normalized: string;
  confidence: string | null;
  decidedBy: string;
  productId: string;
  productSlug: string;
  productTitle: string;
}

interface ReviewRow {
  id: string;
  kind: string;
  title: string;
  candidate_title: string | null;
  retailer: string | null;
  product_id: string | null;
  candidate_product_id: string | null;
  product_slug: string | null;
  candidate_slug: string | null;
  confidence: string | null;
  reason: string;
  evidence: Record<string, unknown> | null;
  created_at: string;
}

interface AliasDbRow {
  id: string;
  kind: string;
  alias: string;
  normalized: string;
  confidence: string | null;
  decided_by: string;
  product_id: string;
  product_slug: string;
  product_title: string;
}

/** Pending review items, newest first, with the products they concern. */
export async function loadReviewQueue(db: CatalogDb, limit = REVIEW_LIMIT): Promise<ReviewItem[]> {
  const { rows } = await db.query<ReviewRow>(
    `select q.id, q.kind, q.title, q.candidate_title, r.name as retailer,
            q.product_id, q.candidate_product_id,
            p.slug as product_slug, c.slug as candidate_slug,
            q.confidence::text, q.reason, q.evidence, q.created_at
       from review_queue q
       left join retailers r on r.id = q.retailer_id
       left join products p on p.id = q.product_id
       left join products c on c.id = q.candidate_product_id
      where q.status = 'pending'
      order by q.created_at desc
      limit $1`,
    [Math.min(Math.max(limit, 1), 200)],
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    title: row.title,
    candidateTitle: row.candidate_title,
    retailer: row.retailer,
    productId: row.product_id,
    candidateProductId: row.candidate_product_id,
    productSlug: row.product_slug,
    candidateSlug: row.candidate_slug,
    confidence: row.confidence === null ? null : Number(row.confidence),
    reason: row.reason,
    evidence: row.evidence,
    createdAt: row.created_at,
  }));
}

/** Pending counts per review kind, so the page can state what is actually queued. */
export async function reviewKindCounts(db: CatalogDb): Promise<Record<string, number>> {
  const { rows } = await db.query<{ kind: string; count: number }>(
    "select kind, count(*)::int as count from review_queue where status = 'pending' group by kind order by count desc",
  );
  const counts: Record<string, number> = {};
  for (const row of rows) counts[row.kind] = row.count;
  return counts;
}

export async function aliasCount(db: CatalogDb): Promise<number> {
  const { rows } = await db.query<{ count: number }>("select count(*)::int as count from aliases");
  return rows[0]?.count ?? 0;
}

export async function pendingReviewCount(db: CatalogDb): Promise<number> {
  const { rows } = await db.query<{ count: number }>(
    "select count(*)::int as count from review_queue where status = 'pending'",
  );
  return rows[0]?.count ?? 0;
}

/**
 * Move every catalog reference from `source` onto `target`, then delete the
 * empty source product. Rows that would collide on a unique key stay with the
 * source and are dropped with it; the target already has that value.
 */
export async function mergeProducts(db: CatalogDb, sourceId: string, targetId: string): Promise<void> {
  if (sourceId === targetId) return;
  await db.transaction(async (tx) => {
    await tx.query("update offers set product_id = $2, updated_at = now() where product_id = $1", [
      sourceId,
      targetId,
    ]);
    await tx.query("update product_identities set product_id = $2 where product_id = $1", [sourceId, targetId]);
    await tx.query(
      `insert into images (product_id, retailer_id, source_url, position, status, stored_path, content_type,
                           width, height, fetched_at, sha, renditions, bytes, attempts, last_error)
       select $2, retailer_id, source_url, position, status, stored_path, content_type, width, height,
              fetched_at, sha, renditions, bytes, attempts, last_error
         from images where product_id = $1
       on conflict do nothing`,
      [sourceId, targetId],
    );
    await tx.query("delete from images where product_id = $1", [sourceId]);
    await tx.query(
      `insert into aliases (kind, alias, normalized, product_id, confidence, decided_by)
       select kind, alias, normalized, $2, confidence, decided_by
         from aliases where product_id = $1
       on conflict (kind, normalized) do nothing`,
      [sourceId, targetId],
    );
    await tx.query("delete from aliases where product_id = $1", [sourceId]);
    await tx.query("update price_history set product_id = $2 where product_id = $1", [sourceId, targetId]);
    await tx.query("update review_queue set product_id = $2 where product_id = $1", [sourceId, targetId]);
    await tx.query("update review_queue set candidate_product_id = $2 where candidate_product_id = $1", [
      sourceId,
      targetId,
    ]);
    await tx.query("update products set family_id = $2 where family_id = $1", [sourceId, targetId]);
    await tx.query("delete from products where id = $1", [sourceId]);
  });
}

/**
 * Split the offers whose source payload title matches `title` off `productId`
 * into one new review product. Returns the new product id, or null when no
 * offer matched.
 */
export async function detachOffersByTitle(
  db: CatalogDb,
  input: { productId: string; retailerId: string; title: string },
): Promise<string | null> {
  const { rows } = await db.query<{
    id: string;
    title: string | null;
    brand: string | null;
    image_urls: string[] | null;
  }>(
    `select o.id,
            (select ro.payload->>'title' from raw_offers ro
              where ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
              order by ro.fetched_at desc limit 1) as title,
            (select ro.payload->>'brand' from raw_offers ro
              where ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
              order by ro.fetched_at desc limit 1) as brand,
            (select array(select jsonb_array_elements_text(ro.payload->'imageUrls'))
               from raw_offers ro
              where ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
              order by ro.fetched_at desc limit 1) as image_urls
       from offers o
      where o.product_id = $1 and o.retailer_id = $2
        and exists (
          select 1 from raw_offers ro
           where ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
             and ro.payload->>'title' = $3
        )`,
    [input.productId, input.retailerId, input.title],
  );
  if (rows.length === 0) return null;
  const title = rows[0].title ?? input.title;
  const slug = productSlug(title, `review:${input.title}:${input.retailerId}`);
  const inserted = await db.query<{ id: string }>(
    `insert into products (slug, title_en, brand, status)
     values ($1, $2, $3, 'review')
     on conflict (slug) do update set updated_at = now()
     returning id`,
    [slug, title, rows[0].brand],
  );
  const newProductId = inserted.rows[0].id;
  await db.query("update offers set product_id = $2, updated_at = now() where id = any($1::uuid[])", [
    rows.map((row) => row.id),
    newProductId,
  ]);
  // The detached offers keep the photos they were listed with; the row stays
  // on the product they left for any offer still there.
  await carryImageProvenance(db, {
    fromProductId: input.productId,
    toProductId: newProductId,
    retailerId: input.retailerId,
    urls: rows.flatMap((row) => row.image_urls ?? []),
  });
  return newProductId;
}

/** Write the decision alias so the matcher resolves this pair the same way next run. */
async function writeDecisionAlias(
  db: CatalogDb,
  title: string,
  productId: string,
  decidedBy = "manual",
): Promise<void> {
  // The resolver looks up `titleAliasKey(title)`, not an upper-cased title:
  // a decision written under any other key never sticks.
  const normalized = titleAliasKey(title);
  await db.query(
    `insert into aliases (kind, alias, normalized, product_id, confidence, decided_by)
     values ('title', $1, $2, $3, 1, $4)
     on conflict (kind, normalized) do update
       set product_id = excluded.product_id,
           confidence = excluded.confidence,
           decided_by = excluded.decided_by`,
    [title.trim().slice(0, 900), normalized.slice(0, 900), productId, decidedBy],
  );
}

export interface DecisionOutcome {
  kind: string;
  decision: ReviewDecision;
  mergedInto: string | null;
  detached: string | null;
}

/**
 * Record a human decision on a pending review item and apply its catalog
 * effect. Throws when the item is missing or already decided.
 */
export async function decideReview(
  db: CatalogDb,
  input: { id: string; decision: ReviewDecision; decidedBy?: string },
): Promise<DecisionOutcome> {
  const { rows } = await db.query<{
    kind: string;
    title: string;
    product_id: string | null;
    candidate_product_id: string | null;
    retailer_id: string | null;
    status: string;
  }>(
    `select kind, title, product_id, candidate_product_id, retailer_id, status
       from review_queue where id = $1`,
    [input.id],
  );
  const row = rows[0];
  if (!row) throw new Error(`review item ${input.id} not found`);
  if (row.status !== "pending") throw new Error(`review item ${input.id} is already ${row.status}`);

  let mergedInto: string | null = null;
  let detached: string | null = null;

  if (input.decision === "accepted" && row.kind === "conflict" && row.product_id && row.candidate_product_id) {
    await mergeProducts(db, row.product_id, row.candidate_product_id);
    mergedInto = row.candidate_product_id;
    await writeDecisionAlias(db, row.title, row.candidate_product_id);
  } else if (
    input.decision === "accepted" &&
    row.kind === "price_outlier" &&
    row.product_id &&
    row.retailer_id
  ) {
    // The human confirmed the price: the withheld offer becomes buyable again,
    // and the history points that carried that amount become price points.
    await db.query(
      `update offers
          set price_available = true, price_note = null, price_reviewed_at = now(), updated_at = now()
        where product_id = $1 and retailer_id = $2 and not price_available`,
      [row.product_id, row.retailer_id],
    );
    await db.query(
      `update price_history ph
          set price_available = true
         from offers o
        where ph.offer_id = o.id
          and o.product_id = $1 and o.retailer_id = $2
          and ph.price_kwd = o.price_kwd`,
      [row.product_id, row.retailer_id],
    );
    await writeDecisionAlias(db, row.title, row.product_id);
  } else if (input.decision === "accepted" && row.product_id) {
    // The join already stands (join/variant/price/new brand): confirm it so the
    // same title resolves without a queue row next run.
    await writeDecisionAlias(db, row.title, row.product_id);
  } else if (input.decision === "rejected" && row.kind === "join" && row.product_id && row.retailer_id) {
    // The join was applied: split the listing back off into its own product.
    const productId = await detachOffersByTitle(db, {
      productId: row.product_id,
      retailerId: row.retailer_id,
      title: row.title,
    });
    if (productId) {
      detached = productId;
      await writeDecisionAlias(db, row.title, productId);
    }
  } else if (input.decision === "rejected" && row.kind === "conflict" && row.product_id) {
    // Keep the two products apart: the incoming title stays on its own product.
    await writeDecisionAlias(db, row.title, row.product_id);
  }

  await db.query(
    `update review_queue
        set status = $2, decided_by = $3, decided_at = now()
      where id = $1`,
    [input.id, input.decision, input.decidedBy ?? "admin"],
  );

  return { kind: row.kind, decision: input.decision, mergedInto, detached };
}

/** Aliases the matcher has cached, newest first. */
export async function listAliases(db: CatalogDb, limit = 100): Promise<AliasRow[]> {
  const { rows } = await db.query<AliasDbRow>(
    `select a.id, a.kind, a.alias, a.normalized, a.confidence::text, a.decided_by,
            a.product_id, p.slug as product_slug, p.title_en as product_title
       from aliases a
       join products p on p.id = a.product_id
      order by a.created_at desc
      limit $1`,
    [limit],
  );
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    alias: row.alias,
    normalized: row.normalized,
    confidence: row.confidence,
    decidedBy: row.decided_by,
    productId: row.product_id,
    productSlug: row.product_slug,
    productTitle: row.product_title,
  }));
}

/**
 * Normalized form of an alias. Identity normalization in the catalog upper-cases
 * and collapses whitespace; Arabic folding belongs to the matcher, so this stays
 * deliberately simple.
 */
export function normalizeAlias(alias: string): string {
  return alias.trim().toUpperCase().replace(/\s+/g, " ");
}

async function productIdBySlug(db: CatalogDb, slug: string): Promise<string | null> {
  const { rows } = await db.query<{ id: string }>("select id from products where slug = $1", [slug.trim()]);
  return rows[0]?.id ?? null;
}

/** Update an alias in place: its text, normalized form and target product. */
export async function updateAlias(
  db: CatalogDb,
  input: { id: string; alias: string; productSlug: string },
): Promise<void> {
  const productId = await productIdBySlug(db, input.productSlug);
  if (!productId) throw new Error(`no product with slug "${input.productSlug}"`);
  await db.query(
    `update aliases set alias = $2, normalized = $3, product_id = $4, decided_by = 'manual'
      where id = $1`,
    [input.id, input.alias.trim(), normalizeAlias(input.alias), productId],
  );
}

export async function deleteAlias(db: CatalogDb, id: string): Promise<void> {
  await db.query("delete from aliases where id = $1", [id]);
}

/** Add a manual alias for a product slug. */
export async function addAlias(
  db: CatalogDb,
  input: { kind: "title" | "brand" | "model" | "llm"; alias: string; productSlug: string },
): Promise<void> {
  const productId = await productIdBySlug(db, input.productSlug);
  if (!productId) throw new Error(`no product with slug "${input.productSlug}"`);
  await db.query(
    `insert into aliases (kind, alias, normalized, product_id, confidence, decided_by)
     values ($1, $2, $3, $4, 1, 'manual')
     on conflict (kind, normalized) do update
       set alias = excluded.alias, product_id = excluded.product_id, decided_by = 'manual'`,
    [input.kind, input.alias.trim(), normalizeAlias(input.alias), productId],
  );
}
