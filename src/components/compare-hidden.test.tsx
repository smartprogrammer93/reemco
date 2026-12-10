// @vitest-environment jsdom
/**
 * Compare is hidden from shoppers behind one build switch while the catalog
 * carries no category specs, so two products side by side compare nothing a
 * shopper can use. The route and its components stay in the tree; these
 * assertions pin that no entry point leaks back onto a shopper surface (the
 * header, the mobile menu, the footer and the product page actions) in either
 * language while the switch is off.
 */
import { act } from "react";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/product/air-fryer-3500",
  useSearchParams: () => new URLSearchParams(""),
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
import SiteFooter from "@/components/chrome/SiteFooter";
import HeaderMenu from "@/components/HeaderMenu";
import PdpActions from "@/components/product/PdpActions";
import { COMPARE_ENABLED } from "@/lib/features";
import { LISTS_STORAGE_KEY, type SavedProduct } from "@/lib/shopper-list";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const saved: SavedProduct = {
  id: "air-fryer-3500",
  title: "Black+Decker AF3500 Air Fryer",
  href: "/product/air-fryer-3500",
  price: 13.9,
  storeCount: 4,
  fallbackSrc: "/design/categories/home.svg",
};

/** Every anchor that lands on the compare table, in either locale. */
function compareAnchors(root: HTMLElement): HTMLAnchorElement[] {
  return [...root.querySelectorAll("a")].filter((a) => {
    const href = a.getAttribute("href") ?? "";
    return href === "/compare" || href === "/ar/compare";
  });
}

/** Every control that names the compare table (the button and its link). */
function compareControls(root: HTMLElement): HTMLElement[] {
  const buttons = [...root.querySelectorAll("button")].filter((b) =>
    /compare|قارن/i.test(`${b.getAttribute("aria-label") ?? ""} ${b.textContent ?? ""}`),
  );
  return [...compareAnchors(root), ...buttons];
}

beforeEach(() => {
  window.localStorage.clear();
});

afterEach(() => {
  cleanup();
});

describe("compare entry points while the switch is off", () => {
  it("the header carries no compare destination in EN or AR", () => {
    for (const locale of ["en", "ar"] as const) {
      const { container, unmount } = render(
        <SiteHeader locale={locale} theme={null} switchHref={locale === "en" ? "/ar" : "/"} requestPath="/" />,
      );
      expect(compareAnchors(container as HTMLElement)).toHaveLength(COMPARE_ENABLED ? 1 : 0);
      unmount();
    }
  });

  it("the footer carries no compare destination in EN or AR", () => {
    for (const locale of ["en", "ar"] as const) {
      const { container, unmount } = render(
        <SiteFooter locale={locale} theme={null} switchHref={locale === "en" ? "/ar" : "/"} />,
      );
      expect(compareAnchors(container as HTMLElement)).toHaveLength(COMPARE_ENABLED ? 1 : 0);
      unmount();
    }
  });

  it("the mobile menu lists no compare destination in EN or AR", async () => {
    for (const locale of ["en", "ar"] as const) {
      render(<HeaderMenu locale={locale} switchHref={locale === "en" ? "/ar" : "/"} />);
      await act(async () => {
        fireEvent.click(document.querySelector(".sc-menu-btn") as HTMLButtonElement);
      });
      const dialog = document.getElementById("rc-menu-dialog") as HTMLElement;
      expect(compareAnchors(dialog)).toHaveLength(COMPARE_ENABLED ? 1 : 0);
      cleanup();
    }
  });

  it("the product page actions carry no compare control in EN or AR", () => {
    window.localStorage.setItem(
      LISTS_STORAGE_KEY,
      JSON.stringify({ wishlist: [], compare: [saved] }),
    );
    for (const locale of ["en", "ar"] as const) {
      const { container, unmount } = render(<PdpActions locale={locale} item={saved} />);
      // Save stays: it is not part of the compare switch.
      expect(container.querySelector('[role="group"]')).not.toBeNull();
      expect(compareControls(container as HTMLElement)).toHaveLength(COMPARE_ENABLED ? 2 : 0);
      unmount();
    }
  });
});
