/**
 * REEA-1770 — the results filter bar has no market filter any more.
 *
 * Recovery Plan §2.5 deletes the Saudi/Egypt market filters: Kuwait is the only
 * served market, so a country selector has nothing to select. The bar keeps the
 * In stock filter and Refresh — the two controls that still mean something.
 */
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import FilterBar from "@/components/FilterBar";
import { StringsProvider } from "@/components/StringsProvider";
import { getStrings } from "@/lib/i18n";

function render(locale: "en" | "ar") {
  return renderToStaticMarkup(
    <StringsProvider strings={getStrings(locale)}>
      <FilterBar
        showOutOfStock={false}
        onToggleStock={() => {}}
        onRefresh={() => {}}
        locale={locale}
        counts={{ inStock: 4 }}
      />
    </StringsProvider>,
  );
}

describe("REEA-1770 — no country/market filter on the results surface", () => {
  it("renders In stock and Refresh only (EN)", () => {
    const html = render("en");
    expect(html).toContain("In stock");
    expect(html).toContain("Refresh");
    expect(html).not.toContain("Saudi");
    expect(html).not.toContain("Egypt");
    expect(html).not.toContain(">All");
    expect(html).not.toContain(">Kuwait");
  });

  it("renders In stock and Refresh only (AR)", () => {
    const html = render("ar");
    expect(html).toContain("متوفر");
    expect(html).toContain("تحديث");
    expect(html).not.toContain("السعودية");
    expect(html).not.toContain("مصر");
    expect(html).not.toContain(">الكل");
    expect(html).not.toContain(">الكويت");
  });

  it("carries no SAR/EGP/AED currency label", () => {
    const html = render("en");
    expect(html).not.toMatch(/\b(SAR|EGP|AED)\b/);
  });
});
