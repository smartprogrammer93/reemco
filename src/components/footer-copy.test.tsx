// @vitest-environment jsdom
/**
 * Footer copy guards.
 *
 * The legal line is a fixed string, never a render-time clock read: a computed
 * year can differ between the server HTML and the hydration pass (React #418)
 * and silently re-dates itself. "Categories" points at the departments anchor
 * the phone tab bar uses, so the retired `#categories` target cannot return.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  useSearchParams: () => new URLSearchParams(""),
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

import SiteFooter from "@/components/chrome/SiteFooter";

afterEach(cleanup);

function renderFooter(locale: "en" | "ar") {
  return render(
    <SiteFooter
      locale={locale}
      theme={null}
      switchHref={locale === "ar" ? "/" : "/ar"}
    />,
  );
}

const legalOf = (container: HTMLElement) =>
  container.querySelector(".sc-footer-legal")?.textContent ?? "";

describe("footer legal line", () => {
  it("prints the fixed year in both languages", () => {
    for (const locale of ["en", "ar"] as const) {
      const { container, unmount } = renderFooter(locale);
      expect(legalOf(container)).toContain("© 2026");
      unmount();
    }
  });

  it("does not read the clock — the year is still 2026 under a 2031 clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2031-06-01T00:00:00.000Z"));
    try {
      const { container } = renderFooter("en");
      expect(legalOf(container)).toContain("© 2026");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("footer links", () => {
  it("Categories opens the departments anchor, never the retired #categories", () => {
    const { container } = renderFooter("en");
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/#departments");
    expect(hrefs).not.toContain("/#categories");
  });

  it("the Arabic footer keeps the same destination", () => {
    const { container } = renderFooter("ar");
    const hrefs = [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));
    expect(hrefs).toContain("/#departments");
  });
});
