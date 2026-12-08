import { describe, expect, it } from "vitest";
import { createShopifySource } from "./source";
import { SHOPIFY_POLITENESS } from "../politeness";
import type { IngestContext, RawProduct } from "../types";

function product(index: number) {
  return {
    id: index,
    title: `Item ${index}`,
    handle: `item-${index}`,
    product_type: "Test",
    images: [{ src: `https://cdn.example/item-${index}.jpg` }],
    variants: [
      { id: index * 10, title: "Default", sku: `SKU-${index}`, price: "1.000", available: true },
    ],
  };
}

function page(count: number, offset = 0): string {
  return JSON.stringify({ products: Array.from({ length: count }, (_, index) => product(offset + index)) });
}

function source() {
  return createShopifySource({
    slug: "blink",
    name: "Blink",
    baseUrl: "https://blink.com.kw",
    politeness: SHOPIFY_POLITENESS,
    policy: { deliveryEta: "1 day", paymentMethods: ["knet"], warrantyType: "international" },
  });
}

function context(fetchImpl: (url: string) => Promise<Response>): IngestContext {
  return {
    fetch: fetchImpl,
    now: () => new Date("2026-12-08T00:00:00Z"),
    log: () => {},
  };
}

describe("Shopify catalog walk", () => {
  it("ends the sweep on an out-of-range page instead of failing it", async () => {
    const requested: string[] = [];
    const ctx = context(async (url) => {
      requested.push(url);
      if (url.includes("page=1")) return new Response(page(250), { status: 200 });
      if (url.includes("page=2")) return new Response("page out of range", { status: 400 });
      return new Response("unexpected", { status: 500 });
    });

    const items: RawProduct[] = [];
    for await (const item of source().listProducts(ctx)) items.push(item);

    expect(items).toHaveLength(250);
    expect(requested.some((url) => url.includes("page=2"))).toBe(true);
  });

  it("still fails the sweep when page 1 answers 429", async () => {
    const ctx = context(async () => new Response("local_rate_limited", { status: 429 }));
    await expect(async () => {
      for await (const _item of source().listProducts(ctx)) {
        // drain
      }
    }).rejects.toThrow(/HTTP 429/);
  });
});
