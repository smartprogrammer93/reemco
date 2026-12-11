/**
 * Matcher v3 — catalog resolution (Recovery Plan §3.3 items 1-6).
 *
 * One ingested item resolves to one catalog product, in this order:
 *
 *  1. stored identities (GTIN/EAN/UPC, MPN, model number, part number) — a
 *     shared global identity IS the product, no title similarity involved;
 *  2. a decided title alias (`aliases`), so a spelling is decided once;
 *  3. normalized attributes: brand + model family + storage + colour + region
 *     + condition, through the category guard (a seasoning packet never joins
 *     an air fryer) and the price-sanity guard (an offer far below the card
 *     median is reviewed, never treated as the product's price);
 *  4. LLM adjudication for ambiguous pairs, cached in `aliases`;
 *  5. a review-queue row when the matcher cannot prove the join.
 *
 * Matcher v3 adds the hard variant axes: capacity (kg/L/CFT), storage (GB/TB),
 * screen size, model number and pack size each separate products, and a
 * bundle ("A + B", "bundle", two model codes) is its own product. Only colour
 * is a variant inside a family; each colourway keeps its own product row
 * linked through `products.family_id`.
 *
 * Everything runs in the ingest worker's transaction — never from a page
 * request — and reads only the catalog's own stored titles/identities.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { productSlug } from "@/lib/catalog/slug";
import {
  consumableBrandOf,
  consumableFamilyIdentity,
  consumableIdentityWords,
  consumableMergeCompatible,
  isConsumableTitle,
  isKnownBrand,
} from "@/lib/ingest/canonical-product";
import type { RawProduct } from "@/lib/retailers/types";
import {
  createLocalAdjudicator,
  pairCacheKey,
  type Adjudicator,
} from "./adjudicate";
import {
  identityScore,
  isVariantOf,
  matchAttributes,
  sameFamily,
  sameSkuForCatalog,
  type MatchAttributes,
} from "./attributes";
import { codesAgree, extractIdentities, type MatchIdentity } from "./identity";
import { joinBlock } from "./join-guard";
import { matchableTitle, titleAliasKey } from "./normalize";
import { perfumeOf, samePerfume } from "./perfume";
import { variantMatchTitle } from "@/lib/retailers/variants";
import { enqueueReview } from "./review";
import { axesEvidence, variantAxesConflict } from "@/lib/match/variant";

export interface ResolveOptions {
  retailerId: string;
  /** The ingest run that produced the item; null during a catalog rebuild. */
  runId: string | null;
  /** Injectable for tests; defaults to the env-configured local model. */
  adjudicator?: Adjudicator | null;
  /** Set while a catalog rebuild is building this version: candidates and
   *  aliases are scoped to rows the rebuild created, so a chunk cannot join
   *  an item onto a stale row from the catalog it is replacing. */
  rebuildVersion?: number | null;
}

/** `and <column> = $n` for the rebuild scope, or "" outside a rebuild. */
function scopeClause(column: string, version: number | null | undefined, nextParam: number): string {
  return version ? ` and ${column} = $${nextParam}` : "";
}

/** REEA-1898 — the stored model code agrees with the incoming one under the
 *  same containment rule the matcher uses (a vendor prefix/suffix differs by
 *  store). Both sides must be at least six characters, so a spec-shaped
 *  two-letter code ("AC1200") is still compared but never matched to a
 *  different code. */
function modelCodeAgrees(param: string): string {
  return `(model_number = ${param}
           or (length(model_number) >= 6 and (
                 model_number like ${param} || '%' or model_number like '%' || ${param}
                 or ${param} like model_number || '%' or ${param} like '%' || model_number))) `;
}

export type ResolveVia = "identity" | "alias" | "attributes" | "llm" | "created";

export interface ResolveOutcome {
  productId: string;
  created: boolean;
  matched: boolean;
  via: ResolveVia;
  reviewQueued: boolean;
  familyId: string | null;
}

const GLOBAL_PRIORITY = ["gtin", "mpn", "part_number", "model"];

/** Find an existing product that owns one of these global identities, strongest
 *  kind first. Returns the matched identity kind too: a title-derived `model`
 *  code names a family, so a colour/storage difference on it is a variant,
 *  while a GTIN/MPN/part number is the sellable SKU itself. */
async function findProductByIdentity(
  db: CatalogDb,
  identities: MatchIdentity[],
  rebuildVersion: number | null | undefined,
): Promise<{ productId: string; kind: string } | null> {
  const globals = identities.filter((identity) => identity.scope === "global");
  if (globals.length === 0) return null;
  const kinds = globals.map((identity) => identity.kind);
  const values = globals.map((identity) => identity.normalized);
  // During a rebuild the rows being replaced must not answer an identity
  // lookup: only identities owned by the version being built are candidates.
  // A stale owner is taken over in `attachIdentities`.
  const scopeFor = (param: number): string =>
    rebuildVersion ? ` and pi.product_id in (select id from products where rebuild_version = $${param})` : "";
  const scopeParams = rebuildVersion ? [rebuildVersion] : [];
  const { rows } = await db.query<{ kind: string; normalized: string; product_id: string }>(
    `select pi.kind, pi.normalized, pi.product_id
       from product_identities pi
       join products p on p.id = pi.product_id and p.status = 'active'
       join unnest($1::text[], $2::text[]) as v(kind, normalized)
         on pi.kind = v.kind and pi.normalized = v.normalized
      where pi.retailer_id is null${scopeFor(3)}`,
    [kinds, values, ...scopeParams],
  );
  if (rows.length > 0) return bestIdentityRow(rows, globals);

  // A store may print a vendor/region prefix or suffix the other store omits
  // ("UA75U8000FU" vs "UA75U8000FUXZN"). Only a code of >= 6 characters is
  // evidence; a short code is a family word, not identity.
  // Only source MPN/part numbers need the containment scan: a title-derived
  // model code is already compared by the attribute tuple.
  const codes = values.filter((value) => value.length >= 6 && /[A-Z]/.test(value));
  if (codes.length === 0) return null;
  const prefixes = codes.map((value) => `${value}%`);
  const suffixes = codes.map((value) => `%${value}`);
  const near = await db.query<{ kind: string; normalized: string; product_id: string }>(
    `select pi.kind, pi.normalized, pi.product_id
       from product_identities pi
       join products p on p.id = pi.product_id and p.status = 'active'
      where pi.retailer_id is null
        and pi.kind = any($1::text[])
        and pi.kind in ('mpn', 'part_number')
        and (pi.normalized like any($2::text[]) or pi.normalized like any($3::text[]))${scopeFor(4)}
      limit 5`,
    [kinds, prefixes, suffixes, ...scopeParams],
  );
  return near.rows.length > 0 ? bestIdentityRow(near.rows, globals) : null;
}

function bestIdentityRow(
  rows: { kind: string; normalized: string; product_id: string }[],
  globals: MatchIdentity[],
): { productId: string; kind: string } | null {
  const byKind = new Map(rows.map((row) => [`${row.kind}:${row.normalized}`, row.product_id]));
  for (const kind of GLOBAL_PRIORITY) {
    for (const identity of globals) {
      if (identity.kind !== kind) continue;
      const exact = byKind.get(`${kind}:${identity.normalized}`);
      if (exact) return { productId: exact, kind };
    }
  }
  const first = rows[0];
  return first ? { productId: first.product_id, kind: first.kind } : null;
}

/**
 * Attach identities, adopting the owner when a global identity is already
 * claimed (a concurrent ingest got there first). Returns the product that now
 * owns the item, which may differ from the input on adoption.
 *
 * Adoption by a GTIN/MPN/part number is identity-first and always wins. A
 * title-derived `model` code is a weaker family claim: it adopts only when the
 * two titles pass the join guards AND agree on every hard variant axis, so a
 * shared spec code ("AC1200") or a 8 kg / 9 kg pair never drags a different
 * product onto another.
 */
async function attachIdentities(
  db: CatalogDb,
  productId: string,
  retailerId: string,
  identities: MatchIdentity[],
  attrs: MatchAttributes,
  rebuildVersion: number | null | undefined,
): Promise<string> {
  for (const identity of identities) {
    if (identity.scope === "global") {
      const inserted = await db.query<{ product_id: string }>(
        `insert into product_identities (product_id, kind, value, normalized)
         values ($1, $2, $3, $4)
         on conflict (kind, normalized) where retailer_id is null do nothing
         returning product_id`,
        [productId, identity.kind, identity.value, identity.normalized],
      );
      if (inserted.rows.length === 0) {
        const owner = await db.query<{ product_id: string }>(
          "select product_id from product_identities where retailer_id is null and kind = $1 and normalized = $2",
          [identity.kind, identity.normalized],
        );
        const ownerId = owner.rows[0]?.product_id;
        // During a rebuild, an identity still owned by the catalog being
        // replaced is taken over by the rebuilt row instead of dragging the
        // item back onto the stale product (the old rows are invisible to
        // the rebuild's scoped lookup, so nothing deleted them up front).
        if (ownerId && ownerId !== productId) {
          const ownerState = await productStateOf(db, ownerId);
          const staleOwner =
            ownerState === null ||
            ownerState.status !== "active" ||
            (rebuildVersion != null && ownerState.rebuild_version !== rebuildVersion);
          if (staleOwner) {
            await db.query(
              `update product_identities set product_id = $1
                where retailer_id is null and kind = $2 and normalized = $3`,
              [productId, identity.kind, identity.normalized],
            );
            continue;
          }
        }
        if (ownerId && ownerId !== productId) {
          const ownerTitle = await productTitleOf(db, ownerId);
          if (ownerTitle) {
            const ownerAttrs = matchAttributes(ownerTitle, (await productBrandOf(db, ownerId)) ?? undefined);
            if (identity.kind === "model") {
              if (joinBlock({ title: attrs.title }, { title: ownerTitle }) !== null) continue;
              if (variantAxesConflict(attrs.axes, ownerAttrs.axes)) continue;
            } else if (variantAxesConflict(attrs.axes, ownerAttrs.axes)) {
              // A hard axis decides a different sellable unit even when the
              // identifier is shared: this row keeps its own product and the
              // identifier stays with its owner.
              continue;
            }
          }
          // Identity-first: the other product owns this SKU, so this item belongs to it.
          productId = ownerId;
        }
      }
    } else {
      await db.query(
        `insert into product_identities (product_id, retailer_id, kind, value, normalized)
         values ($1, $2, $3, $4, $5)
         on conflict (retailer_id, kind, normalized) where retailer_id is not null do nothing`,
        [productId, retailerId, identity.kind, identity.value, identity.normalized],
      );
    }
  }
  return productId;
}

async function resolveCategory(db: CatalogDb, slug: string | undefined): Promise<string | null> {
  if (!slug) return null;
  const { rows } = await db.query<{ id: string }>("select id from categories where slug = $1", [slug]);
  return rows[0]?.id ?? null;
}

async function findProductByAlias(
  db: CatalogDb,
  title: string,
  options: ResolveOptions,
): Promise<string | null> {
  const { rows } = await db.query<{ product_id: string }>(
    `select a.product_id from aliases a
       join products p on p.id = a.product_id and p.status = 'active'
         ${scopeClause("p.rebuild_version", options.rebuildVersion, 2)}
      where a.kind = 'title' and a.normalized = $1
      limit 1`,
    [titleAliasKey(title), ...(options.rebuildVersion ? [options.rebuildVersion] : [])],
  );
  return rows[0]?.product_id ?? null;
}

async function findPairDecision(
  db: CatalogDb,
  title: string,
  candidateTitle: string,
  options: ResolveOptions,
): Promise<string | null> {
  const { rows } = await db.query<{ product_id: string }>(
    `select a.product_id from aliases a
       join products p on p.id = a.product_id and p.status = 'active'
         ${scopeClause("p.rebuild_version", options.rebuildVersion, 2)}
      where a.kind = 'llm' and a.normalized = $1
      limit 1`,
    [pairCacheKey(title, candidateTitle), ...(options.rebuildVersion ? [options.rebuildVersion] : [])],
  );
  return rows[0]?.product_id ?? null;
}

export async function writeAlias(
  db: CatalogDb,
  kind: "title" | "llm",
  alias: string,
  normalized: string,
  productId: string,
  confidence: number,
  decidedBy: "matcher" | "llm",
  force = false,
): Promise<void> {
  const guard = force ? "" : "where coalesce(aliases.confidence, 0) < excluded.confidence";
  await db.query(
    `insert into aliases (kind, alias, normalized, product_id, confidence, decided_by)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (kind, normalized) do update
       set product_id = excluded.product_id,
           confidence = excluded.confidence,
           decided_by = excluded.decided_by
       ${guard}`,
    [kind, alias.slice(0, 900), normalized.slice(0, 900), productId, confidence, decidedBy],
  );
}

interface GlobalIdentityRow {
  product_id: string;
  kind: string;
  normalized: string;
}

/** The catalog-wide identities already stored for these products. */
async function globalIdentitiesOf(
  db: CatalogDb,
  productIds: string[],
): Promise<Map<string, GlobalIdentityRow[]>> {
  const map = new Map<string, GlobalIdentityRow[]>();
  if (productIds.length === 0) return map;
  const { rows } = await db.query<GlobalIdentityRow>(
    `select product_id, kind, normalized from product_identities
      where retailer_id is null and product_id = any($1::uuid[])`,
    [productIds],
  );
  for (const row of rows) {
    const list = map.get(row.product_id) ?? [];
    list.push(row);
    map.set(row.product_id, list);
  }
  return map;
}

/** Identity kinds where a disagreement is decisive: two different barcodes,
 *  MPNs or part numbers are two products, no matter how close the titles are.
 *  A title-derived model code is NOT decisive on its own — the tuple already
 *  compares it, and a family code can legitimately repeat. */
const CONFLICT_KINDS = ["gtin", "mpn", "part_number"] as const;

/** True when the item states an identity that disagrees with the product's. */
export function identityConflict(
  incoming: MatchIdentity[],
  existing: { kind: string; normalized: string }[],
): boolean {
  for (const kind of CONFLICT_KINDS) {
    const inValues = incoming
      .filter((identity) => identity.scope === "global" && identity.kind === kind)
      .map((identity) => identity.normalized);
    if (inValues.length === 0) continue;
    const exValues = existing.filter((row) => row.kind === kind).map((row) => row.normalized);
    if (exValues.length === 0) continue;
    if (kind === "gtin") {
      if (!inValues.some((value) => exValues.includes(value))) return true;
    } else if (!inValues.some((value) => exValues.some((other) => codesAgree(value, other)))) {
      return true;
    }
  }
  return false;
}

/** Both titles state a size or pack axis (capacity, storage, screen, pack). */
export function statesSizeOrPackAxis(attrs: MatchAttributes): boolean {
  const axes = attrs.axes;
  return axes.capacity !== "" || axes.storage !== "" || axes.screenSize !== "" || axes.packSize !== "";
}

/**
 * True when the item states a MODEL code that disagrees with the product's.
 * `identityConflict` deliberately leaves model codes out (the tuple compares
 * them), but a model code that came from the source's own field names the
 * product: SDCZ74 (USB 3.1) is not SDCZ75 (USB Type-C). The containment rule
 * still reconciles a regional suffix, so only a real code difference blocks.
 */
function modelCodeConflict(
  incoming: MatchIdentity[],
  existing: { kind: string; normalized: string }[],
): boolean {
  const inValues = incoming
    .filter((identity) => identity.scope === "global" && identity.kind === "model")
    .map((identity) => identity.normalized);
  if (inValues.length === 0) return false;
  const exValues = existing.filter((row) => row.kind === "model").map((row) => row.normalized);
  if (exValues.length === 0) return false;
  return !inValues.some((value) => exValues.some((other) => codesAgree(value, other)));
}

/**
 * The conflict gate for a title-agreement join. A GTIN conflict always blocks:
 * one GTIN is one exact trade item, pack size included, and the title parser
 * can only refuse a join on an axis it reads. A MODEL code conflict is
 * decisive too: the code names the product (SDCZ74 USB 3.1 is not SDCZ75
 * USB-C), and the regional-suffix case already agrees through `codesAgree`.
 * An MPN or part-number conflict is relaxed only when the titles agree AND
 * both state a size or pack axis — the sizes are known and equal, so the code
 * difference is a regional or retailer suffix, not a different sellable unit.
 */
export function identityConflictBlocks(
  incoming: MatchIdentity[],
  existing: { kind: string; normalized: string }[],
  a: MatchAttributes,
  b: MatchAttributes,
): boolean {
  if (identityConflict(incoming.filter((identity) => identity.kind === "gtin"), existing)) return true;
  if (modelCodeConflict(incoming, existing)) return true;
  const suffixKinds = incoming.filter(
    (identity) => identity.kind !== "gtin" && identity.kind !== "model",
  );
  if (!identityConflict(suffixKinds, existing)) return false;
  return !(sameSkuForCatalog(a, b) && statesSizeOrPackAxis(a) && statesSizeOrPackAxis(b));
}

interface CandidateRow {
  id: string;
  title_en: string;
  brand: string | null;
  family_id: string | null;
}

/**
 * Candidate products for a title-only join. The old path took an arbitrary
 * "first 80 of a brand" slice, so the same iPhone sat as six single-store
 * products: popularity is 0 across the catalog and the matching row was never
 * in the slice. The variant columns narrow by brand, model head, capacity and
 * storage, so every plausible sibling is considered.
 */
async function candidateRows(
  db: CatalogDb,
  attrs: MatchAttributes,
  options: ResolveOptions,
): Promise<CandidateRow[]> {
  const axes = attrs.axes;
  const brand = axes.brand;
  const head = axes.modelLine.split(" ")[0] ?? "";
  const capacity = axes.capacity;
  const storage = axes.storage;
  const scope = options.rebuildVersion ? [options.rebuildVersion] : [];
  if (brand === "" && head === "") return [];
  // The exact variant is the strongest candidate in a large family (an
  // iPhone family has dozens of colour/storage rows).
  if (attrs.variantKey !== "" && attrs.familyKey !== "") {
    const exact = await db.query<CandidateRow>(
      `select id, title_en, family_id, brand from products
        where status = 'active' and family_key = $1 and variant_key = $2
          ${scopeClause("rebuild_version", options.rebuildVersion, 3)}
        order by popularity desc, created_at desc
        limit 20`,
      [attrs.familyKey, attrs.variantKey, ...scope],
    );
    if (exact.rows.length > 0) return exact.rows;
  }
  // The family is the net for colour/storage/capacity variants: it carries
  // brand + model line + platform, never the variant axis. A product with the
  // same family key is always a candidate (then classified as the same SKU or
  // a variant below).
  // REEA-1898 — a printed model code is a blocking key in its own right. The
  // family lookup cannot see a twin whose model line is spelled differently
  // (the same Anker B2697KZ1 charger as "140W 4 Port Zolo" and "Wall Charger
  // 140W 4 Ports"), so a long, specific code is looked up too. The pair still
  // goes through the full join gate: colour, storage, capacity and pack stay
  // split, and a GTIN conflict still refuses the join.
  const code = axes.modelNumber;
  const codeSpecific =
    brand !== "" && code.length >= 6 && /^[a-z0-9]+$/.test(code) && /[a-z]/.test(code) && /\d/.test(code);
  if (attrs.familyKey !== "") {
    const family = await db.query<CandidateRow>(
      `select id, title_en, family_id, brand from products
        where status = 'active' and family_key = $1
          ${scopeClause("rebuild_version", options.rebuildVersion, 2)}
        order by popularity desc, created_at desc
        limit 120`,
      [attrs.familyKey, ...scope],
    );
    if (family.rows.length > 0) {
      if (!codeSpecific) return family.rows;
      const byCode = await db.query<CandidateRow>(
        `select id, title_en, family_id, brand from products
          where status = 'active' and brand_norm = $1 and ${modelCodeAgrees("$2")}
            ${scopeClause("rebuild_version", options.rebuildVersion, 3)}
          order by popularity desc, created_at desc
          limit 40`,
        [brand, code, ...scope],
      );
      const seen = new Set(family.rows.map((row) => row.id));
      return [...family.rows, ...byCode.rows.filter((row) => !seen.has(row.id))];
    }
  }
  // REEA-1898 — a grocery has no model line: the brand anchor is its only
  // blocking key, and the pack size narrows it. family_key starts with that
  // anchor for these rows, so the prefix lookup uses the family index.
  const consumableBrand =
    attrs.consumableCategories.length > 0 ? consumableBrandOf(attrs.title) : "";
  if (consumableBrand !== "") {
    const params: unknown[] = [`${consumableBrand} %`];
    const where = ["status = 'active'", "family_key like $1"];
    const add = (sql: string, value: unknown): void => {
      params.push(value);
      where.push(sql.replaceAll("$?", `$${params.length}`));
    };
    // The product form the title names (milk, rice, cheese, juice) is the
    // shelf's head noun: it narrows a brand's hundreds of listings to the
    // aisle the twin lives in without a unit spelling that could differ.
    const form = consumableFamilyIdentity(attrs.title)?.form ?? "";
    if (form !== "") add("family_key like $?", `%${form}%`);
    if (axes.packSize !== "") add("(pack_size = '' or pack_size = $?)", axes.packSize);
    if (options.rebuildVersion) add("rebuild_version = $?", options.rebuildVersion);
    const byBrand = await db.query<CandidateRow>(
      `select id, title_en, family_id, brand from products
        where ${where.join(" and ")}
        order by popularity desc, created_at desc
        limit 120`,
      params,
    );
    if (byBrand.rows.length > 0) return byBrand.rows;
  }
  // Grocery, beauty and pharmacy titles carry no model code, and a store's
  // spelling of one line need not share the first token with its twin
  // ("Sadia Frozen Chicken …" vs "Chicken …"). The brand-anchor lookup above
  // misses that twin; the trigram index supplies it, and the consumable join
  // rule decides it.
  if (attrs.deviceCategory === null && isConsumableTitle(attrs.title)) {
    const { rows } = await db.query<CandidateRow>(
      `select id, title_en, family_id, brand from products
        where status = 'active'
          and search_text % reemco_search_normalize($1)
          ${scopeClause("rebuild_version", options.rebuildVersion, 2)}
        order by similarity(search_text, reemco_search_normalize($1)) desc,
                 popularity desc, created_at desc
        limit 60`,
      [attrs.title, ...scope],
    );
    if (rows.length > 0) return rows;
  }
  // REEA-1898 — a fragrance has no model code and no shelf model line. The
  // house is its blocking key (family_key starts with it), and the line,
  // concentration and volume decide the join.
  const perfume = perfumeOf(attrs.title);
  if (perfume) {
    const params: unknown[] = [`${perfume.brand} %`];
    const where = ["status = 'active'", "family_key like $1"];
    const add = (sql: string, value: unknown): void => {
      params.push(value);
      where.push(sql.replaceAll("$?", `$${params.length}`));
    };
    if (capacity !== "") add("(capacity = '' or capacity = $?)", capacity);
    if (options.rebuildVersion) add("rebuild_version = $?", options.rebuildVersion);
    const byHouse = await db.query<CandidateRow>(
      `select id, title_en, family_id, brand from products
        where ${where.join(" and ")}
        order by popularity desc, created_at desc
        limit 120`,
      params,
    );
    if (byHouse.rows.length > 0) return byHouse.rows;
  }
  if (codeSpecific) {
    const byCode = await db.query<CandidateRow>(
      `select id, title_en, family_id, brand from products
        where status = 'active' and brand_norm = $1 and ${modelCodeAgrees("$2")}
          ${scopeClause("rebuild_version", options.rebuildVersion, 3)}
        order by popularity desc, created_at desc
        limit 40`,
      [brand, code, ...scope],
    );
    if (byCode.rows.length > 0) return byCode.rows;
  }
  // A retailer may spell the same line with extra chrome ("Washer LED" vs
  // "Washer"): narrow by brand + model head and the axes both sides state.
  // Every predicate is added only when the attribute is stated — an empty
  // attribute was an `or true` in the SQL before, which is the same result but
  // leaves the planner unable to use the index on (rebuild_version, brand_norm,
  // popularity desc, created_at desc). During a rebuild that lookup runs for
  // every item that is not found by family, so the unindexed form sorted a
  // whole brand per item and the pass slowed down as the catalog grew.
  const params: unknown[] = [];
  const where: string[] = ["status = 'active'"];
  const add = (sql: string, value: unknown): void => {
    params.push(value);
    where.push(sql.replaceAll("$?", `$${params.length}`));
  };
  // An unknown-brand sibling is still a candidate: one side of a live pair
  // (the PlayStation 5 base console) prints the brand and the other does not,
  // and an equality-only predicate made the join depend on which row the pass
  // reached first.
  if (brand !== "") add("(brand_norm = '' or brand_norm = $?)", brand);
  // A one-letter head ("n s11" from "N/S 11\"") would match every title
  // starting with that letter, so the prefix rule only reads heads of two
  // characters or more.
  if (head !== "") {
    add(
      "(model_head = '' or (length(model_head) >= 2 and (model_head like $? || '%' or $? like model_head || '%')))",
      head,
    );
  }
  if (capacity !== "") add("(capacity = '' or capacity = $?)", capacity);
  if (storage !== "") add("(storage = '' or storage = $?)", storage);
  if (options.rebuildVersion) add("rebuild_version = $?", options.rebuildVersion);
  const { rows } = await db.query<CandidateRow>(
    `select id, title_en, family_id, brand from products
      where ${where.join(" and ")}
      order by popularity desc, created_at desc
      limit 120`,
    params,
  );
  return rows;
}

/** REEA-1898 — the same identity words on both sides: the shelf's subset rule
 *  is too loose for the catalog (an Argan oil is not the plain coconut one). */
function sameConsumableWords(aTitle: string, bTitle: string): boolean {
  const a = consumableIdentityWords(aTitle);
  const b = consumableIdentityWords(bTitle);
  if (!a || !b || a.size === 0 || a.size !== b.size) return false;
  return [...a].every((word) => b.has(word));
}

function joinConfidence(a: MatchAttributes, b: MatchAttributes): number {
  if (a.variantKey !== "" && a.variantKey === b.variantKey && a.familyKey !== "" && a.familyKey === b.familyKey) {
    return 0.95;
  }
  if (a.fields.modelNumber !== "" && a.fields.modelNumber === b.fields.modelNumber) return 0.95;
  if (a.fields.modelLine !== "" && a.fields.modelLine === b.fields.modelLine) return 0.9;
  if (a.fields.modelLine !== "" && b.fields.modelLine !== "") return 0.85;
  if (a.consumableCategories.length > 0 && b.consumableCategories.length > 0) return 0.9;
  if (perfumeOf(a.title) && perfumeOf(b.title)) return 0.9;
  if (a.fields.brand !== "" && a.fields.brand === b.fields.brand) return 0.8;
  return 0.7;
}

export async function createProduct(
  db: CatalogDb,
  retailerId: string,
  raw: RawProduct,
  attrs: MatchAttributes,
  categoryId: string | null,
  familyId: string | null,
  rebuildVersion: number | null,
): Promise<string> {
  const identityKey = raw.externalId;
  const slug = productSlug(raw.title, `${retailerId}:${identityKey}`);
  const axes = attrs.axes;
  const modelHead = axes.modelLine.split(" ")[0] ?? "";
  // A row the rebuild reuses by slug (same listing, same PDP id) must join the
  // version being built, or the next chunk cannot see it as a candidate.
  const versionParam = rebuildVersion === null ? "0" : "$20";
  const { rows } = await db.query<{ id: string }>(
    `insert into products
       (slug, title_en, title_ar, brand, category_id, attributes, family_id,
        family_key, variant_key, brand_norm, model_head, capacity, storage,
        screen_size, pack_size, model_number, colour, bundle, axes, rebuild_version)
     values ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9, $10, $11, $12, $13,
             $14, $15, $16, $17, $18, $19::jsonb, ${versionParam})
     on conflict (slug) do update
       set status = 'active',
           title_en = excluded.title_en,
           title_ar = coalesce(excluded.title_ar, products.title_ar),
           brand = coalesce(excluded.brand, products.brand),
           category_id = coalesce(excluded.category_id, products.category_id),
           attributes = excluded.attributes,
           family_id = excluded.family_id,
           family_key = excluded.family_key,
           variant_key = excluded.variant_key,
           brand_norm = excluded.brand_norm,
           model_head = excluded.model_head,
           capacity = excluded.capacity,
           storage = excluded.storage,
           screen_size = excluded.screen_size,
           pack_size = excluded.pack_size,
           model_number = excluded.model_number,
           colour = excluded.colour,
           bundle = excluded.bundle,
           axes = excluded.axes,
           rebuild_version = ${rebuildVersion === null ? "products.rebuild_version" : "excluded.rebuild_version"},
           updated_at = now()
     returning id`,
    [
      slug,
      raw.title,
      raw.titleAr?.trim() || null,
      raw.brand ?? null,
      categoryId,
      JSON.stringify(raw.attributes ?? {}),
      familyId,
      attrs.familyKey,
      attrs.variantKey,
      axes.brand,
      modelHead,
      axes.capacity,
      axes.storage,
      axes.screenSize,
      axes.packSize,
      axes.modelNumber,
      axes.colour,
      axes.bundle,
      JSON.stringify(axesEvidence(axes)),
      ...(rebuildVersion === null ? [] : [rebuildVersion]),
    ],
  );
  const productId = rows[0]?.id;
  if (!productId) throw new Error(`could not create product for ${raw.externalId}`);
  return productId;
}

/**
 * Create the product and attach its identities. When a global identity is
 * already claimed, the other product owns the SKU: this empty row is dropped
 * and the item resolves to the owner (identity-first, concurrent-safe).
 */
async function createAndAttach(
  db: CatalogDb,
  options: ResolveOptions,
  raw: RawProduct,
  attrs: MatchAttributes,
  categoryId: string | null,
  familyId: string | null,
  identities: MatchIdentity[],
): Promise<{ productId: string; created: boolean; matched: boolean }> {
  const productId = await createProduct(
    db,
    options.retailerId,
    raw,
    attrs,
    categoryId,
    familyId,
    options.rebuildVersion ?? null,
  );
  const owner = await attachIdentities(
    db,
    productId,
    options.retailerId,
    identities,
    attrs,
    options.rebuildVersion ?? null,
  );
  if (owner !== productId) {
    await db.query("delete from products where id = $1", [productId]);
    return { productId: owner, created: false, matched: true };
  }
  return { productId, created: true, matched: false };
}

async function productStateOf(
  db: CatalogDb,
  productId: string,
): Promise<{ status: string; rebuild_version: number | null } | null> {
  const { rows } = await db.query<{ status: string; rebuild_version: number | null }>(
    "select status, rebuild_version from products where id = $1",
    [productId],
  );
  return rows[0] ?? null;
}

async function productTitleOf(db: CatalogDb, productId: string): Promise<string | null> {
  const { rows } = await db.query<{ title_en: string }>(
    "select title_en from products where id = $1 and status = 'active'",
    [productId],
  );
  return rows[0]?.title_en ?? null;
}

async function productBrandOf(db: CatalogDb, productId: string): Promise<string | null> {
  const { rows } = await db.query<{ brand: string | null }>(
    "select brand from products where id = $1 and status = 'active'",
    [productId],
  );
  return rows[0]?.brand ?? null;
}

async function familyIdOf(db: CatalogDb, productId: string): Promise<string | null> {
  const { rows } = await db.query<{ family_id: string | null }>(
    "select family_id from products where id = $1",
    [productId],
  );
  return rows[0]?.family_id ?? null;
}

/**
 * Attach identities to an alias-resolved product. A VARIANT row (family_id
 * set) never owns the family's title-derived model code — attaching it would
 * adopt the head product and undo the variant split. GTIN/MPN/part numbers
 * still attach (they are the variant's own identity).
 */
async function attachAliasProductIdentities(
  db: CatalogDb,
  productId: string,
  retailerId: string,
  identities: MatchIdentity[],
  attrs: MatchAttributes,
  rebuildVersion: number | null | undefined,
): Promise<string> {
  const familyId = await familyIdOf(db, productId);
  const attachable =
    familyId === null
      ? identities
      : identities.filter((identity) => !(identity.scope === "global" && identity.kind === "model"));
  return attachIdentities(db, productId, retailerId, attachable, attrs, rebuildVersion);
}

/**
 * A colourway difference on an already-resolved head product is a VARIANT,
 * not the same SKU: keep the new product row and link it to the family head,
 * so prices are compared only inside a variant and the card can offer a
 * selector. The decision is recorded on the row; the rules decided it, so it
 * is not queued for a human.
 */
async function linkVariant(
  db: CatalogDb,
  options: ResolveOptions,
  raw: RawProduct,
  attrs: MatchAttributes,
  categoryId: string | null,
  identities: MatchIdentity[],
  headId: string,
  forceAlias = false,
): Promise<ResolveOutcome> {
  // REEA-1890 — a variant may only join a family whose model head it shares.
  // An alias or an identity can point at a row whose family was chained onto
  // an unrelated model, and linking would keep that wrong family alive.
  const headTitle = await productTitleOf(db, headId);
  const headAttrs = headTitle
    ? matchAttributes(headTitle, (await productBrandOf(db, headId)) ?? undefined)
    : null;
  const familyId = headAttrs !== null && sameFamily(attrs, headAttrs) ? (await familyIdOf(db, headId)) ?? headId : null;
  // The title-derived model code names the FAMILY and is already owned by the
  // head product; attaching it to the variant would adopt the head's row.
  // GTIN/MPN/part numbers still attach (they are the variant's own identity).
  const variantIdentities = identities.filter(
    (identity) => !(identity.scope === "global" && identity.kind === "model"),
  );
  const created = await createAndAttach(db, options, raw, attrs, categoryId, familyId, variantIdentities);
  await writeAlias(
    db,
    "title",
    raw.title,
    titleAliasKey(raw.title),
    created.productId,
    0.85,
    "matcher",
    forceAlias,
  );
  return {
    productId: created.productId,
    created: created.created,
    matched: created.matched,
    via: "attributes",
    reviewQueued: false,
    familyId,
  };
}

/**
 * Resolve one ingested item to its catalog product. Returns the product id and
 * how it was decided; every undecidable join is queued for review.
 */
export async function resolveCatalogProduct(
  db: CatalogDb,
  options: ResolveOptions,
  raw: RawProduct,
): Promise<ResolveOutcome> {
  const adjudicator = options.adjudicator === undefined ? createLocalAdjudicator() : options.adjudicator;
  const identities = extractIdentities(raw);
  // REEA-1891 — a Shopify variant's storage/colour is a structured attribute,
  // not part of the retailer's product title. Fold it into the title the
  // matcher and the alias table read, so the 256 GB variant cannot land on the
  // 512 GB card. The product's display title still comes from the retailer title.
  const matchTitle = variantMatchTitle(raw);
  const matchRaw: RawProduct = matchTitle === raw.title ? raw : { ...raw, title: matchTitle };
  const attrs = matchAttributes(matchRaw.title, matchRaw.brand);
  const categoryId = await resolveCategory(db, raw.categorySlug);
  let aliasBlocked = false;

  // 1. A GTIN/MPN/part number is the sellable SKU itself: it decides, no
  //    title/attribute question. A title-derived MODEL code names a family, so
  //    it is handled after the variant check below.
  const byIdentity = await findProductByIdentity(db, identities, options.rebuildVersion ?? null);
  if (byIdentity && byIdentity.kind !== "model") {
    const ownerTitle = await productTitleOf(db, byIdentity.productId);
    const ownerAttrs = ownerTitle
      ? matchAttributes(ownerTitle, (await productBrandOf(db, byIdentity.productId)) ?? undefined)
      : null;
    // The ticket's rule outranks identity for a HARD variant axis: a shared
    // barcode whose title states another capacity/storage/screen/pack/bundle
    // is a different sellable unit. Split it into a family variant instead of
    // folding it into the owner (a 8 kg and an 18 kg listing that print the
    // same model code must not share one card).
    const axisConflict = ownerAttrs !== null && variantAxesConflict(attrs.axes, ownerAttrs.axes);
    if (!axisConflict) {
      const owner = await attachIdentities(
        db, byIdentity.productId, options.retailerId, identities, attrs, options.rebuildVersion ?? null,
      );
      await writeAlias(db, "title", matchRaw.title, titleAliasKey(matchRaw.title), owner, 0.99, "matcher", aliasBlocked);
      const reviewQueued = false;
      return { productId: owner, created: false, matched: true, via: "identity", reviewQueued, familyId: null };
    }
  }

  // 2. A title spelling already decided — unless this item states a different
  //    global identity, the decided product is a different VARIANT of the same
  //    family (the old catalog merged colourways; a re-ingest must split them,
  //    not keep the merged row), a hard axis disagrees (a stale alias must not
  //    keep a 7 kg listing on an 8 kg card), or the spelling fails a join guard.
  const byAlias = await findProductByAlias(db, matchRaw.title, options);
  if (byAlias) {
    const aliasIdentities = await globalIdentitiesOf(db, [byAlias]);
    const aliasTitle = await productTitleOf(db, byAlias);
    if (aliasTitle) {
      const aliasAttrs = matchAttributes(aliasTitle, (await productBrandOf(db, byAlias)) ?? undefined);
      if (joinBlock({ title: matchRaw.title }, { title: aliasTitle }) !== null) {
        aliasBlocked = true;
      } else if (variantAxesConflict(attrs.axes, aliasAttrs.axes)) {
        aliasBlocked = true;
      } else if (!identityConflict(identities, aliasIdentities.get(byAlias) ?? [])) {
        if (!sameSkuForCatalog(attrs, aliasAttrs)) {
          return linkVariant(db, options, matchRaw, attrs, categoryId, identities, byAlias, true);
        }
        const owner = await attachAliasProductIdentities(
          db, byAlias, options.retailerId, identities, attrs, options.rebuildVersion ?? null,
        );
        const reviewQueued = false;
        return { productId: owner, created: false, matched: true, via: "alias", reviewQueued, familyId: null };
      }
    }
  }

  // 3. A title-derived model code: same model, different colour is a variant
  //    of that family, not the head row. A shared spec code is not identity
  //    when the families disagree ("AC1200" is a speed class) or a hard axis
  //    differs (8 kg is not the 9 kg sibling).
  if (byIdentity && byIdentity.kind === "model") {
    const headTitle = await productTitleOf(db, byIdentity.productId);
    if (headTitle) {
      const headAttrs = matchAttributes(headTitle, (await productBrandOf(db, byIdentity.productId)) ?? undefined);
      if (joinBlock({ title: matchRaw.title }, { title: headTitle }) === null) {
        if (!sameSkuForCatalog(attrs, headAttrs)) {
          return linkVariant(db, options, matchRaw, attrs, categoryId, identities, byIdentity.productId);
        }
        const owner = await attachIdentities(
          db, byIdentity.productId, options.retailerId, identities, attrs, options.rebuildVersion ?? null,
        );
        await writeAlias(db, "title", matchRaw.title, titleAliasKey(matchRaw.title), owner, 0.99, "matcher", aliasBlocked);
        const reviewQueued = false;
        return { productId: owner, created: false, matched: true, via: "identity", reviewQueued, familyId: null };
      }
    }
  }

  // 4. Attributes, through the join guards and the identity-conflict guard.
  const perfume = perfumeOf(attrs.title);
  const rows = await candidateRows(db, attrs, options);
  const storedIdentities = await globalIdentitiesOf(
    db,
    rows.map((row) => row.id),
  );
  const mergeCandidates: { row: CandidateRow; attrs: MatchAttributes; score: number }[] = [];
  const familyCandidates: { row: CandidateRow; attrs: MatchAttributes; score: number }[] = [];
  const conflictCandidates: { row: CandidateRow; attrs: MatchAttributes; score: number }[] = [];
  for (const row of rows) {
    const candidateAttrs = matchAttributes(row.title_en, row.brand ?? undefined);
    const candidatePerfume = perfumeOf(candidateAttrs.title);
    const stored = storedIdentities.get(row.id) ?? [];
    // A GTIN disagreement is always decisive. An MPN/part-number disagreement
    // is decisive too, unless both titles state a size or pack axis and agree
    // on it: then the code difference is a regional/retailer suffix.
    if (identityConflictBlocks(identities, stored, attrs, candidateAttrs)) {
      conflictCandidates.push({ row, attrs: candidateAttrs, score: 0 });
      continue;
    }
    if (row.title_en.trim().toLowerCase() === matchRaw.title.trim().toLowerCase()) {
      mergeCandidates.push({ row, attrs: candidateAttrs, score: 99 });
      continue;
    }
    const block = joinBlock({ title: matchRaw.title }, { title: row.title_en });
    // A fragrance's model line is prose ("Eau de Toilette" vs "EDT"), so the
    // model-family guard would refuse every twin; the fragrance rule below
    // owns that decision.
    if (block !== null && !(block === "model-family" && perfume !== null && candidatePerfume !== null)) continue;
    if (sameSkuForCatalog(attrs, candidateAttrs)) {
      mergeCandidates.push({ row, attrs: candidateAttrs, score: identityScore(attrs, candidateAttrs) });
    } else if (
      attrs.consumableCategories.length > 0 &&
      candidateAttrs.consumableCategories.length > 0 &&
      consumableMergeCompatible(attrs.title, candidateAttrs.title) &&
      sameConsumableWords(attrs.title, candidateAttrs.title)
    ) {
      // REEA-1898 — a grocery/pharmacy shelf has no model line; the brand
      // anchor, the pack size and the identity words are the whole rule.
      mergeCandidates.push({ row, attrs: candidateAttrs, score: identityScore(attrs, candidateAttrs) });
    } else if (perfume !== null && candidatePerfume !== null && samePerfume(perfume, candidatePerfume)) {
      mergeCandidates.push({ row, attrs: candidateAttrs, score: identityScore(attrs, candidateAttrs) });
    } else if (isVariantOf(attrs, candidateAttrs)) {
      familyCandidates.push({ row, attrs: candidateAttrs, score: identityScore(attrs, candidateAttrs) });
    }
  }
  mergeCandidates.sort((a, b) => b.score - a.score);
  familyCandidates.sort((a, b) => b.score - a.score);

  const finishJoin = async (
    candidate: { row: CandidateRow; attrs: MatchAttributes },
    via: ResolveVia,
    confidence: number,
    familyId: string | null,
    forceAlias = false,
  ): Promise<ResolveOutcome> => {
    const owner = await attachIdentities(
      db, candidate.row.id, options.retailerId, identities, attrs, options.rebuildVersion ?? null,
    );
    await writeAlias(db, "title", matchRaw.title, titleAliasKey(matchRaw.title), owner, confidence, "matcher", forceAlias);
    let reviewQueued = false;
    if (confidence < 0.8) {
      await enqueueReview(db, {
        kind: "join",
        productId: owner,
        candidateProductId: candidate.row.id,
        retailerId: options.retailerId,
        runId: options.runId,
        title: matchRaw.title,
        candidateTitle: candidate.row.title_en,
        confidence,
        reason: "attribute-only join with no exact model line",
        evidence: { fields: attrs.fields, candidateFields: candidate.attrs.fields },
      });
      reviewQueued = true;
    }
    
    return {
      productId: owner,
      created: false,
      matched: true,
      via,
      reviewQueued,
      familyId,
    };
  };

  // 4b. LLM adjudication only when the attribute gate cannot decide alone.
  if (mergeCandidates.length > 0) {
    const best = mergeCandidates[0];
    if (best.score >= 99 || mergeCandidates.length === 1) {
      return finishJoin(best, "attributes", joinConfidence(attrs, best.attrs), null, aliasBlocked);
    }
    // Several products would fold: ask the model, or queue the pair.
    if (adjudicator) {
      for (const candidate of mergeCandidates.slice(0, 3)) {
        const cached = await findPairDecision(db, matchRaw.title, candidate.row.title_en, options);
        const result = cached
          ? { decision: "same_product" as const, confidence: 0.9, reason: "cached adjudication" }
          : await adjudicator.decide({
              aTitle: matchRaw.title,
              bTitle: candidate.row.title_en,
              aAttributes: { ...attrs.fields },
              bAttributes: { ...candidate.attrs.fields },
              category: raw.categorySlug ?? attrs.deviceCategory,
            });
        if (!result) continue;
        if (result.decision === "same_product" && result.confidence >= 0.6) {
          const outcome = await finishJoin(candidate, "llm", result.confidence, null, aliasBlocked);
          await writeAlias(
            db, "llm", pairCacheKey(matchRaw.title, candidate.row.title_en),
            pairCacheKey(matchRaw.title, candidate.row.title_en), outcome.productId, result.confidence, "llm",
          );
          return outcome;
        }
        if (result.decision === "variant_of" && result.confidence >= 0.6) {
          // REEA-1890 — the model may call a pair a variant, but a variant may
          // only join a family whose model head it shares. Otherwise the row
          // would chain onto an unrelated family.
          const familyId = sameFamily(attrs, candidate.attrs)
            ? candidate.row.family_id ?? candidate.row.id
            : null;
          const created = await createAndAttach(db, options, matchRaw, attrs, categoryId, familyId, identities);
          await writeAlias(db, "title", matchRaw.title, titleAliasKey(matchRaw.title), created.productId, result.confidence, "llm", aliasBlocked);
          return {
            productId: created.productId,
            created: created.created,
            matched: created.matched,
            via: "llm",
            reviewQueued: false,
            familyId,
          };
        }
      }
    }
    // No model, or the model refused every candidate: keep the new product and
    // let a human decide the pair only when the titles themselves would join.
    const created = await createAndAttach(db, options, matchRaw, attrs, categoryId, null, identities);
    const productId = created.productId;
    await writeAlias(db, "title", matchRaw.title, titleAliasKey(matchRaw.title), productId, 0.6, "matcher", aliasBlocked);
    await enqueueReview(db, {
      kind: "conflict",
      productId,
      candidateProductId: mergeCandidates[0].row.id,
      retailerId: options.retailerId,
      runId: options.runId,
      title: matchRaw.title,
      candidateTitle: mergeCandidates[0].row.title_en,
      confidence: null,
      reason: adjudicator
        ? "adjudication did not accept any candidate"
        : "several candidates would fold; no adjudicator configured",
      evidence: { candidates: mergeCandidates.slice(0, 5).map((candidate) => candidate.row.title_en) },
    });
    return { productId, created: created.created, matched: created.matched, via: "created", reviewQueued: true, familyId: null };
  }

  // 5. No merge: a colourway joins the family, otherwise a new product. An
  //    identity disagreement that blocks an otherwise-clean join is a
  //    decision for a human; a rule-decided separate product is not.
  const queueConflict = async (productId: string): Promise<boolean> => {
    const other = conflictCandidates.find(
      (candidate) =>
        joinBlock({ title: matchRaw.title }, { title: candidate.row.title_en }) === null &&
        sameSkuForCatalog(attrs, candidate.attrs),
    );
    if (!other) return false;
    await enqueueReview(db, {
      kind: "conflict",
      productId,
      candidateProductId: other.row.id,
      retailerId: options.retailerId,
      runId: options.runId,
      title: matchRaw.title,
      candidateTitle: other.row.title_en,
      confidence: null,
      reason: "stored identity disagrees with this listing, but the titles agree",
      evidence: {
        // The rules decided to keep these rows apart (a GTIN conflict, or an
        // MPN conflict without a stated size/pack axis). The queue records the
        // evidence; the repair lane may close it as "rejected = kept apart".
        ruleDecided: true,
        incomingIdentities: identities.filter((identity) => identity.scope === "global"),
        candidateIdentities: storedIdentities.get(other.row.id) ?? [],
        candidateTitle: other.row.title_en,
      },
    });
    return true;
  };

  if (familyCandidates.length > 0) {
    const family = familyCandidates[0];
    const familyId = family.row.family_id ?? family.row.id;
    const created = await createAndAttach(db, options, matchRaw, attrs, categoryId, familyId, identities);
    await writeAlias(db, "title", matchRaw.title, titleAliasKey(matchRaw.title), created.productId, 0.85, "matcher", aliasBlocked);
    const reviewQueued = await queueConflict(created.productId);
    return { productId: created.productId, created: created.created, matched: created.matched, via: "attributes", reviewQueued, familyId };
  }

  const created = await createAndAttach(db, options, matchRaw, attrs, categoryId, null, identities);
  const productId = created.productId;
  await writeAlias(db, "title", matchRaw.title, titleAliasKey(matchRaw.title), productId, 0.9, "matcher", aliasBlocked);
  let reviewQueued = await queueConflict(productId);
  const brandName = raw.brand ? matchableTitle(raw.brand) : "";
  if (brandName && attrs.deviceCategory !== null && !isKnownBrand(brandName)) {
    await enqueueReview(db, {
      kind: "new_brand",
      productId,
      retailerId: options.retailerId,
      runId: options.runId,
      title: matchRaw.title,
      confidence: null,
      reason: `new device brand not in the matching vocabulary: ${raw.brand}`,
      evidence: { brand: raw.brand, normalizedBrand: brandName, deviceCategory: attrs.deviceCategory },
    });
    reviewQueued = true;
  }
  return { productId, created: created.created, matched: created.matched, via: "created", reviewQueued, familyId: null };
}
