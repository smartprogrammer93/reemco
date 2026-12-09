/**
 * REEA-836 — display-side title hygiene pins. Every case below is a live
 * marketplace title shape (REEA-830 probe evidence) or a clean-title
 * regression guard (AC6). The transform is pure and presentation-only.
 */
import { describe, expect, it } from "vitest";
import { cleanDisplayTitle, displayCardTitle, displayTitleChanged } from "@/lib/display-title";

describe("REEA-836 — cleanDisplayTitle", () => {
  it("strips the live-probe boilerplate chain and keeps brand + model + storage (AC1/AC2)", () => {
    const raw =
      'Apple iPhone 17 Pro 6.3-inch A3256 | Tax Paid But "eSIM Only" eSIM + eSIM (8 or more, max 2 at a time) Unlocked, 512GB';
    const cleaned = cleanDisplayTitle(raw);
    expect(cleaned).toBe("Apple iPhone 17 Pro 6.3-inch A3256 512GB");
    expect(cleaned).not.toContain("Tax Paid");
    expect(cleaned).not.toContain("8 or more");
    expect(cleaned).not.toContain("max 2 at a time");
    expect(cleaned).not.toContain("|");
    expect(cleaned).toContain("512GB");
  });

  it("drops promo tail clauses and keeps identity tail clauses", () => {
    expect(cleanDisplayTitle("iPhone 17 Pro | Tax Paid | 2 Years Official Warranty")).toBe(
      "iPhone 17 Pro",
    );
    expect(cleanDisplayTitle("Sony WH-1000XM5 | Black")).toBe("Sony WH-1000XM5 Black");
  });

  it("removes quantity-promo parentheticals but keeps capacity parentheticals", () => {
    expect(cleanDisplayTitle("iPhone 17 Pro (8 or more, max 2 at a time) 256GB")).toBe(
      "iPhone 17 Pro 256GB",
    );
    expect(cleanDisplayTitle("Galaxy S25 (256 GB) Black")).toBe("Galaxy S25 (256 GB) Black");
  });

  it("reattaches storage stranded in a dropped clause only when the head lacks it", () => {
    expect(cleanDisplayTitle("Apple iPhone 17 Pro | Unlocked, 512GB")).toBe(
      "Apple iPhone 17 Pro 512GB",
    );
    // Head already carries the tier — no duplication.
    expect(cleanDisplayTitle("Apple iPhone 17 Pro 256GB | Unlocked, 256GB")).toBe(
      "Apple iPhone 17 Pro 256GB",
    );
  });

  it("leaves clean titles byte-identical (AC6)", () => {
    expect(cleanDisplayTitle("Apple iPhone 17 Pro (256 GB) - Silver")).toBe(
      "Apple iPhone 17 Pro (256 GB) - Silver",
    );
    expect(cleanDisplayTitle("Samsung Galaxy S25 Ultra 512GB Titanium")).toBe(
      "Samsung Galaxy S25 Ultra 512GB Titanium",
    );
    expect(cleanDisplayTitle("Xiaomi Redmi Note 13 4G 128GB")).toBe(
      "Xiaomi Redmi Note 13 4G 128GB",
    );
  });

  it("cleans Arabic boilerplate clauses with the same rules (AC5)", () => {
    expect(cleanDisplayTitle("آيفون 17 برو 256 جيجا | ضمان سنتين")).toBe("آيفون 17 برو 256 جيجا");
    expect(cleanDisplayTitle("آيفون 17 برو | ضريبة مدفوعة | هدية")).toBe("آيفون 17 برو");
  });

  it("returns the raw string untouched for empty or single-clause clean input", () => {
    expect(cleanDisplayTitle("")).toBe("");
    expect(cleanDisplayTitle("Pixel 8 Pro")).toBe("Pixel 8 Pro");
  });

  it("recovers a title when every clause scrubs away", () => {
    expect(cleanDisplayTitle("Tax Paid")).toBe("Tax Paid");
  });
});

describe("REEA-836 — displayTitleChanged (AC3 affordance gate)", () => {
  it("is false for whitespace-only differences", () => {
    expect(displayTitleChanged("Pixel 8 Pro", "Pixel 8 Pro")).toBe(false);
    expect(displayTitleChanged("  Pixel  8  Pro  ", "Pixel 8 Pro")).toBe(false);
  });

  it("is true when boilerplate was stripped", () => {
    expect(displayTitleChanged("iPhone 17 Pro | Tax Paid", "iPhone 17 Pro")).toBe(true);
  });
});

describe("displayCardTitle — brand + model, no spec dump", () => {
  it("drops the attribute chain and keeps one key spec", () => {
    expect(
      displayCardTitle(
        'Samsung Galaxy S26 Ultra - 256 GB / 6.9" Quad HD+ / Wi-Fi / 5G / Cobalt Violet - Mobile',
      ),
    ).toBe("Samsung Galaxy S26 Ultra 256 GB");
    expect(
      displayCardTitle('Samsung Galaxy S26 Ultra 256 GB / 6.9" Quad HD+ / Wi-Fi / 5G / Cobalt Violet'),
    ).toBe("Samsung Galaxy S26 Ultra 256 GB");
  });

  it("does not add a second spec when the head already carries one", () => {
    expect(displayCardTitle("Apple iPhone 17 Pro (256 GB) - Silver")).toBe(
      "Apple iPhone 17 Pro (256 GB)",
    );
    expect(displayCardTitle("LG 55 inch OLED TV - 4K")).toBe("LG 55 inch OLED TV");
  });

  it("keeps identity clauses that are not spec dumps", () => {
    expect(displayCardTitle("PlayStation 5 - Disc Edition")).toBe("PlayStation 5 - Disc Edition");
    expect(displayCardTitle("Nike Air Force 1 - Men's")).toBe("Nike Air Force 1 - Men's");
    expect(displayCardTitle("Apple - iPhone 15")).toBe("Apple - iPhone 15");
    expect(displayCardTitle("Sony WH-1000XM5 | Black")).toBe("Sony WH-1000XM5 Black");
    expect(displayCardTitle("Xiaomi Redmi Note 13 4G 128GB")).toBe(
      "Xiaomi Redmi Note 13 128GB",
    );
  });

  it("drops a space-separated attribute list and keeps the largest capacity", () => {
    expect(
      displayCardTitle("Apple iPhone 17 Pro 256 GB 12 GB RAM 6.3 inch ESIM"),
    ).toBe("Apple iPhone 17 Pro 256 GB");
    expect(
      displayCardTitle("Apple iPhone 17 Pro Max 6.9 Inch 1 TB 5G Cosmic Orange"),
    ).toBe("Apple iPhone 17 Pro Max 1 TB");
    expect(displayCardTitle("Samsung Galaxy S26+ 512 GB 12 GB RAM Black")).toBe(
      "Samsung Galaxy S26+ 512 GB",
    );
    expect(displayCardTitle('Honor X9D 5G Phone, 6.79", 256 GB, 12 GB')).toBe(
      "Honor X9D 256 GB",
    );
    expect(
      displayCardTitle("Apple iPhone 17 Pro Max 6.9 Inch 256 GB Blue - Japanese VR"),
    ).toBe("Apple iPhone 17 Pro Max 256 GB");
  });

  it("cleans the Arabic attribute chain with the same rule", () => {
    expect(displayCardTitle("آيفون 17 برو 256 جيجا - أسود")).toBe("آيفون 17 برو 256 جيجا");
    expect(displayCardTitle("غسالة LG 8 كجم / أبيض")).toBe("غسالة LG 8 كجم");
  });

  it("returns the raw title when nothing is left to strip", () => {
    expect(displayCardTitle("Pixel 8 Pro")).toBe("Pixel 8 Pro");
    expect(displayCardTitle("")).toBe("");
  });
});
