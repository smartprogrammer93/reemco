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
const loading = readFileSync(join(ROOT, "src/app/results/loading.tsx"), "utf8");
const body = readFileSync(join(ROOT, "src/components/results/ResultsBody.tsx"), "utf8");

describe("REEA-1955 — first-card media preload", () => {
  it("preloads the department page's largest first-viewport card ahead of the rows", () => {
    const preloadAt = department.indexOf('rel="preload" as="image"');
    const rowAt = department.indexOf("<SwipeRow");
    expect(preloadAt).toBeGreaterThan(-1);
    expect(rowAt).toBeGreaterThan(preloadAt);
    // The "Popular" row's square card is taller than the deals row's 4:3 card,
    // so its media is the LCP element; a department without a popular row
    // falls back to the first deal.
    expect(department).toMatch(/const lcpImageSrc = firstTrending[\s\S]{0,400}firstDeal/);
    expect(department).toMatch(/proxiedImageSrc\(imageUrl\)\s*\?\?\s*categoryArtOf/);
  });

  it("preloads the search page's first-row media, photo or illustration", () => {
    const preloadAt = results.indexOf('rel="preload" as="image"');
    expect(preloadAt).toBeGreaterThan(-1);
    // Two cards paint in the 375 px first row; equal-size plates paint in DOM
    // order, so the later card's media is the paint the clock names.
    expect(results).toMatch(/lcpImageSrcs[\s\S]{0,400}\.slice\(0, 2\)/);
    expect(results).toMatch(/card\.imageSrc\s*\?\?\s*card\.fallbackSrc/);
    // The route's loading shell owns the head, so the preload is emitted from
    // generateMetadata via React's preload, which lands in the real head.
    expect(results).toMatch(/preload\(src, \{ as: "image", fetchPriority: "high" \}\)/);
    // The built view rides into the body so the grid does not build it twice.
    expect(results).toMatch(/view=\{preloadView\}/);
  });

  it("preloads the query's category illustration in the loading shell (the head)", () => {
    // The route's loading boundary is the shell that owns the head; a preload
    // rendered there reaches the browser before the page body streams.
    expect(loading).toContain('rel="preload"');
    expect(loading).toMatch(/categoryArtOf\(queryText\)/);
    expect(loading).toContain("requestQueryText");
  });

  it("the search body renders the page's built view instead of rebuilding it", () => {
    expect(body).toContain("view: prebuilt");
    expect(body).not.toContain("withStoredImages");
  });
});
