import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { validatedDrops, MIN_VALIDATED_DROP_PERCENT } from "@/lib/catalog/validated-price";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import type { ProductIdentity } from "@/lib/retailers/types";

let catalog: TestCatalog;

beforeEach(async () => {
  catalog = await createTestCatalog();
});

afterAll(async () => {
  await catalog?.db.close();
});

const NOW = new Date("2026-12-20T12:00:00Z");

describe("validated price drops", () => {
  it("validates a drop from our own observation of the higher price", async () => {
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "349.000", fetchedAt: new Date("2026-12-01T09:00:00Z") }));
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "299.000", fetchedAt: new Date("2026-12-10T09:00:00Z") }));

    const drops = await validatedDrops(catalog.db, { now: NOW, minDropPercent: 0 });
    expect(drops).toHaveLength(1);
    const drop = drops[0];
    expect(drop.currentPriceKwd).toBe("299.000");
    expect(drop.wasPriceKwd).toBe("349.000");
    expect(drop.dropPercent).toBe(14);
    expect(drop.dropObservedAt).toBe("2026-12-10T09:00:00.000Z");
    expect(drop.wasObservedAt).toBe("2026-12-01T09:00:00.000Z");

    // The claim is checkable: both ids are real price_history rows.
    const rows = await catalog.db.query<{ id: string; price_kwd: string }>(
      "select id::text, price_kwd::text from price_history where id = any($1::bigint[])",
      [[drop.wasObservationId, drop.dropObservationId]],
    );
    expect(rows.rows.map((row) => row.price_kwd).sort()).toEqual(["299.000", "349.000"]);
  });

  it("ignores a retailer strikethrough we never observed", async () => {
    await store(
      catalog,
      catalog.blinkId,
      rawItem({ priceKwd: "299.000", wasPriceKwd: "399.000", fetchedAt: new Date("2026-12-10T09:00:00Z") }),
    );
    const offer = await catalog.db.query<{ was_price_kwd: string }>(
      "select was_price_kwd::text from offers",
    );
    expect(offer.rows[0].was_price_kwd).toBe("399.000");

    const drops = await validatedDrops(catalog.db, { now: NOW, minDropPercent: 0 });
    expect(drops).toHaveLength(0);
  });

  it("does not list a drop whose was-price is older than 30 days", async () => {
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "349.000", fetchedAt: new Date("2026-10-01T09:00:00Z") }));
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "299.000", fetchedAt: new Date("2026-12-15T09:00:00Z") }));
    const drops = await validatedDrops(catalog.db, { now: NOW, minDropPercent: 0 });
    expect(drops).toHaveLength(0);
  });

  it("does not list a drop observed more than 30 days ago", async () => {
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "349.000", fetchedAt: new Date("2026-10-01T09:00:00Z") }));
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "299.000", fetchedAt: new Date("2026-10-20T09:00:00Z") }));
    const drops = await validatedDrops(catalog.db, { now: NOW, minDropPercent: 0 });
    expect(drops).toHaveLength(0);
  });

  it("is not a drop when only stock changed", async () => {
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "299.000", fetchedAt: new Date("2026-12-01T09:00:00Z") }));
    await store(
      catalog,
      catalog.blinkId,
      rawItem({ priceKwd: "299.000", inStock: false, fetchedAt: new Date("2026-12-05T09:00:00Z") }),
    );
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "299.000", fetchedAt: new Date("2026-12-10T09:00:00Z") }));
    const drops = await validatedDrops(catalog.db, { now: NOW, minDropPercent: 0 });
    expect(drops).toHaveLength(0);
  });

  it("skips an offer that is out of stock now", async () => {
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "349.000", fetchedAt: new Date("2026-12-01T09:00:00Z") }));
    await store(
      catalog,
      catalog.blinkId,
      rawItem({ priceKwd: "299.000", inStock: false, fetchedAt: new Date("2026-12-10T09:00:00Z") }),
    );
    const drops = await validatedDrops(catalog.db, { now: NOW, minDropPercent: 0 });
    expect(drops).toHaveLength(0);
  });

  it("applies the deals floor unless the caller asks for every drop", async () => {
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "349.000", fetchedAt: new Date("2026-12-01T09:00:00Z") }));
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "339.000", fetchedAt: new Date("2026-12-10T09:00:00Z") }));

    const floored = await validatedDrops(catalog.db, { now: NOW });
    expect(floored).toHaveLength(0);

    const all = await validatedDrops(catalog.db, { now: NOW, minDropPercent: 0 });
    expect(all).toHaveLength(1);
    expect(all[0].dropPercent).toBe(3);
    expect(MIN_VALIDATED_DROP_PERCENT).toBe(5);
  });

  it("finds the drop on one retailer while a sibling offer holds its price", async () => {
    const gtin: ProductIdentity[] = [{ kind: "gtin", value: "8801234567890", scope: "global" }];
    await store(
      catalog,
      catalog.blinkId,
      rawItem({ identities: gtin, priceKwd: "349.000", fetchedAt: new Date("2026-12-01T09:00:00Z") }),
    );
    await store(
      catalog,
      catalog.quadraId,
      rawItem({
        externalId: "quadra-honor-magic-9",
        sourceUrl: "https://quadrastores.com/products/honor-magic-9",
        identities: gtin,
        priceKwd: "500.000",
        fetchedAt: new Date("2026-12-01T09:00:00Z"),
      }),
    );
    await store(
      catalog,
      catalog.blinkId,
      rawItem({ identities: gtin, priceKwd: "299.000", fetchedAt: new Date("2026-12-10T09:00:00Z") }),
    );

    const drops = await validatedDrops(catalog.db, { now: NOW, minDropPercent: 0 });
    expect(drops).toHaveLength(1);
    expect(drops[0].retailerSlug).toBe("blink");
    expect(drops[0].productId).toBe(
      (await catalog.db.query<{ id: string }>("select id from products")).rows[0].id,
    );
  });

  it("scopes the scan to the offers a product page asked about", async () => {
    const blink = await store(
      catalog,
      catalog.blinkId,
      rawItem({ priceKwd: "349.000", fetchedAt: new Date("2026-12-01T09:00:00Z") }),
    );
    await store(
      catalog,
      catalog.quadraId,
      rawItem({
        externalId: "quadra-other",
        sourceUrl: "https://quadrastores.com/products/other",
        title: "Another Laptop",
        identities: [{ kind: "mpn", value: "OTHER-1", scope: "global" }] as ProductIdentity[],
        categorySlug: "laptops",
        priceKwd: "199.000",
        fetchedAt: new Date("2026-12-01T09:00:00Z"),
      }),
    );
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "299.000", fetchedAt: new Date("2026-12-10T09:00:00Z") }));
    await store(
      catalog,
      catalog.quadraId,
      rawItem({
        externalId: "quadra-other",
        sourceUrl: "https://quadrastores.com/products/other",
        title: "Another Laptop",
        identities: [{ kind: "mpn", value: "OTHER-1", scope: "global" }],
        categorySlug: "laptops",
        priceKwd: "149.000",
        fetchedAt: new Date("2026-12-10T09:00:00Z"),
      }),
    );

    const scoped = await validatedDrops(catalog.db, { now: NOW, offerIds: [blink.offerId], minDropPercent: 0 });
    expect(scoped).toHaveLength(1);
    expect(scoped[0].offerId).toBe(blink.offerId);
  });
});
