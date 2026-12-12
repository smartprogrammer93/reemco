/**
 * REEA-1890 — the resumable split repair.
 *
 * The v14 join gate keeps a single can off a 6-pack card, a bottle off its
 * three-piece gift set and Lightning AirPods off the USB-C card. The catalog
 * still holds the rows the old gate merged, so this pass walks the flagged
 * products only (never a re-resolution), splits the offers that cannot be one
 * sellable unit into their own products, and persists a cursor and a version
 * so a worker restart resumes instead of redoing the work.
 *
 * What counts as a wrong merge here:
 *  - two stated values of one variant axis (capacity, storage, model, screen,
 *    pack, bundle, job, counted features, vendor, stage, connectivity,
 *    edition, shade, family, form, network, OS, CPU, denomination, set, transmitter count);
 *  - a stated pack on some offers and none on others when the price ratio is
 *    off (> 1.6x): a 6-pack at 5.7x the single can is not one product;
 *  - a stated connector or generation on some offers and none on others: the
 *    gate refuses those joins, so the legacy row is split;
 *  - offers more than 2x apart with no global GTIN or model identity to prove
 *    they are the same trade item.
 *
 * Idempotent: a clean product makes it a no-op, and the version marker stops
 * a completed pass from running again.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import type { RawProduct } from "@/lib/retailers/types";
import { axesOf, matchAttributes, sameFamily, titleLineCompatible } from "@/lib/match/attributes";
import { createProduct, writeAlias } from "@/lib/match/resolve";
import { titleAliasKey } from "@/lib/match/normalize";
import { MATCHER_VERSION } from "@/lib/match/rematch";

const REPAIR_STATE_ID = "axis-repair";
/** Bump when the axis rules change in a way that must re-read the stored
 *  offers. Deliberately independent of MATCHER_VERSION: a rules fix re-stamps
 *  the offer evidence and re-splits the rows, but the catalog itself is
 *  already resolved and must not be rebuilt for it. */
export const REPAIR_RULES_VERSION = 3;
const ZERO_UUID = "00000000-0000-0000-0000-000000000000";
/** Products per batch: small enough to finish inside a deploy's patience. */
const BATCH = 500;

/** True while the current matcher version is mid-pass (pre-swap). A repair
 *  run then would split rows the swap is about to rebuild, and its version
 *  marker would block the post-swap run. */
export async function catalogIsSwapping(db: CatalogDb): Promise<boolean> {
  const { rows } = await db.query<{ version: number; report: { status?: string } | null }>(
    "select version, report from matcher_state where id = 'catalog'",
  );
  return rows[0]?.version === MATCHER_VERSION && rows[0]?.report?.status === "running";
}

export interface RepairOptions {
  log?: (message: string, data?: Record<string, unknown>) => void;
  signal?: AbortSignal;
  /** Set by the swap itself: the repair then runs even though the matcher
   *  state still says the pass is running (it is written after the repair). */
  postSwap?: boolean;
}

export interface RepairResult {
  scanned: number;
  products: number;
  moved: number;
  skipped: number;
  done: boolean;
}

/** The progress marker for `/api/catalog/stats`: a long repair is visible
 *  while it runs instead of looking stuck. */
export async function repairState(
  db: CatalogDb,
): Promise<{ version: number; scanned: number; moved: number; done: boolean } | null> {
  const { rows } = await db.query<{
    version: number;
    report: { scanned?: number; moved?: number; cursor?: string } | null;
  }>("select version, report from matcher_state where id = $1", [REPAIR_STATE_ID]);
  const row = rows[0];
  if (!row) return null;
  return {
    version: row.version,
    scanned: row.report?.scanned ?? 0,
    moved: row.report?.moved ?? 0,
    done: row.version >= REPAIR_RULES_VERSION,
  };
}

interface OfferAxisRow {
  id: string;
  retailer_id: string;
  external_id: string;
  axes: Record<string, unknown>;
  title: string;
}

/** The sellable axes a split groups by, without the stored family string: the
 *  offer's own line words decide the family, and a brand-omitted spelling must
 *  not fork one product. */
function lineTuple(axes: Record<string, unknown>): string {
  return [
    "capacity", "storage", "model", "screen", "pack", "bundle", "job", "count",
    "vendor", "stage", "connectivity", "edition", "shade", "form",
    "connector", "network", "os", "cpu", "generation", "set", "denomination",
    "transmitters",
  ]
    .map((key) => String(axes[key] ?? ""))
    .join("|");
}

/** The payload a stored raw offer was resolved from. */
export function rawFromPayload(payload: unknown): RawProduct | null {
  if (typeof payload !== "object" || payload === null) return null;
  const record = payload as Record<string, unknown>;
  const title = typeof record.title === "string" ? record.title.trim() : "";
  const externalId = typeof record.externalId === "string" ? record.externalId : "";
  const sourceUrl = typeof record.sourceUrl === "string" ? record.sourceUrl : "";
  const priceKwd = typeof record.priceKwd === "string" ? record.priceKwd : "";
  if (!title || !externalId || !sourceUrl || !priceKwd) return null;
  const fetchedAt =
    typeof record.fetchedAt === "string" || record.fetchedAt instanceof Date
      ? new Date(record.fetchedAt)
      : new Date();
  return {
    ...(record as unknown as RawProduct),
    title,
    brand: typeof record.brand === "string" ? record.brand : undefined,
    categorySlug: typeof record.categorySlug === "string" ? record.categorySlug : undefined,
    attributes:
      typeof record.attributes === "object" && record.attributes !== null
        ? (record.attributes as Record<string, string>)
        : {},
    externalId,
    sourceUrl,
    priceKwd,
    fetchedAt,
    identities: Array.isArray(record.identities)
      ? (record.identities as unknown[]).filter(
          (value): value is RawProduct["identities"][number] =>
            typeof value === "object" &&
            value !== null &&
            typeof (value as { kind?: unknown }).kind === "string" &&
            typeof (value as { value?: unknown }).value === "string",
        )
      : [],
    imageUrls: Array.isArray(record.imageUrls)
      ? (record.imageUrls as unknown[]).filter(
          (value): value is string => typeof value === "string" && value.length > 0,
        )
      : [],
    inStock: record.inStock === true,
  };
}

/**
 * The products in this batch that hold offers the gate would not join. The
 * aggregation runs over one id-batch, so the pass is a linear product walk
 * with a cheap index lookup, not a repeated catalog-wide aggregate.
 */
const FLAGGED_SQL = `
  select o.product_id
    from offers o
   where o.product_id = any($1::uuid[])
   group by o.product_id
  having count(distinct nullif(o.axes->>'capacity', '')) > 1
      or count(distinct nullif(o.axes->>'storage', '')) > 1
      or count(distinct nullif(o.axes->>'model', '')) > 1
      or count(distinct nullif(o.axes->>'screen', '')) > 1
      or count(distinct nullif(o.axes->>'pack', '')) > 1
      or count(distinct (o.axes->>'bundle')) > 1
      or count(distinct nullif(o.axes->>'job', '')) > 1
      or count(distinct nullif(o.axes->>'count', '')) > 1
      or count(distinct nullif(o.axes->>'vendor', '')) > 1
      or count(distinct nullif(o.axes->>'stage', '')) > 1
      or count(distinct nullif(o.axes->>'connectivity', '')) > 1
      or count(distinct nullif(o.axes->>'edition', '')) > 1
      or count(distinct nullif(o.axes->>'shade', '')) > 1
      or count(distinct nullif(o.axes->>'family', '')) > 1
      or count(distinct nullif(o.axes->>'form', '')) > 1
      or count(distinct nullif(o.axes->>'network', '')) > 1
      or count(distinct nullif(o.axes->>'os', '')) > 1
      or count(distinct nullif(o.axes->>'cpu', '')) > 1
      or count(distinct nullif(o.axes->>'denomination', '')) > 1
      or count(distinct nullif(o.axes->>'transmitters', '')) > 1
      or count(distinct (o.axes->>'set')) > 1
      or (count(*) filter (where nullif(o.axes->>'pack', '') is not null) > 0
          and count(*) filter (where nullif(o.axes->>'pack', '') is null) > 0
          and max(o.price_kwd) filter (where o.price_available)
              > 1.6 * min(o.price_kwd) filter (where o.price_available))
      or (count(*) filter (where nullif(o.axes->>'connector', '') is not null) > 0
          and count(*) filter (where nullif(o.axes->>'connector', '') is null) > 0)
      or (count(*) filter (where nullif(o.axes->>'generation', '') is not null) > 0
          and count(*) filter (where nullif(o.axes->>'generation', '') is null) > 0)
      or (max(o.price_kwd) filter (where o.price_available)
            > 2 * min(o.price_kwd) filter (where o.price_available)
          and not exists (
            select 1 from product_identities pi
             where pi.product_id = o.product_id
               and pi.retailer_id is null
               and pi.kind in ('gtin', 'model')))
`;

/**
 * Split the flagged products' offers into one product per sellable tuple.
 * Resumable: the cursor and the counters are committed every batch, and only
 * a completed pass marks the matcher version. Returns the counters even when
 * a deploy stops it between batches.
 */
export async function repairSplitMerges(
  db: CatalogDb,
  options: RepairOptions = {},
): Promise<RepairResult> {
  const log = options.log ?? (() => {});
  if (!options.postSwap && (await catalogIsSwapping(db))) {
    return { scanned: 0, products: 0, moved: 0, skipped: 0, done: false };
  }
  // REEA-1890 — repair the family links first: a split hands the new product
  // the owner's family, so a wrong family would spread to the new row. The
  // family pass has its own marker and is a no-op once it has run.
  await repairFamilies(db, options);
  const { rows: marker } = await db.query<{
    version: number;
    report: { cursor?: string; scanned?: number; products?: number; moved?: number; skipped?: number } | null;
  }>("select version, report from matcher_state where id = $1", [REPAIR_STATE_ID]);
  if ((marker[0]?.version ?? 0) >= REPAIR_RULES_VERSION) {
    return { scanned: 0, products: 0, moved: 0, skipped: 0, done: true };
  }
  let cursor = marker[0]?.report?.cursor ?? ZERO_UUID;
  let scanned = marker[0]?.report?.scanned ?? 0;
  let products = marker[0]?.report?.products ?? 0;
  let moved = marker[0]?.report?.moved ?? 0;
  let skipped = marker[0]?.report?.skipped ?? 0;
  let done = false;

  const persist = async (): Promise<void> => {
    await db.query(
      `insert into matcher_state (id, version, ran_at, report)
       values ($1, 0, now(), $2::jsonb)
       on conflict (id) do update
         set version = 0, ran_at = now(), report = excluded.report`,
      [REPAIR_STATE_ID, JSON.stringify({ cursor, scanned, products, moved, skipped })],
    );
  };

  for (;;) {
    if (options.signal?.aborted) break;
    // Walk products by id: a linear product index scan, not a catalog-wide
    // offers aggregate repeated for every round.
    const { rows: batch } = await db.query<{ id: string }>(
      `select id from products
        where status = 'active' and id > $1::uuid
        order by id limit $2`,
      [cursor, BATCH],
    );
    if (batch.length === 0) {
      done = true;
      break;
    }
    cursor = batch[batch.length - 1].id;
    scanned += batch.length;
    const ids = batch.map((row) => row.id);
    const { rows: flagged } = await db.query<{ product_id: string }>(FLAGGED_SQL, [ids]);
    for (const { product_id } of flagged) {
      const split = await splitProduct(db, product_id);
      products += split.products;
      moved += split.moved;
      skipped += split.skipped;
    }
    if (scanned % 10000 < BATCH) {
      await persist();
      log("axis-repair", { scanned, products, moved, skipped });
    }
  }
  if (done) {
    await db.query(
      `insert into matcher_state (id, version, ran_at, report)
       values ($1, $2, now(), $3::jsonb)
       on conflict (id) do update
         set version = excluded.version, ran_at = now(), report = excluded.report`,
      [REPAIR_STATE_ID, REPAIR_RULES_VERSION, JSON.stringify({ scanned, products, moved, skipped })],
    );
    log("axis-repair-done", { scanned, products, moved, skipped });
  }
  return { scanned, products, moved, skipped, done };
}

/** Split one product's offers by the tuple their own titles state. The group
 *  the card's own title states stays on the row; every other group becomes its
 *  own product linked to the same family. */
async function splitProduct(
  db: CatalogDb,
  productId: string,
): Promise<{ products: number; moved: number; skipped: number }> {
  const { rows: offers } = await db.query<OfferAxisRow>(
    `select o.id, o.retailer_id, o.external_id, o.axes,
            (select ro.payload->>'title'
               from raw_offers ro
              where ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
              order by ro.fetched_at desc limit 1) as title
       from offers o where o.product_id = $1`,
    [productId],
  );
  if (offers.length < 2) return { products: 0, moved: 0, skipped: 0 };
  // Group by the sellable axes AND the line words the offer's own title
  // names. Equal axes are not enough: a brand-only family ("Bayara") folded
  // "Black Seed" and "Black Eye Beans" onto one card, and their prices were
  // the only evidence left. The line check keeps a brand-omitted twin
  // ("Black Seed") with the branded spelling.
  const groups: OfferAxisRow[][] = [];
  for (const offer of offers) {
    const tuple = lineTuple(offer.axes);
    const target = groups.find(
      (group) => lineTuple(group[0].axes) === tuple && titleLineCompatible(group[0].title, offer.title ?? ""),
    );
    if (target) target.push(offer);
    else groups.push([offer]);
  }
  if (groups.length < 2) return { products: 0, moved: 0, skipped: 0 };

  const { rows: owner } = await db.query<{
    family_id: string | null;
    category_id: string | null;
    title_en: string;
    brand: string | null;
  }>(
    `select family_id, category_id, title_en, brand from products where id = $1`,
    [productId],
  );
  const categoryId = owner[0]?.category_id ?? null;
  // Keep the tuple the card's own title states on the row. A row titled
  // "3 compartments" must keep the 3-compartment offers, not whichever group
  // happened to be largest; a generic title keeps the largest group.
  const ownerAxes = owner[0] ? axesOf(owner[0].title_en, owner[0].brand ?? undefined) : {};
  const ownerAttrs = owner[0]
    ? matchAttributes(owner[0].title_en, owner[0].brand ?? undefined)
    : null;
  const ownerTuple = lineTuple(ownerAxes);
  const ordered = [...groups].sort((a, b) => b.length - a.length);
  let keep = groups.find(
    (group) =>
      lineTuple(group[0].axes) === ownerTuple && titleLineCompatible(group[0].title, owner[0]?.title_en ?? ""),
  );
  const ownerJob = String(ownerAxes.job ?? "");
  if (!keep && ownerJob !== "") {
    const jobMatches = ordered.filter((group) => String(group[0]?.axes.job ?? "") === ownerJob);
    if (jobMatches.length === 1) keep = jobMatches[0];
  }
  if (!keep) keep = ordered[0];

  let products = 0;
  let moved = 0;
  let skipped = 0;
  for (const list of ordered.filter((group) => group !== keep)) {
    const first = list[0];
    const raws = new Map<string, { retailerId: string; raw: RawProduct }>();
    for (const offer of list) {
      const { rows: rawRows } = await db.query<{ payload: unknown }>(
        `select payload from raw_offers where retailer_id = $1 and external_id = $2
          order by fetched_at desc limit 1`,
        [offer.retailer_id, offer.external_id],
      );
      const raw = rawFromPayload(rawRows[0]?.payload);
      if (raw) raws.set(offer.id, { retailerId: offer.retailer_id, raw });
    }
    const firstRaw = raws.get(first.id)?.raw;
    if (!firstRaw) {
      skipped += list.length;
      continue;
    }
    const attrs = matchAttributes(firstRaw.title, firstRaw.brand);
    // REEA-1890 — a split only links its new row to the owner's family when it
    // shares the owner's model head; otherwise the split would spread a wrong
    // family to the new product.
    const splitFamilyId =
      ownerAttrs !== null && sameFamily(attrs, ownerAttrs) ? owner[0]?.family_id ?? productId : null;
    const created = await createProduct(
      db,
      first.retailer_id,
      firstRaw,
      attrs,
      categoryId,
      splitFamilyId,
      MATCHER_VERSION,
    );
    await db.query(
      `update offers set product_id = $1, axes = $2::jsonb, updated_at = now()
        where id = any($3::uuid[])`,
      [created, JSON.stringify(axesOf(firstRaw.title, firstRaw.brand)), list.map((offer) => offer.id)],
    );
    // The image rows were created against the old product, so a split moves
    // them with the offers: the PDP photo belongs to the product the offer
    // now names, not to the row it left.
    for (const { retailerId, raw } of raws.values()) {
      const urls = [...new Set(raw.imageUrls)];
      if (urls.length === 0) continue;
      await db.query(
        `delete from images i
          using images t
          where i.product_id = $1 and t.product_id = $2
            and i.retailer_id = t.retailer_id and i.source_url = t.source_url
            and i.retailer_id = $3 and i.source_url = any($4::text[])`,
        [productId, created, retailerId, urls],
      );
      await db.query(
        `update images set product_id = $1
          where product_id = $2 and retailer_id = $3 and source_url = any($4::text[])`,
        [created, productId, retailerId, urls],
      );
    }
    await writeAlias(db, "title", firstRaw.title, titleAliasKey(firstRaw.title), created, 0.9, "matcher", true);
    moved += list.length;
    products += 1;
  }
  return { products, moved, skipped };
}

/** The family repair's own marker: it repairs the stored links once, not once
 *  per matcher version, so a re-resolution is free to rebuild families. */
const FAMILY_STATE_ID = "family-repair";
const FAMILY_REPAIR_VERSION = 1;

/**
 * REEA-1890 — repair the stored families.
 *
 * A family head that was archived left its members pointing at a dead row
 * (330 products), and a variant that chained onto an unrelated model left one
 * family holding a Motorola, a Samsung and a hair dryer (1,013 families). The
 * pass promotes an active member of an orphaned family to head, then clears
 * every member whose family key does not match the head's, and dissolves a
 * family whose head states no family key (brand + colour only). Idempotent: a
 * clean catalog changes nothing.
 */
export async function repairFamilies(
  db: CatalogDb,
  options: RepairOptions = {},
): Promise<{ orphaned: number; cleared: number; done: boolean }> {
  const log = options.log ?? (() => {});
  const { rows: marker } = await db.query<{ version: number }>(
    "select version from matcher_state where id = $1",
    [FAMILY_STATE_ID],
  );
  if ((marker[0]?.version ?? 0) >= FAMILY_REPAIR_VERSION) {
    return { orphaned: 0, cleared: 0, done: true };
  }
  // 1. A family whose head is archived: promote an active member with the most
  //    family evidence to head, re-point the members that share its key, and
  //    clear the rest.
  const promoted = await db.query(
    `with heads as (
       select distinct on (p.family_id)
              p.family_id as old_head, p.id as new_head, p.family_key as head_key
         from products p
         join products h on h.id = p.family_id
        where p.status = 'active' and h.status <> 'active'
        order by p.family_id, (p.family_key is not null and p.family_key <> '') desc, p.id
     )
     update products p
        set family_id = case
              when p.id = heads.new_head then null
              when p.family_key is not distinct from heads.head_key then heads.new_head
              else null
            end
       from heads
      where p.family_id = heads.old_head and p.status = 'active'
     returning 1`,
  );
  // 2. A member whose family key differs from its active head's is not a
  //    variant of that head.
  const cleared = await db.query(
    `update products p
        set family_id = null
       from products h
      where p.family_id = h.id
        and p.status = 'active'
        and h.status = 'active'
        and p.family_key is distinct from h.family_key
     returning 1`,
  );
  // 3. A family head with no model evidence (brand + colour only) has no
  //    family to offer: dissolve it.
  const dissolved = await db.query(
    `update products p
        set family_id = null
       from products h
      where p.family_id = h.id
        and p.status = 'active'
        and (h.family_key is null or h.family_key = '')
     returning 1`,
  );
  await db.query(
    `insert into matcher_state (id, version, ran_at, report)
     values ($1, $2, now(), $3::jsonb)
     on conflict (id) do update
       set version = excluded.version, ran_at = now(), report = excluded.report`,
    [
      FAMILY_STATE_ID,
      FAMILY_REPAIR_VERSION,
      JSON.stringify({
        orphaned: promoted.rows.length,
        cleared: cleared.rows.length + dissolved.rows.length,
      }),
    ],
  );
  log("family-repair-done", {
    orphaned: promoted.rows.length,
    cleared: cleared.rows.length,
    dissolved: dissolved.rows.length,
  });
  return {
    orphaned: promoted.rows.length,
    cleared: cleared.rows.length + dissolved.rows.length,
    done: true,
  };
}

/** The family repair's progress marker for `/api/catalog/stats`. */
export async function familyRepairState(
  db: CatalogDb,
): Promise<{ version: number; orphaned: number; cleared: number; done: boolean } | null> {
  const { rows } = await db.query<{
    version: number;
    report: { orphaned?: number; cleared?: number } | null;
  }>("select version, report from matcher_state where id = $1", [FAMILY_STATE_ID]);
  const row = rows[0];
  if (!row) return null;
  return {
    version: row.version,
    orphaned: row.report?.orphaned ?? 0,
    cleared: row.report?.cleared ?? 0,
    done: row.version >= FAMILY_REPAIR_VERSION,
  };
}
