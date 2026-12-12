import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { applyMigrations } from "@/lib/catalog/migrate";
import { createPgliteCatalogDb, type PgliteDb } from "@/lib/catalog/pglite";
import { upsertRetailer } from "@/lib/catalog/retailers";
import { SHOPIFY_POLITENESS } from "@/lib/retailers/politeness";
import {
  addAlias,
  decideReview,
  deleteAlias,
  detachOffersByTitle,
  listAliases,
  loadReviewQueue,
  mergeProducts,
  reviewKindCounts,
  normalizeAlias,
  pendingReviewCount,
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
    "truncate retailers, products, product_identities, offers, price_history, images, raw_offers, ingest_runs, review_queue, aliases restart identity cascade",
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

async function product(input: { slug: string; title: string; brand?: string | null }): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into products (slug, title_en, brand) values ($1, $2, $3) returning id`,
    [input.slug, input.title, input.brand ?? null],
  );
  return rows[0].id;
}

async function offer(input: { productId: string; externalId: string; price: string }): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into offers (retailer_id, product_id, external_id, source_url, price_kwd, in_stock, fetched_at)
     values ($1, $2, $3, $4, $5, true, now()) returning id`,
    [blinkId, input.productId, input.externalId, `https://blink.com.kw/products/${input.externalId}`, input.price],
  );
  return rows[0].id;
}

async function review(input: {
  kind: string;
  productId?: string | null;
  candidateProductId?: string | null;
  title: string;
  candidateTitle?: string | null;
  retailerId?: string | null;
  reason?: string;
}): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into review_queue (kind, product_id, candidate_product_id, retailer_id, title, candidate_title, reason)
     values ($1, $2, $3, $4, $5, $6, $7) returning id`,
    [
      input.kind,
      input.productId ?? null,
      input.candidateProductId ?? null,
      input.retailerId ?? null,
      input.title,
      input.candidateTitle ?? null,
      input.reason ?? "test reason",
    ],
  );
  return rows[0].id;
}

describe("match review queue", () => {
  it("reads pending items only, with the products they concern", async () => {
    const joined = await product({ slug: "bd-air-fryer", title: "Black+Decker Air Fryer AF3500" });
    const incoming = await product({ slug: "maggi-air-fryer", title: "Maggi Air Fryer Mix 65 g" });
    await review({
      kind: "conflict",
      productId: incoming,
      candidateProductId: joined,
      title: "Maggi Air Fryer Mix 65 g",
      candidateTitle: "Black+Decker Air Fryer AF3500",
      retailerId: blinkId,
    });
    const decided = await review({ kind: "new_brand", productId: incoming, title: "Old item" });
    await db.query("update review_queue set status = 'accepted' where id = $1", [decided]);

    const queue = await loadReviewQueue(db);
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      kind: "conflict",
      title: "Maggi Air Fryer Mix 65 g",
      candidateTitle: "Black+Decker Air Fryer AF3500",
      retailer: "Blink",
      productSlug: "maggi-air-fryer",
      candidateSlug: "bd-air-fryer",
    });
    expect(await pendingReviewCount(db)).toBe(1);
    expect(await reviewKindCounts(db)).toEqual({ conflict: 1 });
  });

  it("accepting a conflict merges the two products and caches the alias", async () => {
    const candidate = await product({ slug: "bd-af3500", title: "Black+Decker Air Fryer AF3500" });
    const incoming = await product({ slug: "bd-af3500-alt", title: "Black and Decker AF3500 Air Fryer" });
    const offerId = await offer({ productId: incoming, externalId: "af3500", price: "13.450" });
    const id = await review({
      kind: "conflict",
      productId: incoming,
      candidateProductId: candidate,
      title: "Black and Decker AF3500 Air Fryer",
      candidateTitle: "Black+Decker Air Fryer AF3500",
      retailerId: blinkId,
    });

    const outcome = await decideReview(db, { id, decision: "accepted" });
    expect(outcome).toMatchObject({ kind: "conflict", mergedInto: candidate });

    const moved = await db.query<{ product_id: string }>("select product_id from offers where id = $1", [offerId]);
    expect(moved.rows[0].product_id).toBe(candidate);
    const remaining = await db.query<{ count: number }>("select count(*)::int as count from products");
    expect(remaining.rows[0].count).toBe(1);
    const queue = await db.query<{ status: string; decided_by: string }>(
      "select status, decided_by from review_queue where id = $1",
      [id],
    );
    expect(queue.rows[0]).toEqual({ status: "accepted", decided_by: "admin" });
    const aliases = await listAliases(db);
    expect(aliases[0]).toMatchObject({ alias: "Black and Decker AF3500 Air Fryer", productId: candidate });
    expect(aliases[0].decidedBy).toBe("manual");
  });

  it("rejecting a join splits the matching listing back off into its own product", async () => {
    const joined = await product({ slug: "quest-3s", title: "Oculus Meta Quest 3S 128GB" });
    const offerId = await offer({ productId: joined, externalId: "screen-guard", price: "2.900" });
    await offer({ productId: joined, externalId: "quest", price: "129.000" });
    await db.query(
      `insert into raw_offers (retailer_id, external_id, source_url, payload, fetched_at)
       values ($1, 'screen-guard', 'https://blink.com.kw/products/screen-guard',
               '{"title":"Monkey King Tempered Glass Screen Protector","brand":"Monkey King"}'::jsonb, now())`,
      [blinkId],
    );
    const id = await review({
      kind: "join",
      productId: joined,
      title: "Monkey King Tempered Glass Screen Protector",
      retailerId: blinkId,
    });

    const outcome = await decideReview(db, { id, decision: "rejected" });
    expect(outcome.detached).toBeTruthy();

    const moved = await db.query<{ product_id: string; title_en: string; status: string }>(
      `select o.product_id, p.title_en, p.status
         from offers o join products p on p.id = o.product_id
        where o.id = $1`,
      [offerId],
    );
    expect(moved.rows[0]).toMatchObject({
      product_id: outcome.detached,
      title_en: "Monkey King Tempered Glass Screen Protector",
      status: "review",
    });
    const aliases = await listAliases(db);
    expect(aliases.some((alias) => alias.productId === outcome.detached)).toBe(true);
  });

  it("accepting a join keeps the product and caches the title", async () => {
    const joined = await product({ slug: "kettle", title: "Travel kettle" });
    const id = await review({ kind: "join", productId: joined, title: "Wansa Travel Kettle", retailerId: blinkId });
    const outcome = await decideReview(db, { id, decision: "accepted" });
    expect(outcome.mergedInto).toBeNull();
    expect(outcome.detached).toBeNull();
    const aliases = await listAliases(db);
    expect(aliases[0].productId).toBe(joined);
    const status = await db.query<{ status: string }>("select status from review_queue where id = $1", [id]);
    expect(status.rows[0].status).toBe("accepted");
  });

  it("rejecting a conflict keeps the products apart", async () => {
    const candidate = await product({ slug: "candidate", title: "Candidate" });
    const incoming = await product({ slug: "incoming", title: "Incoming" });
    const id = await review({
      kind: "conflict",
      productId: incoming,
      candidateProductId: candidate,
      title: "Incoming",
      retailerId: blinkId,
    });
    await decideReview(db, { id, decision: "rejected" });
    const remaining = await db.query<{ count: number }>("select count(*)::int as count from products");
    expect(remaining.rows[0].count).toBe(2);
    const aliases = await listAliases(db);
    expect(aliases[0].productId).toBe(incoming);
  });

  it("refuses to decide the same item twice", async () => {
    const id = await review({ kind: "new_brand", title: "Newco" });
    await decideReview(db, { id, decision: "accepted" });
    await expect(decideReview(db, { id, decision: "rejected" })).rejects.toThrow(/already accepted/);
  });

  it("merges without leaving unique-key collisions behind", async () => {
    const target = await product({ slug: "target", title: "Target" });
    const source = await product({ slug: "source", title: "Source" });
    await db.query(
      "insert into images (product_id, retailer_id, source_url, status) values ($1, $2, 'https://cdn/same.jpg', 'pending')",
      [target, blinkId],
    );
    await db.query(
      "insert into images (product_id, retailer_id, source_url, status) values ($1, $2, 'https://cdn/same.jpg', 'pending')",
      [source, blinkId],
    );
    await mergeProducts(db, source, target);
    const images = await db.query<{ count: number }>("select count(*)::int as count from images");
    expect(images.rows[0].count).toBe(1);
    const products = await db.query<{ count: number }>("select count(*)::int as count from products");
    expect(products.rows[0].count).toBe(1);
  });

  it("keeps both retailers' photo rows when they share a URL across a merge", async () => {
    const target = await product({ slug: "target", title: "Target" });
    const source = await product({ slug: "source", title: "Source" });
    const quadraId = (
      await upsertRetailer(db, {
        slug: "quadra",
        name: "Quadra",
        baseUrl: "https://quadrastores.com",
        sourceKind: "shopify_json",
        politeness: SHOPIFY_POLITENESS,
      })
    ).id;
    await db.query(
      "insert into images (product_id, retailer_id, source_url, status) values ($1, $2, 'https://cdn/same.jpg', 'pending')",
      [target, blinkId],
    );
    await db.query(
      "insert into images (product_id, retailer_id, source_url, status) values ($1, $2, 'https://cdn/same.jpg', 'pending')",
      [source, quadraId],
    );
    await mergeProducts(db, source, target);
    const images = await db.query<{ retailer_id: string }>(
      "select retailer_id from images where product_id = $1",
      [target],
    );
    expect(images.rows.map((row) => row.retailer_id).sort()).toEqual([quadraId, blinkId].sort());
  });

  it("detaches nothing when the listing title does not match", async () => {
    const joined = await product({ slug: "p", title: "Product" });
    await offer({ productId: joined, externalId: "x", price: "10.000" });
    expect(await detachOffersByTitle(db, { productId: joined, retailerId: blinkId, title: "Other" })).toBeNull();
  });

  it("keeps the photo with the offer it detaches", async () => {
    const joined = await product({ slug: "p", title: "Product" });
    await offer({ productId: joined, externalId: "x", price: "10.000" });
    await db.query(
      `insert into raw_offers (retailer_id, external_id, source_url, payload, fetched_at)
       values ($1, 'x', 'https://blink.com.kw/products/x',
               '{"title":"Product","imageUrls":["https://cdn/p.jpg"]}'::jsonb, now())`,
      [blinkId],
    );
    await db.query(
      "insert into images (product_id, retailer_id, source_url, status) values ($1, $2, 'https://cdn/p.jpg', 'stored')",
      [joined, blinkId],
    );
    const created = await detachOffersByTitle(db, { productId: joined, retailerId: blinkId, title: "Product" });
    const { rows } = await db.query<{ product_id: string }>(
      "select product_id from images where source_url = 'https://cdn/p.jpg'",
    );
    expect(rows.map((row) => row.product_id)).toContain(created);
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
