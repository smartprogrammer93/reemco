/**
 * REEA-1911 item 1 — a scoped matcher re-check instead of a whole-catalog pass.
 *
 * A matcher-version bump used to clear the shadow assignment catalog-wide and
 * re-resolve every stored offer (about 17 h over 362K offers). Five bumps on
 * 2026-12-10 meant no pass finished, so no matcher fix reached shoppers.
 *
 * A rules change can only regroup the offers it actually touches. So every
 * bump declares a scope: the axes, departments, title tokens or price guard
 * the rule reads, and whether it tightens or loosens a join. Only the offers
 * in the products that scope can move are enqueued in `match_recheck`, and the
 * drain re-resolves just those from their own raw payloads. Every other
 * product keeps its grouping, so the catalog does not need a rebuild.
 *
 * A full pass stays available: a bump with no declared scope, or a scope that
 * covers more offers than the cap, still runs `rematchCatalog`.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { refreshProductStats } from "@/lib/catalog/product-stats";
import { axesOf } from "./attributes";
import { rawFromPayload } from "./payload";
import { resolveCatalogProduct } from "./resolve";
import { variantMatchTitle, variantUnconfirmedOf } from "@/lib/retailers/variants";

/** The acceptance ceiling: a bump that re-checks more than this is a catalog
 *  rebuild by another name, so it runs the full pass instead. */
export const MAX_RECHECK_OFFERS = 20_000;

/** The axes a scope may name. Anything else is a typo, and a typo would
 *  silently re-check nothing. */
const KNOWN_AXES = new Set([
  "capacity", "storage", "model", "screen", "pack", "size", "bundle", "job", "count",
  "vendor", "stage", "connectivity", "edition", "shade", "family", "form",
  "connector", "network", "os", "cpu", "generation", "set", "denomination", "transmitters",
]);

/** The unit axes the gate reads one-sided: a stated value against none changes
 *  the sellable unit. `pack` only counts as a conflict when the prices are far
 *  enough apart, because a listing that omits "x6" is often the same pack. */
const ONE_SIDED_AXES = new Set(["pack", "connector", "generation"]);

export interface RecheckScope {
  reason: string;
  /** Axes whose join rule changed. */
  axes?: readonly string[];
  /** Departments whose join rule changed (category slugs of a department root). */
  departments?: readonly string[];
  /** Title tokens the rule now reads. */
  tokens?: readonly string[];
  /** The price-gap guard changed. */
  priceGap?: boolean;
  /** "tighten" refuses joins the old gate allowed; "loosen" allows joins it
   *  refused. A loosening change has no mixes to find, so it widens by the
   *  buckets the gate joins on instead. */
  direction: "tighten" | "loosen";
}

/**
 * The scope of every matcher version that must NOT run a full rebuild.
 *
 * Declare an entry in the same commit that bumps `MATCHER_VERSION`; a version
 * without one falls back to the full pass. The union of the versions between
 * the stored version and the current one decides the re-check.
 */
export const RECHECK_SCOPES: Readonly<Record<number, RecheckScope>> = {
  // REEA-1870 — the strict consumable identity-word join. It only changes how
  // grocery, pharmacy and beauty listings join, so only those departments can
  // regroup.
  20: {
    reason: "strict consumable identity-word join",
    departments: ["groceries", "pharmacy-health", "beauty-care"],
    direction: "tighten",
  },
};

/** The union of the declared scopes for versions in `(from, to]`, or null when
 *  any of them has no declaration (which means a full pass). */
export function scopeBetween(
  from: number,
  to: number,
  table: Readonly<Record<number, RecheckScope>> = RECHECK_SCOPES,
): RecheckScope | null {
  const axes = new Set<string>();
  const departments = new Set<string>();
  const tokens = new Set<string>();
  let priceGap = false;
  let loosens = false;
  const reasons: string[] = [];
  for (let version = from + 1; version <= to; version += 1) {
    const scope = table[version];
    if (!scope) return null;
    for (const axis of scope.axes ?? []) axes.add(axis);
    for (const department of scope.departments ?? []) departments.add(department);
    for (const token of scope.tokens ?? []) tokens.add(token);
    priceGap ||= scope.priceGap === true;
    loosens ||= scope.direction === "loosen";
    reasons.push(scope.reason);
  }
  if (from >= to) return null;
  return {
    reason: reasons.join("; "),
    axes: [...axes],
    departments: [...departments],
    tokens: [...tokens],
    priceGap,
    direction: loosens ? "loosen" : "tighten",
  };
}

function assertKnownAxes(axes: readonly string[]): void {
  for (const axis of axes) {
    if (!KNOWN_AXES.has(axis)) throw new Error(`recheck: unknown axis "${axis}"`);
  }
}

/** The products a tightening scope can regroup: the ones already holding a mix
 *  on a named axis, the unit-axis one-sided mixes the gate refuses, a price
 *  spread with no global identity, or a department whose join rule changed.
 *  Parameters are appended to `params` in the order the SQL names them. */
function tightenProductsSql(scope: RecheckScope, params: unknown[]): string {
  const axes = scope.axes ?? [];
  assertKnownAxes(axes);
  const parts: string[] = [];
  if (axes.length > 0) {
    const mix = axes
      .map((axis) => `count(distinct nullif(o.axes->>'${axis}', '')) > 1`)
      .join("\n        or ");
    const oneSided = axes
      .filter((axis) => ONE_SIDED_AXES.has(axis))
      .map((axis) => {
        const price = axis === "pack"
          ? "and max(o.price_kwd) filter (where o.in_stock) > 1.6 * min(o.price_kwd) filter (where o.in_stock)"
          : "";
        return `(count(*) filter (where nullif(o.axes->>'${axis}', '') is not null) > 0
          and count(*) filter (where nullif(o.axes->>'${axis}', '') is null) > 0
          ${price})`;
      })
      .join("\n        or ");
    parts.push(`select o.product_id
       from offers o
      group by o.product_id
     having ${mix}${oneSided ? `\n        or ${oneSided}` : ""}`);
  }
  if (scope.priceGap) {
    parts.push(`select o.product_id
       from offers o
      group by o.product_id
     having max(o.price_kwd) filter (where o.in_stock) > 2 * min(o.price_kwd) filter (where o.in_stock)
        and not exists (
          select 1 from product_identities pi
           where pi.product_id = o.product_id
             and pi.retailer_id is null
             and pi.kind in ('gtin', 'model')
        )`);
  }
  if ((scope.departments ?? []).length > 0) {
    params.push(scope.departments);
    parts.push(`select p.id as product_id
       from products p
      where p.status = 'active'
        and p.department_id in (select c.id from categories c where c.slug = any($${params.length}::text[]))`);
  }
  if ((scope.tokens ?? []).length > 0) {
    params.push((scope.tokens ?? []).map(escapeRegex).join("|"));
    parts.push(`select distinct o.product_id
       from offers o
       join lateral (
         select r.payload from raw_offers r
          where r.retailer_id = o.retailer_id and r.external_id = o.external_id
          order by r.fetched_at desc limit 1
       ) ro on true
      where coalesce(ro.payload->>'title', '') ~* $${params.length}`);
  }
  if (parts.length === 0) return "select id as product_id from products where false";
  return parts.map((part) => `(${part})`).join("\n    union\n    ");
}

/** The products a loosening scope can join: rows that share the identity the
 *  gate would now accept (a global GTIN/model) or the bucket it joins on
 *  (brand + model head). */
function loosenProductsSql(): string {
  return `select p.id as product_id
     from products p
    where p.status = 'active'
      and (
        (p.model_head <> '' and exists (
          select 1 from products q
           where q.status = 'active' and q.id <> p.id
             and q.brand_norm = p.brand_norm and q.model_head = p.model_head))
        or exists (
          select 1
            from product_identities a
            join product_identities b
              on b.kind = a.kind and b.normalized = a.normalized
           where a.product_id = p.id and b.product_id <> p.id
             and a.retailer_id is null and b.retailer_id is null)
      )`;
}

function escapeRegex(token: string): string {
  return token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export interface RecheckPlan {
  offers: number;
  products: number;
  reason: string;
}

/**
 * Enqueue the offers a scope can move. Returns null when the scope is wider
 * than the cap, which means the caller must run the full pass.
 *
 * The scope is the *union* of the declared versions, so a bump that changed
 * several rules at once enqueues the union of what each can touch.
 */
export async function enqueueRecheck(
  db: CatalogDb,
  scope: RecheckScope,
  version: number,
): Promise<RecheckPlan | null> {
  const params: unknown[] = [];
  const productsSql = scope.direction === "loosen" ? loosenProductsSql() : tightenProductsSql(scope, params);

  const { rows: counted } = await db.query<{ offers: number; products: number }>(
    `with affected as (${productsSql})
     select (select count(*)::int from affected) as products,
            (select count(*)::int from offers o where o.product_id in (select product_id from affected)) as offers`,
    params,
  );
  const plan = counted[0];
  if (plan.offers > MAX_RECHECK_OFFERS) return null;

  // Priority is the product's live store count: the cards more shoppers can
  // see are drained first.
  await db.query(
    `with affected as (${productsSql})
     insert into match_recheck (offer_id, reason, matcher_version, priority)
     select o.id, $${params.length + 1}, $${params.length + 2},
            coalesce((select ps.store_count from product_stats ps where ps.product_id = o.product_id), 0)
       from offers o
      where o.product_id in (select product_id from affected)
     on conflict (offer_id) do update
        set reason = excluded.reason,
            matcher_version = excluded.matcher_version,
            priority = greatest(match_recheck.priority, excluded.priority)`,
    [...params, scope.reason, version],
  );
  return { offers: plan.offers, products: plan.products, reason: scope.reason };
}

export interface RecheckDrainResult {
  items: number;
  moved: number;
  archived: number;
  errors: number;
  done: boolean;
}

/**
 * Drain the queue in place: re-resolve each offer from its own payload and
 * move only that offer. It never writes `product_id_next`, so it is safe on a
 * live catalog — there is no swap to wait for.
 */
export async function drainRecheck(
  db: CatalogDb,
  options: {
    log?: (message: string, data?: Record<string, unknown>) => void;
    signal?: AbortSignal;
    batchSize?: number;
  } = {},
): Promise<RecheckDrainResult> {
  const log = options.log ?? (() => {});
  const batchSize = options.batchSize ?? 200;
  let items = 0;
  let moved = 0;
  let archived = 0;
  let errors = 0;

  for (;;) {
    if (options.signal?.aborted) return { items, moved, archived, errors, done: false };
    const { rows: batch } = await db.query<{
      offer_id: string;
      product_id: string;
      retailer_id: string;
      external_id: string;
      payload: unknown;
    }>(
      `select mr.offer_id, o.product_id, o.retailer_id, o.external_id, ro.payload
         from match_recheck mr
         join offers o on o.id = mr.offer_id
         left join lateral (
           select r.payload from raw_offers r
            where r.retailer_id = o.retailer_id and r.external_id = o.external_id
            order by r.fetched_at desc limit 1
         ) ro on true
        order by mr.priority desc, mr.enqueued_at asc
        limit $1
        for update of mr skip locked`,
      [batchSize],
    );
    if (batch.length === 0) break;

    const result = await db.transaction(async (tx) => {
      await tx.exec("set local lock_timeout = '5s'");
      let done = 0;
      let failed = 0;
      let movedHere = 0;
      let archivedHere = 0;
      for (const row of batch) {
        const raw = rawFromPayload(row.payload);
        if (!raw) {
          // An unusable payload has no title to re-read: drop the row and keep
          // the offer where it is.
          await tx.query("delete from match_recheck where offer_id = $1", [row.offer_id]);
          continue;
        }
        await tx.exec("savepoint recheck_item");
        try {
          const resolved = await resolveCatalogProduct(
            tx,
            { retailerId: row.retailer_id, runId: null, rebuildVersion: null },
            raw,
          );
          await tx.query(
            `update offers set product_id = $1, axes = $2::jsonb, variant_unconfirmed = $3, updated_at = now()
              where id = $4`,
            [
              resolved.productId,
              JSON.stringify(axesOf(variantMatchTitle(raw), raw.brand)),
              variantUnconfirmedOf(raw),
              row.offer_id,
            ],
          );
          if (resolved.productId !== row.product_id) {
            await tx.query("update price_history set product_id = $1 where offer_id = $2", [
              resolved.productId,
              row.offer_id,
            ]);
            await refreshProductStats(tx, [row.product_id, resolved.productId]);
            const { rows: left } = await tx.query<{ n: number }>(
              "select count(*)::int as n from offers where product_id = $1",
              [row.product_id],
            );
            if ((left[0]?.n ?? 0) === 0) {
              await tx.query(
                "update products set status = 'archived', updated_at = now() where id = $1",
                [row.product_id],
              );
              archivedHere += 1;
            }
            movedHere += 1;
          }
          await tx.query("delete from match_recheck where offer_id = $1", [row.offer_id]);
          await tx.exec("release savepoint recheck_item");
          done += 1;
        } catch (error) {
          failed += 1;
          log("recheck-item-failed", {
            offer: row.offer_id,
            error: error instanceof Error ? error.message : String(error),
          });
          await tx.exec("rollback to savepoint recheck_item");
        }
      }
      return { done, failed, movedHere, archivedHere };
    });
    items += result.done;
    errors += result.failed;
    moved += result.movedHere;
    archived += result.archivedHere;
    if (items > 0 && items % 2000 < batchSize) log("recheck-progress", { items, moved, errors });
  }
  log("recheck-drained", { items, moved, archived, errors });
  return { items, moved, archived, errors, done: true };
}

/** The queue size, for the worker's log and the stats endpoint. */
export async function recheckQueueSize(db: CatalogDb): Promise<number> {
  const { rows } = await db.query<{ n: number }>("select count(*)::int as n from match_recheck");
  return rows[0]?.n ?? 0;
}

/** Abandon the queue: a full pass re-resolves everything anyway. */
export async function clearRecheck(db: CatalogDb): Promise<void> {
  await db.exec("delete from match_recheck");
}
