/**
 * The departments contract: the 7 tiles, the catalog mapping behind them, the
 * `/d` routes and the results scope/chips. Pins the shape the home tiles, the
 * department pages, the header scope and the results chips read.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CATEGORY_SLUGS } from "@/lib/categories";
import { DEPARTMENTS, departmentOf } from "@/lib/departments";
import {
  departmentCategoryHref,
  departmentCategorySlugs,
  departmentHref,
  departmentIntentOf,
  departmentLabel,
  departmentText,
  isDepartmentSlug,
  TILE_DEPARTMENTS,
} from "@/lib/department-copy";
import { categoryArtSrc } from "@/lib/category/view";
import { buildResultsView, parseResultsParams } from "@/lib/results/view";
import { resultsBatchEndpoint, resultsHref } from "@/lib/results/url";
import type { NormalizedProduct } from "@/types/product";

describe("departments registry", () => {
  it("defines the 7 tile departments plus Other", () => {
    expect(TILE_DEPARTMENTS).toHaveLength(7);
    expect(DEPARTMENTS).toHaveLength(8);
    expect(DEPARTMENTS.find((entry) => entry.slug === "other")?.tile).toBe(false);
    for (const department of TILE_DEPARTMENTS) {
      expect(department.name.en.length).toBeGreaterThan(0);
      expect(department.name.ar.length).toBeGreaterThan(0);
      expect(department.categories.length).toBeGreaterThan(0);
      expect(isDepartmentSlug(department.slug)).toBe(true);
    }
    expect(isDepartmentSlug("other")).toBe(false);
  });

  it("maps every browsable catalog category to a tile department", () => {
    for (const slug of CATEGORY_SLUGS) {
      const department = departmentOf(slug);
      expect(isDepartmentSlug(department), slug).toBe(true);
      expect(departmentCategoryHref(department, slug)).toBe(`/d/${department}/${slug}`);
    }
    expect(departmentOf("phones")).toBe("electronics");
    expect(departmentOf("home")).toBe("home-furniture");
    expect(departmentOf("beauty")).toBe("beauty-care");
    expect(departmentOf("grocery")).toBe("groceries");
    expect(departmentOf("pharmacy")).toBe("pharmacy-health");
    expect(departmentOf("nonsense")).toBe("other");
  });

  it("builds `/d` addresses and localized labels without restating a slug", () => {
    expect(departmentHref("groceries")).toBe("/d/groceries");
    expect(departmentCategoryHref("groceries", "fresh")).toBe("/d/groceries/fresh");
    expect(departmentLabel("groceries", "en")).toBe("Grocery");
    expect(departmentLabel("groceries", "ar")).toBe("البقالة");
    expect(departmentText("{name} prices in Kuwait", { name: "Grocery" })).toBe(
      "Grocery prices in Kuwait",
    );
    expect(departmentCategorySlugs("electronics")).toContain("phones");
  });

  it("gives every department category a committed illustration", () => {
    for (const department of DEPARTMENTS) {
      for (const category of department.categories) {
        const src = categoryArtSrc(category.slug);
        expect(existsSync(path.join(process.cwd(), "public", src)), category.slug).toBe(true);
      }
    }
  });
});

const NOW = Date.parse("2026-12-08T12:00:00Z");

function product(
  overrides: Partial<NormalizedProduct> & { productId: string; title: string },
): NormalizedProduct {
  return {
    brand: "X",
    offers: [],
    coupons: [],
    variations: [],
    alternatives: [],
    productScope: "primary",
    marketTier: "in_market",
    ...overrides,
  };
}

function offer(merchant: string, price: number) {
  return {
    merchant,
    price,
    currency: "KWD",
    effectivePrice: price,
    url: `https://${merchant}.example/p`,
    inStock: true,
    collectedAtEpochMs: NOW - 60 * 60 * 1000,
  };
}

const snapshot = {
  catalog: true,
  predictedDepartment: "electronics",
  departmentChips: [
    { slug: "electronics", label: { en: "Electronics", ar: "الإلكترونيات" }, count: 2 },
    { slug: "groceries", label: { en: "Grocery", ar: "البقالة" }, count: 1 },
  ],
  products: [
    product({
      productId: "phone",
      title: "Apple iPhone 17 Pro 256GB",
      categorySlug: "phones",
      department: "electronics",
      offers: [offer("Xcite", 300)],
    }),
    product({
      productId: "laptop",
      title: "Lenovo IdeaPad 15",
      categorySlug: "laptops",
      department: "electronics",
      offers: [offer("Xcite", 200)],
    }),
    product({
      productId: "milk",
      title: "Al Marai Fresh Milk 2L",
      categorySlug: "grocery",
      department: "groceries",
      offers: [offer("Lulu", 1.2)],
    }),
  ],
};

describe("results department scope", () => {
  it("parses a known department and ignores an unknown one", () => {
    expect(parseResultsParams({ dept: "groceries" }, false).dept).toBe("groceries");
    expect(parseResultsParams({ dept: "nope" }, false).dept).toBeNull();
    expect(parseResultsParams({}, false).dept).toBeNull();
  });

  it("renders the All chips from the catalog's grouped counts, predicted first", () => {
    const view = buildResultsView(
      snapshot,
      { query: "", page: 1, sort: "relevance", filters: {}, showOutOfStock: false },
      "en",
      NOW,
    );
    expect(view.dept).toBeNull();
    expect(view.departmentChips[0].slug).toBe("electronics");
    expect(view.departmentChips[0].count).toBe(2);
    expect(view.predictedDepartment).toBe("electronics");
  });

  it("shows the scoped banner data and keeps the scope on sort/batch links", () => {
    const view = buildResultsView(
      snapshot,
      { query: "", page: 1, sort: "relevance", filters: {}, showOutOfStock: false, dept: "groceries" },
      "en",
      NOW,
    );
    expect(view.dept).toBe("groceries");
    expect(view.departmentName).toBe("Grocery");
    expect(view.departmentChips).toEqual([]);
    expect(resultsHref({ locale: "en", query: "milk", dept: "groceries" })).toContain(
      "dept=groceries",
    );
    expect(resultsBatchEndpoint(view)).toContain("dept=groceries");
    // "Search all departments" drops the scope, keeps the query.
    expect(resultsHref({ locale: "en", query: "milk", dept: null })).toBe("/results?q=milk");
  });
});

describe("department intent in the folded Arabic spelling", () => {
  it("reads the words after the query fold (ء/ة/أ)", () => {
    // The query arrives folded ("حذاء" → "حذاا", "عباية" → "عبايه",
    // "ألعاب" → "العاب"), so the department-word patterns are matched in the
    // same form.
    expect(departmentIntentOf("حذاء")).toBe("fashion");
    expect(departmentIntentOf("حذاا")).toBe("fashion");
    expect(departmentIntentOf("عباية")).toBe("fashion");
    expect(departmentIntentOf("عبايه")).toBe("fashion");
    expect(departmentIntentOf("العاب اطفال")).toBe("toys");
    expect(departmentIntentOf("غسالة")).toBe("electronics");
    expect(departmentIntentOf("مكنسة")).toBe("electronics");
  });
});
