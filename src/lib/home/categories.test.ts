/**
 * Pins the home category grid contract (H-04/H-05/H-06): exactly the ten
 * design-pack tiles, each resolving to a real browse surface, each with the
 * committed SVG art present on disk (1:1, never cropped by the component).
 */
import { describe, expect, it } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";
import { categoryBySlug, categoryHref } from "@/lib/categories";
import { departmentCategoryHref } from "@/lib/department-copy";
import { departmentOf } from "@/lib/departments";
import { HOME_CATEGORY_SLUGS, homeCategoryTiles } from "@/lib/home/categories";

describe("home category grid — H-04/H-05", () => {
  it("ships exactly the ten design-pack tiles", () => {
    expect(HOME_CATEGORY_SLUGS).toEqual([
      "phones",
      "laptops",
      "tv",
      "gaming",
      "appliances",
      "beauty",
      "home",
      "grocery",
      "audio",
      "watches",
    ]);
  });

  it("resolves every tile to a real browse surface", () => {
    for (const slug of HOME_CATEGORY_SLUGS) {
      expect(categoryBySlug(slug)).not.toBeNull();
    }
  });

  it("builds the department category address, never the retired /c/ hop", () => {
    for (const slug of HOME_CATEGORY_SLUGS) {
      expect(categoryHref(slug)).toBe(departmentCategoryHref(departmentOf(slug), slug));
      expect(categoryHref(slug).startsWith("/d/")).toBe(true);
    }
  });

  it("renders EN and AR labels with no empty value", () => {
    for (const locale of ["en", "ar"] as const) {
      const tiles = homeCategoryTiles(locale);
      expect(tiles).toHaveLength(10);
      for (const tile of tiles) {
        expect(tile.label.trim().length).toBeGreaterThan(0);
        expect(tile.href).toBe(departmentCategoryHref(departmentOf(tile.slug), tile.slug));
      }
    }
  });
});

describe("home category grid — H-06 committed art", () => {
  it("serves the committed SVG from public/design/categories", () => {
    for (const slug of HOME_CATEGORY_SLUGS) {
      expect(existsSync(path.join(process.cwd(), "public", "design", "categories", `${slug}.svg`))).toBe(
        true,
      );
    }
  });

  it("uses a same-name art file for every tile", () => {
    for (const tile of homeCategoryTiles("en")) {
      expect(tile.artSrc).toBe(`/design/categories/${tile.slug}.svg`);
    }
  });
});
