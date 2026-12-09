/**
 * Legacy live-scrape URL resolution (plan §5.3 item 3).
 *
 * Old shared links and search-engine results use the retired live merge slug
 * (`samsung-uhd-4k-ua55u8000huxzn`), which is not a catalog slug (the catalog
 * slug carries a short hash). The catalog recorded the retailer title as a
 * matcher alias and its model code as a product identity, so one of those
 * exact keys resolves the old URL onto the catalog row. No fuzzy title search:
 * a wrong neighbour is worse than a 404.
 *
 * A slug minted by an earlier catalog is also "unknown" to today's slug table:
 * it carries the old title's words plus an old 8-hex identity hash. The alias
 * key is read without that hash, because the hash is not part of the title.
 *
 * Identity tokens are only trusted when they name a real code. A bare capacity
 * ("512GB") is a storage attribute, not a manufacturer code: an old phone slug
 * carrying "512gb" must not resolve onto a 512 GB SSD. Those tokens are
 * dropped before the identity lookup, so the exact title alias decides first
 * and an ambiguous slug 404s instead of serving a different product.
 *
 * Kept in its own module — with the key builders inlined — so the proxy can
 * resolve a legacy path before the page renders without pulling the whole
 * product-read graph (and its `@/` alias imports) into `next.config`.
 */
import type { CatalogDb } from "../catalog/db";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const REGION_SUFFIX_RE = /(XZN|XSA|XSG|XUA|XAR|XFA|XME|XEG|XEV|XKU|XAA|XJO|XSD|XSS|XSR)$/;

/** Every catalog slug ends with the 8-hex identity hash (lib/catalog/slug.ts). */
const SLUG_HASH_RE = /-[0-9a-f]{8}$/i;

/** A bare size/capacity token: an attribute, never a manufacturer code. */
const GENERIC_SIZE_RE = /^\d+(?:\.\d+)?(?:gb|tb|mb|kg|g|l|ml|cl|btu|ton|in|inch|cm|mm|m|ft)$/i;

/** The matcher's title key for an ASCII URL slug (the Arabic fold is a no-op
 *  on a slug); same rule as lib/match/normalize.ts `titleAliasKey`. */
function legacyAliasKey(slug: string): string {
  return slug
    .replace(/[-_]+/g, " ")
    .toLowerCase()
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Same patterns as lib/search/query.ts `modelIdentityTokens`. */
function modelTokens(raw: string): string[] {
  const out = new Set<string>();
  const patterns = [
    /\b[a-z]{1,8}-?\d{2,}[a-z0-9-]*\b/gi,
    /\b\d{2,}[a-z]{1,8}\b/gi,
    /\b[a-z]{1,6}\d{1,8}\b/gi,
  ];
  for (const pattern of patterns) {
    for (const match of raw.matchAll(pattern)) {
      const token = match[0].trim().replace(/\s+/g, " ").toUpperCase();
      if (token.length >= 3 && token.length <= 64 && !GENERIC_SIZE_RE.test(token)) out.add(token);
    }
  }
  return [...out];
}

/** The catalog stores manufacturer codes with separators folded; same rule as
 *  lib/match/identity.ts `normalizedCode`. */
function normalizedCode(value: string): string {
  let code = value.trim().toUpperCase();
  const slash = code.indexOf("/");
  if (slash > 0) code = code.slice(0, slash);
  code = code.replace(/[\s\-_.]+/g, "");
  const suffix = REGION_SUFFIX_RE.exec(code);
  if (suffix && code.length - suffix[1].length >= 8) code = code.slice(0, -suffix[1].length);
  return code;
}

/** The words of a slug, without the catalog's trailing identity hash. */
function slugWords(slug: string): string {
  const withoutHash = slug.replace(SLUG_HASH_RE, "");
  return withoutHash.replace(/[-_]+/g, " ").trim();
}

/** The product a title alias names, or null. */
async function productForAlias(db: CatalogDb, words: string): Promise<string | null> {
  const key = legacyAliasKey(words);
  if (key === "") return null;
  const { rows } = await db.query<{ product_id: string }>(
    `select a.product_id
       from aliases a
       join products p on p.id = a.product_id and p.status <> 'archived'
      where a.kind = 'title' and a.normalized = $1
      limit 1`,
    [key],
  );
  return rows[0]?.product_id ?? null;
}

/** The catalog product id a legacy slug names, or null. */
export async function resolveLegacyProductId(
  db: CatalogDb,
  slug: string,
): Promise<string | null> {
  if (UUID.test(slug)) return null;
  const words = slug.replace(/[-_]+/g, " ").trim();
  // The exact title alias is the strongest signal: it names the retailer
  // title, not an incidental capacity word. A slug from an earlier catalog
  // carries an old hash, so try the title words without it too.
  const aliasMatch =
    (await productForAlias(db, words)) ?? (await productForAlias(db, slugWords(slug)));
  if (aliasMatch) return aliasMatch;

  // Read the identity tokens from both spellings: a hyphenated model code
  // ("WKL-N59-512-SLV") survives in the raw slug but not in the split words.
  // Bare capacities are already dropped by modelTokens.
  const raw = [...new Set([...modelTokens(slug), ...modelTokens(words)])];
  // The catalog stores a manufacturer code with separators folded
  // ("WKL-N59-512-SLV" → "WKLN59512SLV"); the raw spelling stays for the
  // suffix scan below.
  const tokens = [...new Set([...raw, ...raw.map((token) => normalizedCode(token))])];
  if (tokens.length === 0) return null;
  // Exact identity first: the unique index answers it without a scan.
  const exact = await db.query<{ product_id: string }>(
    `select pi.product_id
       from product_identities pi
       join products p on p.id = pi.product_id and p.status <> 'archived'
      where pi.normalized = any($1::text[])
      limit 1`,
    [tokens],
  );
  if (exact.rows[0]) return exact.rows[0].product_id;
  // A hyphenated code can arrive truncated ("N59-512-SLV" inside
  // "WKL-N59-512-SLV"), so accept the longest stored suffix.
  const suffix = await db.query<{ product_id: string }>(
    `select pi.product_id
       from product_identities pi
       join products p on p.id = pi.product_id and p.status <> 'archived'
      where exists (
              select 1 from unnest($1::text[]) t
               where pi.normalized like '%' || t
            )
      order by length(pi.normalized) desc
      limit 1`,
    [tokens],
  );
  return suffix.rows[0]?.product_id ?? null;
}

/** The catalog slug for a legacy URL, or null when it is not catalog-held. */
export async function legacyCatalogSlug(
  db: CatalogDb,
  idOrSlug: string,
): Promise<string | null> {
  // A current catalog slug is its own answer. Without this check the identity
  // scan could redirect a valid slug onto a product that merely shares a
  // capacity token ("512gb") with it.
  const current = await db.query<{ slug: string }>(
    `select slug from products where slug = $1 and status <> 'archived' limit 1`,
    [idOrSlug],
  );
  if (current.rows[0]) return current.rows[0].slug;
  const productId = await resolveLegacyProductId(db, idOrSlug);
  if (!productId) return null;
  const { rows } = await db.query<{ slug: string }>(
    `select slug from products where id = $1::uuid and status <> 'archived' limit 1`,
    [productId],
  );
  return rows[0]?.slug ?? null;
}
