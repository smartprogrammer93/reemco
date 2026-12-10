/**
 * The `RetailerSource` interface: the single contract between a retailer's
 * public source and the Reemco catalog.
 *
 * An ingester is a small module per retailer (parse + fetch) that implements
 * this interface. It never runs from a page request: the scheduler runs a
 * daily full sweep and an hourly refresh of the top SKUs, and the catalog
 * stores what the ingester returns. Nothing here may invent an offer — every
 * item carries the public source URL and the time it was fetched.
 *
 * Money is a 3-decimal KWD string, never a float. Kuwait only.
 */

import type { PriceRules } from "@/lib/retailers/price-rules";

/** How an item is identified. Global kinds join the same catalog product across retailers; retailer-scoped kinds never do. */
export type IdentityKind = "gtin" | "mpn" | "model" | "part_number" | "sku";

/** How a retailer source is read. */
export type RetailerSourceKind = "shopify_json" | "platform_api" | "sitemap" | "search_api" | "headless";

export interface ProductIdentity {
  kind: IdentityKind;
  /** Normalized upstream value (digits for GTIN, upper-case trimmed MPN/model). */
  value: string;
  /**
   * `global` identities (GTIN, MPN, model, part number) may join a product in
   * another store. `retailer` identities are the retailer's own SKU and are
   * recorded but only match inside that retailer.
   */
  scope: "global" | "retailer";
}

/** Warranty provenance a shopper can understand: official agent, international, grey import, or unknown. */
export type WarrantyType = "official" | "international" | "grey_import" | "unknown";

/**
 * One sellable item as its source publishes it. A Shopify product with three
 * variants yields three of these: each variant is a distinct SKU and offer.
 */
export interface RawProduct {
  /** Stable retailer-side id for this sellable item (e.g. `handle:variantId`). */
  externalId: string;
  /** Public product URL — every offer must trace to one. */
  sourceUrl: string;
  title: string;
  /** The source's Arabic title, when it publishes one. Never machine-translated. */
  titleAr?: string;
  brand?: string;
  /** Catalog category slug when the source states one; the matcher may refine it later. */
  categorySlug?: string;
  description?: string;
  /** Structured attributes the source publishes (storage, color, size, condition, ...). */
  attributes?: Record<string, string>;
  identities: ProductIdentity[];
  /** Every image URL the source publishes for this item. */
  imageUrls: string[];
  /** Current price in KWD with 3 decimals, e.g. `"12.900"`. */
  priceKwd: string;
  /**
   * False when `priceKwd` is the source's own placeholder ("call for price":
   * Wibi's 100000.000, a grocery 0.001), not a buyable price. The offer is
   * still stored, but no shopper surface uses the amount. Absent means true.
   */
  priceAvailable?: boolean;
  /** Why the amount is not a buyable price (`placeholder`, `outlier_high`, `outlier_low`). */
  priceNote?: string;
  /**
   * True when the store's page sells several variants but the offer cannot be
   * bound to one of them (a model-level price, or a link that opens the
   * default configuration). The offer is still stored and shown, but it never
   * sets a card's or product's headline "from" price (REEA-1891).
   */
  variantUnconfirmed?: boolean;
  /** The source's strikethrough price, when it is higher than the current price. */
  wasPriceKwd?: string;
  inStock: boolean;
  /**
   * True when the source publishes no availability signal for this item (the
   * sweep read a listing card that carries no stock state, and no refresh has
   * stated one yet). The offer is still stored and treated as sellable so a
   * shopper can reach it, but it is not counted as in-stock evidence: a store
   * that says nothing is recorded as unknown, never as a fake 100% in stock.
   */
  stockUnknown?: boolean;
  deliveryFeeKwd?: string;
  deliveryEta?: string;
  /** Payment methods the source publishes (KNET, Apple Pay, Tabby, COD, ...). */
  paymentMethods?: string[];
  /** Methods the item's own tags explicitly exclude (`hide_cod`), so a store-wide policy cannot add them back. */
  paymentMethodsHidden?: string[];
  warrantyType?: WarrantyType;
  /** When the source data was fetched. Required: the catalog never guesses freshness. */
  fetchedAt: Date;
}

/** What a refresh needs to re-read one offer. */
export interface OfferRef {
  externalId: string;
  sourceUrl: string;
}

/** What a detail read needs. */
export interface ProductRef {
  externalId: string;
  sourceUrl: string;
}

/**
 * A saved listing position (category + page, offset, or the last external id).
 * The shape belongs to the source that wrote it; the worker stores it opaquely
 * on the job row and hands it back to a resumed attempt.
 */
export type IngestCursor = Record<string, unknown>;

/** Counters and logging handed to an ingester. The worker owns persistence. */
export interface IngestContext {
  /**
   * Rate-limited, robots-aware, retrying fetch. Ingesters must use this and
   * never `fetch` directly, so per-retailer politeness is enforced in one place.
   */
  fetch(url: string, init?: RequestInit): Promise<Response>;
  now(): Date;
  log(message: string, data?: Record<string, unknown>): void;
  signal?: AbortSignal;
  /**
   * The position an interrupted attempt of this job saved, if any. A source
   * that pages a listing starts from it instead of the first page. Undefined
   * on a fresh sweep.
   */
  cursor?: IngestCursor;
  /**
   * Persist the position after a page's items are stored. The worker writes it
   * on the job row, so a deploy restart resumes at that page instead of
   * re-reading the listing. Only sources that page call it.
   */
  saveCursor?(cursor: IngestCursor): Promise<void>;
  /**
   * Whether an earlier attempt of this same resumed sweep already stored
   * `externalId`. Only a resumed sweep sets it; a fresh daily sweep has no
   * cut-off and stores everything it downloads. An ingester uses it to skip an
   * extra per-item detail fetch, never to discard a listing item it already
   * paid for. Undefined outside a resumed sweep (and on an hourly refresh).
   */
  hasRecentOffer?(externalId: string): boolean;
  /**
   * The same set as ids, so a source whose offer ids are `<model>:<variant>`
   * can skip a listing page before paying for it when any of that model's
   * variants was already stored by this resumed sweep. Undefined outside a
   * resumed sweep.
   */
  recentExternalIds?: ReadonlySet<string>;
}

/**
 * Store-wide commercial rules a retailer publishes: its standard delivery fee
 * and ETA, the payment methods it accepts, and the warranty provenance of the
 * stock it sells. The worker fills these into offers that do not state their
 * own value. See `src/lib/retailers/policies.ts`.
 */
export interface CommercialPolicy {
  /** Standard delivery fee for an ordinary Kuwait order, 3-decimal KWD. */
  deliveryFeeKwd?: string;
  /**
   * Order value at or above which the retailer publishes free delivery, e.g.
   * Jarir's "3 KD below 20 KD, free above". The fee follows the offer's price.
   */
  deliveryFeeFreeAboveKwd?: string;
  /** Standard delivery time, e.g. `"1 day"` or `"1-2 days"`. */
  deliveryEta?: string;
  /** Methods the retailer accepts store-wide. */
  paymentMethods?: string[];
  /** Warranty provenance the retailer states for the stock it sells. */
  warrantyType?: WarrantyType;
}

/**
 * Per-retailer politeness. The worker enforces it; the ingester only declares it.
 * See `src/lib/retailers/polite-fetch.ts`.
 */
export interface PolitenessConfig {
  /** Maximum simultaneous requests to this retailer. */
  concurrency: number;
  /** Token-bucket refill rate. */
  requestsPerMinute: number;
  /** Minimum spacing between request starts, in ms. */
  minGapMs: number;
  /** Retries after a 429/5xx or network error before the request fails. */
  maxAttempts: number;
  /** First retry delay; doubles per attempt, capped by `backoffMaxMs`. */
  backoffBaseMs: number;
  backoffMaxMs: number;
  /** Honor robots.txt for this origin (disallow rules and crawl-delay). */
  respectRobotsTxt: boolean;
  /** Honest User-Agent identifying Reemco with a contact URL. */
  userAgent: string;
}

/**
 * A retailer ingester. `listProducts` streams the full catalog (the daily
 * sweep), `getProduct` reads one item in detail, and `refreshOffer` re-reads
 * price and stock for one offer (the hourly top-SKU refresh).
 */
export interface RetailerSource {
  /** Stable catalog slug (`blink`), used as the retailer key. */
  slug: string;
  /** Display name shown to shoppers. */
  name: string;
  country: "KW";
  currency: "KWD";
  baseUrl: string;
  /** How the source is read; recorded on the retailer row for admin/run logs. */
  sourceKind: RetailerSourceKind;
  politeness: PolitenessConfig;
  /** Store-wide commercial rules the retailer publishes, applied to its offers. */
  policy: CommercialPolicy;
  /**
   * The store's own "price on request" sentinels, declared as data with the
   * evidence that produced them. The worker applies them to every parsed item
   * before it writes the catalog, so no core code carries a per-retailer case.
   */
  priceRules?: PriceRules;
  /**
   * The store's declared egress. Only a store whose edge refuses the box's own
   * address opts into `"kw"`: its plain fetches go through the Kuwait proxy
   * with a per-request dispatcher and its browser pages get a proxied context.
   * Every other store keeps the box's address. A source without this field
   * never sees the proxy.
   */
  egress?: "kw";
  /**
   * The egress the store's photos use, when that differs from the store's own.
   * A store whose pages need the Kuwait proxy may publish its photos on a
   * global CDN the box reaches directly; `"direct"` keeps those fetches off the
   * proxy (and earns their clearance cookie from the box's own address).
   * Absent means the photos follow `egress`.
   */
  imageEgress?: "kw" | "direct";
  /**
   * Whether the scheduler should enqueue this source. A registered source that
   * its zone makes unreachable (plan §3.2: drop a retailer that cannot supply
   * structured data) stays registered with its parser and fixtures, but is
   * disabled so it cannot show up as an enabled-but-empty lane.
   */
  enabled?: boolean;
  /** Full catalog sweep, streamed so a large catalog never has to fit in memory. */
  listProducts(ctx: IngestContext): AsyncIterable<RawProduct>;
  getProduct(ref: ProductRef, ctx: IngestContext): Promise<RawProduct | null>;
  refreshOffer(ref: OfferRef, ctx: IngestContext): Promise<RawProduct | null>;
  /**
   * True when the source publishes a "changed since" feed (Shopify's
   * `updated_at_min`, a sitemap's lastmod). The scheduler then runs an hourly
   * delta sweep instead of per-SKU refreshes; `listChangedSince` must be
   * implemented when this is true.
   */
  incremental?: boolean;
  /**
   * Image-host moves this retailer has made. A source that renamed its CDN
   * keeps publishing the retired host in its feed; the image worker fetches
   * the same path from the current host, and the catalog keeps the published
   * URL as provenance. Keys are the retired hostnames, values the live ones.
   */
  imageUrlAliases?: Readonly<Record<string, string>>;
  /**
   * The source's own image-URL move, applied before the host aliases. A feed
   * that still publishes a retired cached-image path answers 415 on the live
   * host, so the adapter declares the rewrite it already applies to fresh
   * ingests. The catalog keeps the published URL as provenance.
   */
  imageUrlRewrite?: (url: string) => string | null;
  /**
   * The image host answers plain clients with Cloudflare\u2019s challenge from
   * the box. The worker solves it once in Chromium, keeps the clearance cookie
   * and replays it (with the browser\u2019s own user agent) on image fetches.
   */
  needsImageClearance?: boolean;
  /**
   * How many of this store's photos the image worker may keep in flight at
   * once. Defaults to 2: a retailer CDN is a static file server, and a burst
   * makes some of them answer 502. A store whose photos are read through the
   * browser pool declares more so its backlog is not drained two pages at a
   * time while the other hosts sit idle.
   */
  imageConcurrency?: number;
  /**
   * How the image worker should read this store's photos. The default is
   * `"plain"`: a paced plain fetch, with the browser as the fallback when the
   * edge refuses it. A store whose image host refuses every plain client
   * (a 403, or a stalled socket that only the browser can load) declares
   * `"browser"`, so the worker goes straight to the browser instead of
   * spending its request budget on an answer already known to be refused.
   */
  imageFetch?: "plain" | "browser";
  /**
   * Incremental sweep: only the items the source changed since `since`.
   * Optional; the worker falls back to `listProducts` when it is absent.
   */
  listChangedSince?(ctx: IngestContext, since: Date): AsyncIterable<RawProduct>;
}

/** Validate a raw KWD amount string and return it with exactly 3 decimals. */
export function kwd3(value: string | number): string {
  const raw = typeof value === "number" ? String(value) : value.trim();
  if (!/^\d+(\.\d{1,3})?$/.test(raw)) {
    throw new Error(`not a KWD amount: ${JSON.stringify(value)}`);
  }
  const [whole, fraction = ""] = raw.split(".");
  const padded = (fraction + "000").slice(0, 3);
  return `${BigInt(whole)}.${padded}`;
}
