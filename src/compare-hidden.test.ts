/**
 * Compare is hidden from shoppers while the catalog has no category specs.
 * The route and its components stay in the tree behind one build switch, but a
 * direct visit — a bookmark, an old share link, a back-button restore — must
 * not land on a table the shopper cannot use. The status decision lives in the
 * proxy (a redirect thrown while the page shell streams would only reach the
 * client as a meta refresh); this pins both the decision and the served
 * redirect for the English and Arabic addresses.
 */
import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { compareHiddenRedirect, proxy } from "./proxy";
import { COMPARE_ENABLED } from "./lib/features";

describe("compare hidden redirect", () => {
  it("sends both locale addresses to their own home while the switch is off", () => {
    if (COMPARE_ENABLED) return; // the page renders when the table returns
    expect(compareHiddenRedirect("/compare")).toBe("/");
    expect(compareHiddenRedirect("/compare/")).toBe("/");
    expect(compareHiddenRedirect("/ar/compare")).toBe("/ar");
    expect(compareHiddenRedirect("/ar/compare/")).toBe("/ar");
  });

  it("leaves every other path and the enabled switch alone", () => {
    for (const path of ["/", "/ar", "/results", "/ar/results", "/product/x", "/compare-x", "/ar/compare-x"]) {
      expect(compareHiddenRedirect(path)).toBeNull();
    }
    expect(compareHiddenRedirect("/compare", true)).toBeNull();
  });

  it("the proxy answers a real 307 before rendering", async () => {
    if (COMPARE_ENABLED) return;
    const en = await proxy(new NextRequest("http://localhost/compare"));
    expect(en.status).toBe(307);
    expect(new URL(en.headers.get("location")!).pathname).toBe("/");

    const ar = await proxy(new NextRequest("http://localhost/ar/compare"));
    expect(ar.status).toBe(307);
    expect(new URL(ar.headers.get("location")!).pathname).toBe("/ar");
  });
});
