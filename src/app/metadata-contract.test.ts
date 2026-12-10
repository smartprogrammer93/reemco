/**
 * The metadata contract for every page a crawler may index: one canonical per
 * locale, the reciprocal EN/AR/x-default hreflang set, and `noindex` on the
 * search surfaces only.
 *
 * This is the cheap regression guard the review asked for: the sitemap and the
 * document head are the two places a wrong robots/canonical/hreflang decision
 * costs a crawl budget, and both are pure functions over the request.
 */
import { describe, expect, it } from "vitest";
import { generateMetadata as homeMetadata } from "@/app/page";
import { generateMetadata as aboutMetadata } from "@/app/about/page";
import { generateMetadata as privacyMetadata } from "@/app/privacy/page";
import { generateMetadata as contactMetadata } from "@/app/contact/page";
import { generateMetadata as priceDropsMetadata } from "@/app/price-drops/page";
import { generateMetadata as resultsMetadata } from "@/app/results/page";
import { generateMetadata as searchMetadata } from "@/app/search/page";
import { DEFAULT_SITE_ORIGIN } from "@/lib/site-origin";

const ORIGIN = DEFAULT_SITE_ORIGIN;

const INDEXABLE = [
  { name: "home", run: () => homeMetadata() },
  { name: "about", run: () => aboutMetadata() },
  { name: "privacy", run: () => privacyMetadata() },
  { name: "contact", run: () => contactMetadata() },
  { name: "price-drops", run: () => priceDropsMetadata() },
] as const;

describe("indexable pages carry a canonical and the EN/AR hreflang pair", () => {
  for (const page of INDEXABLE) {
    it(`${page.name}: self-canonical, en/ar/x-default alternates, indexable`, async () => {
      const meta = await page.run();
      expect(meta.alternates?.canonical).toBeTruthy();
      expect(String(meta.alternates?.canonical)).toMatch(/^https:\/\//);
      const languages = meta.alternates?.languages ?? {};
      expect(Object.keys(languages).sort()).toEqual(["ar", "en", "x-default"]);
      expect(String(languages.ar)).toContain("/ar");
      expect(meta.robots).toBeUndefined();
    });
  }
});

describe("search surfaces are noindex,follow", () => {
  it("/results answers noindex,follow and canonicalises to itself", async () => {
    const meta = await resultsMetadata({
      searchParams: Promise.resolve({ q: "iphone 17 pro" }),
    });
    expect(meta.robots).toMatchObject({ index: false, follow: true });
    expect(meta.alternates?.canonical).toBe(`${ORIGIN}/results?q=iphone%2017%20pro`);
  });

  it("/search canonicalises onto the /results address and stays noindex", async () => {
    const meta = await searchMetadata({
      searchParams: Promise.resolve({ q: "iphone 17 pro" }),
    });
    expect(meta.robots).toMatchObject({ index: false, follow: true });
    expect(meta.alternates?.canonical).toBe(`${ORIGIN}/results?q=iphone%2017%20pro`);
  });
});
