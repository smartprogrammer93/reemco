/**
 * Photo provenance follows an offer when the matcher moves it to another
 * product.
 *
 * `images` records which retailer published which photo URL for a product, and
 * the ingest lane's coverage counts an offer as image-bearing only when its
 * product has a row for that offer's own retailer. A path that reassigns
 * `offers.product_id` without copying those rows leaves the offer photo-less:
 * the lane's coverage falls and the card paints a fallback while the row sits
 * on the product the offer left.
 *
 * The rows are copied, never moved: another offer of the same retailer may
 * still sit on the product the offer left, and it still needs its photo.
 */
import type { CatalogDb } from "@/lib/catalog/db";

export async function carryImageProvenance(
  db: CatalogDb,
  input: { fromProductId: string; toProductId: string; retailerId: string; urls: readonly string[] },
): Promise<void> {
  const urls = [...new Set(input.urls)].filter((url) => url.length > 0);
  if (input.fromProductId === input.toProductId || urls.length === 0) return;
  await db.query(
    `insert into images (product_id, retailer_id, source_url, position, status, stored_path,
                         content_type, width, height, fetched_at, sha, renditions, bytes,
                         attempts, last_error)
     select $1, retailer_id, source_url, position, status, stored_path,
            content_type, width, height, fetched_at, sha, renditions, bytes,
            attempts, last_error
       from images
      where product_id = $2 and retailer_id = $3 and source_url = any($4::text[])
     on conflict do nothing`,
    [input.toProductId, input.fromProductId, input.retailerId, urls],
  );
}
