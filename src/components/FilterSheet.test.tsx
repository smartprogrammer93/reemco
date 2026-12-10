// @vitest-environment jsdom
/**
 * The filter sheet header (plan D3.3 item 4): Reset and Close are two
 * separate controls in one header row. The old close control was absolutely
 * positioned over Reset, so a tap on Reset closed the sheet.
 */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { FilterSheet } from "@/components/ds/FilterSheet";

afterEach(cleanup);

const facets = [
  {
    id: "brand",
    label: "Brand",
    options: [
      { value: "apple", label: "Apple", count: 24, checked: true },
      { value: "samsung", label: "Samsung", count: 23, checked: true },
    ],
  },
];

describe("FilterSheet header", () => {
  it("puts Reset and Close side by side, and Reset does not close the sheet", () => {
    render(
      <FilterSheet locale="en" facets={facets} resultCount={26} defaultOpen />,
    );
    const dialog = screen.getByRole("dialog");
    const reset = screen.getByRole("button", { name: "Reset" });
    const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close filters"]');
    expect(close).toBeTruthy();
    // One header row: both controls share the same actions container.
    expect(reset.parentElement).toBe(close?.parentElement);
    // The close control is in the flow, not absolutely positioned over Reset.
    expect(close?.className).not.toContain("absolute");

    fireEvent.click(reset);
    expect(screen.getByRole("dialog")).toBeTruthy();
    for (const box of screen.getAllByRole("checkbox") as HTMLInputElement[]) {
      expect(box.checked).toBe(false);
    }
  });

  it("keeps the header readable in Arabic", () => {
    render(
      <FilterSheet locale="ar" facets={facets} resultCount={26} defaultOpen />,
    );
    expect(screen.getByRole("button", { name: "إعادة تعيين" })).toBeTruthy();
    const dialog = screen.getByRole("dialog");
    expect(dialog.querySelector('button[aria-label="إغلاق الفلاتر"]')).toBeTruthy();
  });
});
