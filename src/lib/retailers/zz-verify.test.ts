import { describe, it, expect } from "vitest";
import { headlessHtml, isBlockedPage } from "@/lib/retailers/headless";

const BASE = "https://ns539626.ip-144-217-72.net";
const POLITE = {
  concurrency: 1, requestsPerMinute: 10, minGapMs: 2000, maxAttempts: 2,
  backoffBaseMs: 2000, backoffMaxMs: 10000, respectRobotsTxt: false, userAgent: "verify",
} as const;

async function getJson(path: string, tries = 8): Promise<any> {
  for (let i = 0; i < tries; i += 1) {
    const res = await fetch(BASE + path);
    const body = await res.json().catch(() => null);
    if (res.ok && body?.ok !== false) return body;
    if (body?.status === 429) { await new Promise((r) => setTimeout(r, (body.retry_after_s ?? 3) * 1000 + 500)); continue; }
    throw new Error(`${path} -> ${res.status} ${JSON.stringify(body).slice(0, 120)}`);
  }
  throw new Error(`${path} rate-limited`);
}

const STORES: Record<string, { host: string; queries: string[] }> = {
  "home-centre": { host: "homecentre.com", queries: ["towel", "curtains", "mattress"] },
  boutiqaat: { host: "boutiqaat.com", queries: ["perfume", "makeup"] },
  "ace-hardware": { host: "acekuwait.com", queries: ["hardware", "screwdriver", "hose", "bbq"] },
  "alpha-store": { host: "alphastore.com.kw", queries: ["iphone", "airpods"] },
};

describe("20-product card -> PDP -> store page check", () => {
  it("matches product, price and store", async () => {
    const byStore = new Map<string, any[]>();
    for (const [slug, cfg] of Object.entries(STORES)) {
      for (const q of cfg.queries) {
        const search = await getJson(`/api/catalog/search?q=${encodeURIComponent(q)}`);
        for (const product of search.products ?? []) {
          const offer = (product.offers ?? []).find((o: any) => o.retailerSlug === slug);
          if (!offer) continue;
          const list = byStore.get(slug) ?? [];
          if (list.length >= 5) continue;
          list.push({ productId: product.id, titleEn: product.titleEn, ...offer });
          byStore.set(slug, list);
        }
      }
      await new Promise((r) => setTimeout(r, 1200));
    }

    const sample = [...byStore.values()].flat();
    console.log("SAMPLE", sample.length, [...byStore.entries()].map(([k, v]) => `${k}:${v.length}`).join(" "));
    const rows: string[] = [];
    let ok = 0;
    for (const offer of sample) {
      const pdp = await getJson(`/api/catalog/products/${offer.productId}`);
      const pdpOffer = (pdp.offers ?? []).find((o: any) => o.id === offer.id || o.retailerSlug === offer.retailerSlug);
      const pdpPrice = pdpOffer?.priceKwd ?? null;
      let page: { status: number; html: string };
      try {
        page = await headlessHtml(offer.sourceUrl, POLITE, { store: offer.retailerSlug });
      } catch (error) {
        rows.push(`${offer.retailerSlug} ${offer.productId} PDP=${offer.priceKwd}/${pdpPrice} STORE=FETCH_FAIL ${String(error).slice(0, 60)}`);
        continue;
      }
      const blocked = isBlockedPage(page.html);
      const host = new URL(page.finalUrl).hostname;
      const sameStore = host.includes(STORES[offer.retailerSlug].host);
      const titleTokens = String(offer.titleEn ?? "").toLowerCase().split(/\s+/).filter((w) => w.length > 3).slice(0, 3);
      const lower = page.html.toLowerCase();
      const productHit = titleTokens.length === 0 ? false : titleTokens.filter((t) => lower.includes(t)).length >= 2;
      const priceNum = Number(offer.priceKwd);
      const priceHit = [...page.html.matchAll(/(\d{1,4}[.,]\d{1,3})/g)]
        .some((m) => Math.abs(Number(m[1].replace(",", ".")) - priceNum) < 0.001)
        || [...page.html.matchAll(/\b(\d{1,4})\b/g)].some((m) => Number(m[1]) === priceNum);
      const pass = page.status === 200 && !blocked && sameStore && productHit && priceHit && pdpPrice === offer.priceKwd;
      if (pass) ok += 1;
      rows.push(`${pass ? "PASS" : "FAIL"} ${offer.retailerSlug} ${offer.titleEn?.slice(0, 42)} card=${offer.priceKwd} pdp=${pdpPrice} page=${page.status} blocked=${blocked} host=${host} title=${productHit} price=${priceHit}`);
      await new Promise((r) => setTimeout(r, 800));
    }
    console.log(rows.join("\n"));
    console.log(`RESULT ${ok}/${sample.length} pass`);
    expect(sample.length).toBeGreaterThanOrEqual(20);
    expect(ok).toBeGreaterThanOrEqual(19);
  }, 600000);
});
