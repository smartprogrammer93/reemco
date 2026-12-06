/**
 * REEA-1772 — every Kuwait adapter emits an absolute product image.
 *
 * Each fixture runs the adapter's REAL parser over a payload/HTML shape
 * captured from the retailer (field names and markup verified on the live
 * storefronts, 2026-12-06), and asserts the parsed offer carries an image URL
 * that is absolute, allowlisted and points at the product the card titles.
 * These are parser fixtures only — no stored catalog data.
 */
import "./test-cache-dir";
import { describe, expect, it } from "vitest";
import {
  eurekaHits,
  luluListHits,
  nestHits,
  nextStoreHits,
  nextStoreMarkdownHits,
  sultanCenterHits,
  xciteHits,
  yousifiOccHits,
} from "@/lib/collect/live-search";
import { resolveExternalUrl } from "@/lib/safe-url";

describe("REEA-1772 adapter images", () => {
  it("Xcite resolves the protocol-relative Amplience photo to an absolute URL", () => {
    // Live hit shape (xcite.com/api/algolia/proxy, captured 2026-12-06):
    // `image_url`/`thumbnail_url` are `//cdn.media.amplience.net/…`.
    const hits = xciteHits(
      {
        results: [
          {
            hits: [
              {
                name: "Lenovo IdeaPad Laptop 15.6 Inch 8GB 256GB",
                slug: "lenovo-ideapad-15",
                price: 199.9,
                currency: "KWD",
                inStock: true,
                image_url: "//cdn.media.amplience.net/s/xcite/676934-SET?img404=default&w=640&qlt=75&fmt=auto",
              },
            ],
          },
        ],
      },
      "laptop",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].image).toBe(
      "https://cdn.media.amplience.net/s/xcite/676934-SET?img404=default&w=640&qlt=75&fmt=auto",
    );
  });

  it("Eureka reads the Algolia short image field `ipic`", () => {
    // Live hit shape (eureka.com.kw Algolia instant_records, captured
    // 2026-12-06): the listing photo is `ipic` (bare file name + `?v=`), and
    // the PDP serves it from cdnimage.eureka.com.kw/productimages/largeimages/.
    const hits = eurekaHits(
      {
        hits: [
          {
            itmn: "Lenovo IdeaPad Laptop 15.6 Inch 8GB 256GB",
            objectID: "9001",
            clprc: 199.9,
            lprc: 219.9,
            avaqt: 3,
            ipic: "lenovo-ideapad-15.jpeg?v=2168",
          },
        ],
      },
      "laptop",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].image).toBe(
      "https://cdnimage.eureka.com.kw/productimages/largeimages/lenovo-ideapad-15.jpeg?v=2168",
    );
  });

  it("Yousifi maps the SAP OCC images[] entry requested in the search call", () => {
    // Live OCC shape with `fields=products(…,images(FULL))` (captured
    // 2026-12-06): `images[].url` is `/medias/…` served by the OCC host.
    const hits = yousifiOccHits(
      {
        products: [
          {
            name: "Lenovo IdeaPad Laptop 15.6 Inch 8GB 256GB",
            url: "/All-Categories/Laptops/Lenovo-IdeaPad/p/LEN-15",
            price: { value: 199.9, currencyIso: "KWD" },
            stock: { stockLevelStatus: "inStock" },
            images: [
              { format: "product", imageType: "PRIMARY", url: "/medias/300Wx300H-LEN-15.jpg?context=abc" },
              { format: "thumbnail", imageType: "PRIMARY", url: "/medias/96Wx96H-LEN-15.jpg?context=def" },
            ],
          },
        ],
      },
      "laptop",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].image).toBe(
      "https://api.ctxzq48eta-easahussa1-p1-public.model-t.cc.commerce.ondemand.com/medias/300Wx300H-LEN-15.jpg?context=abc",
    );
  });

  it("Sultan Center carries the mobile API row's image_url", () => {
    // Live mobile/api/search row shape (captured 2026-12-06): `image_url` is
    // absolute on media.sultan-center.com.
    const hits = sultanCenterHits(
      {
        products: {
          product_list: [
            {
              name: "Lenovo IdeaPad Laptop 15.6 Inch 8GB 256GB",
              slug: "lenovo-ideapad-15-6-inch-8gb",
              price: "199.9000",
              is_in_stock: "1",
              image_url:
                "https://media.sultan-center.com/media/catalog/product_cache/Thumbnail//3/0/123456789.jpg",
            },
          ],
        },
      },
      "laptop",
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].image).toBe(
      "https://media.sultan-center.com/media/catalog/product_cache/Thumbnail//3/0/123456789.jpg",
    );
  });

  it("Lulu reads the app-product-card photo", () => {
    // Live render (gcc.luluhypermarket.com/en-kw/list, captured 2026-12-06):
    // the media anchor carries the product photo as its own `<img src>`.
    const html =
      '<li><div class="relative rounded-v2-xs border app-product-card justify-start">' +
      '<div class="app-card-media"><a class="relative z-0 flex flex-col" href="/en-kw/lenovo-ideapad-15/p/1641941/">' +
      '<div><img alt="Lenovo IdeaPad Laptop 15.6 Inch" src="https://bf1af2.akinoncloudcdn.com/products/2024/09/06/36740/lenovo.jpg"></div></a></div>' +
      '<div class="app-card-content"><div class="app-card-name"><a data-testid="Lenovo IdeaPad Laptop 15.6 Inch-0" href="/en-kw/lenovo-ideapad-15/p/1641941/">Lenovo IdeaPad Laptop 15.6 Inch</a></div>' +
      '<div class="app-card-price"><span data-testid="product-price">199.900 KWD</span></div></div></div></li>';
    const hits = luluListHits(html, "laptop");
    expect(hits).toHaveLength(1);
    expect(hits[0].image).toBe(
      "https://bf1af2.akinoncloudcdn.com/products/2024/09/06/36740/lenovo.jpg",
    );
  });

  it("Lulu reads the photo on the anchor-only render", () => {
    const html =
      '<div class="app-card-media"><a href="/en-kw/lenovo-ideapad-15/p/1641941/">' +
      '<img src="https://bf1af2.akinoncloudcdn.com/products/2024/09/06/36740/lenovo.jpg" alt="Lenovo IdeaPad Laptop 15.6 Inch"></a></div>' +
      '<div class="app-card-name"><a href="/en-kw/lenovo-ideapad-15/p/1641941/">Lenovo IdeaPad Laptop 15.6 Inch</a></div>' +
      '<span data-testid="product-price">199.900 KWD</span>';
    const hits = luluListHits(html, "laptop");
    expect(hits).toHaveLength(1);
    expect(hits[0].image).toBe(
      "https://bf1af2.akinoncloudcdn.com/products/2024/09/06/36740/lenovo.jpg",
    );
  });

  it("Next Store reads the Magento card photo before the product link", () => {
    // Live Magento grid shape: the photo anchor precedes the name anchor.
    const html =
      '<li class="item product product-item"><div class="product-item-info">' +
      '<a href="https://www.nextstore.com.kw/lenovo-ideapad-15.html" class="product photo product-item-photo">' +
      '<img class="product-image-photo" src="https://www.nextstore.com.kw/media/catalog/product/cache/af3/lenovo.jpg" alt="Lenovo IdeaPad Laptop 15.6 Inch"></a>' +
      '<strong class="product name product-item-name"><a class="product-item-link" href="https://www.nextstore.com.kw/lenovo-ideapad-15.html">Lenovo IdeaPad Laptop 15.6 Inch</a></strong>' +
      '<span data-price-amount="199.9" data-price-type="finalPrice"></span></div></li>';
    const hits = nextStoreHits(html, "laptop");
    expect(hits).toHaveLength(1);
    expect(hits[0].image).toBe(
      "https://www.nextstore.com.kw/media/catalog/product/cache/af3/lenovo.jpg",
    );
  });

  it("Next Store reads the photo from the relay markdown render", () => {
    const markdown =
      "1.   [![Image 7: Lenovo IdeaPad Laptop 15.6 Inch](https://www.nextstore.com.kw/media/catalog/product/cache/af3/lenovo.jpg)](https://www.nextstore.com.kw/lenovo-ideapad-15.html)" +
      '  **[Lenovo IdeaPad Laptop 15.6 Inch](https://www.nextstore.com.kw/lenovo-ideapad-15.html "Lenovo IdeaPad Laptop 15.6 Inch")**[Lenovo](https://www.nextstore.com.kw/brand/lenovo) KD 199.900 KNET';
    const hits = nextStoreMarkdownHits(markdown, "laptop");
    expect(hits).toHaveLength(1);
    expect(hits[0].image).toBe(
      "https://www.nextstore.com.kw/media/catalog/product/cache/af3/lenovo.jpg",
    );
  });

  it("Nest resolves the protocol-relative Shopify CDN photo", () => {
    // Live SSR card shape (neststores.com/en/search, captured 2026-12-06):
    // the card anchor is followed by `<img src="//www.neststores.com/cdn/…">`.
    const html =
      '<a href="/en/products/lenovo-ideapad-15" aria-label="Lenovo IdeaPad Laptop 15.6 Inch">' +
      '<motion-element><div class="media-wrapper product-card__image"><img src="//www.neststores.com/cdn/shop/files/lenovo.png?v=1787063480&amp;width=1024" alt="Lenovo IdeaPad Laptop"></div></motion-element></a>' +
      '<span class=money>199.900 KD</span>';
    const hits = nestHits(html, "laptop");
    expect(hits).toHaveLength(1);
    expect(hits[0].image).toBe(
      "https://www.neststores.com/cdn/shop/files/lenovo.png?v=1787063480&width=1024",
    );
  });

  it("resolveExternalUrl keeps absolute URLs and resolves relative paths", () => {
    expect(resolveExternalUrl("https://cdn.example/x.jpg", "https://shop.example")).toBe(
      "https://cdn.example/x.jpg",
    );
    expect(resolveExternalUrl("//cdn.example/x.jpg", "https://shop.example")).toBe(
      "https://cdn.example/x.jpg",
    );
    expect(resolveExternalUrl("/media/x.jpg", "https://shop.example")).toBe(
      "https://shop.example/media/x.jpg",
    );
    expect(resolveExternalUrl("x.jpg", "https://shop.example")).toBe("https://shop.example/x.jpg");
    expect(resolveExternalUrl("javascript:void(0)", "https://shop.example")).toBeNull();
  });
});
