import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeHeadless, headlessHtml } from "@/lib/retailers/headless";
import { resolvePoliteness } from "@/lib/retailers/politeness";

/**
 * The browser tier must not read a streamed listing's head as the shelf.
 *
 * `settle` returns once the body is past 8 KB and is not a challenge shell. A
 * store that streams its product grid late in a heavy document (noon's is 29%
 * into ~1.2 MB) therefore hands back a body with no cards, and the listing
 * sweep parses nothing. This drives the real module against a local page with
 * that shape: the document is long immediately, the cards are injected after
 * the settle mark. No retailer traffic.
 */
const CARD = '[data-qa="plp-product-box"]';
/** The same marker as it appears in the document. */
const CARD_MARK = 'data-qa="plp-product-box"';

describe("listing readiness selector", () => {
  let url = "";
  let server: ReturnType<typeof createServer> | null = null;

  beforeAll(async () => {
    server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(`<!doctype html><html><head><title>noon kuwait</title></head><body>
        <div id="head">${"x".repeat(12_000)}</div>
        <div id="grid"></div>
        <script>
          setTimeout(() => {
            document.getElementById("grid").innerHTML =
              '<a href="/kuwait-en/thing/N123456/p/" class="_productBoxLink_abc">' +
              '<div data-qa="plp-product-box"><span data-qa="plp-product-box-name" title="A phone">A phone</span></div></a>';
          }, 3_000);
        </script></body></html>`);
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    url = `http://127.0.0.1:${(address as { port: number }).port}/`;
  }, 60_000);

  afterAll(async () => {
    await closeHeadless().catch(() => {});
    await new Promise<void>((resolve) => server?.close(() => resolve()));
  });

  /** The inline script names the marker once; a rendered card adds another. */
  const markerCount = (html: string) => html.split(CARD_MARK).length - 1;

  it("reads the page head, without the cards, when no selector is declared", async () => {
    const politeness = resolvePoliteness({ requestsPerMinute: 600, minGapMs: 0 });
    const page = await headlessHtml(url, politeness, { store: "listing-head" });
    expect(page.status).toBe(200);
    expect(page.html.length).toBeGreaterThan(8_000);
    expect(markerCount(page.html)).toBe(1);
  }, 120_000);

  it("waits for the card selector and returns the shelf", async () => {
    const politeness = resolvePoliteness({ requestsPerMinute: 600, minGapMs: 0 });
    const page = await headlessHtml(url, politeness, { store: "listing-grid", waitForSelector: CARD });
    expect(page.status).toBe(200);
    expect(markerCount(page.html)).toBe(2);
  }, 120_000);
});
