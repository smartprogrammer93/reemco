import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * REEA-1955 — the department and search pages' LCP is the first card's media.
 * On the served head the photo was discovered only when the grid streamed, so
 * it queued behind the render-blocking sheet and the page's own reads. These
 * pins keep one preload ahead of the grid on both surfaces, and keep the search
 * body from rebuilding the view (or re-reading stored images) the page already
 * built for that preload.
 */
const ROOT = process.cwd();
const department = readFileSync(join(ROOT, "src/app/d/[dept]/page.tsx"), "utf8");
const results = readFileSync(join(ROOT, "src/app/results/page.tsx"), "utf8");
const body = readFileSync(join(ROOT, "src/components/results/ResultsBody.tsx"), "utf8");

describe("REEA-1955 — first-card media preload", () => {
  it("preloads the department page's first deal media ahead of the deals row", () => {
    const preloadAt = department.indexOf('rel="preload" as="image"');
    const rowAt = department.indexOf("<SwipeRow");
    expect(preloadAt).toBeGreaterThan(-1);
    expect(rowAt).toBeGreaterThan(preloadAt);
    // The preload names the same media the first DealCard paints: the stored
    // photo, or the category illustration when the catalog has no photo.
    expect(department).toMatch(/proxiedImageSrc\(firstDeal\.imageUrl\)\s*\?\?\s*categoryArtOf\(firstDealTitle\)/);
  });

  it("preloads the search page's first card media, photo or illustration", () => {
    const preloadAt = results.indexOf('rel="preload" as="image"');
    expect(preloadAt).toBeGreaterThan(-1);
    expect(results).toMatch(/preloadCard\.imageSrc\s*\?\?\s*preloadCard\.fallbackSrc/);
    // The built view rides into the body so the grid does not build it twice.
    expect(results).toMatch(/view=\{preloadView\}/);
  });

  it("the search body renders the page's built view instead of rebuilding it", () => {
    expect(body).toContain("view: prebuilt");
    expect(body).not.toContain("withStoredImages");
  });
});
