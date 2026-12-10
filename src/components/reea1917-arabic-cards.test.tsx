// @vitest-environment jsdom
/**
 * REEA-1917 item 1 — the Arabic deal card and price badge.
 *
 * The review found the AR deal card clipped a Latin title's first letters
 * (no `dir="auto"`), wrapped "1,249.900 د.ك" onto two lines at 360, and read
 * the discount flag as "%3−" because the badge had no direction. The Arabic
 * store name the manifest carries must be the one shown.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DealCard } from "@/components/ds/DealCard";
import { PriceTag } from "@/components/ds/PriceTag";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => cleanup());

describe("AR deal card", () => {
  it("keeps a Latin title left-to-right and names the store in Arabic", () => {
    const { container } = render(
      <DealCard
        locale="ar"
        href="/ar/product/x"
        title="Qd Mini LED Google TV 98"
        now={1249.9}
        was={1799.9}
        dropLabel="انخفض السعر قبل 3 ساعات"
        store={{ name: "Xcite", nameAr: "إكسايت", tileSrc: "/stores/xcite-tile.png" }}
        imageAlt="Qd Mini LED Google TV 98"
        fallbackSrc="/design/categories/electronics.svg"
      />,
    );
    const title = container.querySelector("[data-card-title]");
    expect(title?.getAttribute("dir")).toBe("auto");
    expect(title?.className).toContain("rtl:text-right");
    // The Arabic name wins on an Arabic page; the Latin one is not shown.
    expect(container.textContent).toContain("إكسايت");
    expect(container.textContent).not.toContain("Xcite");
  });

  it("renders the discount flag as one left-to-right token", () => {
    const { container } = render(
      <DealCard
        locale="ar"
        href="/ar/product/x"
        title="مكيف سبليت"
        now={1249.9}
        was={1799.9}
        dropLabel="انخفض السعر قبل 3 ساعات"
        store={{ name: "Xcite", nameAr: "إكسايت" }}
        imageAlt="مكيف سبليت"
        fallbackSrc="/design/categories/home.svg"
      />,
    );
    const flag = [...container.querySelectorAll("span")].find((el) => el.textContent?.includes("−"));
    expect(flag?.getAttribute("dir")).toBe("ltr");
    expect(flag?.textContent).toBe("−31\u2009%");
  });
});

describe("deal price tag", () => {
  it("keeps the amount and currency on one line at phone width", () => {
    const { container } = render(<PriceTag amount={1249.9} locale="ar" size="deal" />);
    const amount = container.querySelector("bdi");
    expect(amount?.textContent).toBe("1,249.900 د.ك");
    expect(amount?.className).toContain("whitespace-nowrap");
  });

  it("marks the discount badge as left-to-right", () => {
    const { container } = render(<PriceTag amount={1249.9} was={1799.9} locale="ar" size="deal" />);
    const badge = [...container.querySelectorAll("span")].find((el) => el.textContent === "−31\u2009%");
    expect(badge?.getAttribute("dir")).toBe("ltr");
  });
});
