/**
 * REEA-1296 AC3 — the eight `/c/<slug>` category landing pages are the
 * acquisition front door and every one is a live, self-canonical page
 * (REEA-1268 D-2), but none was submitted for indexing: the measured sitemap
 * carried 296 product + 17 results + 4 static URLs and no `/c/` page.
 *
 * These pins prove the route lists all eight canonical category URLs from the
 * ONE registry, on the production host only, and that the product inventory
 * (REEA-1269) still renders alongside them.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CATEGORY_SURFACES } from "@/lib/categories";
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

describe("REEA-1296 AC3 — sitemap lists the category landing pages", () => {
  it("lists all eight /c/<slug> canonical URLs on the production host", async () => {
    const entries = await sitemapEntries();
    const categoryPaths = entries
      .map((entry) => new URL(entry.url).pathname)
      .filter((path) => path.startsWith("/c/"));
    expect(categoryPaths.sort()).toEqual(
      CATEGORY_SURFACES.map((surface) => `/c/${surface.slug}`).sort(),
    );
    for (const entry of entries) {
      const parsed = new URL(entry.url);
      expect(parsed.protocol).toBe("https:");
      expect(parsed.origin).toBe(DEFAULT_SITE_ORIGIN);
    }
    // One canonical URL per surface — no duplicate /c/ entries.
    expect(new Set(categoryPaths).size).toBe(CATEGORY_SURFACES.length);
  });

  it("still lists the core pages and the query/product surfaces", async () => {
    const entries = await sitemapEntries();
    const paths = entries.map((entry) => new URL(entry.url).pathname);
    expect(paths).toContain("/");
    expect(paths).toContain("/about");
    expect(paths).toContain("/privacy");
    expect(paths).toContain("/contact");
    expect(paths.some((path) => path === "/results")).toBe(true);
    expect(paths.some((path) => path.startsWith("/product/"))).toBe(true);
  });
});
