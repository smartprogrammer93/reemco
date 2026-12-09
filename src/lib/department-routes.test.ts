/**
 * Departments plan D5 — the retired flat category address.
 *
 * `/c/<slug>` 301s to `/d/<department>/<slug>` in the request's own locale, so
 * a crawler and a bookmark both learn where the category went. A slug the tree
 * does not know keeps rendering (no redirect into a 404).
 */
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { proxy } from "@/proxy";
import { DEPARTMENTS } from "@/lib/departments";
import { isDepartmentCategory } from "@/lib/catalog/departments-read";
import { departmentCategoryHref, departmentHref } from "@/lib/department-copy";

const BASE = "https://ns539626.ip-144-217-72.net";

describe("retired category addresses", () => {
  it("301s a category to its department-scoped address", async () => {
    const res = await proxy(new NextRequest(`${BASE}/c/tv`));
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`${BASE}/d/electronics/tv`);
  });

  it("keeps the locale prefix on the redirect", async () => {
    const res = await proxy(new NextRequest(`${BASE}/ar/c/grocery`));
    expect(res.status).toBe(301);
    expect(res.headers.get("location")).toBe(`${BASE}/ar/d/groceries/grocery`);
  });

  it("keeps the query string on the redirect", async () => {
    const res = await proxy(new NextRequest(`${BASE}/c/tv?utm_source=news`));
    expect(res.headers.get("location")).toBe(`${BASE}/d/electronics/tv?utm_source=news`);
  });

  it("leaves a non-category path alone", async () => {
    const res = await proxy(new NextRequest(`${BASE}/results?q=tv`));
    expect(res.status).toBe(200);
  });

  it("leaves a department root address alone (it is not a category)", async () => {
    const res = await proxy(new NextRequest(`${BASE}/c/electronics`));
    expect(res.status).toBe(200);
  });

  it("answers 400 for every malformed category path", async () => {
    // An undecodable percent-escape is a malformed URL, not a missing
    // category: the proxy answers 400 before the router decodes the segment.
    // (It used to 500: the still-encoded path fell through to the retired
    // /c/[slug] route, which decoded it again and threw on /c/%E0%A4.)
    for (const path of ["/c/%E0%A4", "/c/%E0%A4%A", "/c/%FF"]) {
      const res = await proxy(new NextRequest(`${BASE}${path}`));
      expect(res.status).toBe(400);
    }
  });

  it("is a department category only for a real child, never the root itself", () => {
    expect(isDepartmentCategory("electronics", "tv")).toBe(true);
    expect(isDepartmentCategory("electronics", "electronics")).toBe(false);
    expect(isDepartmentCategory("electronics", "grocery")).toBe(false);
    expect(isDepartmentCategory("fashion", "shoes")).toBe(true);
    expect(isDepartmentCategory("electronics", "shoes")).toBe(false);
  });

  it("maps every browsable category to a department path", () => {
    const categorySlugs = DEPARTMENTS.flatMap((department) =>
      department.categories.filter((category) => category.browsable),
    );
    expect(categorySlugs.length).toBe(15);
    for (const category of categorySlugs) {
      const department = DEPARTMENTS.find((entry) =>
        entry.categories.some((child) => child.slug === category.slug),
      );
      expect(department).toBeTruthy();
      expect(departmentCategoryHref(department!.slug, category.slug)).toBe(
        `${departmentHref(department!.slug)}/${category.slug}`,
      );
    }
  });
});
