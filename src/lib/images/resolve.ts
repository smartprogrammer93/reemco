/**
 * P1.6 — resolving a shopper-visible photo to its stored rendition
 * (Recovery Plan §3.4).
 *
 * The image worker stores WebP files at /img/<sha>-<w>.webp; the app only
 * READS the catalog to find them. No retailer fetch happens here, and the
 * lookup is one indexed query per page, so the request path stays fast.
 *
 * The fallback chain is explicit and ordered:
 *   1. the product's own photo (the offer's own retailer first);
 *   2. another retailer's photo of the SAME matched product;
 *   3. the category illustration (GD's committed `/design/categories/*.svg`,
 *      the neutral placeholder until a product has any stored photo).
 * A missing image never becomes an empty box: step 3 is what the card's
 * `fallbackSrc` already renders.
 *
 * This module deliberately imports nothing from `store.ts`, so the app bundle
 * never pulls in the native `sharp` binary.
 */
import { catalogDb, type CatalogDb } from "@/lib/catalog/db";
import { CARD_IMAGE_WIDTH, renditionUrl, type ImageWidth } from "@/lib/images/paths";
import type { ResultsView } from "@/lib/results/view";

export interface StoredRendition {
  sha: string;
  /** width -> bytes, as recorded by the image worker. */
  renditions: Record<string, number>;
}

/** The process-wide catalog connection, or null when the app has no catalog. */
function requestCatalogDb(): CatalogDb | null {
  if (!process.env.DATABASE_URL) return null;
  return catalogDb();
}

/**
 * Map retailer source URLs to their stored renditions. One query, indexed on
 * `images.source_url`; a source that was never stored is simply absent from
 * the map, so the caller keeps its existing delivery path.
 */
export async function storedRenditionsBySource(
  db: CatalogDb,
  sourceUrls: readonly string[],
): Promise<Map<string, StoredRendition>> {
  const urls = [...new Set(sourceUrls.filter((url) => url.trim().length > 0))];
  const map = new Map<string, StoredRendition>();
  if (urls.length === 0) return map;
  const { rows } = await db.query<{
    source_url: string;
    sha: string;
    renditions: Record<string, number> | string;
  }>(
    `select distinct on (source_url) source_url, sha, renditions
       from images
      where status = 'stored' and sha is not null and source_url = any($1::text[])
      order by source_url, position asc, fetched_at asc`,
    [urls],
  );
  for (const row of rows) {
    const renditions =
      typeof row.renditions === "string" ? (JSON.parse(row.renditions) as Record<string, number>) : row.renditions;
    map.set(row.source_url, { sha: row.sha, renditions });
  }
  return map;
}

/** `/img/<sha>-<w>.webp` -> [sha, width]. */
const STORED_IMAGE_PATH = /^\/img\/([a-f0-9]{32})-(\d+)\.webp$/;

export function storedImageOf(url: string | null | undefined): { sha: string; width: number } | null {
  if (typeof url !== "string") return null;
  const match = STORED_IMAGE_PATH.exec(url);
  if (!match) return null;
  return { sha: match[1], width: Number(match[2]) };
}

/**
 * Map stored renditions by content hash. The catalog search path already hands
 * the page a `/img/<sha>-<w>.webp` URL (lib/search/catalog-search.ts), so its
 * weight comes from the hash, not from a retailer source URL.
 */
export async function storedRenditionsBySha(
  db: CatalogDb,
  shas: readonly string[],
): Promise<Map<string, StoredRendition>> {
  const unique = [...new Set(shas)];
  const map = new Map<string, StoredRendition>();
  if (unique.length === 0) return map;
  const { rows } = await db.query<{
    sha: string;
    renditions: Record<string, number> | string;
  }>(
    `select distinct on (sha) sha, renditions
       from images
      where status = 'stored' and sha = any($1::text[])
      order by sha`,
    [unique],
  );
  for (const row of rows) {
    const renditions =
      typeof row.renditions === "string" ? (JSON.parse(row.renditions) as Record<string, number>) : row.renditions;
    map.set(row.sha, { sha: row.sha, renditions });
  }
  return map;
}

export interface ProductImageResolution {
  url: string;
  width: ImageWidth;
  /** The retailer the photo came from (for the PDP's "image via <retailer>"). */
  retailerId: string;
  /** True when the photo came from a different retailer than `preferredRetailerId`. */
  fromOtherRetailer: boolean;
}

/**
 * The fallback chain for one catalog product: own photo first, then any other
 * retailer's photo of the same matched product. Returns null when the product
 * has no stored photo at all, and the caller renders the category
 * illustration.
 */
export async function productImageRendition(
  db: CatalogDb,
  productId: string,
  options: { preferredRetailerId?: string | null; width?: ImageWidth } = {},
): Promise<ProductImageResolution | null> {
  const width = options.width ?? CARD_IMAGE_WIDTH;
  const preferred = options.preferredRetailerId ?? null;
  const { rows } = await db.query<{
    sha: string;
    retailer_id: string;
    renditions: Record<string, number> | string;
  }>(
    `select sha, retailer_id, renditions
       from images
      where product_id = $1 and status = 'stored' and sha is not null
      order by (retailer_id = $2) desc, position asc, fetched_at asc
      limit 1`,
    [productId, preferred],
  );
  const row = rows[0];
  if (!row) return null;
  const renditions =
    typeof row.renditions === "string" ? (JSON.parse(row.renditions) as Record<string, number>) : row.renditions;
  if (!renditions[String(width)]) return null;
  return {
    url: renditionUrl(row.sha, width),
    width,
    retailerId: row.retailer_id,
    fromOtherRetailer: preferred !== null && row.retailer_id !== preferred,
  };
}

/**
 * Swap the results view's live retailer URLs for stored renditions where the
 * catalog has one, and report the page's image weight. A source the worker has
 * not stored yet keeps its existing `/api/image` (or direct) delivery, so the
 * page never regresses to an empty frame while the catalog fills.
 */
export async function withStoredImages(
  view: ResultsView,
  options: { db?: CatalogDb | null; width?: ImageWidth } = {},
): Promise<ResultsView> {
  const width = options.width ?? CARD_IMAGE_WIDTH;
  const sourceUrls = view.cards
    .map((card) => card.imageSourceUrl)
    .filter((url): url is string => typeof url === "string" && url.trim().length > 0);
  const shas = view.cards
    .map((card) => storedImageOf(card.imageSrc)?.sha)
    .filter((sha): sha is string => typeof sha === "string");
  if (sourceUrls.length === 0 && shas.length === 0) return view;

  let db: CatalogDb | null;
  try {
    db = options.db === undefined ? requestCatalogDb() : options.db;
  } catch {
    db = null;
  }
  if (!db) return view;

  let bySource: Map<string, StoredRendition>;
  let bySha: Map<string, StoredRendition>;
  try {
    const empty: Map<string, StoredRendition> = new Map();
    [bySource, bySha] = await Promise.all([
      sourceUrls.length > 0 ? storedRenditionsBySource(db, sourceUrls) : Promise.resolve(empty),
      shas.length > 0 ? storedRenditionsBySha(db, shas) : Promise.resolve(empty),
    ]);
  } catch {
    // The catalog is an accelerator, not a dependency: a read failure keeps
    // the live image URLs rather than failing the results page.
    return view;
  }
  if (bySource.size === 0 && bySha.size === 0) return view;

  let weight = 0;
  const cards = view.cards.map((card) => {
    // The catalog search path already renders a stored /img/ URL: its weight
    // comes from the content hash.
    const rendered = storedImageOf(card.imageSrc);
    if (rendered) {
      const hit = bySha.get(rendered.sha);
      const bytes = Number(hit?.renditions[String(rendered.width)] ?? 0);
      if (Number.isFinite(bytes) && bytes > 0) weight += bytes;
      return hit ? { ...card, storedImage: true } : card;
    }
    const hit = card.imageSourceUrl ? bySource.get(card.imageSourceUrl) : undefined;
    if (!hit) return card;
    const bytes = Number(hit.renditions[String(width)] ?? 0);
    if (Number.isFinite(bytes) && bytes > 0) weight += bytes;
    return { ...card, imageSrc: renditionUrl(hit.sha, width), storedImage: true };
  });
  return { ...view, cards, imageWeightBytes: weight };
}
