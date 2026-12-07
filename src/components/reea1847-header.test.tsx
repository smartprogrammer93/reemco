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
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

let currentPathname = "/results";
let currentSearch = "q=iphone+18";

vi.mock("next/navigation", () => ({
  usePathname: () => currentPathname,
  useSearchParams: () => new URLSearchParams(currentSearch),
  useRouter: () => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }),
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
