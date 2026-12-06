/**
 * REEA-1647 — static guard for the nav defect.
 *
 * The "All price drops" controls used to point at `/results?q=price drop`,
 * a search for the words rather than a listing. These pins keep the footer
 * and the home discovery module pointed at the live `/price-drops` route and
 * keep the old query-shaped href from creeping back.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");

describe("REEA-1647 price-drop navigation", () => {
  it("points the footer and home-module controls at the live listing", () => {
    const footer = read("src/components/chrome/SiteFooter.tsx");
    const home = read("src/components/HomeDiscoveryModules.tsx");
    expect(footer).toContain('href: "/price-drops"');
    expect(home).toContain('href="/price-drops"');
    expect(footer).not.toContain("results?q=price%20drop");
    expect(home).not.toContain("results?q=price%20drop");
  });

  it("ships a real route for the listing and the /deals alias", () => {
    const listing = read("src/app/price-drops/page.tsx");
    const deals = read("src/app/deals/page.tsx");
    expect(listing).toContain("buildPriceDropListing");
    expect(listing).toContain("PRICE_DROP_QUERIES");
    expect(deals).toContain("permanentRedirect");
    expect(deals).toContain("/price-drops");
  });
});
