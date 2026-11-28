/**
 * REEA-1303 — offline retailer fixture for the page-weight gate.
 *
 * Loaded with `node --require` into the `next start` process that
 * scripts/page-weight-gate.mjs measures. It replaces `globalThis.fetch` for
 * every non-loopback URL with one committed Shopify-shaped shelf, so the
 * results document is a deterministic function of the checked-out code — no
 * live retailer hop, no offer-data drift, no egress reputation.
 *
 * Why Shopify shape: the Shopify lanes (Blink, Quadra, Switch, Wibi, Astore,
 * Zayoom) parse it directly, and every non-Shopify lane reads zero hits from
 * it (an honest empty note). That is enough for the gate's job: the document's
 * shell, stylesheet copies and card markup are all rendered; the exact
 * merchandise is irrelevant to a byte budget.
 *
 * Loopback requests pass through untouched so the Next server's own internal
 * calls still work. The fixture is versioned next to the gate so a frontend
 * change cannot silently move the measured baseline without a reviewable diff.
 */
const realFetch = globalThis.fetch;

const PRODUCTS = [
  { title: "Apple iPhone 17 Pro 256GB", handle: "iphone-17-pro-256gb", price: "549.000", compareAt: "579.000" },
  { title: "Apple iPhone 17 Pro Max 256GB", handle: "iphone-17-pro-max-256gb", price: "649.000", compareAt: "679.000" },
  { title: "Apple iPhone 17 Pro 512GB", handle: "iphone-17-pro-512gb", price: "619.000", compareAt: "649.000" },
  { title: "Apple iPhone 17 Pro 1TB", handle: "iphone-17-pro-1tb", price: "699.000", compareAt: "729.000" },
  { title: "Apple iPhone 17 128GB", handle: "iphone-17-128gb", price: "399.000", compareAt: "429.000" },
  { title: "Apple iPhone 17 256GB", handle: "iphone-17-256gb", price: "449.000", compareAt: "479.000" },
  { title: "Apple iPhone 17 Air 256GB", handle: "iphone-17-air-256gb", price: "469.000", compareAt: "499.000" },
  { title: "Apple iPhone 16 Pro 128GB", handle: "iphone-16-pro-128gb", price: "429.000", compareAt: "459.000" },
  { title: "Apple iPhone 16 Pro Max 256GB", handle: "iphone-16-pro-max-256gb", price: "529.000", compareAt: "559.000" },
  { title: "Apple iPhone 16 128GB", handle: "iphone-16-128gb", price: "349.000", compareAt: "379.000" },
  { title: "Apple iPhone 17 Pro Max 512GB", handle: "iphone-17-pro-max-512gb", price: "749.000", compareAt: "779.000" },
  { title: "Apple iPhone 17 Pro 256GB Titanium", handle: "iphone-17-pro-256gb-titanium", price: "559.000", compareAt: "589.000" },
].map((p) => ({
  title: p.title,
  handle: p.handle,
  vendor: "Apple",
  variants: [
    {
      id: p.handle,
      title: "Default Title",
      price: p.price,
      compare_at_price: p.compareAt,
      available: true,
      sku: p.handle.toUpperCase(),
    },
  ],
  images: [{ src: "https://cdn.shopify.com/s/files/1/0000/0000/products/iphone17.jpg" }],
}));

const FIXTURE_BODY = JSON.stringify({ products: PRODUCTS });

globalThis.fetch = async function fixtureFetch(input, init) {
  const url =
    typeof input === "string"
      ? input
      : input && typeof input === "object" && "url" in input
        ? String(input.url)
        : String(input);
  if (/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])/i.test(url)) {
    return realFetch(input, init);
  }
  return new Response(FIXTURE_BODY, {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  });
};
