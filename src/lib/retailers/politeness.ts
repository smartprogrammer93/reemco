/**
 * Politeness presets for retailer ingesters. A source declares one of these
 * (or its own tuned values); the worker's polite fetch enforces it.
 *
 * The numbers are deliberately conservative: the box is shared, the retailers'
 * storefronts are public, and the old live-scrape design was getting HTTP 429
 * from six Shopify stores because it called their search on every shopper
 * query. Ingestion asks for the catalog once a day and prices hourly instead.
 */
import type { PolitenessConfig } from "@/lib/retailers/types";

/** Identifies Reemco and gives the retailer a way to reach us. */
export const REEMCO_USER_AGENT =
  "ReemcoBot/1.0 (+https://ns539626.ip-144-217-72.net; catalog crawler)";

/** The floor every ingester inherits, then tunes. */
export const DEFAULT_POLITENESS: PolitenessConfig = {
  concurrency: 1,
  requestsPerMinute: 20,
  minGapMs: 2500,
  maxAttempts: 4,
  backoffBaseMs: 5000,
  backoffMaxMs: 5 * 60 * 1000,
  // robots.txt stopped being binding on 2026-12-09 (board decision with the
  // user). Rate limits and backoff still are, so no ingester fetches robots.txt
  // per page; the polite fetcher's optional support stays for a source that
  // opts back in.
  respectRobotsTxt: false,
  userAgent: REEMCO_USER_AGENT,
};

/**
 * Shopify storefronts (`/products.json`): one request every 5 s, one at a
 * time. The plan starts at 2-3 s; the measured delta still answered 429 on
 * some stores at 2.5 s, so the shared preset is widened. A daily full sweep of
 * the largest store is still under 10 minutes at this gap.
 */
export const SHOPIFY_POLITENESS: PolitenessConfig = {
  ...DEFAULT_POLITENESS,
  requestsPerMinute: 10,
  minGapMs: 5000,
};

/** Sitemap-driven stores (product pages + JSON-LD): slower, pages are heavier. */
export const SITEMAP_POLITENESS: PolitenessConfig = {
  ...DEFAULT_POLITENESS,
  requestsPerMinute: 12,
  minGapMs: 4000,
};

/** Platform APIs with documented limits (SAP OCC, Woo Store API): faster. */
export const API_POLITENESS: PolitenessConfig = {
  ...DEFAULT_POLITENESS,
  requestsPerMinute: 30,
  minGapMs: 1500,
};

/** Headless Chromium sources (Lulu, noon): one page at a time, long gaps. */
export const HEADLESS_POLITENESS: PolitenessConfig = {
  ...DEFAULT_POLITENESS,
  requestsPerMinute: 6,
  minGapMs: 8000,
  maxAttempts: 3,
  backoffBaseMs: 15000,
};

/** Fill in defaults and reject configs that would hammer a retailer. */
export function resolvePoliteness(overrides: Partial<PolitenessConfig> = {}): PolitenessConfig {
  const config = { ...DEFAULT_POLITENESS, ...overrides };
  const positive = (n: number, name: string) => {
    if (!Number.isFinite(n) || n <= 0) throw new Error(`politeness.${name} must be positive`);
  };
  positive(config.concurrency, "concurrency");
  positive(config.requestsPerMinute, "requestsPerMinute");
  positive(config.maxAttempts, "maxAttempts");
  positive(config.backoffBaseMs, "backoffBaseMs");
  positive(config.backoffMaxMs, "backoffMaxMs");
  if (config.backoffMaxMs < config.backoffBaseMs) {
    throw new Error("politeness.backoffMaxMs must be >= backoffBaseMs");
  }
  if (config.minGapMs < 0) throw new Error("politeness.minGapMs must be >= 0");
  if (!config.userAgent.trim()) throw new Error("politeness.userAgent is required");
  return config;
}

/**
 * Xcite: the Algolia proxy answers a batched POST with up to 1000 hits, and a
 * product page is a ~250 KB Next.js document. One request every 2.5 s is the
 * measured polite rate behind the storefront's Imperva edge.
 */
export const XCITE_POLITENESS: PolitenessConfig = {
  ...DEFAULT_POLITENESS,
  requestsPerMinute: 20,
  minGapMs: 2500,
};

/**
 * Eureka: the item service is a small JSON document (~5 KB) on a plain
 * ASP.NET host with no crawl-delay in robots.txt. A ~4.9k-item sweep reads
 * twenty items at a time with a request start every 50 ms, so the catalog lands
 * inside one nightly window; the steady 20/s is still far below what the storefront
 * itself serves.
 */
export const EUREKA_POLITENESS: PolitenessConfig = {
  ...DEFAULT_POLITENESS,
  concurrency: 20,
  requestsPerMinute: 1200,
  minGapMs: 50,
  maxAttempts: 3,
};

/**
 * Best Al-Yousifi: the public OCC API, 100 products per page. Five pages are
 * read at a time with a request start every 300 ms — the storefront's own
 * Angular client reads the same endpoint in parallel.
 */
export const BEST_POLITENESS: PolitenessConfig = {
  ...DEFAULT_POLITENESS,
  concurrency: 5,
  requestsPerMinute: 120,
  minGapMs: 300,
};
