// @vitest-environment jsdom
/**
 * Applied-filter chips (plan D3.3 item 4): one removable chip per active
 * value, a Clear all link, and the same page in Arabic.
 */
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ActiveFilterChips } from "@/components/ds/ActiveFilterChips";

afterEach(cleanup);

describe("ActiveFilterChips", () => {
  it("links each chip to the same page without that value", () => {
    render(
      <ActiveFilterChips
        locale="en"
        chips={[
          { key: "brand:apple", label: "Apple", href: "/d/electronics/phones?sort=price" },
          { key: "price:under-50", label: "Under KD 50", href: "/d/electronics/phones?brand=apple" },
        ]}
        clearHref="/d/electronics/phones"
      />,
    );
    expect(screen.getByRole("link", { name: "Remove filter Apple" }).getAttribute("href")).toBe(
      "/d/electronics/phones?sort=price",
    );
    expect(
      screen.getByRole("link", { name: "Remove filter Under KD 50" }).getAttribute("href"),
    ).toBe("/d/electronics/phones?brand=apple");
    expect(screen.getByRole("link", { name: "Clear all" }).getAttribute("href")).toBe(
      "/d/electronics/phones",
    );
  });

  it("mirrors into Arabic", () => {
    render(
      <ActiveFilterChips
        locale="ar"
        chips={[{ key: "brand:apple", label: "Apple", href: "/ar/d/electronics/phones" }]}
        clearHref="/ar/d/electronics/phones"
      />,
    );
    expect(screen.getByRole("link", { name: "أزل الفلتر Apple" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "مسح الكل" })).toBeTruthy();
  });

  it("renders nothing when no filter is applied", () => {
    const { container } = render(
      <ActiveFilterChips locale="en" chips={[]} clearHref="/results" />,
    );
    expect(container.firstChild).toBeNull();
  });
});
