// @vitest-environment jsdom
/**
 * REEA-1843 — pages that never go idle on mobile.
 *
 * The measured defect: `/`, `/ar` and `/price-drops` at 375 px never reached
 * network idle. The requests still open at the 60 s timeout were the router's
 * viewport prefetches of live-fan-out routes (`/ar/results?q=…&_rsc=…`,
 * `/ar/price-drops?_rsc=…`): each prefetch starts a full staged collection and
 * its RSC response stays open until that render finishes (~40 s measured under
 * load), so the network never went quiet. Blocking exactly those prefetches
 * made every page reach idle in seconds.
 *
 * These tests pin the policy: a link to a live route is not prefetched, a link
 * to a cheap catalogue route still is, and an explicit caller choice wins.
 */
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import LocaleLink from "@/components/LocaleLink";
import { isLiveFanoutRoute, resolveLinkPrefetch, shouldPrefetch } from "@/lib/live-fanout-routes";
import { isLiveFanoutPage } from "@/proxy";

// `next/link` does not expose `prefetch` in the DOM, so the stub surfaces it.
vi.mock("next/link", () => ({
  default: ({ href, prefetch }: { href: string; prefetch?: boolean | null }) => (
    <a href={href} data-prefetch={String(prefetch)} />
  ),
}));

afterEach(cleanup);

describe("REEA-1843 live-fan-out routes", () => {
  it("matches the page rate gate on every live address, in both locales", () => {
    const live = [
      "/results",
      "/results",
      "/ar/results",
      "/search",
      "/ar/search",
      "/product",
      "/product/abc123",
      "/ar/product/abc123",
      "/price-drops",
      "/ar/price-drops",
      "/c/laptops",
      "/ar/c/laptops",
      "/d/electronics/phones",
      "/ar/d/electronics/phones",
      "/store/boutiqaat",
      "/ar/store/boutiqaat",
    ];
    for (const path of live) {
      expect(isLiveFanoutRoute(path), path).toBe(true);
      expect(isLiveFanoutPage(path), path).toBe(true);
    }
    const cheap = ["/", "/ar", "/deals", "/ar/deals", "/wishlist", "/compare", "/about", "/contact"];
    for (const path of cheap) {
      expect(isLiveFanoutRoute(path), path).toBe(false);
      expect(isLiveFanoutPage(path), path).toBe(false);
    }
  });

  it("never prefetches a live route, and still prefetches cheap ones", () => {
    expect(shouldPrefetch("/ar/results?q=%D8%BA%D8%B3%D8%A7%D9%84%D8%A9")).toBe(false);
    expect(shouldPrefetch("/price-drops")).toBe(false);
    expect(shouldPrefetch("/ar/product/abc123?q=ink")).toBe(false);
    expect(shouldPrefetch("/ar/price-drops?category=gaming")).toBe(false);
    expect(shouldPrefetch("/store/boutiqaat")).toBe(false);
    expect(shouldPrefetch("/ar/d/electronics/phones")).toBe(false);
    expect(shouldPrefetch("/ar/deals")).toBe(true);
    expect(shouldPrefetch("/ar/wishlist")).toBe(true);
    expect(shouldPrefetch("/")).toBe(true);
  });

  it("lets an explicit caller choice win over the default", () => {
    expect(resolveLinkPrefetch(undefined, "/results")).toBe(false);
    expect(resolveLinkPrefetch(undefined, "/deals")).toBeUndefined();
    expect(resolveLinkPrefetch(true, "/results")).toBe(true);
    expect(resolveLinkPrefetch(null, "/results")).toBeNull();
    expect(resolveLinkPrefetch(false, "/deals")).toBe(false);
  });

  it("renders LocaleLink with prefetch disabled for a live route", () => {
    const { container: live } = render(<LocaleLink href="/results?q=iphone">iphone</LocaleLink>);
    expect(live.querySelector("a")?.getAttribute("data-prefetch")).toBe("false");
    expect(live.querySelector("a")?.getAttribute("href")).toBe("/results?q=iphone");

    const { container: cheap } = render(<LocaleLink href="/deals">deals</LocaleLink>);
    expect(cheap.querySelector("a")?.getAttribute("data-prefetch")).toBe("undefined");

    const { container: explicit } = render(
      <LocaleLink href="/results?q=iphone" prefetch>
        iphone
      </LocaleLink>,
    );
    expect(explicit.querySelector("a")?.getAttribute("data-prefetch")).toBe("true");
  });
});
