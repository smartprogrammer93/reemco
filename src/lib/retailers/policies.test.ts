import { describe, expect, it } from "vitest";
import { commercialCoverage, withCommercialPolicy } from "@/lib/retailers/policies";
import type { RawProduct } from "@/lib/retailers/types";

function item(overrides: Partial<RawProduct> = {}): RawProduct {
  return {
    externalId: "sku-1",
    sourceUrl: "https://example.com/products/sku-1",
    title: "Test product",
    identities: [],
    imageUrls: ["https://cdn.example.com/1.jpg"],
    priceKwd: "10.000",
    inStock: true,
    fetchedAt: new Date("2026-12-07T00:00:00Z"),
    ...overrides,
  };
}

describe("store-wide commercial policy", () => {
  it("fills the store's published delivery, payment and warranty rules into an item that states none", () => {
    const filled = withCommercialPolicy(item(), {
      deliveryFeeKwd: "1.000",
      deliveryEta: "1-2 days",
      paymentMethods: ["knet", "card", "tabby"],
      warrantyType: "official",
    });
    expect(filled.deliveryFeeKwd).toBe("1.000");
    expect(filled.deliveryEta).toBe("1-2 days");
    expect(filled.paymentMethods).toEqual(["knet", "card", "tabby"]);
    expect(filled.warrantyType).toBe("official");
    expect(commercialCoverage(filled)).toEqual({ delivery: true, payment: true, warranty: true });
  });

  it("keeps a product-specific statement over the store rule", () => {
    const filled = withCommercialPolicy(
      item({ deliveryFeeKwd: "0.000", deliveryEta: "0 days", warrantyType: "international" }),
      { deliveryFeeKwd: "2.500", deliveryEta: "3-5 days", warrantyType: "official" },
    );
    expect(filled.deliveryFeeKwd).toBe("0.000");
    expect(filled.deliveryEta).toBe("0 days");
    expect(filled.warrantyType).toBe("international");
  });

  it("adds a checkout method the store accepts to one the item lists, in the plan's order", () => {
    const filled = withCommercialPolicy(item({ paymentMethods: ["tabby"] }), {
      paymentMethods: ["cod", "card", "knet"],
    });
    expect(filled.paymentMethods).toEqual(["knet", "card", "tabby", "cod"]);
  });

  it("keeps an item's own hidden payment tags over the store policy", () => {
    const filled = withCommercialPolicy(
      item({ paymentMethods: ["knet", "card", "apple_pay", "tabby"], paymentMethodsHidden: ["cod", "tabby"] }),
      { paymentMethods: ["knet", "card", "apple_pay", "tabby", "cod"] },
    );
    expect(filled.paymentMethods).toEqual(["knet", "card", "apple_pay"]);
  });

  it("follows a price-conditional delivery rule for the offer's price", () => {
    const policy = { deliveryFeeKwd: "3.000", deliveryFeeFreeAboveKwd: "20.000" };
    expect(withCommercialPolicy(item({ priceKwd: "199.900" }), policy).deliveryFeeKwd).toBe("0.000");
    expect(withCommercialPolicy(item({ priceKwd: "20.000" }), policy).deliveryFeeKwd).toBe("0.000");
    expect(withCommercialPolicy(item({ priceKwd: "12.500" }), policy).deliveryFeeKwd).toBe("3.000");
  });

  it("keeps a product-specific fee over a price-conditional store rule", () => {
    const filled = withCommercialPolicy(item({ priceKwd: "12.500", deliveryFeeKwd: "0.000" }), {
      deliveryFeeKwd: "3.000",
      deliveryFeeFreeAboveKwd: "20.000",
    });
    expect(filled.deliveryFeeKwd).toBe("0.000");
  });

  it("leaves an unknown warranty unknown when the retailer states no policy", () => {
    const filled = withCommercialPolicy(item({ warrantyType: "unknown" }), {});
    expect(filled.warrantyType).toBe("unknown");
    expect(filled.deliveryFeeKwd).toBeUndefined();
    expect(filled.paymentMethods).toBeUndefined();
    expect(commercialCoverage(filled)).toEqual({ delivery: false, payment: false, warranty: false });
  });

  it("does not invent a delivery fee when only the ETA is published", () => {
    const filled = withCommercialPolicy(item(), { deliveryEta: "2 days" });
    expect(filled.deliveryFeeKwd).toBeUndefined();
    expect(filled.deliveryEta).toBe("2 days");
    expect(commercialCoverage(filled).delivery).toBe(true);
  });
});
