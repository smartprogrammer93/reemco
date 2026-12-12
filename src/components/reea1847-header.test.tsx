// @vitest-environment jsdom
/**
 * REEA-1847 — the header follows client-side navigation.
 *
 * App Router layouts do not re-render on a client navigation, so the
 * server-forwarded path used to freeze the search box and the language link
 * at the first page loaded. This pins the board's A→B→C reproduction (and the
 * AR mirror): the field value, the language target and the mobile
 * `data-search` layout flag all follow the page the shopper is on, while the
 * first render still uses the server values.
 */
import { act } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

let currentPathname = "/results";
let currentSearch = "q=iphone+18";
const pushSpy = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", () => ({
  usePathname: () => currentPathname,
  useSearchParams: () => new URLSearchParams(currentSearch),
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: pushSpy }),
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

import SiteHeader from "@/components/chrome/SiteHeader";

afterEach(() => {
  cleanup();
  window.history.replaceState({}, "", "/");
});

async function settle() {
  await act(async () => {
    await Promise.resolve();
  });
}

function header(container: HTMLElement) {
  return container.querySelector("header") as HTMLElement;
}

function searchValue(container: HTMLElement) {
  return (container.querySelector('input[name="q"]') as HTMLInputElement | null)?.value ?? null;
}

function switchTarget(container: HTMLElement) {
  return container.querySelector("a[data-locale-cookie]")?.getAttribute("href") ?? null;
}

describe("REEA-1847 header follows client navigation", () => {
  it("A→B→C: the search box and the language link follow the current page", async () => {
    // A: the server render of /results?q=iphone 18.
    window.history.replaceState({}, "", "/results?q=iphone+18");
    const { container, rerender } = render(
      <SiteHeader
        locale="en"
        theme={null}
        switchHref="/ar/results?q=iphone+18"
        requestPath="/results?q=iphone%2018"
      />,
    );
    await settle();
    expect(searchValue(container)).toBe("iphone 18");
    expect(switchTarget(container)).toBe("/ar/results?q=iphone+18");
    expect(header(container).getAttribute("data-search")).toBe("true");

    // B: logo → Home. The layout prop is unchanged (layouts do not rerender).
    currentPathname = "/";
    currentSearch = "";
    window.history.replaceState({}, "", "/");
    rerender(
      <SiteHeader
        locale="en"
        theme={null}
        switchHref="/ar/results?q=iphone+18"
        requestPath="/results?q=iphone%2018"
      />,
    );
    await settle();
    expect(searchValue(container)).toBeNull();
    expect(switchTarget(container)).toBe("/ar");
    expect(header(container).getAttribute("data-search")).toBe("false");

    // C: the "Air fryer" chip → /results?q=Air fryer.
    currentPathname = "/results";
    currentSearch = "q=Air+fryer";
    window.history.replaceState({}, "", "/results?q=Air+fryer");
    rerender(
      <SiteHeader
        locale="en"
        theme={null}
        switchHref="/ar/results?q=iphone+18"
        requestPath="/results?q=iphone%2018"
      />,
    );
    await settle();
    expect(searchValue(container)).toBe("Air fryer");
    expect(switchTarget(container)).toBe("/ar/results?q=Air+fryer");
    expect(header(container).getAttribute("data-search")).toBe("true");
  });

  it("AR mirrors it: the English link follows the Arabic page", async () => {
    currentPathname = "/results";
    currentSearch = "q=iphone+18";
    window.history.replaceState({}, "", "/ar/results?q=iphone+18");
    const { container, rerender } = render(
      <SiteHeader
        locale="ar"
        theme={null}
        switchHref="/results?q=iphone+18"
        requestPath="/ar/results?q=iphone%2018"
      />,
    );
    await settle();
    expect(searchValue(container)).toBe("iphone 18");
    expect(switchTarget(container)).toBe("/results?q=iphone+18");

    currentPathname = "/results";
    currentSearch = "q=Air+fryer";
    window.history.replaceState({}, "", "/ar/results?q=Air+fryer");
    rerender(
      <SiteHeader
        locale="ar"
        theme={null}
        switchHref="/results?q=iphone+18"
        requestPath="/ar/results?q=iphone%2018"
      />,
    );
    await settle();
    expect(searchValue(container)).toBe("Air fryer");
    expect(switchTarget(container)).toBe("/results?q=Air+fryer");
  });
});

/**
 * The department scope chip. On a 375 phone the header field shares its row
 * with the mark, the menu and the chip (~208px for chip + input), so the chip
 * names the department in its short form ("in Pharmacy") and the visible hint
 * is one word. The field's accessible name still spells out the full scope.
 */
describe("department scope chip", () => {
  function chip(container: HTMLElement) {
    return container.querySelector("button.sc-scope-pill") as HTMLButtonElement | null;
  }

  it("names the department in short form and keeps the field's full scope spoken", async () => {
    currentPathname = "/d/pharmacy-health";
    currentSearch = "";
    window.history.replaceState({}, "", "/d/pharmacy-health");
    const { container } = render(
      <SiteHeader
        locale="en"
        theme={null}
        switchHref="/ar/d/pharmacy-health"
        requestPath="/d/pharmacy-health"
      />,
    );
    await settle();
    const scope = chip(container);
    expect(scope).not.toBeNull();
    expect(scope?.querySelector("bdi")?.textContent).toBe("in Pharmacy");
    expect(scope?.getAttribute("aria-label")).toBe("in Pharmacy — All departments");
    const form = container.querySelector("form.sc-search") as HTMLElement;
    expect(form.contains(scope)).toBe(true);
    const input = container.querySelector('input[name="q"]') as HTMLInputElement;
    expect(input.placeholder).toBe("Search");
    expect(input.getAttribute("aria-label")).toBe("Search in Pharmacy & health");
  });

  it("mirrors it in Arabic", async () => {
    currentPathname = "/d/pharmacy-health";
    currentSearch = "";
    window.history.replaceState({}, "", "/ar/d/pharmacy-health");
    const { container } = render(
      <SiteHeader
        locale="ar"
        theme={null}
        switchHref="/d/pharmacy-health"
        requestPath="/ar/d/pharmacy-health"
      />,
    );
    await settle();
    const scope = chip(container);
    expect(scope?.querySelector("bdi")?.textContent).toBe("في الصيدلية");
    expect(scope?.getAttribute("aria-label")).toBe("في الصيدلية — كل الأقسام");
    const input = container.querySelector('input[name="q"]') as HTMLInputElement;
    expect(input.placeholder).toBe("ابحث");
    expect(input.getAttribute("aria-label")).toBe("ابحث في الصيدلية والصحة");
  });

  it("clears the scope when the chip is pressed", async () => {
    pushSpy.mockClear();
    currentPathname = "/d/pharmacy-health";
    currentSearch = "";
    window.history.replaceState({}, "", "/d/pharmacy-health");
    const { container } = render(
      <SiteHeader
        locale="en"
        theme={null}
        switchHref="/ar/d/pharmacy-health"
        requestPath="/d/pharmacy-health"
      />,
    );
    await settle();
    fireEvent.click(chip(container) as HTMLButtonElement);
    expect(pushSpy).toHaveBeenCalledWith("/");
  });

  it("leaves an unscoped page without a chip", async () => {
    currentPathname = "/results";
    currentSearch = "q=air+fryer";
    window.history.replaceState({}, "", "/results?q=air+fryer");
    const { container } = render(
      <SiteHeader
        locale="en"
        theme={null}
        switchHref="/ar/results?q=air+fryer"
        requestPath="/results?q=air%20fryer"
      />,
    );
    await settle();
    expect(chip(container)).toBeNull();
    expect(
      (container.querySelector('input[name="q"]') as HTMLInputElement).placeholder,
    ).toBe("Search for a product…");
  });
});
