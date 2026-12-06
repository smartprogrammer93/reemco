import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import {
  addAlias,
  deleteAlias,
  detachOffer,
  listAliases,
  loadNewBrands,
  loadOutliers,
  loadLowConfidence,
  loadReviewQueue,
  newBrandSubject,
  normalizeAlias,
  recordDecision,
  setProductStatus,
  updateAlias,
} from "@/lib/admin/review";

let db: PgliteDb;
let blinkId: string;

beforeAll(async () => {
  db = await createPgliteCatalogDb();
  await applyMigrations(db);
});

afterAll(async () => {
  await db.close();
});

beforeEach(async () => {
  await db.exec(
    "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, match_review_decisions restart identity cascade",
  );
  blinkId = (
    await upsertRetailer(db, {
      slug: "blink",
      name: "Blink",
      baseUrl: "https://blink.com.kw",
      sourceKind: "shopify_json",
      politeness: SHOPIFY_POLITENESS,
    })
  ).id;
});

async function product(input: {
  slug: string;
  title: string;
  brand?: string | null;
  status?: string;
  createdAt?: string;
}): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into products (slug, title_en, brand, status, created_at)
     values ($1, $2, $3, $4, ${input.createdAt ?? "now()"}) returning id`,
    [input.slug, input.title, input.brand ?? null, input.status ?? "active"],
  );
  return rows[0].id;
}

async function offer(input: {
  productId: string;
  externalId: string;
  price: string;
  fetchedAt?: string;
  inStock?: boolean;
}): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at)
     values ($1, $2, $3, $4, $5, $6, ${input.fetchedAt ?? "now()"}) returning id`,
    [
      blinkId,
      input.productId,
      input.externalId,
      `https://blink.com.kw/products/${input.externalId}`,
      input.price,
      input.inStock ?? true,
    ],
  );
  return rows[0].id;
}

describe("match review queue", () => {
  it("lists flagged products, then hides a decided item", async () => {
    const flagged = await product({
      slug: "air-fryer-af3500",
      title: "Black+Decker Air Fryer AF3500",
      status: "review",
    });
    const active = await product({ slug: "toaster", title: "Toaster", status: "active" });
    await offer({ productId: flagged, externalId: "a", price: "13.450" });
    await offer({ productId: active, externalId: "b", price: "9.900" });

    const before = await loadLowConfidence(db);
    expect(before.map((item) => item.slug)).toEqual(["air-fryer-af3500"]);
    expect(before[0].offerCount).toBe(1);

    await recordDecision(db, {
      kind: "low_confidence",
      subject: flagged,
      decision: "approved",
    });
    expect(await loadLowConfidence(db)).toEqual([]);
  });

  it("moves a product's status on approve/reject", async () => {
    const id = await product({ slug: "p1", title: "Product", status: "review" });
    await setProductStatus(db, id, "active");
    const active = await db.query<{ status: string }>("select status from products where id = $1", [id]);
    expect(active.rows[0].status).toBe("active");
    await setProductStatus(db, id, "archived");
    const archived = await db.query<{ status: string }>("select status from products where id = $1", [id]);
    expect(archived.rows[0].status).toBe("archived");
  });

  it("flags a price more than 60% below the product median", async () => {
    const id = await product({ slug: "kettle", title: "Travel kettle" });
    await offer({ productId: id, externalId: "cheap", price: "3.900" });
    await offer({ productId: id, externalId: "full", price: "100.000" });

    const outliers = await loadOutliers(db);
    expect(outliers).toHaveLength(1);
    expect(outliers[0].priceKwd).toBe("3.900");
    expect(outliers[0].medianKwd).toBe("51.950");
    expect(outliers[0].ratio).toBeCloseTo(3.9 / 51.95, 4);
    expect(outliers[0].productOfferCount).toBe(2);

    await recordDecision(db, {
      kind: "price_outlier",
      subject: outliers[0].offerId,
      decision: "approved",
    });
    expect(await loadOutliers(db)).toEqual([]);
  });

  it("needs at least two live offers and a fresh in-stock price", async () => {
    const single = await product({ slug: "single", title: "Single offer" });
    await offer({ productId: single, externalId: "only", price: "1.000" });

    const stale = await product({ slug: "stale", title: "Stale pair" });
    await offer({ productId: stale, externalId: "old-cheap", price: "1.000", fetchedAt: "now() - interval '72 hours'" });
    await offer({ productId: stale, externalId: "old-full", price: "100.000", fetchedAt: "now() - interval '72 hours'" });

    expect(await loadOutliers(db)).toEqual([]);
  });

  it("lists brands first seen inside the 14-day window only", async () => {
    await product({
      slug: "new-brand",
      title: "Newco blender",
      brand: "Newco",
      createdAt: "now() - interval '2 days'",
    });
    await product({
      slug: "old-brand",
      title: "Oldco blender",
      brand: "Oldco",
      createdAt: "now() - interval '30 days'",
    });

    const brands = await loadNewBrands(db);
    expect(brands.map((item) => item.brand)).toEqual(["Newco"]);

    await recordDecision(db, {
      kind: "new_brand",
      subject: newBrandSubject("Newco"),
      decision: "approved",
    });
    expect(await loadNewBrands(db)).toEqual([]);
    expect(newBrandSubject("  NewCo ")).toBe("brand:newco");
  });

  it("detaches an outlier offer into its own review product", async () => {
    const id = await product({ slug: "rice-cooker", title: "Black+Decker rice cooker" });
    const cheap = await offer({ productId: id, externalId: "wansa-rc", price: "9.500" });
    await offer({ productId: id, externalId: "bd-rc", price: "15.000" });
    await db.query(
      `insert into raw_offers (retailer_id, external_id, source_url, payload, fetched_at)
       values ($1, 'wansa-rc', 'https://blink.com.kw/products/wansa-rc',
               '{"title":"Wansa Rice Cooker 900W","brand":"Wansa"}'::jsonb, now())`,
      [blinkId],
    );

    const detached = await detachOffer(db, cheap);
    const productRow = await db.query<{ title_en: string; brand: string; status: string }>(
      "select title_en, brand, status from products where id = $1",
      [detached],
    );
    expect(productRow.rows[0]).toEqual({
      title_en: "Wansa Rice Cooker 900W",
      brand: "Wansa",
      status: "review",
    });
    const moved = await db.query<{ product_id: string }>("select product_id from offers where id = $1", [cheap]);
    expect(moved.rows[0].product_id).toBe(detached);
  });

  it("loads all three queues together", async () => {
    const flagged = await product({ slug: "flagged", title: "Flagged", status: "review" });
    await offer({ productId: flagged, externalId: "f", price: "10.000" });
    const queue = await loadReviewQueue(db);
    expect(queue.lowConfidence).toHaveLength(1);
    expect(queue.outliers).toEqual([]);
    expect(queue.newBrands).toEqual([]);
  });
});

describe("aliases", () => {
  it("adds, lists, edits and deletes an alias", async () => {
    const id = await product({ slug: "iphone-17-pro", title: "Apple iPhone 17 Pro" });
    await addAlias(db, { kind: "title", alias: "ايفون 17 برو", productSlug: "iphone-17-pro" });

    let aliases = await listAliases(db);
    expect(aliases).toHaveLength(1);
    expect(aliases[0].productId).toBe(id);
    expect(aliases[0].decidedBy).toBe("manual");
    expect(normalizeAlias("  ايفون   17 برو ")).toBe("ايفون 17 برو");

    await updateAlias(db, { id: aliases[0].id, alias: "iphone 17 pro max", productSlug: "iphone-17-pro" });
    aliases = await listAliases(db);
    expect(aliases[0].alias).toBe("iphone 17 pro max");
    expect(aliases[0].normalized).toBe("IPHONE 17 PRO MAX");

    await deleteAlias(db, aliases[0].id);
    expect(await listAliases(db)).toEqual([]);
  });

  it("rejects an unknown product slug", async () => {
    await expect(
      addAlias(db, { kind: "title", alias: "ghost", productSlug: "does-not-exist" }),
    ).rejects.toThrow(/no product with slug/);
  });
});
