import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// The browser tier launches Chromium; these tests inject listing documents
// instead, so they run without a browser.
const { headlessHtmlMock } = vi.hoisted(() => ({ headlessHtmlMock: vi.fn() }));
vi.mock("@/lib/retailers/headless", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/retailers/headless")>();
  return { ...actual, headlessHtml: headlessHtmlMock };
});

import { noonKuwaitSource } from "@/lib/retailers/noon-kw/source";
import type { IngestContext } from "@/lib/retailers/types";

const PLP = readFileSync(join(process.cwd(), "src/lib/retailers/noon-kw/fixtures/plp-electronics.html"), "utf8");
/** The head of the same 1.2 MB listing: past the tier's 8 KB settle mark, before the cards. */
const TRUNCATED = PLP.slice(0, 9_000).split('data-qa="plp-product-box"')[0]!;
const PRODUCT = readFileSync(join(process.cwd(), "src/lib/retailers/noon-kw/fixtures/product.html"), "utf8");

const MOBILES = "https://www.noon.com/kuwait-en/electronics-and-mobiles/mobiles-and-accessories/";
const COMPUTERS = "https://www.noon.com/kuwait-en/electronics-and-mobiles/computers-and-accessories/";

function context(overrides: Partial<IngestContext> = {}): IngestContext {
  return {
    fetch: async () => {
      throw new Error("the browser tier carries this source");
    },
    now: () => new Date("2026-12-12T04:50:00Z"),
    log: () => {},
    ...overrides,
  };
}

function page(html: string) {
  return { status: 200, html, finalUrl: MOBILES };
}

/** Read `count` items, or the whole sweep when it ends sooner. */
async function read(source: AsyncIterable<unknown>, count: number): Promise<unknown[]> {
  const out: unknown[] = [];
  for await (const item of source) {
    out.push(item);
    if (out.length >= count) break;
  }
  return out;
}

describe("noon Kuwait listing sweep", () => {
  it("waits for the listing card and re-reads a card-less page once", async () => {
    headlessHtmlMock.mockReset();
    headlessHtmlMock
      .mockResolvedValueOnce(page(TRUNCATED))
      .mockResolvedValueOnce(page(PLP))
      .mockResolvedValue(page(TRUNCATED));
    const items = await read(noonKuwaitSource.listProducts(context()), 3);
    expect(items.length).toBe(3);
    expect(headlessHtmlMock.mock.calls[0]?.[2]).toMatchObject({ waitForSelector: '[data-qa="plp-product-box"]' });
    // The same page was read twice: the truncated head, then the full listing.
    expect(headlessHtmlMock.mock.calls[1]?.[0]).toBe(headlessHtmlMock.mock.calls[0]?.[0]);
  });

  it("fails the sweep when a category's first page still carries no cards", async () => {
    headlessHtmlMock.mockReset();
    headlessHtmlMock.mockResolvedValue(page(TRUNCATED));
    await expect(read(noonKuwaitSource.listProducts(context()), 1)).rejects.toThrow(
      /returned no product cards after a re-read/,
    );
    expect(headlessHtmlMock).toHaveBeenCalledTimes(2);
  });

  it("treats a card-less page past the first as the category's end and continues", async () => {
    headlessHtmlMock.mockReset();
    headlessHtmlMock.mockImplementation(async (url: string) =>
      url.includes("?page=") ? page(TRUNCATED) : page(PLP),
    );
    const items = await read(noonKuwaitSource.listProducts(context()), 200);
    expect(items.length).toBeGreaterThan(10);
    const seen = new Set(headlessHtmlMock.mock.calls.map((call) => String(call[0])));
    expect(seen.has(`${MOBILES}?page=2`)).toBe(true);
    expect(seen.has(COMPUTERS)).toBe(true);
  });

  it("resumes at the category and page an interrupted attempt saved", async () => {
    headlessHtmlMock.mockReset();
    headlessHtmlMock.mockImplementation(async (url: string) =>
      url.includes("?page=") ? page(TRUNCATED) : page(PLP),
    );
    const ctx = context({ cursor: { categoryIndex: 1, page: 3 } });
    const items = await read(noonKuwaitSource.listProducts(ctx), 3);
    expect(items.length).toBe(3);
    expect(headlessHtmlMock.mock.calls[0]?.[0]).toBe(`${MOBILES}?page=3`);
  });

  it("reads a product page without waiting for the listing card", async () => {
    headlessHtmlMock.mockReset();
    headlessHtmlMock.mockResolvedValue({ status: 200, html: PRODUCT, finalUrl: "https://www.noon.com/kuwait-en/x/N70283855V/p/" });
    const ctx = context();
    const ref = {
      externalId: "N70283855V",
      sourceUrl: "https://www.noon.com/kuwait-en/x/N70283855V/p/",
    };
    const item = await noonKuwaitSource.refreshOffer(ref, ctx);
    expect(item?.externalId).toBe("N70283855V");
    // The card selector never appears on a product page: declaring it would
    // wait out the whole settle budget on every refresh.
    expect(headlessHtmlMock.mock.calls[0]?.[2]).not.toHaveProperty("waitForSelector");
  });

  it("saves the next page as its cursor after a page's cards are stored", async () => {
    headlessHtmlMock.mockReset();
    headlessHtmlMock.mockImplementation(async (url: string) =>
      url.includes("?page=") ? page(TRUNCATED) : page(PLP),
    );
    const saveCursor = vi.fn(async () => {});
    const items = await read(noonKuwaitSource.listProducts(context({ saveCursor })), 200);
    expect(items.length).toBeGreaterThan(10);
    expect(saveCursor).toHaveBeenCalledWith({ categoryIndex: 0, page: 2 });
  });
});
