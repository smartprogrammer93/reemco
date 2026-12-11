// @vitest-environment jsdom
/**
 * The phone tab bar (plan D3.3): four destinations, the active tab marked,
 * EN/AR mirrored through the locale provider, and Search focusing the page's
 * field instead of navigating away.
 */
import { act } from "react";
import { cleanup, fireEvent, render as renderRaw } from "@testing-library/react";
import { renderWithStrings as render } from "@/test-render";
import { afterEach, describe, expect, it, vi } from "vitest";

let currentPathname = "/";

vi.mock("next/navigation", () => ({
  usePathname: () => currentPathname,
}));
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

import MobileTabBar from "@/components/chrome/MobileTabBar";
import { LocaleProvider } from "@/components/LocaleLink";
import { LISTS_STORAGE_KEY, serializeShopperLists } from "@/lib/shopper-list";

afterEach(() => {
  cleanup();
  currentPathname = "/";
  window.history.replaceState(null, "", "/");
  window.localStorage.clear();
});

async function settle() {
  await act(async () => {
    await Promise.resolve();
  });
}

function tab(container: HTMLElement, label: string) {
  return Array.from(container.querySelectorAll("a.rc-tabbar-item")).find(
    (a) => a.textContent?.trim() === label,
  ) as HTMLAnchorElement | undefined;
}

describe("MobileTabBar", () => {
  it("renders the four shopping tabs and marks the current section", async () => {
    currentPathname = "/d/electronics";
    const { container } = render(
      <LocaleProvider locale="en">
        <MobileTabBar locale="en" />
      </LocaleProvider>,
    );
    await settle();
    const links = Array.from(container.querySelectorAll("a.rc-tabbar-item"));
    expect(links.map((a) => a.textContent?.trim())).toEqual([
      "Home",
      "Departments",
      "Search",
      "Saved",
    ]);
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/",
      "/#departments",
      "/results",
      "/wishlist",
    ]);
    expect(tab(container, "Departments")?.getAttribute("aria-current")).toBe("page");
    expect(tab(container, "Home")?.getAttribute("aria-current")).toBeNull();
  });

  it("mirrors into Arabic and follows the /ar prefix", async () => {
    currentPathname = "/ar/wishlist";
    const { container } = render(
      <LocaleProvider locale="ar">
        <MobileTabBar locale="ar" />
      </LocaleProvider>,
    );
    await settle();
    expect(tab(container, "الرئيسية")?.getAttribute("href")).toBe("/ar");
    expect(tab(container, "الأقسام")?.getAttribute("href")).toBe("/ar#departments");
    expect(tab(container, "بحث")?.getAttribute("href")).toBe("/ar/results");
    expect(tab(container, "المحفوظات")?.getAttribute("href")).toBe("/ar/wishlist");
    expect(tab(container, "المحفوظات")?.getAttribute("aria-current")).toBe("page");
  });

  it("marks Departments active when the home hash points at the grid", async () => {
    currentPathname = "/";
    window.history.replaceState(null, "", "/#departments");
    const { container } = render(
      <LocaleProvider locale="en">
        <MobileTabBar locale="en" />
      </LocaleProvider>,
    );
    await settle();
    act(() => window.dispatchEvent(new HashChangeEvent("hashchange")));
    await settle();
    expect(tab(container, "Departments")?.getAttribute("aria-current")).toBe("page");
    expect(tab(container, "Home")?.getAttribute("aria-current")).toBeNull();
  });

  it("shows the saved count on the heart tab", async () => {
    window.localStorage.setItem(
      LISTS_STORAGE_KEY,
      serializeShopperLists({
        wishlist: [{ id: "p1", title: "Phone", href: "/product/p1", price: 10, storeCount: 1 }],
        compare: [],
      }),
    );
    const { container } = render(
      <LocaleProvider locale="en">
        <MobileTabBar locale="en" />
      </LocaleProvider>,
    );
    await settle();
    const saved = tab(container, "Saved1");
    expect(saved?.getAttribute("aria-label")).toBe("Saved (1)");
    expect(saved?.textContent).toContain("Saved");
    expect(saved?.textContent).toContain("1");
  });

  it("Search focuses the page field instead of navigating", async () => {
    currentPathname = "/product/example";
    const { container } = render(
      <LocaleProvider locale="en">
        <input type="search" aria-label="Search" />
        <MobileTabBar locale="en" />
      </LocaleProvider>,
    );
    await settle();
    const field = container.querySelector('input[type="search"]') as HTMLInputElement;
    fireEvent.click(tab(container, "Search")!);
    expect(document.activeElement).toBe(field);
  });

  it("hides while a form field holds the keyboard focus", async () => {
    currentPathname = "/";
    const { container } = render(
      <LocaleProvider locale="en">
        <input type="search" aria-label="Search" />
        <MobileTabBar locale="en" />
      </LocaleProvider>,
    );
    await settle();
    const nav = container.querySelector("nav.rc-tabbar") as HTMLElement;
    const field = container.querySelector("input") as HTMLInputElement;
    expect(nav.getAttribute("data-hidden")).toBeNull();
    act(() => field.focus());
    expect(nav.getAttribute("data-hidden")).toBe("true");
    act(() => field.blur());
    expect(nav.getAttribute("data-hidden")).toBeNull();
  });
});
