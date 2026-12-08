/**
 * Departments (Recovery Plan D1) — the ONE tree is the authority for the
 * classifier's slug list, the browse registry and the DB seed. These pins
 * fail if any of the four copies drifts.
 */
import { describe, expect, it } from "vitest";
import { CATEGORY_SLUGS, CATEGORY_SURFACES } from "@/lib/categories";
import { CATALOG_CATEGORY_SLUGS } from "@/lib/enrich/taxonomy";
import {
  BROWSABLE_CATEGORY_SLUGS,
  CATEGORY_DEPARTMENT,
  CLASSIFIABLE_CATEGORY_SLUGS,
  DEPARTMENTS,
  DEPARTMENT_SLUGS,
  categoryNode,
  departmentBySlug,
  departmentOf,
} from "@/lib/departments";

const childSlugs = DEPARTMENTS.flatMap((department) => department.categories.map((category) => category.slug));
const browsableChildren = DEPARTMENTS.flatMap((department) =>
  department.categories.filter((category) => category.browsable).map((category) => category.slug),
);

describe("departments — the fixed tree", () => {
  it("has the seven shopper departments plus the non-tile Other bucket", () => {
    expect(DEPARTMENTS.map((department) => department.slug)).toEqual([
      "electronics",
      "home-furniture",
      "fashion",
      "beauty-care",
      "groceries",
      "pharmacy-health",
      "toys",
      "other",
    ]);
    expect(DEPARTMENTS.filter((department) => department.tile)).toHaveLength(7);
    expect(departmentBySlug("other")?.tile).toBe(false);
  });

  it("gives every department and category an EN and AR name", () => {
    for (const department of DEPARTMENTS) {
      expect(department.name.en.length).toBeGreaterThan(0);
      expect(department.name.ar.length).toBeGreaterThan(0);
      expect(department.name.en).not.toBe(department.name.ar);
      for (const category of department.categories) {
        expect(category.name.en.length).toBeGreaterThan(0);
        expect(category.name.ar.length).toBeGreaterThan(0);
        expect(category.name.en).not.toBe(category.name.ar);
      }
    }
  });

  it("keeps every slug unique (a department root cannot also be a category)", () => {
    const slugs = [...DEPARTMENT_SLUGS, ...childSlugs];
    expect(new Set(slugs).size).toBe(slugs.length);
  });

  it("maps today's 15 browse slugs to their department", () => {
    expect([...browsableChildren].sort()).toEqual([...BROWSABLE_CATEGORY_SLUGS].sort());
    for (const slug of BROWSABLE_CATEGORY_SLUGS) {
      const department = departmentOf(slug);
      expect(department).not.toBe("other");
      expect(CATEGORY_DEPARTMENT.get(slug)).toBe(department);
    }
  });

  it("answers Other for an unknown or missing category and itself for a root", () => {
    expect(departmentOf(null)).toBe("other");
    expect(departmentOf(undefined)).toBe("other");
    expect(departmentOf("")).toBe("other");
    expect(departmentOf("no-such-category")).toBe("other");
    expect(departmentOf(" PHONES ")).toBe("electronics");
    expect(departmentOf("electronics")).toBe("electronics");
    expect(departmentOf("home")).toBe("home-furniture");
    expect(departmentOf("fashion-women")).toBe("fashion");
  });

  it("resolves a category node without inventing one", () => {
    expect(categoryNode("phones")?.name.en).toBe("Phones");
    expect(categoryNode("no-such-category")).toBeNull();
  });
});

describe("departments — the registries cannot drift from the tree", () => {
  it("keeps the browse registry on exactly the browsable tree slugs", () => {
    expect([...CATEGORY_SLUGS].sort()).toEqual([...BROWSABLE_CATEGORY_SLUGS].sort());
    expect([...CATEGORY_SURFACES.map((surface) => surface.slug)].sort()).toEqual(
      [...BROWSABLE_CATEGORY_SLUGS].sort(),
    );
  });

  it("keeps every browse surface's label on the tree's label", () => {
    for (const surface of CATEGORY_SURFACES) {
      const node = categoryNode(surface.slug);
      expect(node).not.toBeNull();
      expect(surface.label.en).toBe(node!.name.en);
      expect(surface.label.ar).toBe(node!.name.ar);
    }
  });

  it("keeps the classifier's enum on the tree's classifiable slugs", () => {
    expect([...CATALOG_CATEGORY_SLUGS].sort()).toEqual([...CLASSIFIABLE_CATEGORY_SLUGS].sort());
  });
});
