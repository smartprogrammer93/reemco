import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { readFamilyVariantRows } from "@/lib/catalog/variants-read";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";

let catalog: TestCatalog;

beforeEach(async () => {
  catalog = await createTestCatalog();
});

afterAll(async () => {
  await catalog?.db.close();
});

async function seedFamily(): Promise<{ baseId: string; variantId: string }> {
  await store(
    catalog,
    catalog.blinkId,
    rawItem({
      externalId: "phone-256",
      sourceUrl: "https://blink.com.kw/products/phone-256",
      title: "Phone 256 GB",
      identities: [{ kind: "mpn", value: "PHONE-256", scope: "global" }],
      categorySlug: "phones",
      attributes: { storage: "256 GB", color: "Black" },
    }),
  );
  await store(
    catalog,
    catalog.blinkId,
    rawItem({
      externalId: "phone-512",
      sourceUrl: "https://blink.com.kw/products/phone-512",
      title: "Phone 512 GB",
      identities: [{ kind: "mpn", value: "PHONE-512", scope: "global" }],
      categorySlug: "phones",
      attributes: { storage: "512 GB", color: "Black" },
    }),
  );
  const rows = await catalog.db.query<{ id: string; title_en: string }>(
    "select id, title_en from products order by title_en",
  );
  const base = rows.rows.find((row) => row.title_en === "Phone 256 GB")!;
  const variant = rows.rows.find((row) => row.title_en === "Phone 512 GB")!;
  await catalog.db.query("update products set family_id = $1::uuid where id = $2::uuid", [
    base.id,
    variant.id,
  ]);
  return { baseId: base.id, variantId: variant.id };
}

describe("family variant rows", () => {
  it("returns the head and its variants from either spelling", async () => {
    const { baseId, variantId } = await seedFamily();
    const fromHead = await readFamilyVariantRows(catalog.db, baseId);
    const fromVariant = await readFamilyVariantRows(catalog.db, variantId);
    expect(fromHead.map((row) => row.id).sort()).toEqual([baseId, variantId].sort());
    expect(fromVariant.map((row) => row.id).sort()).toEqual([baseId, variantId].sort());
  });

  it("returns just the product when it has no family rows", async () => {
    await store(
      catalog,
      catalog.blinkId,
      rawItem({
        externalId: "solo",
        sourceUrl: "https://blink.com.kw/products/solo",
        title: "Solo Thing",
        attributes: {},
        identities: [{ kind: "mpn", value: "SOLO-1", scope: "global" }],
      }),
    );
    const row = await catalog.db.query<{ id: string }>(
      "select id from products where title_en = 'Solo Thing'",
    );
    const rows = await readFamilyVariantRows(catalog.db, row.rows[0].id);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(row.rows[0].id);
  });

  it("finds siblings through family_key when family_id is null, and keeps the model guard", async () => {
    for (const [externalId, title] of [
      ["ip-blue", "Apple iPhone 17 Pro 256GB Deep Blue"],
      ["ip-silver", "Apple iPhone 17 Pro 256GB Silver"],
      ["fit4", "Huawei Fit 4 Smart Watch Purple"],
    ] as const) {
      await store(
        catalog,
        catalog.blinkId,
        rawItem({
          externalId,
          sourceUrl: `https://blink.com.kw/products/${externalId}`,
          title,
          attributes: {},
          identities: [{ kind: "mpn", value: externalId.toUpperCase(), scope: "global" }],
        }),
      );
    }
    // The matcher's bad family key spans the iPhone rows and the Fit 4; the
    // rows carry no family_id, so only the title's model tokens can separate.
    await catalog.db.query(
      "update products set family_id = null, family_key = 'apple|iphone17 pro' where title_en like 'Apple iPhone 17 Pro%' or title_en like 'Huawei Fit 4%'",
    );
    const rows = await catalog.db.query<{ id: string; title_en: string }>(
      "select id, title_en from products where title_en in ('Apple iPhone 17 Pro 256GB Deep Blue','Apple iPhone 17 Pro 256GB Silver','Huawei Fit 4 Smart Watch Purple')",
    );
    const blue = rows.rows.find((row) => row.title_en.endsWith("Deep Blue"))!;
    const silver = rows.rows.find((row) => row.title_en.endsWith("Silver"))!;
    const fit4 = rows.rows.find((row) => row.title_en.startsWith("Huawei"))!;
    const variants = await readFamilyVariantRows(catalog.db, blue.id);
    const ids = variants.map((row) => row.id);
    expect(ids).toContain(blue.id);
    expect(ids).toContain(silver.id);
    expect(ids).not.toContain(fit4.id);
  });

  it("keeps bundles, accessories, other grades and other categories out of the picker", async () => {
    for (const [externalId, title] of [
      ["plain-blue", "Apple iPhone 17 Pro 256GB Deep Blue"],
      ["plain-silver", "Apple iPhone 17 Pro 256GB Silver"],
      ["bundle-orange", "Bundle Offer - Apple iPhone 17 Pro 256GB Cosmic Orange"],
      ["case-midnight", "UNIQ iPhone 17 Pro MagSafe Case Midnight"],
      ["renewed", "Apple Renewed - iPhone 17 Pro 256GB Gold"],
      ["other-category", "Apple iPhone 17 Pro 256GB Blue"],
    ] as const) {
      await store(
        catalog,
        catalog.blinkId,
        rawItem({
          externalId,
          sourceUrl: `https://blink.com.kw/products/${externalId}`,
          title,
          attributes: {},
          identities: [{ kind: "mpn", value: externalId.toUpperCase(), scope: "global" }],
        }),
      );
    }
    await catalog.db.query(
      "update products set family_id = null, family_key = 'apple|iphone17 pro' where title_en in ('Apple iPhone 17 Pro 256GB Deep Blue','Apple iPhone 17 Pro 256GB Silver','Bundle Offer - Apple iPhone 17 Pro 256GB Cosmic Orange','UNIQ iPhone 17 Pro MagSafe Case Midnight','Apple Renewed - Apple iPhone 17 Pro 256GB Gold','Apple iPhone 17 Pro 256GB Blue')",
    );
    await catalog.db.query(
      "update products set accessory = true where title_en like 'UNIQ%'",
    );
    await catalog.db.query(
      "update products set bundle = true where title_en like 'Bundle Offer%'",
    );
    await catalog.db.query(
      "update products set category_id = null where title_en = 'Apple iPhone 17 Pro 256GB Blue'",
    );
    const rows = await catalog.db.query<{ id: string; title_en: string }>(
      "select id, title_en from products",
    );
    const byTitle = new Map(rows.rows.map((row) => [row.title_en, row.id]));
    const blue = byTitle.get("Apple iPhone 17 Pro 256GB Deep Blue")!;
    const silver = byTitle.get("Apple iPhone 17 Pro 256GB Silver")!;
    const variants = await readFamilyVariantRows(catalog.db, blue);
    const ids = variants.map((row) => row.id);
    expect(ids).toContain(blue);
    expect(ids).toContain(silver);
    expect(ids).not.toContain(byTitle.get("Bundle Offer - Apple iPhone 17 Pro 256GB Cosmic Orange"));
    expect(ids).not.toContain(byTitle.get("UNIQ iPhone 17 Pro MagSafe Case Midnight"));
    expect(ids).not.toContain(byTitle.get("Apple Renewed - Apple iPhone 17 Pro 256GB Gold"));
    expect(ids).not.toContain(byTitle.get("Apple iPhone 17 Pro 256GB Blue"));
  });
});
