import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { readProduct } from "@/lib/catalog/product-read";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { applicablePromotions } from "@/lib/promotions/apply";
import { readPromotions } from "@/lib/promotions/read";
import { upsertBankCardOffer, upsertCoupon } from "@/lib/promotions/write";

let catalog: TestCatalog;

beforeEach(async () => {
  catalog = await createTestCatalog();
});

afterAll(async () => {
  await catalog?.db.close();
});

const NOW = new Date("2026-12-20T12:00:00Z");
const DAY = 24 * 60 * 60 * 1000;

describe("promotion catalog writes", () => {
  it("stores a bank-card offer with its source and read time, and reads it back", async () => {
    const id = await upsertBankCardOffer(catalog.db, {
      bank: "gulf_bank",
      cardLabel: "LuLu Prepaid Cashback Card",
      retailerSlug: "lulu",
      discountKind: "percent",
      discountValue: "5",
      upTo: true,
      termsEn: "Up to 5% cashback at LuLu Hypermarket.",
      sourceUrl: "https://www.e-gulfbank.com/en/personal/cards/prepaidcards/lulu-prepaid-cashback-card/",
      fetchedAt: new Date(NOW.getTime() - DAY),
      validatedAt: new Date(NOW.getTime() - DAY),
      endsAt: new Date(NOW.getTime() + 30 * DAY),
    });
    const promotions = await readPromotions(catalog.db, { now: NOW });
    const stored = promotions.find((promotion) => promotion.id === id);
    expect(stored).toMatchObject({
      kind: "bank_card",
      bank: "gulf_bank",
      retailerSlug: "lulu",
      retailerName: "Lulu",
      discountKind: "percent",
      discountValue: "5",
      upTo: true,
      status: "active",
      sourceUrl: "https://www.e-gulfbank.com/en/personal/cards/prepaidcards/lulu-prepaid-cashback-card/",
    });
    expect(stored?.fetchedAt).toBe(new Date(NOW.getTime() - DAY).toISOString());
  });

  it("stores a validated coupon and applies it to an offer at that retailer", async () => {
    const id = await upsertCoupon(catalog.db, {
      retailerSlug: "blink",
      code: "BLINK10",
      descriptionEn: "10% off your first order",
      discountKind: "percent",
      discountValue: "10",
      sourceUrl: "https://blink.com.kw/pages/offers",
      fetchedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
      validatedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
      endsAt: new Date(NOW.getTime() + 30 * DAY),
    });
    const promotions = await readPromotions(catalog.db, { now: NOW, retailerSlugs: ["blink"] });
    expect(promotions.map((promotion) => promotion.id)).toContain(id);
    const applied = applicablePromotions({ retailer: "blink", priceKwd: "100.000" }, promotions, NOW.getTime());
    expect(applied.coupon?.savingKwd).toBe("10.000");
  });

  it("refreshes the same rule instead of duplicating it", async () => {
    const rule = {
      bank: "nbk" as const,
      cardLabel: "NBK cards",
      retailerSlug: "quadra",
      discountKind: "percent" as const,
      discountValue: "5",
      sourceUrl: "https://www.nbk.com/kuwait/nbk-rewards/search-offers.html",
      fetchedAt: new Date(NOW.getTime() - 2 * DAY),
      endsAt: new Date(NOW.getTime() + 30 * DAY),
    };
    const first = await upsertBankCardOffer(catalog.db, rule);
    const second = await upsertBankCardOffer(catalog.db, { ...rule, fetchedAt: new Date(NOW.getTime() - DAY) });
    expect(second).toBe(first);
    const rows = await readPromotions(catalog.db, { now: NOW });
    expect(rows.filter((promotion) => promotion.retailerSlug === "quadra")).toHaveLength(1);
  });

  it("drops an expired rule at read time", async () => {
    await upsertBankCardOffer(catalog.db, {
      bank: "kfh",
      cardLabel: "KFH cards",
      retailerSlug: "lulu",
      discountKind: "percent",
      discountValue: "15",
      endsAt: new Date(NOW.getTime() - DAY),
      sourceUrl: "https://www.kfh.com/en/home/Personal/Cards/Promotions/Cards-Offers-Promotions/Alpha-Store.html",
      fetchedAt: new Date(NOW.getTime() - 2 * DAY),
    });
    const rows = await readPromotions(catalog.db, { now: NOW });
    expect(rows.filter((promotion) => promotion.retailerSlug === "lulu")).toHaveLength(0);
  });

  it("rejects an amount, percent, URL or retailer it cannot trust", async () => {
    const base = {
      bank: "nbk" as const,
      cardLabel: "NBK cards",
      retailerSlug: "lulu",
      discountKind: "percent" as const,
      sourceUrl: "https://www.nbk.com/kuwait/nbk-rewards/search-offers.html",
      fetchedAt: new Date(NOW),
      endsAt: new Date(NOW.getTime() + 30 * DAY),
    };
    await expect(upsertBankCardOffer(catalog.db, { ...base, discountValue: "120" })).rejects.toThrow(
      /0–100/,
    );
    await expect(upsertBankCardOffer(catalog.db, { ...base, discountValue: "0" })).rejects.toThrow(
      /0–100/,
    );
    await expect(
      upsertBankCardOffer(catalog.db, { ...base, discountValue: "5", sourceUrl: "nbk.com" }),
    ).rejects.toThrow(/absolute URL/);
    await expect(
      upsertBankCardOffer(catalog.db, { ...base, discountValue: "5", retailerSlug: "nowhere" }),
    ).rejects.toThrow(/unknown or disabled/);
    // A promotion that does not state when it ends is rejected, not shown
    // forever.
    await expect(
      upsertBankCardOffer(catalog.db, { ...base, discountValue: "5", endsAt: null }),
    ).rejects.toThrow(/endsAt is required/);
    await expect(
      upsertCoupon(catalog.db, {
        retailerSlug: "lulu",
        descriptionEn: "5 KD off",
        discountKind: "fixed",
        discountValue: "5.00",
        sourceUrl: "https://lulukuwait.com/offers",
        fetchedAt: new Date(NOW),
        endsAt: new Date(NOW.getTime() + 30 * DAY),
      }),
    ).resolves.toBeTruthy();
    await expect(
      upsertCoupon(catalog.db, {
        retailerSlug: "lulu",
        descriptionEn: "5 KD off",
        discountKind: "fixed",
        discountValue: "five",
        sourceUrl: "https://lulukuwait.com/offers",
        fetchedAt: new Date(NOW),
        endsAt: new Date(NOW.getTime() + 30 * DAY),
      }),
    ).rejects.toThrow(/KWD amount/);
  });
});

describe("seeded campaigns", () => {
  it("lands a seed row only for a retailer the catalog has ingested", async () => {
    // The migration runs before any retailer exists in a test catalog, so the
    // seed is a no-op there; re-running it with Lulu ingested proves the
    // insert-select shape lands a real row and skips the absent stores.
    const sql = await readFile(resolve(process.cwd(), "db/migrations/0007_promotions.sql"), "utf8");
    await catalog.db.exec(sql);
    const promotions = await readPromotions(catalog.db, { now: NOW });
    const lulu = promotions.filter((promotion) => promotion.retailerSlug === "lulu");
    expect(lulu).toHaveLength(1);
    expect(lulu[0]).toMatchObject({
      bank: "gulf_bank",
      discountValue: "5",
      upTo: true,
      sourceUrl:
        "https://www.e-gulfbank.com/en/personal/cards/prepaidcards/lulu-prepaid-cashback-card/",
    });
    expect(promotions.some((promotion) => promotion.retailerSlug === "xcite")).toBe(false);
  });
});

describe("product read carries promotions", () => {
  it("shows the applicable coupon on the offer it applies to", async () => {
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "100.000", fetchedAt: new Date(NOW.getTime() - 60 * 60 * 1000) }));
    await upsertCoupon(catalog.db, {
      retailerSlug: "blink",
      code: "BLINK10",
      descriptionEn: "10% off your first order",
      discountKind: "percent",
      discountValue: "10",
      sourceUrl: "https://blink.com.kw/pages/offers",
      fetchedAt: new Date(NOW.getTime() - 60 * 60 * 1000),
      endsAt: new Date(NOW.getTime() + 30 * DAY),
    });
    const { rows } = await catalog.db.query<{ slug: string }>("select slug from products limit 1");
    const product = await readProduct(catalog.db, rows[0].slug, { now: NOW });
    expect(product).not.toBeNull();
    const offer = product?.offers.find((row) => row.retailer.slug === "blink");
    expect(offer?.promotions).toHaveLength(1);
    expect(offer?.promotions[0]).toMatchObject({
      kind: "coupon",
      savingKwd: "10.000",
      sourceUrl: "https://blink.com.kw/pages/offers",
    });
    expect(offer?.promotions[0].line).toContain("BLINK10");
    // The comparison price is untouched: a promotion is not a price.
    expect(offer?.priceKwd).toBe("100.000");
    expect(offer?.totalKwd).toBe("100.000");
  });
});
