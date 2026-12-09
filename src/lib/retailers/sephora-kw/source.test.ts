import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { sephoraProductUrls, sephoraSitemaps } from "@/lib/retailers/sephora-kw/source";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/sephora-kw/fixtures", name), "utf8");
}

describe("Sephora Kuwait sitemap", () => {
  it("reads only the Kuwait product sitemaps from the store's index", () => {
    const sitemaps = sephoraSitemaps(fixture("sitemap-index.xml"));
    expect(sitemaps).toEqual([
      "https://www.sephora.me/sitemap/en-KW/catalog/productSlugsCO-en_KW-0.xml",
      "https://www.sephora.me/sitemap/en-KW/catalog/productSlugsCO-en_KW-1.xml",
      "https://www.sephora.me/sitemap/en-KW/catalog/productSlugsCO-en_KW-2.xml",
      "https://www.sephora.me/sitemap/en-KW/catalog/productSlugsCO-en_KW-3.xml",
    ]);
  });

  it("reads only English Kuwait product pages from a product sitemap", () => {
    const urls = sephoraProductUrls(fixture("sitemap.xml"));
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.every((url) => /^https:\/\/www\.sephora\.me\/kw-en\/p\/[^/]+\/[A-Za-z0-9]+\/?$/.test(url))).toBe(true);
    expect(urls).toContain("https://www.sephora.me/kw-en/p/gogo-cooling-shimmer-eye-shadow-stick/P10063156");
    expect(urls.some((url) => url.includes("/kw-ar/"))).toBe(false);
  });

  it("returns no sitemaps for an index without KW entries", () => {
    expect(sephoraSitemaps("<sitemapindex><sitemap><loc>https://www.sephora.me/sitemap/en-AE/x.xml</loc></sitemap></sitemapindex>")).toEqual([]);
  });
});
