import { afterEach, describe, expect, it } from "vitest";
import { classifyClearanceBody } from "@/lib/collect/browser-clearance";

/**
 * REEA-1242 — clearance-path guardrails. Each case pins one measured cause the
 * ticket diagnosed on the production egress, so the same drift cannot silently
 * return a blocked lane again.
 */
describe("REEA-1242 clearance path", () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it("names Cloudflare's WAF refusal as a block, not a solvable challenge", () => {
    // Measured 2026-11-26 from the production egress: every identity shape
    // (verified-crawler, browser-shaped, bare) earns this page on Next Store,
    // and it carries no challenge script — waiting on it burns the content
    // window for nothing.
    expect(
      classifyClearanceBody(
        '<html><head><title>Attention Required! | Cloudflare</title></head>' +
          '<body><div id="cf-error-details"><h1>Sorry, you have been blocked</h1></div></body></html>',
      ),
    ).toBe("block");
    expect(classifyClearanceBody("")).toBe("block");
  });

  it("names the managed challenge as a challenge, so the browser keeps waiting", () => {
    expect(
      classifyClearanceBody(
        '<html><head><title>Just a moment...</title></head><body>' +
          '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script></body></html>',
      ),
    ).toBe("challenge");
  });

  it("passes a real storefront body through", () => {
    // Measured live 2026-11-26: the cleared LuLu list page (933 KB) carries
    // these cards and none of the shell markers.
    expect(
      classifyClearanceBody(
        '<html><head><title>laptop | LuLu Kuwait</title></head>' +
          '<body><app-product-card>laptop</app-product-card></body></html>',
      ),
    ).toBe("");
  });

  it("does not mistake a cleared page's bot-management script for a challenge", () => {
    // Measured 2026-11-26: the browser-painted LuLu list page (908 KB) carries
    // `/cdn-cgi/challenge-platform/...` scripts. Matching that string rejected
    // the very page the tier had just cleared, so the marker set is the shell's
    // own words only.
    expect(
      classifyClearanceBody(
        '<html><head><title>laptop | LuLu Kuwait</title>' +
          '<script src="/cdn-cgi/challenge-platform/h/b/orchestrate/chl_page/v1"></script>' +
          "</head><body><app-product-card>laptop</app-product-card></body></html>",
      ),
    ).toBe("");
  });

});
