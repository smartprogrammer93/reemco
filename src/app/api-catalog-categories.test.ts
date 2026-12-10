/**
 * The public category API is a data API, not the category page.
 *
 * The route spread the whole catalog read into the response, so `?limit=1` on
 * Phones answered 3.1 MB (every `filterRows` row plus every product) in 9.6 s.
 * It now serves one page of rows with an explicit shape, `limit` is honoured
 * and capped at 100, `page` is capped at 20, and no row list other than the
 * requested page reaches the wire.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ readCategory: vi.fn() }));

vi.mock("@/lib/catalog/db", () => ({ catalogDb: () => ({}) }));
vi.mock("@/lib/catalog/categories-read", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/catalog/categories-read")>();
  return { ...actual, readCategory: mocks.readCategory };
});

import { GET } from "@/app/api/catalog/categories/[slug]/route";

const PRODUCT_COUNT = 5_000;

function productAt(index: number) {
  return {
    id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
    slug: `product-${index}`,
    titleEn: `Acme Product ${index}`,
    titleAr: null,
    brand: "Acme",
    storeCount: 2,
    offerCount: 2,
    lowestTotalKwd: "10.000",
    imageUrl: null,
    categorySlug: "phones",
    stores: ["Xcite", "Best"],
    official: true,
    deliveryToday: false,
    wasPriceKwd: null,
  };
}

function read() {
  const products = Array.from({ length: PRODUCT_COUNT }, (_, i) => productAt(i));
  return {
    category: {
      slug: "phones",
      nameEn: "Phones",
      nameAr: "الهواتف",
      parentSlug: "electronics",
      productCount: PRODUCT_COUNT,
      offerCount: PRODUCT_COUNT,
      minPriceKwd: "10.000",
    },
    products,
    // The page's facet/filter rows: the shape that made the response 3.1 MB.
    filterRows: products.map((product) => ({ id: product.id, brand: "acme", price: 10 })),
    total: PRODUCT_COUNT,
    catalogUpdatedAt: "2026-12-10T00:00:00.000Z",
  };
}

beforeEach(() => {
  process.env.DATABASE_URL = "postgres://test/test";
  mocks.readCategory.mockReset();
  mocks.readCategory.mockResolvedValue(read());
});

function req(qs = ""): [Request, { params: Promise<{ slug: string }> }] {
  return [
    new Request(`https://reemco.test/api/catalog/categories/phones${qs}`),
    { params: Promise.resolve({ slug: "phones" }) },
  ];
}

describe("category API paging", () => {
  it("answers limit=1 with one row and a body under 10 KB", async () => {
    const res = await GET(...req("?limit=1"));
    expect(res.status).toBe(200);
    const body = await res.text();
    expect(Buffer.byteLength(body, "utf8")).toBeLessThan(10_000);
    const json = JSON.parse(body);
    expect(json.ok).toBe(true);
    expect(json.products).toHaveLength(1);
    expect(json.page).toBe(1);
    expect(json.pageSize).toBe(1);
    expect(json.hasMore).toBe(true);
    // The whole-listing row list never reaches the wire.
    expect(json.filterRows).toBeUndefined();
    expect(json.products).toHaveLength(1);
  });

  it("pages through the rows instead of replaying them", async () => {
    const first = await (await GET(...req("?limit=12"))).json();
    const second = await (await GET(...req("?limit=12&page=2"))).json();
    expect(first.products[0].slug).toBe("product-0");
    expect(second.products[0].slug).toBe("product-12");
    expect(second.hasMore).toBe(true);
  });

  it("caps page and rejects a limit outside 1-100", async () => {
    const deep = await (await GET(...req("?limit=12&page=999"))).json();
    expect(deep.page).toBe(20);
    expect(deep.products[0].slug).toBe(`product-${19 * 12}`);

    for (const qs of ["?limit=0", "?limit=101", "?limit=abc"]) {
      expect((await GET(...req(qs))).status, qs).toBe(400);
    }
  });

  it("answers a page past the end with no rows and no more pages", async () => {
    const small = read();
    small.products = small.products.slice(0, 250);
    mocks.readCategory.mockResolvedValue(small);
    const json = await (await GET(...req("?limit=100&page=20"))).json();
    expect(json.products).toHaveLength(0);
    expect(json.hasMore).toBe(false);
  });
});
