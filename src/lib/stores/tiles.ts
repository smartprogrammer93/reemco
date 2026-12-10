/**
 * Committed Kuwait store art (REEA T6 / REEA-1894): the square tile per
 * retailer, looked up from the committed manifest the Graphic Designer
 * generates (`public/stores/manifest.json`).
 *
 * The manifest is the only place hashed filenames live, so a refreshed mark
 * changes one file and the app picks the new tile without a code change.
 * Lookup is by the catalog retailer's name or slug; the manifest names are the
 * stores' published names ("Best Al-Yousifi", "noon Kuwait"), so normalising
 * away the store-type words makes both sides meet.
 */
// Node's ESM loader (the ingest worker runs this module graph under plain
// node) needs the JSON import attribute; the bundler accepts it too.
import manifest from "../../../public/stores/manifest.json" with { type: "json" };

interface StoreArtEntry {
  slug: string;
  name: string;
  nameAr?: string;
  logo: string;
  tile: string;
}

const ENTRIES = (manifest.retailers ?? []) as StoreArtEntry[];

function normalize(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(kw|kuwait|hypermarket|supermarket|bookstore|store|company|co|wll)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The manifest entry for a catalog retailer, matched on name then slug. */
export function storeArtOf(retailer: { slug?: string; name?: string }): StoreArtEntry | undefined {
  const name = normalize(retailer.name ?? "");
  const slug = normalize(retailer.slug ?? "");
  return ENTRIES.find((entry) => {
    const entryName = normalize(entry.name);
    const entrySlug = normalize(entry.slug);
    if (name && (name === entryName || name.includes(entryName) || entryName.includes(name))) {
      return true;
    }
    return Boolean(slug && (slug === entrySlug || slug.includes(entrySlug) || entrySlug.includes(slug)));
  });
}

/** The 128 px square tile for a retailer, for 16/24/32/64 px slots. */
export function retailerTileSrc(retailer: { slug?: string; name?: string }): string | undefined {
  return storeArtOf(retailer)?.tile;
}

/** The store's own Arabic name, when the published manifest carries one. */
export function retailerNameAr(retailer: { slug?: string; name?: string }): string | undefined {
  return storeArtOf(retailer)?.nameAr;
}
