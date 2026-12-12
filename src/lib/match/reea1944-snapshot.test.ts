/**
 * REEA-1944 — the DJI Mic Mini 2 kit split, proved over the production
 * snapshot before deploy. CI has no snapshot, so the suite skips there.
 *
 * It re-resolves the snapshot's own DJI Mic Mini 2 listings through the real
 * ingest resolver, in the rebuild's cursor order, then reads the shopper cards
 * the card rule would paint. The 2 TX + 1 RX + charging case kit must carry
 * only stores that sell it (from noon's KD 28.530, the ticket's live price),
 * and the 1 TX + 1 RX kit must get its own card (Wibi and Zayoom at KD
 * 20.000). No card may hold two stated transmitter counts.
 */
import { createReadStream, existsSync } from "node:fs";
import { createGunzip } from "node:zlib";
import readline from "node:readline";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { startRun } from "@/lib/catalog/runs";
import { storeRawProduct } from "@/lib/catalog/ingest";
import { groupColourVariants } from "@/lib/catalog/colour-variants";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import type { RawProduct } from "@/lib/retailers/types";
import { transmittersOf } from "./variant";

const SNAP = process.env.REEMCO_SNAPSHOT ?? "/opt/paperclip/snapshots/latest";
const hasSnapshot = existsSync(`${SNAP}/raw_offers.jsonl.gz`);
const suite = hasSnapshot ? describe : describe.skip;

const KIT_RE = /dji\s+mic\s+mini\s+2\b/i;

interface RawRow {
  retailer_id: string;
  external_id: string;
  payload: RawProduct & { title?: string };
}
interface OfferRow {
  retailer_id: string;
  external_id: string;
  price_kwd: string;
  in_stock: boolean;
}
interface RetailerRow {
  id: string;
  slug: string;
}

async function stream<T>(table: string, onRow: (row: T) => void | Promise<void>): Promise<void> {
  for await (const line of readline.createInterface({
    input: createReadStream(`${SNAP}/${table}.jsonl.gz`).pipe(createGunzip()),
  })) {
    await onRow(JSON.parse(line) as T);
  }
}

interface Card {
  titles: string[];
  /** Stores with an in-stock offer on any member row. */
  inStockStores: string[];
  /** The card's "from": the cheapest in-stock offer across its members. */
  from: number | null;
}

/** The shopper cards the listing paints from the resolved rows. */
async function cards(db: PgliteDb): Promise<Card[]> {
  const { rows } = await db.query<{
    id: string;
    title_en: string;
    axes: Record<string, string | boolean> | null;
    price: string | null;
    stores: string | null;
  }>(
    `select p.id, p.title_en, p.axes,
            min(o.price_kwd) filter (where o.in_stock)::text as price,
            string_agg(distinct r.slug, ',') filter (where o.in_stock) as stores
       from products p
       left join offers o on o.product_id = p.id
       left join retailers r on r.id = o.retailer_id
      where p.status = 'active'
      group by p.id, p.title_en, p.axes`,
  );
  const grouped = groupColourVariants(
    rows.map((row) => ({
      id: row.id,
      titleEn: row.title_en,
      axes: row.axes,
      department: null,
      price: row.price === null ? Number.POSITIVE_INFINITY : Number(row.price),
    })),
  );
  return grouped.map((group) => {
    const memberIds = new Set(group.members.map((member) => member.id));
    const inStockStores = new Set<string>();
    let from: number | null = null;
    for (const row of rows) {
      if (!memberIds.has(row.id)) continue;
      if (row.price !== null) {
        const price = Number(row.price);
        if (from === null || price < from) from = price;
      }
      for (const slug of (row.stores ?? "").split(",")) if (slug) inStockStores.add(slug);
    }
    return {
      titles: group.members.map((member) => member.titleEn),
      inStockStores: [...inStockStores].sort(),
      from,
    };
  });
}

suite("the DJI Mic Mini 2 kits over the production snapshot", () => {
  let db: PgliteDb;

  beforeAll(async () => {
    db = await createPgliteCatalogDb();
    await applyMigrations(db);
  });

  afterAll(async () => {
    await db.close();
  });

  it("splits the 1 TX kit from the 2 TX + charging case kit", async () => {
    const retailers = new Map<string, string>();
    await stream<RetailerRow>("retailers", (row) => {
      retailers.set(row.id, row.slug);
    });

    const offers = new Map<string, OfferRow>();
    await stream<OfferRow>("offers", (row) => {
      offers.set(`${row.retailer_id}|${row.external_id}`, row);
    });

    const raws: RawRow[] = [];
    await stream<RawRow>("raw_offers", (row) => {
      if (KIT_RE.test(row.payload?.title ?? "")) raws.push(row);
    });
    // The rebuild resolves in retailer-then-external cursor order.
    raws.sort((a, b) =>
      a.retailer_id === b.retailer_id
        ? a.external_id.localeCompare(b.external_id)
        : a.retailer_id.localeCompare(b.retailer_id),
    );

    const localId = new Map<string, string>();
    for (const slug of new Set(raws.map((row) => retailers.get(row.retailer_id) ?? ""))) {
      if (!slug) continue;
      const retailer = await upsertRetailer(db, {
        slug,
        name: slug,
        baseUrl: `https://${slug}.example`,
        sourceKind: "shopify_json",
        politeness: SHOPIFY_POLITENESS,
      });
      localId.set(slug, retailer.id);
    }

    const runs = new Map<string, string>();
    for (const row of raws) {
      const slug = retailers.get(row.retailer_id) ?? "";
      const retailerId = localId.get(slug);
      if (!retailerId) continue;
      const offer = offers.get(`${row.retailer_id}|${row.external_id}`);
      const raw = {
        ...row.payload,
        title: row.payload.title ?? "",
        externalId: row.external_id,
        sourceUrl: row.payload.sourceUrl ?? "",
        priceKwd: offer?.price_kwd ?? row.payload.priceKwd ?? "0.000",
        inStock: offer?.in_stock ?? row.payload.inStock ?? false,
        fetchedAt: row.payload.fetchedAt ? new Date(row.payload.fetchedAt) : new Date(),
        identities: row.payload.identities ?? [],
        imageUrls: [],
        attributes: row.payload.attributes ?? {},
      } as RawProduct;
      const runId = runs.get(slug) ?? (await startRun(db, retailerId, "full"));
      runs.set(slug, runId);
      await storeRawProduct(db, { retailerId, runId }, raw);
    }

    const painted = await cards(db);
    // eslint-disable-next-line no-console
    console.log(painted.map((card) => JSON.stringify(card)).join("\n"));

    // No row may hold two stated transmitter counts.
    const { rows: rowsByProduct } = await db.query<{ titles: string[] }>(
      `select array_agg(o.axes->>'transmitters') as titles
         from products p join offers o on o.product_id = p.id
        where p.status = 'active'
        group by p.id`,
    );
    for (const row of rowsByProduct) {
      expect(new Set(row.titles.filter(Boolean)).size).toBeLessThanOrEqual(1);
    }

    const twoTx = painted.find((card) =>
      card.titles.some((title) => transmittersOf(title) === "2" && /charging case/i.test(title)),
    );
    expect(twoTx).toBeDefined();
    expect(twoTx?.titles.every((title) => transmittersOf(title) !== "1")).toBe(true);
    expect(twoTx?.from).toBe(28.53);
    expect(twoTx?.inStockStores).toContain("noon-kw");
    expect(twoTx?.inStockStores).toContain("astore");

    const oneTx = painted.find(
      (card) =>
        card.titles.some((title) => transmittersOf(title) === "1") &&
        card.titles.every((title) => transmittersOf(title) !== "2") &&
        card.from === 20,
    );
    expect(oneTx).toBeDefined();
    expect(oneTx?.inStockStores).toEqual(["wibi", "zayoom"]);
  }, 120_000);
});
