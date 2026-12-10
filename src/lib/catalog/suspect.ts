/**
 * The best-price guard's write side and its one read predicate.
 *
 * The matcher decides which offers join a product. When it is wrong the
 * shopper sees another item's price headlining the card and the product page,
 * and the wrong store counted in "N stores". `db/migrations/0022_offer_suspect.sql`
 * scores an offer as suspect when it is a price outlier against the product's
 * evidence-bearing offers AND carries no title/model evidence of its own; the
 * flag is derived data, recomputed inside the offer write that changes it and
 * rebuilt at deploy, exactly like `offers.variant_unconfirmed`.
 *
 * Every surface that sets a headline, a "from" price, a store count or a
 * structured-data offer reads `usableOffer()` — the same column, so no surface
 * can miss the guard.
 */
import type { CatalogDb } from "@/lib/catalog/db";

/**
 * Recompute the flag for the products an offer write touched. Call it inside
 * the write's transaction before `refreshProductStats`, so a reader never sees
 * an offer that is not reflected in the aggregate it ranks by.
 */
export async function markSuspectOffers(
  db: CatalogDb,
  productIds: readonly string[],
): Promise<number> {
  if (productIds.length === 0) return 0;
  const { rows } = await db.query<{ marked: number }>(
    `select reemco_mark_suspect_offers($1::uuid[]) as marked`,
    [productIds],
  );
  return Number(rows[0]?.marked ?? 0);
}

/** Rebuild every flag from the catalogue's current offers (post-deploy, after
 *  a matcher rebuild, or for the per-store worklist). */
export async function rebuildSuspectOffers(db: CatalogDb): Promise<number> {
  const { rows } = await db.query<{ total: number }>(
    `select reemco_rebuild_suspect_offers() as total`,
  );
  return Number(rows[0]?.total ?? 0);
}

/** The one read predicate: an offer that may set a price or a store count.
 *  `alias` is the `offers` alias in the caller's query. */
export function usableOffer(alias = "o"): string {
  return `not ${alias}.suspect`;
}

/** The per-store worklist the matcher work needs: suspect offers by retailer. */
export async function suspectOffersByStore(
  db: CatalogDb,
): Promise<{ slug: string; name: string; count: number }[]> {
  const { rows } = await db.query<{ slug: string; name: string; count: number }>(
    `select r.slug, r.name, count(*)::int as count
       from offers o
       join retailers r on r.id = o.retailer_id
      where o.suspect
      group by r.slug, r.name
      order by count desc, r.slug`,
  );
  return rows;
}
