import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  SITEMAP_URLS_PER_FILE,
  buildPagesSitemapEntries,
  buildProductSitemapEntry,
  buildSitemapIndexXml,
  buildUrlsetXml,
  countSitemapProducts,
  localeAlternates,
  productShardCount,
  productShardIndex,
  readSitemapProducts,
  sitemapShardIds,
  sitemapShardUrls,
  xmlEscape,
} from "@/lib/sitemap-catalog";
import { createTestCatalog, rawItem, store, type TestCatalog } from "@/lib/catalog/test-catalog";
import { DEFAULT_SITE_ORIGIN } from "@/lib/site-origin";

let catalog: TestCatalog;

beforeEach(async () => {
  catalog = await createTestCatalog();
});

afterAll(async () => {
  await catalog?.db.close();
});

const ORIGIN = DEFAULT_SITE_ORIGIN;

async function slugFor(productId: string): Promise<string> {
  const { rows } = await catalog.db.query<{ slug: string }>(
    `select slug from products where id = $1`,
    [productId],
  );
  return rows[0].slug;
}

/**
 * Plan §5.4 — the sitemap is the catalog inventory: every active product with
 * an offer is advertised, archived products and offer-less products are not,
 * and the URL is the same `/product/<slug>` the category shelf links to.
 */
describe("catalog sitemap inventory", () => {
  it("counts and reads every active product that has an offer", async () => {
    const first = await store(catalog, catalog.blinkId, rawItem());
    const second = await store(
      catalog,
      catalog.quadraId,
      rawItem({
        externalId: "quadra-panadol",
        sourceUrl: "https://quadrastores.com/products/panadol",
        title: "Panadol Extra 24 Tablets",
        brand: "Panadol",
        categorySlug: "pharmacy",
        identities: [{ kind: "mpn", value: "PAN-EXTRA-24", scope: "global" }],
        priceKwd: "1.500",
      }),
    );
    const archived = await store(
      catalog,
      catalog.luluId,
      rawItem({
        externalId: "lulu-dettol",
        sourceUrl: "https://lulukuwait.com/products/dettol",
        title: "Dettol Antiseptic Liquid 500ml",
        brand: "Dettol",
        categorySlug: "pharmacy",
        identities: [{ kind: "mpn", value: "DET-500", scope: "global" }],
        priceKwd: "2.500",
      }),
    );
    const archivedSlug = await slugFor(archived.productId);
    await catalog.db.query(`update products set status = 'archived' where id = $1`, [
      archived.productId,
    ]);

    expect(await countSitemapProducts(catalog.db)).toBe(2);
    const rows = await readSitemapProducts(catalog.db, 0, 100);
    const listed = [await slugFor(first.productId), await slugFor(second.productId)];
    expect(rows.map((row) => row.slug).sort()).toEqual(listed.sort());
    expect(rows.some((row) => row.slug === archivedSlug)).toBe(false);

    const entry = buildProductSitemapEntry(rows[0], ORIGIN);
    expect(entry.loc).toBe(`${ORIGIN}/product/${encodeURIComponent(rows[0].slug)}`);
    expect(entry.lastmod).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(entry.alternates?.map((a) => a.hreflang)).toEqual(["en", "ar", "x-default"]);
    expect(entry.alternates?.[1].href).toBe(
      `${ORIGIN}/ar/product/${encodeURIComponent(rows[0].slug)}`,
    );
  });

  it("omits a product that carries no offer", async () => {
    const kept = await store(catalog, catalog.blinkId, rawItem());
    await catalog.db.query(
      `insert into products (slug, title_en) values ('offerless-product', 'Offerless Product')`,
    );
    expect(await countSitemapProducts(catalog.db)).toBe(1);
    const rows = await readSitemapProducts(catalog.db, 0, 10);
    expect(rows).toHaveLength(1);
    expect(rows[0].slug).toBe(await slugFor(kept.productId));
  });

  it("pages by offset without repeating a product", async () => {
    for (const name of ["alpha", "bravo", "charlie"]) {
      await store(
        catalog,
        catalog.blinkId,
        rawItem({
          externalId: `blink-${name}`,
          sourceUrl: `https://blink.com.kw/products/${name}`,
          title: `${name} 100W USB-C Charger`,
          identities: [{ kind: "mpn", value: `CHG-${name.toUpperCase()}`, scope: "global" }],
        }),
      );
    }
    const firstPage = await readSitemapProducts(catalog.db, 0, 2);
    const secondPage = await readSitemapProducts(catalog.db, 2, 2);
    expect(firstPage).toHaveLength(2);
    expect(secondPage).toHaveLength(1);
    expect(new Set([...firstPage, ...secondPage].map((row) => row.slug)).size).toBe(3);
  });
});

describe("shard planning", () => {
  it("keeps every file inside Google's 50,000-URL limit", () => {
    expect(productShardCount(0)).toBe(0);
    expect(productShardCount(1)).toBe(1);
    expect(productShardCount(SITEMAP_URLS_PER_FILE)).toBe(1);
    expect(productShardCount(SITEMAP_URLS_PER_FILE + 1)).toBe(2);
    expect(productShardCount(94_428)).toBe(2);
  });

  it("names the pages shard plus one products shard per block", () => {
    expect(sitemapShardIds(0)).toEqual(["pages"]);
    expect(sitemapShardIds(94_428)).toEqual(["pages", "products-0", "products-1"]);
    expect(productShardIndex("products-0")).toBe(0);
    expect(productShardIndex("products-12")).toBe(12);
    expect(productShardIndex("pages")).toBeNull();
    expect(productShardIndex("products-x")).toBeNull();
    expect(sitemapShardUrls(ORIGIN, ["pages", "products-0"])).toEqual([
      `${ORIGIN}/sitemap/pages.xml`,
      `${ORIGIN}/sitemap/products-0.xml`,
    ]);
  });
});

describe("sitemap XML", () => {
  it("emits a urlset with locale alternates and escapes every value", () => {
    const url = `${ORIGIN}/product/a%26b`;
    const xml = buildUrlsetXml([
      {
        loc: url,
        lastmod: "2026-12-06T00:00:00.000Z",
        changefreq: "weekly",
        priority: 0.8,
        alternates: localeAlternates(url),
      },
    ]);
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"');
    expect(xml).toContain(`<loc>${ORIGIN}/product/a%26b</loc>`);
    expect(xml).toContain(
      `<xhtml:link rel="alternate" hreflang="ar" href="${ORIGIN}/ar/product/a%26b"/>`,
    );
    expect(xmlEscape("a&b<c>\"d'")).toBe("a&amp;b&lt;c&gt;&quot;d&apos;");
  });

  it("emits the sitemap index that points at every shard", () => {
    const xml = buildSitemapIndexXml([
      `${ORIGIN}/sitemap/pages.xml`,
      `${ORIGIN}/sitemap/products-0.xml`,
    ]);
    expect(xml).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain(`<loc>${ORIGIN}/sitemap/pages.xml</loc>`);
    expect(xml).toContain(`<loc>${ORIGIN}/sitemap/products-0.xml</loc>`);
  });
});

describe("pages shard", () => {
  it("lists the core pages and every category surface, EN+AR, and no search URLs", () => {
    const entries = buildPagesSitemapEntries({
      origin: ORIGIN,
      categories: [
        { slug: "air-fryers", href: "/c/air-fryers" },
        { slug: "tv", href: "/c/tv" },
      ],
    });
    const locs = entries.map((entry) => entry.loc);
    expect(locs).toContain(`${ORIGIN}/`);
    expect(locs).toContain(`${ORIGIN}/about`);
    expect(locs).toContain(`${ORIGIN}/c/air-fryers`);
    expect(locs).toContain(`${ORIGIN}/c/tv`);
    // /results is noindex, so its query URLs stay out of the sitemap.
    expect(locs.some((loc) => loc.includes("/results"))).toBe(false);
    expect(locs.some((loc) => loc.includes("/search?q="))).toBe(false);
    expect(entries.every((entry) => entry.loc.startsWith("https://"))).toBe(true);
    // A fixed content date, never the request time.
    expect(entries.every((entry) => entry.lastmod === "2026-12-10T00:00:00.000Z")).toBe(true);
  });

  it("lists every department and its category pages with EN/AR alternates", () => {
    const entries = buildPagesSitemapEntries({
      origin: ORIGIN,
      categories: [],
      departments: [
        {
          slug: "electronics",
          href: "/d/electronics",
          categories: [{ slug: "tv", href: "/d/electronics/tv" }],
        },
      ],
    });
    const locs = entries.map((entry) => entry.loc);
    expect(locs).toContain(`${ORIGIN}/d/electronics`);
    expect(locs).toContain(`${ORIGIN}/d/electronics/tv`);
    const tv = entries.find((entry) => entry.loc === `${ORIGIN}/d/electronics/tv`);
    expect(tv?.alternates?.some((alt) => alt.href === `${ORIGIN}/ar/d/electronics/tv`)).toBe(true);
  });

  it("adds populated catalog categories and store pages, one entry per address", () => {
    const entries = buildPagesSitemapEntries({
      origin: ORIGIN,
      categories: [],
      departments: [
        {
          slug: "electronics",
          href: "/d/electronics",
          categories: [{ slug: "phones", href: "/d/electronics/phones" }],
        },
      ],
      browseCategories: [
        { slug: "phones", departmentSlug: "electronics" },
        { slug: "tablets", departmentSlug: "electronics" },
      ],
      stores: ["xcite", "lulu"],
    });
    const locs = entries.map((entry) => entry.loc);
    expect(locs).toContain(`${ORIGIN}/d/electronics/tablets`);
    expect(locs).toContain(`${ORIGIN}/store/xcite`);
    expect(locs).toContain(`${ORIGIN}/store/lulu`);
    // The static tree already listed phones: it is not submitted twice.
    expect(locs.filter((loc) => loc === `${ORIGIN}/d/electronics/phones`)).toHaveLength(1);
  });
});
