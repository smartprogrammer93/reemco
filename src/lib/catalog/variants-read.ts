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

export interface FamilyVariantSummaryRow {
  id: string;
  slug: string;
  attributes: Record<string, string> | null;
  title_en: string;
  /** Cheapest fresh in-stock total, or null when the row has no fresh offer. */
  best_total_kwd: string | null;
  store_count: number;
}

/**
 * The picker's own rows: id, slug, the axes and the two numbers a chip shows.
 *
 * The product page used to read every sibling in full — gallery, offers,
 * promotions, validated drops and a whole price-history window — to paint a
 * storage chip. A family of six shipped six complete products to the browser
 * (the iPhone PDP was 216 KB against a 76 KB budget). One read over
 * `product_stats` gives the picker what it actually needs; opening a variant
 * is a normal navigation to that variant's own page.
 */
export async function readFamilyVariantSummaries(
  db: CatalogDb,
  ids: readonly string[],
  now: Date,
): Promise<FamilyVariantSummaryRow[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query<FamilyVariantSummaryRow>(
    `select p.id, p.slug, p.attributes, coalesce(p.display_title, p.title_en) as title_en,
            case when s.lowest_total_at > $2::timestamptz - make_interval(hours => 48)
                 then s.lowest_total_kwd::numeric(12,3)::text
                 else null
            end as best_total_kwd,
            coalesce(s.store_count, 0)::int as store_count
       from products p
       left join product_stats s on s.product_id = p.id
      where p.status = 'active' and p.id = any($1::uuid[])`,
    [[...ids], now.toISOString()],
  );
  return rows;
}
