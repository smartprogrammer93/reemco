/**
 * The product family's variant rows for the PDP picker (plan §5.3 item 3,
 * spec P-15).
 *
 * A family head is a product with `family_id` null; its variants are product
 * rows whose `family_id` points at the head. A variant page resolves the same
 * root, so both spellings of the family return the same set. A product with no
 * family rows returns just itself, and the page hides the picker.
 */
import type { CatalogDb } from "@/lib/catalog/db";

/** The most variants a single picker will paint. */
export const MAX_FAMILY_VARIANTS = 6;

export interface FamilyVariantRow {
  id: string;
  slug: string;
}

/** Family rows (head + variants) for one product id, bounded. */
export async function readFamilyVariantRows(
  db: CatalogDb,
  productId: string,
  limit = MAX_FAMILY_VARIANTS,
): Promise<FamilyVariantRow[]> {
  const { rows } = await db.query<FamilyVariantRow>(
    `with root as (
       select coalesce(family_id, id) as family_root
         from products
        where id = $1::uuid and status <> 'archived'
     )
     select p.id, p.slug
       from products p
       join root r on true
      where p.status = 'active'
        and (p.id = r.family_root or p.family_id = r.family_root)
      order by p.id
      limit $2`,
    [productId, Math.min(Math.max(limit, 1), MAX_FAMILY_VARIANTS)],
  );
  return rows;
}
