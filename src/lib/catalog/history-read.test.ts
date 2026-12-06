import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { readPriceHistory } from "@/lib/catalog/history-read";
import { createTestCatalog, daysBefore, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";

let catalog: TestCatalog;

beforeEach(async () => {
  catalog = await createTestCatalog();
});

afterAll(async () => {
  await catalog?.db.close();
});

const NOW = new Date("2026-12-20T12:00:00Z");

async function productId(): Promise<string> {
  return (await catalog.db.query<{ id: string }>("select id from products")).rows[0].id;
}

describe("price history read", () => {
  it("plots only our own observations in the 30/90/365-day windows", async () => {
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "500.000", fetchedAt: daysBefore(NOW, 60) }));
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "450.000", fetchedAt: daysBefore(NOW, 40) }));
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "400.000", fetchedAt: daysBefore(NOW, 10) }));
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "380.000", fetchedAt: daysBefore(NOW, 1) }));

    const history = await readPriceHistory(catalog.db, await productId(), { now: NOW });
    const thirty = history.windows.find((window) => window.days === 30)!;
    const ninety = history.windows.find((window) => window.days === 90)!;
    const year = history.windows.find((window) => window.days === 365)!;

    expect(thirty.points.map((point) => point.priceKwd)).toEqual(["400.000", "380.000"]);
    expect(thirty.minKwd).toBe("380.000");
    expect(thirty.maxKwd).toBe("400.000");
    expect(thirty.averageKwd).toBe("390.000");

    expect(ninety.points.map((point) => point.priceKwd)).toEqual(["500.000", "450.000", "400.000", "380.000"]);
    expect(ninety.averageKwd).toBe("432.500");
    expect(year.points).toEqual(ninety.points);
    expect(history.summary.days).toBe(60);
    expect(history.summary.collecting).toBe(false);
    expect(history.currentLowestKwd).toBe("380.000");
    expect(history.guidance).toEqual({ verdict: "good", currentVsMinPercent: 0, currentVsMedianPercent: -11 });
  });

  it("says 'high' when the current price is above the observed median", async () => {
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "400.000", fetchedAt: daysBefore(NOW, 60) }));
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "300.000", fetchedAt: daysBefore(NOW, 40) }));
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "500.000", fetchedAt: daysBefore(NOW, 1) }));

    const history = await readPriceHistory(catalog.db, await productId(), { now: NOW });
    expect(history.guidance.verdict).toBe("high");
    expect(history.guidance.currentVsMinPercent).toBe(67);
    expect(history.guidance.currentVsMedianPercent).toBe(25);
  });

  it("refuses a verdict while history is under 14 days", async () => {
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "380.000", fetchedAt: daysBefore(NOW, 2) }));
    const history = await readPriceHistory(catalog.db, await productId(), { now: NOW });
    expect(history.summary.collecting).toBe(true);
    expect(history.guidance).toEqual({
      verdict: "unknown",
      currentVsMinPercent: null,
      currentVsMedianPercent: null,
    });
    expect(history.windows.find((window) => window.days === 30)!.points).toHaveLength(1);
  });

  it("keeps a 200-day-old observation out of the 90-day window and in the year window", async () => {
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "600.000", fetchedAt: daysBefore(NOW, 200) }));
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "380.000", fetchedAt: daysBefore(NOW, 2) }));

    const history = await readPriceHistory(catalog.db, await productId(), { now: NOW });
    expect(history.windows.find((window) => window.days === 90)!.points.map((point) => point.priceKwd)).toEqual([
      "380.000",
    ]);
    expect(history.windows.find((window) => window.days === 365)!.points.map((point) => point.priceKwd)).toEqual([
      "600.000",
      "380.000",
    ]);
  });

  it("drops an offer out of the lowest-price series when we saw it out of stock", async () => {
    await store(catalog, catalog.blinkId, rawItem({ priceKwd: "300.000", fetchedAt: daysBefore(NOW, 20) }));
    await store(
      catalog,
      catalog.quadraId,
      rawItem({
        externalId: "quadra-honor",
        sourceUrl: "https://quadrastores.com/products/honor-magic-9",
        priceKwd: "250.000",
        fetchedAt: daysBefore(NOW, 20),
      }),
    );
    await store(
      catalog,
      catalog.quadraId,
      rawItem({
        externalId: "quadra-honor",
        sourceUrl: "https://quadrastores.com/products/honor-magic-9",
        priceKwd: "250.000",
        inStock: false,
        fetchedAt: daysBefore(NOW, 10),
      }),
    );

    const history = await readPriceHistory(catalog.db, await productId(), { now: NOW });
    const thirty = history.windows.find((window) => window.days === 30)!;
    expect(thirty.points.map((point) => point.priceKwd)).toEqual(["250.000", "300.000"]);
    expect(thirty.points[1].retailerSlug).toBe("blink");
  });
});
