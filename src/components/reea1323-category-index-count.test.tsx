// @vitest-environment jsdom
/**
 * REEA-1323 — the home category index must not print a per-category count.
 *
 * The home fan-out runs the chip queries, not the eight `/c/<slug>` category
 * collections, so any per-category tally on the index described a different
 * shelf than the link opens. Measured on served head `1c95a3a`: `Phones 13`
 * and `Headphones & earbuds 2` were painted next to a LIVE stamp, while the
 * other six categories had no number at all. The PM decision is honest by
 * omission: drop the number, keep the 2×4 grid, all eight links, the labels
 * and the arrows.
 *
 * Pinned here (EN and AR):
 *  - AC1: no count token in the category grid — no `.rc-cat-count`, no digit
 *    in the grid's text content, and the label is the whole link text
 *  - AC2: all eight `/c/<slug>` links (and `/ar/c/<slug>` under the Arabic
 *    document locale) with the direction arrow intact
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({
    href,
    children,
    ...rest
  }: { href: string; children: React.ReactNode; [k: string]: unknown }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

import HomeDiscoveryModules from "@/components/HomeDiscoveryModules";
import { LocaleProvider } from "@/components/LocaleLink";
import { CATEGORY_SURFACES } from "@/lib/categories";
import type { HomeDiscovery } from "@/lib/home-discovery";

afterEach(() => cleanup());

const collectedAtEpochMs = Date.parse("2026-12-04T08:00:00.000Z");

const discovery: HomeDiscovery = {
  status: "live",
  partial: false,
  collectedAt: new Date(collectedAtEpochMs).toISOString(),
  collectedAtEpochMs,
  queries: [],
  retailerStrip: { status: "empty", items: [], reason: "no-live-offers", partial: false },
  priceDrops: { status: "empty", items: [], reason: "no-live-offers", partial: false },
  categories: {
    status: "live",
    items: CATEGORY_SURFACES.map((def) => ({
      id: def.slug,
      label: def.label,
      query: def.queries[0],
      href: `/c/${def.slug}`,
    })),
    partial: false,
  },
  methodBand: {
    status: "live",
    offers: 78,
    coupons: 4,
    retailersAnswered: 12,
    retailersQueried: 20,
    queries: 3,
    disclosure: { en: "en disclosure", ar: "ar disclosure" },
    provenance: { collectedAtEpochMs, queries: ["iphone 15"] },
  },
};

async function renderModules(locale: "en" | "ar") {
  const ui = await HomeDiscoveryModules({ discovery: Promise.resolve(discovery), locale });
  return render(<LocaleProvider locale={locale}>{ui}</LocaleProvider>);
}

describe("REEA-1323 home category index carries no count", () => {
  for (const locale of ["en", "ar"] as const) {
    it(`${locale.toUpperCase()}: every surface linked, no numeric token, arrow intact`, async () => {
      const { container } = await renderModules(locale);
      const links = [...container.querySelectorAll("a.rc-cat")];
      expect(links).toHaveLength(CATEGORY_SURFACES.length);
      const prefix = locale === "ar" ? "/ar" : "";
      expect(links.map((a) => a.getAttribute("href"))).toEqual(
        CATEGORY_SURFACES.map((def) => `${prefix}/c/${def.slug}`),
      );
      // AC1 — the count badge is gone from the rendered markup.
      expect(container.querySelectorAll(".rc-cat-count")).toHaveLength(0);
      const grid = container.querySelector(".rc-cat-grid");
      expect(grid).not.toBeNull();
      expect(grid?.textContent ?? "").not.toMatch(/\d/);
      for (const [i, link] of links.entries()) {
        // The label is the whole link text: no "Phones 13" suffix.
        expect(link.textContent).toBe(CATEGORY_SURFACES[i].label[locale]);
        expect(link.querySelector("svg.rc-icon-dir")).not.toBeNull();
      }
    });
  }
});
