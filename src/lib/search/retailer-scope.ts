/**
 * Retailer-scoped query detection for catalog search.
 *
 * "عروض لولو" (Lulu offers) names a store, not a grocery shelf. The synonym
 * table bridges "لولو" to grocery, so the shelf filled with other stores'
 * staples and no Lulu offer appeared. A store-scoped query must read that
 * store's offers — or show an explicit empty state — never another store's
 * product.
 *
 * Detection is curated on purpose: a retailer word that is also a product word
 * ("switch" in "Nintendo Switch", "nest" in "Google Nest") only counts when
 * the store name is the whole query.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { normalizeSearchText } from "./normalize";
import { productTokensOf } from "./query";

export interface RetailerScope {
  id: string;
  slug: string;
  name: string;
  /** The query with the store name removed; empty for a store-only query. */
  remainder: string;
  /** True when the shopper asked for the store itself ("عروض لولو"). */
  storeOnly: boolean;
}

/** Curated store spellings. The slug and the catalog name are added at run
 *  time, so a newly registered retailer still answers its English name. */
const RETAILER_ALIASES: Record<string, readonly string[]> = {
  lulu: ["lulu", "lulu hypermarket", "لولو"],
  "sultan-center": ["sultan center", "sultan", "سلطان سنتر", "سلطان"],
  xcite: ["xcite", "excite", "اكسايت", "إكسايت"],
  eureka: ["eureka", "يوريكا"],
  best: ["best al-yousifi", "best al yousifi", "al-yousifi", "al yousifi", "اليوسفي", "ال يوسفي", "بست"],
  blink: ["blink", "بلينك"],
  wibi: ["wibi", "ويبي"],
  zayoom: ["zayoom", "زايوم"],
  astore: ["astore", "استور"],
  switch: ["switch", "سويتش"],
  quadra: ["quadra", "quadra stores", "كوادرا"],
  "jarir-kw": ["jarir", "jarir kuwait", "جرير"],
  "alpha-store": ["alpha store", "alpha", "الفا ستور", "ألفا ستور"],
  "next-store": ["next store", "next", "نكست"],
  nest: ["nest", "نست"],
};

/** Store words that also name a product. They count as the store only when
 *  nothing else is left in the query. */
const COMMON_WORD_ALIASES: ReadonlySet<string> = new Set(["switch", "nest", "alpha", "next", "best"]);

interface RetailerRow {
  id: string;
  slug: string;
  name: string;
}

function aliasesFor(row: RetailerRow): string[] {
  const curated = RETAILER_ALIASES[row.slug] ?? [];
  const derived = [row.slug.replace(/-/g, " "), row.name];
  const all = [...curated, ...derived]
    .map((alias) => normalizeSearchText(alias))
    .filter((alias) => alias.length >= 2);
  return [...new Set(all)];
}

/** Remove the matched store phrase from the folded query. */
function stripAlias(folded: string, alias: string): string {
  const aliasTokens = new Set(alias.split(" "));
  return folded
    .split(" ")
    .filter((token) => !aliasTokens.has(token))
    .join(" ")
    .trim();
}

/** Detect the retailer a query names, if any. Never throws: a missing or
 *  mid-migration retailers table simply disables the guard. */
export async function detectRetailerScope(
  db: CatalogDb,
  rawQuery: string,
): Promise<RetailerScope | null> {
  const folded = normalizeSearchText(rawQuery);
  if (folded.length === 0) return null;
  let retailers: RetailerRow[] = [];
  try {
    const { rows } = await db.query<RetailerRow>(
      `select id, slug, name from retailers
        where enabled and country = 'KW' and currency = 'KWD'`,
    );
    retailers = rows;
  } catch {
    return null;
  }

  let best: { row: RetailerRow; alias: string } | null = null;
  for (const row of retailers) {
    for (const alias of aliasesFor(row)) {
      // Whole-phrase match: the alias must appear as its own token sequence.
      if (!` ${folded} `.includes(` ${alias} `)) continue;
      if (!best || alias.length > best.alias.length) best = { row, alias };
    }
  }
  if (!best) return null;

  const remainder = stripAlias(folded, best.alias);
  const storeOnly = productTokensOf(remainder).length === 0;
  const singleWord = !best.alias.includes(" ");
  if (singleWord && COMMON_WORD_ALIASES.has(best.alias) && !storeOnly) return null;

  return { id: best.row.id, slug: best.row.slug, name: best.row.name, remainder, storeOnly };
}

/**
 * The store scope a results filter states (`?store=<slug>` from a department
 * page's store chip, or the store facet's own value). Unlike a query that
 * names a store, the store is not part of the shopper's words, so the whole
 * query stays as the remainder. A store with nothing fresh in scope answers
 * its own shelf; the department guard rides the candidate SQL.
 *
 * The slug or the lowercased retailer name both resolve, so a link written
 * before the facet keyed on slugs still lands on the same store. Never throws:
 * an unknown slug simply leaves the search unscoped.
 */
export async function retailerScopeBySlug(
  db: CatalogDb,
  storeValue: string,
  rawQuery: string,
): Promise<RetailerScope | null> {
  const value = String(storeValue ?? "").trim();
  if (value.length === 0) return null;
  try {
    const { rows } = await db.query<RetailerRow>(
      `select id, slug, name from retailers
        where enabled and country = 'KW' and currency = 'KWD'
          and (slug = $1 or lower(name) = lower($1))
        limit 1`,
      [value],
    );
    const row = rows[0];
    if (!row) return null;
    const remainder = rawQuery.trim();
    return {
      id: row.id,
      slug: row.slug,
      name: row.name,
      remainder,
      storeOnly: productTokensOf(remainder).length === 0,
    };
  } catch {
    return null;
  }
}
