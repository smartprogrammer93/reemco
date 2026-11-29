/**
 * REEA-1321 §6 — the sitemap must advertise the Arabic surface consistently
 * with the canonical product URLs (REEA-1269): every submitted URL carries
 * its /ar alternate plus x-default, and no AR URL is listed that 404s.
 *
 * The listed AR address is the same path under /ar, which the proxy rewrites
 * onto the route the EN entry names — so "advertised AR URL renders" holds by
 * construction. Alternates ride the existing entry instead of adding a second
 * <url> for the same page (a sitemap must not list one page twice).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SITE_ORIGIN } from "@/lib/site-origin";

const mocks = vi.hoisted(() => ({
  readSnapshots: vi.fn(),
  startStaged: vi.fn(),
  findLastCompleted: vi.fn(),
}));

vi.mock("@/lib/collect/last-seen", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/collect/last-seen")>();
  return { ...actual, readLatestSeenSnapshots: mocks.readSnapshots };
});

vi.mock("@/lib/collect/runner", () => ({
  startProductCollectionStaged: mocks.startStaged,
}));

vi.mock("@/lib/collect/store", () => ({
  findLastCompleted: mocks.findLastCompleted,
}));

async function sitemapEntries() {
  vi.resetModules();
  const { default: sitemap } = await import("@/app/sitemap");
  return sitemap();
}

beforeEach(() => {
  mocks.readSnapshots.mockReset();
  mocks.startStaged.mockReset();
  mocks.findLastCompleted.mockReset();
  mocks.readSnapshots.mockResolvedValue([]);
  mocks.findLastCompleted.mockResolvedValue(undefined);
  mocks.startStaged.mockImplementation(async (product: { productId: string }) => ({
    jobId: `job-${product.productId}`,
    firstStage: Promise.resolve({
      offers: [{ merchant: "Xcite", price: 1, currency: "KWD", url: "https://xcite.example/p" }],
    }),
    finalStage: Promise.resolve({}),
  }));
});

describe("REEA-1321 sitemap locale alternates", () => {
  it("every entry carries en/ar/x-default, with the AR URL under /ar", async () => {
    const entries = await sitemapEntries();
    expect(entries.length).toBeGreaterThan(0);
    for (const entry of entries) {
      const languages = entry.alternates?.languages;
      expect(languages, `missing alternates for ${entry.url}`).toBeTruthy();
      expect(languages?.en).toBe(entry.url);
      expect(languages?.["x-default"]).toBe(entry.url);
      const parsed = new URL(entry.url);
      const bare = parsed.pathname === "/" ? "" : parsed.pathname;
      // The AR alternate is the SAME path under /ar, query included.
      expect(languages?.ar).toBe(`${parsed.origin}/ar${bare}${parsed.search}`);
      expect(parsed.origin).toBe(DEFAULT_SITE_ORIGIN);
    }
  });

  it("lists the Arabic home as /ar and both locale variants of a query page", async () => {
    const entries = await sitemapEntries();
    const home = entries.find((entry) => entry.url === DEFAULT_SITE_ORIGIN);
    expect(home?.alternates?.languages?.ar).toBe(`${DEFAULT_SITE_ORIGIN}/ar`);
    const query = entries.find((entry) => entry.url.includes("/results?q="));
    expect(query).toBeTruthy();
    expect(query?.alternates?.languages?.ar).toContain(`${DEFAULT_SITE_ORIGIN}/ar/results?q=`);
    const product = entries.find((entry) => entry.url.includes("/product/"));
    expect(product?.alternates?.languages?.ar).toContain(`${DEFAULT_SITE_ORIGIN}/ar/product/`);
  });

  it("does not add a second <url> for the AR twin of the same page", async () => {
    const entries = await sitemapEntries();
    // Every listed URL is a bare (EN canonical) address; the AR form rides
    // alternates, so a page is not submitted twice.
    expect(entries.some((entry) => new URL(entry.url).pathname === "/ar")).toBe(false);
    expect(
      entries.some((entry) => new URL(entry.url).pathname.startsWith("/ar/")),
    ).toBe(false);
  });
});
