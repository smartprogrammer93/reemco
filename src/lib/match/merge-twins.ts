/**
 * REEA-1839 — title-agreement repair for the rows an identifier disagreement
 * kept apart.
 *
 * Criterion 2 allows a join when brand, model family and every variant axis
 * agree; the resolver now lets that title evidence outrank a regional barcode
 * or part number. That fixes new offers, but the rows the v6 rebuild already
 * stored stay split (the same PS5 at six stores, each colour of the iPhone at
 * seven). This pass joins those twins in place: it moves the smaller row's
 * offers, identities, images, aliases and alerts onto the owner and archives
 * the empty row. It is idempotent, and it never merges across a variant axis
 * or a colour — `sameSkuForCatalog` decides, exactly as the resolver does.
 *
 * REEA-1898 — two rows can also print the same brand and the same long model
 * number with different model lines ("Anker B2697KZ1" as "140W 4 Port Zolo"
 * and "Wall Charger 140W 4 Ports"). The pass groups those by that code as
 * well, through the same gate. Every merge is written to `match_merges` with
 * the matcher version and the offers it moved, so a later split can undo a
 * batch.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { carryImageProvenance } from "@/lib/catalog/image-provenance";
import {
  canonicalFields,
  canonicalTokens,
  consumableBrandOf,
  consumableFamilyIdentity,
  consumableIdentityWords,
  consumableCatalogJoin,
  isColourToken,
  isConsumableTitle,
} from "@/lib/ingest/canonical-product";
import { deviceCategoryOf } from "@/lib/ingest/category-guard";
import { titleProductClasses } from "@/lib/scope-gate";
import { matchAttributes, sameSkuForCatalog } from "./attributes";
import { axesEvidence, familySignatureOf } from "./variant";
import { joinBlock } from "./join-guard";
import { perfumeBlockKey, perfumeOf, samePerfume } from "./perfume";
import { rawFromPayload } from "./repair";
import { createProduct } from "./resolve";
import { parseSizePack } from "@/lib/catalog/pack";
import { identityConflict, identityConflictBlocks } from "./resolve";
import type { MatchIdentity, MatchIdentityKind } from "./identity";
import { MATCHER_VERSION } from "./version";
import { refreshProductStats } from "@/lib/catalog/product-stats";

export interface MergeTwinsOptions {
  log?: (message: string, data?: Record<string, unknown>) => void;
  signal?: AbortSignal;
}

interface TwinRow {
  id: string;
  title_en: string;
  brand: string | null;
  brand_norm: string | null;
  model_number: string | null;
  colour: string | null;
  capacity: string | null;
  storage: string | null;
  pack_size: string | null;
  family_key: string;
  offers: number;
  stores: number;
}

/** Move every row that references `orphanId` onto `ownerId`, then archive it.
 *  The moved offer ids and the matcher version are recorded in `match_merges`
 *  so a later split can put them back on the orphan. */
async function mergeProductRows(
  db: CatalogDb,
  ownerId: string,
  orphanId: string,
  orphanTitle: string,
  reason: string,
): Promise<number> {
  const { rows } = await db.query<{ id: string }>("select id from offers where product_id = $1", [
    orphanId,
  ]);
  const moved = rows.length;
  if (moved === 0) return 0;
  const offerIds = rows.map((row) => row.id);
  await db.transaction(async (tx) => {
    // Lock both rows first: a concurrent ingest that resolved to the orphan
    // serialises behind this transaction, and its post-write status re-check
    // then sees the archived row and re-resolves instead of leaving an offer
    // on a product no shopper can reach.
    await tx.query("select id from products where id = any($1::uuid[]) order by id for update", [
      [ownerId, orphanId],
    ]);
    await tx.query("update offers set product_id = $1, updated_at = now() where product_id = $2", [
      ownerId,
      orphanId,
    ]);
    await tx.query("update price_history set product_id = $1 where product_id = $2", [ownerId, orphanId]);
    // The unique keys below would reject a duplicate the two rows both hold;
    // drop the orphan's copy first, then move the rest. The photo dedupe is
    // per retailer: another retailer's row for the same URL on the owner is
    // not a duplicate of the orphan's row and must not delete it.
    await tx.query(
      `delete from images i
        where i.product_id = $2
          and exists (select 1 from images j
                       where j.product_id = $1 and j.source_url = i.source_url
                         and j.retailer_id = i.retailer_id)`,
      [ownerId, orphanId],
    );
    await tx.query("update images set product_id = $1 where product_id = $2", [ownerId, orphanId]);
    await tx.query(
      `delete from product_identities o
        where o.product_id = $2
          and exists (select 1 from product_identities k
                       where k.product_id = $1 and k.kind = o.kind and k.normalized = o.normalized
                         and k.retailer_id is not distinct from o.retailer_id)`,
      [ownerId, orphanId],
    );
    await tx.query("update product_identities set product_id = $1 where product_id = $2", [
      ownerId,
      orphanId,
    ]);
    await tx.query(
      `delete from aliases a
        where a.product_id = $2
          and exists (select 1 from aliases b
                       where b.product_id = $1 and b.kind = a.kind and b.normalized = a.normalized)`,
      [ownerId, orphanId],
    );
    await tx.query("update aliases set product_id = $1 where product_id = $2", [ownerId, orphanId]);
    await tx.query(
      `delete from alert_subscriptions a
        where a.product_id = $2
          and exists (select 1 from alert_subscriptions b
                       where b.product_id = $1 and b.email = a.email)`,
      [ownerId, orphanId],
    );
    await tx.query("update alert_subscriptions set product_id = $1 where product_id = $2", [
      ownerId,
      orphanId,
    ]);
    await tx.query("delete from product_stats where product_id = $1", [orphanId]);
    // A family head the orphan owned keeps its variants pointing at the owner.
    // Exclude the owner itself: when the owner was a variant of the orphan,
    // a plain update would set family_id = id (a self-loop).
    await tx.query("update products set family_id = $1 where family_id = $2 and id <> $1", [
      ownerId,
      orphanId,
    ]);
    await tx.query(
      `update products p set family_id = coalesce(p.family_id, o.family_id), updated_at = now()
         from products o
        where p.id = $1 and o.id = $2`,
      [ownerId, orphanId],
    );
    await tx.query("update products set status = 'archived', updated_at = now() where id = $1", [
      orphanId,
    ]);
    // The owner now holds the orphan's offers, so its aggregate (the store
    // count and the headline price the card reads) must be recomputed. The
    // orphan's row was deleted above; without this the card kept the owner's
    // pre-merge count and showed fewer stores than the product page.
    await refreshProductStats(tx, [ownerId]);
    await tx.query(
      `insert into match_merges
         (owner_product_id, orphan_product_id, orphan_title, offer_ids, matcher_version, reason, evidence)
       values ($1, $2, $3, $4::jsonb, $5, $6, $7::jsonb)
       on conflict (owner_product_id, orphan_product_id) where reverted_at is null do nothing`,
      [
        ownerId,
        orphanId,
        orphanTitle,
        JSON.stringify(offerIds),
        MATCHER_VERSION,
        reason,
        JSON.stringify({ offers: moved }),
      ],
    );
  });
  return moved;
}

/** REEA-1898 — one spelling of a consumable's sellable identity: the brand
 *  anchor, the product's identity words and the pack size. Two offers with
 *  different keys are different products ("Laban" is not "Milk"). */
/** The pack size a consumable title states, as one comparable spelling. */
function consumableSizeOf(title: string): string {
  const pack = parseSizePack(title);
  return pack ? `${pack.basis}:${Math.round(pack.total)}` : "";
}

export function consumableIdentityKey(title: string): string {
  const brand = consumableBrandOf(title);
  const words = consumableIdentityWords(title);
  if (brand === "" || !words || words.size === 0) return "";
  const pack = parseSizePack(title);
  const size = pack ? `${pack.basis}:${Math.round(pack.total)}` : "";
  return `${brand}|${[...words].sort().join(",")}|${size}`;
}

/**
 * REEA-1898 — split the consumable offers a legacy merge folded onto the wrong
 * card. The twin repair only merges; this is the split half. A row whose own
 * title states one consumable identity keeps the offers that match it, and
 * every other offer (by its own fetched title) becomes its own product linked
 * to the same family. Idempotent: a clean row is a no-op.
 */
export async function splitConsumableMixes(
  db: CatalogDb,
  options: MergeTwinsOptions = {},
): Promise<{ products: number; moved: number }> {
  const log = options.log ?? (() => {});
  // One read for every row that holds offers from two or more stores, with the
  // offers' own fetched payloads. The pass then decides in memory; a per-row
  // query made it too slow to finish between deploys.
  const { rows } = await db.query<{
    product_id: string;
    title_en: string;
    family_id: string | null;
    category_id: string | null;
    offer_id: string;
    retailer_id: string;
    external_id: string;
    payload: { title?: string } | null;
  }>(
    `select p.id as product_id, p.title_en, p.family_id, p.category_id,
            o.id as offer_id, o.retailer_id, o.external_id, ro.payload
       from products p
       join offers o on o.product_id = p.id
       left join raw_offers ro
         on ro.retailer_id = o.retailer_id and ro.external_id = o.external_id
      where p.status = 'active' and p.title_en <> ''
        and p.id in (
          select product_id from offers group by product_id having count(distinct retailer_id) >= 2
        )
      order by p.id`,
  );
  const byProduct = new Map<
    string,
    {
      title: string;
      familyId: string | null;
      categoryId: string | null;
      offers: { id: string; retailerId: string; payload: { title?: string } | null }[];
    }
  >();
  for (const row of rows) {
    const entry = byProduct.get(row.product_id) ?? {
      title: row.title_en,
      familyId: row.family_id,
      categoryId: row.category_id,
      offers: [],
    };
    entry.offers.push({ id: row.offer_id, retailerId: row.retailer_id, payload: row.payload });
    byProduct.set(row.product_id, entry);
  }
  let products = 0;
  let moved = 0;
  for (const [productId, entry] of byProduct) {
    if (options.signal?.aborted) break;
    if (!isConsumableTitle(entry.title)) continue;
    const ownerKey = consumableIdentityKey(entry.title);
    if (ownerKey === "") continue;
    // Split only a real identity difference: the product words differ, or both
    // sides state a pack size and the sizes differ. A size the store kept in a
    // structured attribute (so its title states none) is not a different
    // product, and the partial-match rule must not turn it into one.
    const ownerWords = consumableIdentityWords(entry.title);
    if (!ownerWords) continue;
    const ownerSize = consumableSizeOf(entry.title);
    // A fragrance is a consumable by class, but its sellable identity is the
    // perfume identity (house, line, concentration, volume, tester, gift set).
    // The consumable key drops the concentration and does not know that
    // "Christian Dior" and "Dior" are one house, so it would split a pair the
    // merge pass just joined.
    const ownerPerfume = perfumeOf(entry.title);
    const groups = new Map<string, typeof entry.offers>();
    for (const offer of entry.offers) {
      const title = typeof offer.payload?.title === "string" ? offer.payload.title : "";
      if (title === "") continue;
      const offerPerfume = perfumeOf(title);
      if (ownerPerfume && offerPerfume) {
        if (samePerfume(ownerPerfume, offerPerfume)) continue;
        const key = `${perfumeBlockKey(offerPerfume)}|${offerPerfume.concentration}|${offerPerfume.volumeMl ?? ""}|${offerPerfume.tester}|${offerPerfume.giftSet}|${offerPerfume.gender}`;
        const list = groups.get(key) ?? [];
        list.push(offer);
        groups.set(key, list);
        continue;
      }
      const words = consumableIdentityWords(title);
      if (!words) continue;
      const sameWords = words.size === ownerWords.size && [...words].every((word) => ownerWords.has(word));
      const offerSize = consumableSizeOf(title);
      const sizeDiffers = ownerSize !== "" && offerSize !== "" && ownerSize !== offerSize;
      if (sameWords && !sizeDiffers) continue;
      const key = consumableIdentityKey(title);
      if (key === "") continue;
      const list = groups.get(key) ?? [];
      list.push(offer);
      groups.set(key, list);
    }
    if (groups.size === 0) continue;
    for (const list of groups.values()) {
      const raw = rawFromPayload(list[0].payload);
      if (!raw) continue;
      const created = await createProduct(
        db,
        list[0].retailerId,
        raw,
        matchAttributes(raw.title, raw.brand),
        entry.categoryId,
        entry.familyId,
        null,
      );
      await db.query(
        "update offers set product_id = $1, updated_at = now() where id = any($2::uuid[])",
        [created, list.map((offer) => offer.id)],
      );
      // Each moved offer keeps the photos its own retailer published.
      for (const offer of list) {
        const offerRaw = rawFromPayload(offer.payload);
        if (!offerRaw) continue;
        await carryImageProvenance(db, {
          fromProductId: productId,
          toProductId: created,
          retailerId: offer.retailerId,
          urls: offerRaw.imageUrls,
        });
      }
      await refreshProductStats(db, [created, productId]);
      products += 1;
      moved += list.length;
    }
  }
  log("consumable-split", { products, moved });
  return { products, moved };
}

/** A model code is worth blocking on when it is long and mixes letters and
 *  digits: "B2697KZ1", "NV1210AV", "ART78F6593XME". A bare size code ("650l")
 *  or a short spec ("AC1200") still needs the rest of the tuple to agree. */
export function specificModelCode(value: string | null | undefined): string {
  const code = (value ?? "").trim().toLowerCase();
  if (code.length < 6 || !/^[a-z0-9]+$/.test(code)) return "";
  // A phrase the tokenizer glued together is not a model: "up to 6000 pages"
  // and "1280 x 720" are specs every listing of a class prints.
  if (/^to\d+$/.test(code) || /^\d+x\d+/.test(code)) return "";
  return /[a-z]/.test(code) && /\d/.test(code) ? code : "";
}

/** Words that name chrome, a shelf or a unit, not a model: they are the same
 *  in two unrelated titles, so they cannot be the evidence that two rows are
 *  one product. */
const GENERIC_TITLE_TOKENS: ReadonlySet<string> = new Set([
  "wireless", "bluetooth", "smart", "digital", "portable", "original", "genuine", "new",
  "series", "with", "and", "for", "the", "wifi", "wi", "fi", "usb", "type", "dongle",
  "adapter", "adaptor", "up", "to", "dpi", "pcs", "pack", "kg", "g", "ml", "l", "liter",
  "litre", "w", "watt", "kw", "cm", "mm", "inch", "hz", "mah", "gb", "tb", "btu", "rpm",
  "dual", "tri", "band", "all", "one", "in", "on", "yes", "free", "stand", "standing",
]);

/** A crude plural fold: two spellings of one noun ("port"/"ports") are one
 *  token, so a legitimate twin is not refused on a plural. */
function foldToken(token: string): string {
  return token.length >= 4 && token.endsWith("s") ? token.slice(0, -1) : token;
}

/**
 * REEA-1898 — the title evidence two rows share, beyond the model code that
 * blocked them. The review's advice is "block first, then score": a shared
 * long code can be a spec class ("AX4200", "BE6500", "up to 1600 dpi"), so a
 * pair needs at least two other shared model words before it is merged. Brand,
 * colour, units and listing chrome do not count.
 */
export function twinTitleScore(aTitle: string, bTitle: string, code: string): number {
  const a = new Set(canonicalTokens(aTitle).map(foldToken));
  const b = new Set(canonicalTokens(bTitle).map(foldToken));
  const brandTokens = new Set(
    [canonicalFields(aTitle).brand, canonicalFields(bTitle).brand]
      .flatMap((brand) => brand.split(/[\s-]+/))
      .filter((token) => token !== ""),
  );
  let score = 0;
  for (const token of a) {
    if (!b.has(token) || token.length < 2) continue;
    if (token === code || brandTokens.has(token)) continue;
    if (GENERIC_TITLE_TOKENS.has(token) || isColourToken(token)) continue;
    if (/^\d+$/.test(token)) continue;
    score += 1;
  }
  return score;
}

/** The stored axis evidence the two rows' offers state must agree, except the
 *  keys the caller is grouping on. One value on either side that differs is a
 *  refusal: a 5 kg row is not its 7 kg sibling. */
export function twinAxesCompatible(
  a: Record<string, string[]>,
  b: Record<string, string[]>,
  skip: ReadonlySet<string>,
): boolean {
  for (const key of Object.keys(a).concat(Object.keys(b))) {
    if (skip.has(key)) continue;
    if (new Set([...(a[key] ?? []), ...(b[key] ?? [])]).size > 1) return false;
  }
  return true;
}

/** Rewrite a row's stored identity columns from its own title with the current
 *  rules. A merge can join rows whose stored keys were written by an older
 *  rule set; the owner must carry the canonical keys, or the next ingest of
 *  the same product looks for a family no row states and creates a duplicate
 *  card. */
async function rekeyProductRow(
  db: CatalogDb,
  productId: string,
  title: string,
  brand: string | null,
): Promise<void> {
  const attrs = matchAttributes(title, brand ?? undefined);
  const axes = attrs.axes;
  await db.query(
    `update products set family_key = $2, variant_key = $3, brand_norm = $4,
            model_head = $5, capacity = $6, storage = $7, screen_size = $8,
            pack_size = $9, model_number = $10, colour = $11, bundle = $12,
            axes = $13::jsonb, updated_at = now()
      where id = $1`,
    [
      productId,
      attrs.familyKey,
      attrs.variantKey,
      axes.brand,
      axes.modelLine.split(" ")[0] ?? "",
      axes.capacity,
      axes.storage,
      axes.screenSize,
      axes.packSize,
      axes.modelNumber,
      axes.colour,
      axes.bundle,
      JSON.stringify(axesEvidence(axes)),
    ],
  );
}

/** Join the single-store rows whose titles state the same sellable variant. */
export async function mergeTitleTwins(
  db: CatalogDb,
  options: MergeTwinsOptions = {},
): Promise<{ merged: number; moved: number; families: number }> {
  const log = options.log ?? (() => {});
  // Every row is a candidate owner: a one-store twin has to be able to join a
  // row another store already shares, not only another one-store row.
  const { rows } = await db.query<TwinRow>(
    `select p.id, p.title_en, p.brand, p.brand_norm, p.model_number,
            p.colour, p.capacity, p.storage, p.pack_size, p.family_key,
            count(*)::int as offers, count(distinct o.retailer_id)::int as stores
       from products p
       join offers o on o.product_id = p.id
      where p.status = 'active' and p.family_key <> ''
      group by p.id
      order by p.family_key`,
  );
  const attrsById = new Map<string, ReturnType<typeof matchAttributes>>();
  for (const row of rows) {
    attrsById.set(row.id, matchAttributes(row.title_en, row.brand ?? undefined));
  }
  // Two rows that share a store are two listings of that store on one card —
  // a wrong-merge signal (a store does not list one SKU twice under different
  // ids), so the pair is refused.
  const retailersByProduct = new Map<string, Set<string>>();
  const axesByProduct = new Map<string, Record<string, string[]>>();
  // The row's own columns are evidence too: a row that already absorbed one
  // colourway must not absorb a second one, and the capacity a row states is
  // the capacity its card shows.
  const seed = (id: string, key: string, value: string | null): void => {
    if ((value ?? "") === "") return;
    const axes = axesByProduct.get(id) ?? {};
    axes[key] = [...new Set([...(axes[key] ?? []), value as string])];
    axesByProduct.set(id, axes);
  };
  for (const row of rows) {
    seed(row.id, "colour", row.colour);
    seed(row.id, "capacity", row.capacity);
    seed(row.id, "storage", row.storage);
    seed(row.id, "pack", row.pack_size);
    const attrs = attrsById.get(row.id);
    if (attrs) {
      seed(row.id, "colour", attrs.axes.colour);
      seed(row.id, "capacity", attrs.axes.capacity);
      seed(row.id, "storage", attrs.axes.storage);
      seed(row.id, "pack", attrs.axes.packSize);
      // The accessory's own brand is read from the row's title + brand column.
      // The per-offer axes carry each retailer's vendor string instead, so one
      // row can hold three spellings of one house ("dji", "new market general
      // trading company credit", "new market credit") and the union refuses
      // every pair. The row-level value is the evidence.
      seed(row.id, "vendor", attrs.axes.vendor);
    }
  }
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500).map((row) => row.id);
    const { rows: offerRows } = await db.query<{
      product_id: string;
      retailer_id: string;
      axes: Record<string, unknown> | null;
    }>(`select product_id, retailer_id, axes from offers where product_id = any($1::uuid[])`, [
      chunk,
    ]);
    for (const row of offerRows) {
      const retailers = retailersByProduct.get(row.product_id) ?? new Set<string>();
      retailers.add(row.retailer_id);
      retailersByProduct.set(row.product_id, retailers);
      const axes = row.axes ?? {};
      const set = axesByProduct.get(row.product_id) ?? {};
      for (const key of [
        "capacity", "storage", "model", "screen", "pack", "job", "count", "stage",
        "connectivity", "edition", "shade", "form", "connector", "network", "os", "cpu",
        "generation", "denomination", "transmitters",
      ]) {
        const value = String(axes[key] ?? "");
        if (value === "") continue;
        set[key] = [...(set[key] ?? []), value];
      }
      set.bundle = [...(set.bundle ?? []), String(axes.bundle ?? "false")];
      set.set = [...(set.set ?? []), String(axes.set ?? "false")];
      axesByProduct.set(row.product_id, set);
    }
  }
  const identitiesByProduct = new Map<string, { kind: string; normalized: string }[]>();
  for (let i = 0; i < rows.length; i += 500) {
    const chunk = rows.slice(i, i + 500).map((row) => row.id);
    const { rows: identityRows } = await db.query<{
      product_id: string;
      kind: string;
      normalized: string;
    }>(
      `select product_id, kind, normalized from product_identities
        where retailer_id is null and product_id = any($1::uuid[])`,
      [chunk],
    );
    for (const row of identityRows) {
      const list = identitiesByProduct.get(row.product_id) ?? [];
      list.push({ kind: row.kind, normalized: row.normalized });
      identitiesByProduct.set(row.product_id, list);
    }
  }
  const identitiesOf = (productId: string): MatchIdentity[] =>
    (identitiesByProduct.get(productId) ?? []).map((row) => ({
      kind: row.kind as MatchIdentityKind,
      value: row.normalized,
      normalized: row.normalized,
      scope: "global",
    }));

  const axisCompatible = (aId: string, bId: string, skip: ReadonlySet<string>): boolean =>
    twinAxesCompatible(axesByProduct.get(aId) ?? {}, axesByProduct.get(bId) ?? {}, skip);
  // Both rows state one and the same value of a hard variant axis. A row that
  // carries several values of it (a stale mix) does not count.
  const statesSame = (aId: string, bId: string, key: string): boolean => {
    const a = [...new Set(axesByProduct.get(aId)?.[key] ?? [])];
    const b = [...new Set(axesByProduct.get(bId)?.[key] ?? [])];
    return a.length === 1 && b.length === 1 && a[0] === b[0];
  };
  // The head pass still refuses a differing stored model code or family. The
  // code pass is grouped on that code, and it deliberately spans model-line
  // spellings, so those two axes are the group itself, not a refusal.
  // The stored `family` axis is a label derived from the title, not a
  // sellable unit: a row that absorbed two spellings of one family (the same
  // console written "slim disc" and "disc slim") carries both values, and
  // refusing it would keep every later twin apart. The pair is already grouped
  // by the canonical signature; `joinBlock` and `sameSkuForCatalog` decide it.
  // `family` and `form` are read from the title by the current rule set; a row
  // ingested before a rule change carries the older spelling ("gaming-console"
  // beside "gaming-console-disc"), and refusing it would keep every later twin
  // apart. The pair's own titles are still compared by joinBlock and
  // sameSkuForCatalog, which read them with the current rules.
  const HEAD_SKIP: ReadonlySet<string> = new Set(["family", "form"]);
  const CODE_SKIP: ReadonlySet<string> = new Set(["model", "family"]);
  // The stored capacity/pack stays checked: an offer that states 400 g is not
  // its 600 g sibling even when both titles omit the size.
  const CONSUMABLE_SKIP: ReadonlySet<string> = new Set(["model", "family", "storage", "screen"]);
  const PERFUME_SKIP: ReadonlySet<string> = new Set(["model", "family", "storage", "screen", "colour"]);

  const mergedRows = new Set<string>();
  let merged = 0;
  let moved = 0;
  let families = 0;

  const mergePairs = async (list: TwinRow[], reason: string): Promise<void> => {
    families += 1;
    const attrs = list.map(
      (row) => attrsById.get(row.id) ?? matchAttributes(row.title_en, row.brand ?? undefined),
    );
    for (let i = 0; i < list.length; i += 1) {
      if (mergedRows.has(list[i].id)) continue;
      for (let j = i + 1; j < list.length; j += 1) {
        if (mergedRows.has(list[j].id)) continue;
        const a = retailersByProduct.get(list[i].id) ?? new Set<string>();
        const b = retailersByProduct.get(list[j].id) ?? new Set<string>();
        // Two rows that share a store are usually two listings of DIFFERENT
        // SKUs that store carries. A one-store row is a single listing, though:
        // when its title states the same variant as a card that already holds
        // that store's second listing (Blink lists the same PS5 twice), the
        // shared store is the same console listed twice, not a different one.
        // The same holds for two multi-store rows: Wibi lists the same 1 TB
        // Disc console twice under two Shopify ids, so the pair is the same
        // product when both rows state the same storage (or capacity).
        const sharedStore = a.size > 1 && b.size > 1 && [...a].some((retailer) => b.has(retailer));
        if (
          sharedStore &&
          !statesSame(list[i].id, list[j].id, "storage") &&
          !statesSame(list[i].id, list[j].id, "capacity")
        ) {
          continue;
        }
        const skip =
          reason === "model-code"
            ? CODE_SKIP
            : reason === "consumable"
              ? CONSUMABLE_SKIP
              : reason === "perfume"
                ? PERFUME_SKIP
                : HEAD_SKIP;
        if (!axisCompatible(list[i].id, list[j].id, skip)) continue;
        if (reason === "model-code") {
          // A shared code is a spec class as often as a model: the pair must
          // also share model words, and a consumable never joins a device.
          const deviceA = deviceCategoryOf(list[i].title_en);
          const deviceB = deviceCategoryOf(list[j].title_en);
          // One title names a device class and the other names none: the
          // printer and its ink bottle share HP and "6000", not a product.
          if ((deviceA === null) !== (deviceB === null)) continue;
          if (deviceA !== null && deviceB !== null && deviceA !== deviceB) continue;
          const aConsumable = deviceA === null && isConsumableTitle(list[i].title_en);
          const bConsumable = deviceB === null && isConsumableTitle(list[j].title_en);
          if (aConsumable !== bConsumable) continue;
          // Two titles that each name a product class must name one in common
          // (a printer is not its ink bottle).
          const classesA = titleProductClasses(list[i].title_en);
          const classesB = titleProductClasses(list[j].title_en);
          if (classesA.size > 0 && classesB.size > 0 && ![...classesA].some((id) => classesB.has(id))) continue;
          if (twinTitleScore(list[i].title_en, list[j].title_en, specificModelCode(list[i].model_number)) < 2) continue;
        }
        // A regional barcode or part number is not identity when the two
        // titles state the same hard form: the same Disc console is sold under
        // Sony's CFI-2116A01Y/CFI-2016A01Y and a retailer's own AC10606, and
        // the twin exists to join exactly those. A GTIN disagreement still
        // refuses: a barcode is the sellable SKU itself, not a regional label.
        if (identityConflictBlocks(identitiesOf(list[i].id), identitiesByProduct.get(list[j].id) ?? [], attrs[i], attrs[j])) {
          const gtinConflict = identityConflict(
            identitiesOf(list[i].id).filter((identity) => identity.kind === "gtin"),
            identitiesByProduct.get(list[j].id) ?? [],
          );
          // The pair's own titles state one form (read with the current
          // rules); a stored offer axis written by an older rule set may be
          // absent or spell the shelf class, so it is not the evidence here.
          const sameForm =
            attrs[i].axes.form !== "" && attrs[i].axes.form === attrs[j].axes.form;
          if (gtinConflict || !sameForm) continue;
        }
        const block = joinBlock({ title: list[i].title_en }, { title: list[j].title_en });
        if (reason === "perfume") {
          // Same house, same line, same concentration and volume; a tester or
          // a gift set is its own product. The model-family guard compares the
          // prose of the two titles, and "Eau de Toilette" vs "EDT" is not a
          // different family — the fragrance rule owns that decision.
          const perfumeA = perfumeOf(list[i].title_en);
          const perfumeB = perfumeOf(list[j].title_en);
          if (!perfumeA || !perfumeB || !samePerfume(perfumeA, perfumeB)) continue;
          if (block !== null && block !== "model-family") continue;
        } else if (block !== null) {
          continue;
        }
        if (reason === "consumable") {
          // A grocery has no model line: the brand anchor, the pack size and
          // the identity words are the whole rule (the same one the resolver
          // applies), so the device SKU rule does not run here.
          if (!consumableCatalogJoin(list[i].title_en, list[j].title_en)) continue;
          // The subset rule the shelf family fold uses lets an "Argan Coconut
          // Hair Oil" onto a plain "Coconut Hair Oil". The catalog needs the
          // exact identity words: same brand, same pack, same product.
          const wordsA = consumableIdentityWords(list[i].title_en);
          const wordsB = consumableIdentityWords(list[j].title_en);
          if (!wordsA || !wordsB || wordsA.size === 0) continue;
          if (wordsA.size !== wordsB.size) continue;
          if ([...wordsA].some((word) => !wordsB.has(word))) continue;
        } else if (reason !== "perfume" && !sameSkuForCatalog(attrs[i], attrs[j])) {
          continue;
        }
        moved += await mergeProductRows(db, list[i].id, list[j].id, list[j].title_en, reason);
        await rekeyProductRow(db, list[i].id, list[i].title_en, list[i].brand);
        mergedRows.add(list[j].id);
        merged += 1;
        // The owner now holds the orphan's offers; carry their stated axes so
        // a later pair is checked against the whole card, not the old row.
        const ownerAxes = axesByProduct.get(list[i].id) ?? {};
        const orphanAxes = axesByProduct.get(list[j].id) ?? {};
        for (const key of Object.keys(orphanAxes)) {
          ownerAxes[key] = [...new Set([...(ownerAxes[key] ?? []), ...(orphanAxes[key] ?? [])])];
        }
        axesByProduct.set(list[i].id, ownerAxes);
        axesByProduct.delete(list[j].id);
      }
    }
  };

  // REEA-1930 — group on the canonical family signature (the family key
  // without the brand), not on brand + the first two model words: one console
  // is stored under "slim disc" and "disc slim", and one side may print no
  // brand at all ("Playstation 5 Disc Console Slim - R2 European Version").
  // A brand-less row is a candidate in every branded group of its signature;
  // `sameSkuForCatalog` and `joinBlock` still decide the merge, so a
  // different model, form or colour stays apart.
  const byHead = new Map<string, TwinRow[]>();
  const byCode = new Map<string, TwinRow[]>();
  const bySignature = new Map<string, TwinRow[]>();
  for (const row of rows) {
    const attrs = attrsById.get(row.id) ?? matchAttributes(row.title_en, row.brand ?? undefined);
    const signature = familySignatureOf(attrs.axes);
    if (signature !== "") {
      const list = bySignature.get(signature);
      if (list) list.push(row);
      else bySignature.set(signature, [row]);
    }
    const code = specificModelCode(row.model_number);
    const brand = (row.brand_norm ?? "").trim();
    if (code !== "" && brand !== "") {
      const key = `${brand}|${code}`;
      const list = byCode.get(key);
      if (list) list.push(row);
      else byCode.set(key, [row]);
    }
  }
  for (const [signature, list] of bySignature) {
    const branded = new Map<string, TwinRow[]>();
    const unbranded: TwinRow[] = [];
    for (const row of list) {
      const brand = attrsById.get(row.id)?.fields.brand ?? "";
      if (brand === "") {
        unbranded.push(row);
        continue;
      }
      const bucket = branded.get(brand);
      if (bucket) bucket.push(row);
      else branded.set(brand, [row]);
    }
    if (branded.size === 0) {
      byHead.set(signature, unbranded);
      continue;
    }
    for (const [brand, bucket] of branded) {
      byHead.set(`${brand}|${signature}`, unbranded.length > 0 ? [...bucket, ...unbranded] : bucket);
    }
  }
  for (const list of byHead.values()) {
    if (list.length < 2 || list.length > 400) continue;
    if (options.signal?.aborted) break;
    list.sort((a, b) => b.stores - a.stores || b.offers - a.offers);
    await mergePairs(list, "title-twin");
  }
  // REEA-1898 — the grocery/pharmacy shelf: brand anchor + product form is the
  // blocking key (a grocery has no model line), and the consumable rule
  // decides the merge. Size and pack are compared there with unit tolerance.
  const byConsumable = new Map<string, TwinRow[]>();
  for (const row of rows) {
    if (!isConsumableTitle(row.title_en)) continue;
    const brand = consumableBrandOf(row.title_en);
    if (brand === "") continue;
    const form = consumableFamilyIdentity(row.title_en)?.form ?? "";
    const key = `${brand}|${form}`;
    const list = byConsumable.get(key);
    if (list) list.push(row);
    else byConsumable.set(key, [row]);
  }
  for (const list of byConsumable.values()) {
    if (list.length < 2 || list.length > 400) continue;
    if (options.signal?.aborted) break;
    list.sort((a, b) => b.stores - a.stores || b.offers - a.offers);
    await mergePairs(list, "consumable");
  }
  // REEA-1898 — the fragrance shelf: house + line is the blocking key, and the
  // concentration, volume, tester and gift-set state decide the merge.
  const byPerfume = new Map<string, TwinRow[]>();
  for (const row of rows) {
    const identity = perfumeOf(row.title_en);
    if (!identity) continue;
    const key = perfumeBlockKey(identity);
    const list = byPerfume.get(key);
    if (list) list.push(row);
    else byPerfume.set(key, [row]);
  }
  for (const list of byPerfume.values()) {
    if (list.length < 2 || list.length > 400) continue;
    if (options.signal?.aborted) break;
    list.sort((a, b) => b.stores - a.stores || b.offers - a.offers);
    await mergePairs(list, "perfume");
  }
  // A shared long model code is its own blocking key (REEA-1898): the same
  // charger stored under two different model lines never meets in `byHead`.
  for (const list of byCode.values()) {
    if (list.length < 2 || list.length > 200) continue;
    if (options.signal?.aborted) break;
    list.sort((a, b) => b.stores - a.stores || b.offers - a.offers);
    await mergePairs(list, "model-code");
  }
  log("title-twin-merge", { merged, moved, families });
  return { merged, moved, families };
}
