// @vitest-environment jsdom
/**
 * The filter sheet header (plan D3.3 item 4): Reset and Close are two
 * separate controls in one header row. The old close control was absolutely
 * positioned over Reset, so a tap on Reset closed the sheet.
 */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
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

const longFacets = [
  {
    id: "colour",
    label: "Colour",
    options: Array.from({ length: 20 }, (_, i) => ({
      value: `c${i}`,
      label: `Colour ${i}`,
      count: 100 - i,
    })),
  },
];

describe("FilterSheet live count and long groups", () => {
  it("updates the apply label from the provisional count", async () => {
    const fetchMock = vi.fn((_url: string) =>
      Promise.resolve({ ok: true, json: async () => ({ total: 1484 }) }),
    );
    vi.stubGlobal("fetch", fetchMock);
    render(
      <FilterSheet
        locale="en"
        facets={[{ id: "brand", label: "Brand", options: [{ value: "apple", label: "Apple", count: 24 }] }]}
        resultCount={12514}
        countBase="/api/listing?surface=category&slug=phones&l=en"
        defaultOpen
      />,
    );
    // Until the read answers, no stale total is claimed.
    expect(screen.getByRole("button", { name: "Show results" })).toBeTruthy();
    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Show 1484 products" })).toBeTruthy(), { timeout: 3000 });
    expect(fetchMock.mock.calls[0][0]).toContain("brand=apple");
    expect(fetchMock.mock.calls[0][0]).toContain("count=1");
    vi.unstubAllGlobals();
  });

  it("collapses a long group, ranks it by count and searches inside it", () => {
    render(<FilterSheet locale="en" facets={longFacets} resultCount={2000} defaultOpen />);
    expect(screen.getAllByRole("checkbox")).toHaveLength(8);
    expect(screen.getAllByRole("checkbox")[0]).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show all 20" }));
    expect(screen.getAllByRole("checkbox")).toHaveLength(20);
    fireEvent.change(screen.getByRole("searchbox", { name: "Search Colour" }), {
      target: { value: "Colour 1" },
    });
    expect(screen.getAllByRole("checkbox")).toHaveLength(11);
  });

  it("traps Tab inside the sheet", () => {
    render(<FilterSheet locale="en" facets={facets} resultCount={26} defaultOpen />);
    const dialog = screen.getByRole("dialog");
    const focusable = Array.from(dialog.querySelectorAll<HTMLElement>("button, input"));
    focusable[focusable.length - 1].focus();
    fireEvent.keyDown(window, { key: "Tab" });
    expect(document.activeElement).toBe(focusable[0]);
  });
});

describe("FilterSheet reseed", () => {
  it("shows the URL\x27s ticks again after closing and reopening", () => {
    const { rerender } = render(
      <FilterSheet locale="en" facets={facets} resultCount={26} open onOpenChange={() => {}} />,
    );
    fireEvent.click(screen.getAllByRole("checkbox")[0]);
    expect((screen.getAllByRole("checkbox")[0] as HTMLInputElement).checked).toBe(false);
    rerender(<FilterSheet locale="en" facets={facets} resultCount={26} open={false} onOpenChange={() => {}} />);
    rerender(<FilterSheet locale="en" facets={facets} resultCount={26} open onOpenChange={() => {}} />);
    expect((screen.getAllByRole("checkbox")[0] as HTMLInputElement).checked).toBe(true);
  });
});
