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

  it("serves the one price-drops page and redirects /deals to it", () => {
    const listing = read("src/app/price-drops/page.tsx");
    expect(listing).toContain("DealsPageView");
    expect(listing).not.toContain("results?q=price%20drop");
    expect(listing).toContain('route="/price-drops"');
    // One address, one document: /deals answers a permanent redirect.
    const proxy = read("src/proxy.ts");
    expect(proxy).toContain("function dealsRedirect");
    expect(proxy).toContain("/deals");
    expect(proxy).toContain("308");
  });
});
