/**
 * The product family's variant rows for the PDP picker (plan §5.3 item 3,
 * spec P-15).
 *
 * A family head is a product with `family_id` null; its variants are product
 * rows whose `family_id` points at the head. A variant page resolves the same
 * root, so both spellings of the family return the same set.
 *
 * The matcher leaves `family_id` null on many rows, including the cheapest
 * colour of a model. Those rows resolve their siblings through the normalised
 * `family_key` instead, so the cheapest colour's page still switches colours.
 * Every candidate is filtered by the title's model signature, so a bad family
 * key ("huawei|watch" holding a GT6 and a Fit 4) cannot add another model to
 * the picker.
 *
 * The rows are chosen to cover the picker's axes: the current storage's
 * colours first, then other storages, so a six-chip picker shows the colours a
 * shopper came for instead of six arbitrary rows.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { modelSignatureOf } from "@/lib/catalog/colour-variants";
import { canonicalFields } from "@/lib/ingest/canonical-product";
import { normalizeStorage } from "@/lib/product/variant-options";

/** The most variants a single picker will paint. */
export const MAX_FAMILY_VARIANTS = 6;

/** Rows read before the picker's six are chosen: one model's colour rows can
 *  exceed the old 40-row slice, and the colour a shopper wants may sit past it. */
const CANDIDATE_LIMIT = 200;

export interface FamilyVariantRow {
  id: string;
  slug: string;
}

interface CandidateRow extends FamilyVariantRow {
  title_en: string;
  accessory: boolean;
  bundle: boolean;
  category_id: string | null;
  axes: Record<string, string | boolean> | null;
  /** The cheapest fresh sellable total, or null when the row has no live
   *  offer. The picker's chip opens this row's page, so it must be the
   *  cheapest of its colour, not whichever row the family read listed first. */
  best_total: string | null;
}

type CurrentRow = CandidateRow & {
  family_id: string | null;
  family_key: string | null;
};

/** The cheapest fresh sellable total for a row: the aggregate while it is
 *  fresh, else the row's own live offers. Same answer the picker's chip reads. */
const bestTotalSql = `coalesce(
  case when s.lowest_total_at > now() - interval '48 hours'
       then s.lowest_total_kwd::numeric(12,3)::text
  end,
  offer.min_total
)`;

const liveOfferJoinSql = `left join lateral (
  select min((o.price_kwd + coalesce(o.delivery_fee_kwd, 0)))::numeric(12,3)::text as min_total
    from offers o
    join retailers r on r.id = o.retailer_id
   where o.product_id = p.id
     and o.in_stock and o.price_available and not o.suspect
     and r.enabled and r.country = 'KW' and r.currency = 'KWD'
     and o.fetched_at > now() - interval '48 hours'
) offer on true`;

/** "bundle apple|iphone17 pro" → "iphone17 pro", so the family spellings meet. */
function familyNormSql(column: string): string {
  return `regexp_replace(regexp_replace(lower(coalesce(${column}, '')), '^bundle ', ''), '^[a-z0-9]+\\|', '')`;
}

/**
 * A picker sibling is the same product, not merely the same family key: the
 * matcher's key spans accessories, bundles and grades. Only rows with the
 * current row's accessory flag, bundle state, condition grade and category can
 * be a colour or storage of this product.
 */
function sameProduct(current: CurrentRow, candidate: CandidateRow, productId: string): boolean {
  if (candidate.id === productId) return true;
  if (modelSignatureOf(candidate.title_en) !== modelSignatureOf(current.title_en)) return false;
  if (candidate.accessory !== current.accessory) return false;
  const candidateBundle = candidate.bundle === true || candidate.axes?.bundle === true;
  const currentBundle = current.bundle === true || current.axes?.bundle === true;
  if (candidateBundle !== currentBundle) return false;
  if (canonicalFields(candidate.title_en).grade !== canonicalFields(current.title_en).grade) {
    return false;
  }
  if (candidate.category_id !== current.category_id) return false;
  return true;
}

/**
 * Pick the siblings the picker shows: same-storage colours first, then other
 * storages, then the rest. Greedy and deterministic (id order on ties).
 */
function pickVariants(
  current: CandidateRow,
  candidates: readonly CandidateRow[],
  limit: number,
): FamilyVariantRow[] {
  const fields = canonicalFields(current.title_en);
  const currentStorage = normalizeStorage(fields.storage) ?? "";
  const seenColours = new Set<string>(fields.color ? [fields.color] : []);
  const seenStorages = new Set<string>(currentStorage ? [currentStorage] : []);
  const rest = candidates.filter((row) => row.id !== current.id);
  const chosen: CandidateRow[] = [];
  while (chosen.length < Math.max(limit - 1, 0) && chosen.length < rest.length) {
    let bestIndex = -1;
    let bestScore = -1;
    let bestPrice = Number.POSITIVE_INFINITY;
    for (let index = 0; index < rest.length; index += 1) {
      const row = rest[index];
      if (chosen.includes(row)) continue;
      const candidate = canonicalFields(row.title_en);
      const storage = normalizeStorage(candidate.storage) ?? "";
      const colour = candidate.color;
      const live = row.best_total !== null;
      const price = row.best_total === null ? Number.POSITIVE_INFINITY : Number(row.best_total);
      const score =
        // Every colour the family carries must get a chip, even when that
        // colour has no offer at this storage (it renders disabled).
        (colour !== "" && !seenColours.has(colour) ? 6 : 0) +
        (live ? 4 : 0) +
        (currentStorage !== "" && storage === currentStorage ? 2 : 0) +
        (storage !== "" && !seenStorages.has(storage) ? 1 : 0);
      // A chip opens the cheapest live row of its colour, so a tie goes to the
      // cheaper row — never to whichever id the family read listed first.
      if (score > bestScore || (score === bestScore && price < bestPrice)) {
        bestScore = score;
        bestPrice = price;
        bestIndex = index;
      }
    }
    if (bestIndex < 0) break;
    const row = rest[bestIndex];
    chosen.push(row);
    const candidate = canonicalFields(row.title_en);
    if (candidate.color) seenColours.add(candidate.color);
    const storage = normalizeStorage(candidate.storage) ?? "";
    if (storage) seenStorages.add(storage);
  }
  return [current, ...chosen].slice(0, Math.max(limit, 1)).map(({ id, slug }) => ({ id, slug }));
}

/** Family rows (head + variants) for one product id, bounded. */
export async function readFamilyVariantRows(
  db: CatalogDb,
  productId: string,
  limit = MAX_FAMILY_VARIANTS,
): Promise<FamilyVariantRow[]> {
  const bounded = Math.min(Math.max(limit, 1), MAX_FAMILY_VARIANTS);
  const current = await db.query<CurrentRow>(
    `select p.id, p.slug, coalesce(p.display_title, p.title_en) as title_en,
            p.family_id, p.family_key, p.accessory, p.bundle, p.category_id, p.axes,
            ${bestTotalSql} as best_total
       from products p
       left join product_stats s on s.product_id = p.id
       ${liveOfferJoinSql}
      where p.id = $1::uuid and p.status <> 'archived'`,
    [productId],
  );
  const row = current.rows[0];
  if (!row) return [];
  // The matcher's `family_id` roots are fragmented: one model can have several
  // heads, and a colour row with a head does not point at the rows that kept
  // null. Read the head's children AND the normalised family key, so a Silver
  // page sees the Orange and Blue rows the results card grouped with it.
  const { rows } = await db.query<CandidateRow>(
    `with current as (
       select id, family_id, ${familyNormSql("family_key")} as family_norm
         from products
        where id = $1::uuid
     )
     select p.id, p.slug, coalesce(p.display_title, p.title_en) as title_en,
            p.accessory, p.bundle, p.category_id, p.axes,
            ${bestTotalSql} as best_total
       from products p
       left join product_stats s on s.product_id = p.id
       ${liveOfferJoinSql}
       cross join current c
      where p.status = 'active'
        and (
          p.id = c.id
          or p.family_id = c.id
          or (c.family_id is not null and p.family_id = c.family_id)
          or (c.family_id is not null and p.id = c.family_id)
          or (c.family_norm <> '' and ${familyNormSql("p.family_key")} = c.family_norm)
        )
      order by ${bestTotalSql}::numeric asc nulls last, p.id
      limit $2`,
    [productId, CANDIDATE_LIMIT],
  );
  const sameModel = rows.filter((candidate) => sameProduct(row, candidate, productId));
  return pickVariants(row, sameModel, bounded);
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
 * is a normal navigation to that variant's own page. When the aggregate is
 * older than the freshness window, the row's own cheapest fresh offer answers
 * instead, so a valid chip is not disabled by a stale stat.
 */
export async function readFamilyVariantSummaries(
  db: CatalogDb,
  ids: readonly string[],
  now: Date,
): Promise<FamilyVariantSummaryRow[]> {
  if (ids.length === 0) return [];
  const { rows } = await db.query<FamilyVariantSummaryRow>(
    `select p.id, p.slug, p.attributes, coalesce(p.display_title, p.title_en) as title_en,
            coalesce(
              case when s.lowest_total_at > $2::timestamptz - make_interval(hours => 48)
                   then s.lowest_total_kwd::numeric(12,3)::text
              end,
              offer.min_total
            ) as best_total_kwd,
            coalesce(s.store_count, 0)::int as store_count
       from products p
       left join product_stats s on s.product_id = p.id
       left join lateral (
         select min((o.price_kwd + coalesce(o.delivery_fee_kwd, 0)))::numeric(12,3)::text as min_total
           from offers o
           join retailers r on r.id = o.retailer_id
          where o.product_id = p.id
            and o.in_stock and o.price_available and not o.suspect
            and r.enabled and r.country = 'KW' and r.currency = 'KWD'
            and o.fetched_at > $2::timestamptz - make_interval(hours => 48)
       ) offer on true
      where p.status = 'active' and p.id = any($1::uuid[])`,
    [[...ids], now.toISOString()],
  );
  return rows;
}
