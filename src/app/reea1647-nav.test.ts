/**
 * REEA-1647 — static guard for the price-drop navigation.
 *
 * The "All price drops" controls used to point at `/results?q=price drop`, a
 * search for the words rather than a listing. These pins keep the footer and
 * both deals routes pointed at the validated catalog listing, and keep the old
 * query-shaped href from creeping back.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const read = (rel: string) => readFileSync(path.join(process.cwd(), rel), "utf8");

describe("REEA-1647 price-drop navigation", () => {
  it("points the footer at the live listing", () => {
    const footer = read("src/components/chrome/SiteFooter.tsx");
    expect(footer).toContain('href: "/price-drops"');
    expect(footer).not.toContain("results?q=price%20drop");
  });

  it("serves both deals routes from the one validated view", () => {
    const listing = read("src/app/price-drops/page.tsx");
    const deals = read("src/app/deals/page.tsx");
    for (const page of [listing, deals]) {
      expect(page).toContain("DealsPageView");
      expect(page).not.toContain("results?q=price%20drop");
    }
    expect(listing).toContain('route="/price-drops"');
    expect(deals).toContain('route="/deals"');
  });
});
