/**
 * Matcher v3 — review queue (Recovery Plan §3.3 item 6).
 *
 * Only a decision the rules could not make lands here: an offer far below the
 * product median, a low-confidence attribute join, and a genuinely ambiguous
 * identity conflict. Variant links and bundle splits are rule-decided and are
 * recorded on the product, not queued for a human. A newly seen brand is
 * queued once per brand, not once per listing.
 *
 * The queue is a table in the catalog (0002_matcher.sql), read by
 * `/admin/match`; nothing is decided silently.
 */
import type { CatalogDb } from "@/lib/catalog/db";

export type ReviewKind = "join" | "variant" | "price_outlier" | "conflict" | "new_brand";

export interface ReviewEntry {
  kind: ReviewKind;
  productId: string;
  candidateProductId?: string | null;
  retailerId?: string | null;
  runId?: string | null;
  title: string;
  candidateTitle?: string | null;
  confidence?: number | null;
  reason: string;
  evidence?: Record<string, unknown>;
}

/** Queue one decision for a human. Returns the row id (or null when the same
 *  pending row already exists, so repeated runs do not flood the queue). */
export async function enqueueReview(db: CatalogDb, entry: ReviewEntry): Promise<string | null> {
  const existing = await existingPending(db, entry);
  if (existing) return existing;
  const inserted = await db.query<{ id: string }>(
    `insert into review_queue
       (kind, product_id, candidate_product_id, retailer_id, run_id, title,
        candidate_title, confidence, reason, evidence)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb)
     returning id`,
    [
      entry.kind,
      entry.productId,
      entry.candidateProductId ?? null,
      entry.retailerId ?? null,
      entry.runId ?? null,
      entry.title,
      entry.candidateTitle ?? null,
      entry.confidence ?? null,
      entry.reason,
      JSON.stringify(entry.evidence ?? {}),
    ],
  );
  return inserted.rows[0]?.id ?? null;
}

async function existingPending(db: CatalogDb, entry: ReviewEntry): Promise<string | null> {
  // A newly seen brand is one queue row per brand: a new store carrying 4,000
  // listings of the same unknown brand must not add 4,000 decisions.
  if (entry.kind === "new_brand") {
    const brand = String(entry.evidence?.normalizedBrand ?? "").trim();
    const { rows } = await db.query<{ id: string }>(
      `select id from review_queue
        where status = 'pending' and kind = 'new_brand'
          and evidence->>'normalizedBrand' = $1
        limit 1`,
      [brand],
    );
    if (rows[0]) return rows[0].id;
  }
  // A price outlier is one queue row per OFFER (product + retailer): two
  // stores can each be implausible for different reasons, and accepting one
  // row must release only the offer it is about.
  if (entry.kind === "price_outlier") {
    const { rows } = await db.query<{ id: string }>(
      `select id from review_queue
        where status = 'pending' and kind = 'price_outlier' and product_id = $1
          and retailer_id is not distinct from $2::uuid
        limit 1`,
      [entry.productId, entry.retailerId ?? null],
    );
    return rows[0]?.id ?? null;
  }
  const existing = await db.query<{ id: string }>(
    `select id from review_queue
      where status = 'pending' and kind = $1 and title = $2
        and coalesce(candidate_product_id, '00000000-0000-0000-0000-000000000000'::uuid)
          = coalesce($3::uuid, '00000000-0000-0000-0000-000000000000'::uuid)
      limit 1`,
    [entry.kind, entry.title, entry.candidateProductId ?? null],
  );
  return existing.rows[0]?.id ?? null;
}

export interface ReviewRow {
  id: string;
  kind: ReviewKind;
  title: string;
  candidate_title: string | null;
  reason: string;
  confidence: string | null;
  created_at: string;
}

/** Pending review rows, newest first. Read-only; used by `/admin/match`. */
export async function pendingReviews(db: CatalogDb, limit = 50): Promise<ReviewRow[]> {
  const { rows } = await db.query<ReviewRow>(
    `select id, kind, title, candidate_title, reason, confidence::text, created_at
       from review_queue
      where status = 'pending'
      order by created_at desc
      limit $1`,
    [Math.min(Math.max(limit, 1), 200)],
  );
  return rows;
}

export async function pendingReviewCount(db: CatalogDb): Promise<number> {
  const { rows } = await db.query<{ count: number }>(
    "select count(*)::int as count from review_queue where status = 'pending'",
  );
  return rows[0]?.count ?? 0;
}

/**
 * Auto-resolve the rows the rules already decided. A variant link, a bundle
 * split and a separate product on an identity disagreement are decisions the
 * matcher made deterministically; they do not need a human. This keeps the
 * queue bounded as new stores land, so the remaining rows are the genuinely
 * ambiguous ones.
 */
export async function autoResolveRuleDecided(db: CatalogDb): Promise<number> {
  const { rows } = await db.query<{ count: number }>(
    `with resolved as (
       update review_queue
          -- A conflict the rules decided is "kept apart", not a merge: mark it
          -- rejected so the admin audit trail cannot claim a merge that never
          -- happened. A conflict the matcher could not decide (several
          -- candidates would fold, or the adjudicator refused them all) is
          -- tagged without ruleDecided and stays pending for a human.
          set status = case when kind = 'conflict' then 'rejected' else 'accepted' end,
              decided_by = 'rules', decided_at = now()
        where status = 'pending'
          and kind in ('variant', 'conflict', 'new_brand')
          and (kind <> 'conflict' or evidence->>'ruleDecided' = 'true')
        returning 1
     )
     select count(*)::int as count from resolved`,
  );
  return rows[0]?.count ?? 0;
}
