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
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { matchAttributes, sameSkuForCatalog } from "./attributes";
import { joinBlock } from "./join-guard";
import { identityConflictBlocks } from "./resolve";
import type { MatchIdentity, MatchIdentityKind } from "./identity";

export interface MergeTwinsOptions {
  log?: (message: string, data?: Record<string, unknown>) => void;
  signal?: AbortSignal;
}

interface TwinRow {
  id: string;
  title_en: string;
  brand: string | null;
  family_key: string;
  offers: number;
  stores: number;
}

/** Move every row that references `orphanId` onto `ownerId`, then archive it. */
async function mergeProductRows(db: CatalogDb, ownerId: string, orphanId: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    "select count(*)::int as n from offers where product_id = $1",
    [orphanId],
  );
  const moved = rows[0]?.n ?? 0;
  if (moved === 0) return 0;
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
    // drop the orphan's copy first, then move the rest.
    await tx.query(
      `delete from images i
        where i.product_id = $2
          and exists (select 1 from images j where j.product_id = $1 and j.source_url = i.source_url)`,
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
  });
  return moved;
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
    `select p.id, p.title_en, p.brand, p.family_key, count(*)::int as offers,
            count(distinct o.retailer_id)::int as stores
       from products p
       join offers o on o.product_id = p.id
      where p.status = 'active' and p.family_key <> ''
      group by p.id
      order by p.family_key`,
  );
  const groups = new Map<string, TwinRow[]>();
  // Group on brand + the first two model tokens, not the stored family key: the
  // same PS5 is stored under "slim disc" and "slim disc amd ryzen zen2", and a
  // family-key group would never pair them. `sameSkuForCatalog` still decides
  // the merge, so a different model line or a different colour stays apart.
  const attrsById = new Map<string, ReturnType<typeof matchAttributes>>();
  for (const row of rows) {
    const attrs = matchAttributes(row.title_en, row.brand ?? undefined);
    attrsById.set(row.id, attrs);
    const head = attrs.axes.modelLine.split(" ").slice(0, 2).join(" ");
    if (attrs.fields.brand === "" && head === "") continue;
    const key = `${attrs.fields.brand}|${head}`;
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  let merged = 0;
  let moved = 0;
  let families = 0;
  for (const list of groups.values()) {
    if (list.length < 2 || list.length > 400) continue;
    if (options.signal?.aborted) break;
    families += 1;
    list.sort((a, b) => b.stores - a.stores || b.offers - a.offers);
    const attrs = list.map((row) => attrsById.get(row.id) ?? matchAttributes(row.title_en, row.brand ?? undefined));
    // A generic title ("Heinz Tomato Ketchup") states no axis, but its offers
    // do; the split pass separates those by capacity. Merging on the title
    // alone would fold them back, so the pair is refused when the offers'
    // stated axes disagree — the same invariant the acceptance SQL checks.
    const { rows: offerAxes } = await db.query<{
      product_id: string;
      axes: Record<string, unknown> | null;
    }>(`select product_id, axes from offers where product_id = any($1::uuid[])`, [
      list.map((row) => row.id),
    ]);
    const axesByProduct = new Map<string, Record<string, string[]>>();
    for (const row of offerAxes) {
      const axes = row.axes ?? {};
      const set = axesByProduct.get(row.product_id) ?? {};
      for (const key of ["capacity", "storage", "model", "screen", "pack", "job", "count", "vendor"]) {
        const value = String(axes[key] ?? "");
        if (value === "") continue;
        set[key] = [...(set[key] ?? []), value];
      }
      set.bundle = [...(set.bundle ?? []), String(axes.bundle ?? "false")];
      axesByProduct.set(row.product_id, set);
    }
    const axisCompatible = (aId: string, bId: string): boolean => {
      const a = axesByProduct.get(aId) ?? {};
      const b = axesByProduct.get(bId) ?? {};
      for (const key of ["capacity", "storage", "model", "screen", "pack", "bundle", "job", "count", "vendor", "stage", "connectivity", "edition", "shade", "family"]) {
        if (new Set([...(a[key] ?? []), ...(b[key] ?? [])]).size > 1) return false;
      }
      return true;
    };
    // A GTIN disagreement is always decisive here too: the v6 pass folded
    // same-titled rows across different barcodes, and the repair must not fold
    // them again. MPN/part numbers may be relaxed on a stated size/pack pair.
    const { rows: identityRows } = await db.query<{
      product_id: string;
      kind: string;
      normalized: string;
    }>(
      `select product_id, kind, normalized from product_identities
        where retailer_id is null and product_id = any($1::uuid[])`,
      [list.map((row) => row.id)],
    );
    const identitiesByProduct = new Map<string, { kind: string; normalized: string }[]>();
    for (const row of identityRows) {
      const list = identitiesByProduct.get(row.product_id) ?? [];
      list.push({ kind: row.kind, normalized: row.normalized });
      identitiesByProduct.set(row.product_id, list);
    }
    const identitiesOf = (productId: string): MatchIdentity[] =>
      (identitiesByProduct.get(productId) ?? []).map((row) => ({
        kind: row.kind as MatchIdentityKind,
        value: row.normalized,
        normalized: row.normalized,
        scope: "global",
      }));

    const mergedRows = new Set<string>();
    for (let i = 0; i < list.length; i += 1) {
      if (mergedRows.has(list[i].id)) continue;
      for (let j = i + 1; j < list.length; j += 1) {
        if (mergedRows.has(list[j].id)) continue;
        if (!axisCompatible(list[i].id, list[j].id)) continue;
        if (identityConflictBlocks(identitiesOf(list[i].id), identitiesByProduct.get(list[j].id) ?? [], attrs[i], attrs[j])) continue;
        if (joinBlock({ title: list[i].title_en }, { title: list[j].title_en }) !== null) continue;
        if (!sameSkuForCatalog(attrs[i], attrs[j])) continue;
        moved += await mergeProductRows(db, list[i].id, list[j].id);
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
  }
  log("title-twin-merge", { merged, moved, families });
  return { merged, moved, families };
}
