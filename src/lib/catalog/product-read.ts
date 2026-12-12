/**
 * Product detail read for the shopper PDP (plan §5.3 item 3).
 *
 * One product, its gallery, its key specs and every Kuwait offer, sorted by
 * what the shopper actually pays: listed price plus delivery. Only fresh
 * (<48 h) in-stock offers can set the best price; stale offers are returned
 * with their real age so the page can show it instead of pretending.
 *
 * The "was" price comes from `validated-price.ts` — our own observation, never
 * the retailer's compare-at field. Read-only: this never fetches a retailer.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { dropPercentOf, kwd3ToFils } from "@/lib/catalog/kwd";
import { renditionUrl } from "@/lib/images/paths";
import {
  validatedDrops,
  type ValidatedDrop,
} from "@/lib/catalog/validated-price";
import {
  applicablePromotions,
  promotionLine,
  promotionTerms,
  type Promotion,
} from "@/lib/promotions/apply";
import { readPromotions } from "@/lib/promotions/read";
import { resolveLegacyProductId } from "@/lib/product/legacy-slug";
import { departmentOf } from "@/lib/departments";
import { isUnitPriceDepartment, isImportRegionSignal, unitPriceOfOffer, type UnitPrice } from "@/lib/catalog/pack";

/** An offer older than this never sets the best price (plan §3.1). */
export const OFFER_MAX_AGE_HOURS = 48;

/** Below this much history the page says it is still collecting prices. */
export const HISTORY_COLLECTING_DAYS = 14;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CatalogCategoryRef {
  slug: string;
  nameEn: string;
  nameAr: string | null;
}

export interface CatalogProductSummary {
  id: string;
  slug: string;
  titleEn: string;
  titleAr: string | null;
  brand: string | null;
  status: string;
  category: CatalogCategoryRef | null;
  /** How the category was decided (retailer_path, title_rule, llm, manual,
   *  other) and the retailer path behind it, so a wrong placement can be
   *  traced to the rule that produced it. Absent on a feed-only product. */
  categorySource?: string | null;
  sourceCategory?: string | null;
  brandSource?: string | null;
  /** True when the product is a companion of a device (a case, a cable, …). */
  accessory: boolean;
  /** Structured attributes the source published (storage, colour, ...). */
  specs: Record<string, string>;
}

export interface CatalogGalleryImage {
  id: string;
  /** Stored WebP path when the image worker has one, else the source URL. */
  url: string;
  stored: boolean;
  sourceUrl: string;
  retailerSlug: string;
  position: number;
}

export interface CatalogOffer {
  id: string;
  retailer: { slug: string; name: string };
  sourceUrl: string;
  fetchedAt: string;
  /** Listed price, KWD 3 decimals. */
  priceKwd: string;
  /** Delivery fee when the store states one; null means "not stated". */
  deliveryFeeKwd: string | null;
  deliveryKnown: boolean;
  deliveryEta: string | null;
  /** Price + delivery, KWD 3 decimals (delivery unknown counts as 0). */
  totalKwd: string;
  inStock: boolean;
  /** Older than 48 h: returned, but never used for the best price. */
  stale: boolean;
  /**
   * The store page sells several variants and this offer cannot be bound to
   * one of them. Shown in the product page's "check size at the store" group,
   * never used for the best price (REEA-1891).
   */
  variantUnconfirmed?: boolean;
  /**
   * The store listing looks like a different product: no title/model evidence
   * for this product and a price outside its evidence-bearing band. Shown in
   * the collapsed "other listings" group, never used for the best price, the
   * "from" price, the store count or the structured data.
   */
  suspect?: boolean;
  warrantyType: "official" | "international" | "grey_import" | "unknown";
  paymentMethods: string[];
  /** A was-price only when we observed it ourselves. */
  wasPriceKwd: string | null;
  wasObservedAt: string | null;
  dropPercent: number | null;
  /**
   * Bank-card and coupon savings that apply to THIS offer right now (plan
   * §5.4), best first. A promotion is a published term, never a price: it is
   * shown beside the offer and never changes `priceKwd`/`totalKwd`.
   */
  promotions: CatalogOfferPromotion[];
  /**
   * KD per kg / litre / 100 ml / 100 pieces for a consumable listing whose
   * pack THIS offer states in its own title or the store's structured size.
   * Absent elsewhere: the product page never prints a unit price it cannot
   * back, and never divides one offer's price by another offer's pack.
   */
  unitPrice?: UnitPrice;
  /** The store's structured size and this listing's title disagree. */
  sizeConflict?: boolean;
}

export interface CatalogOfferPromotion {
  id: string;
  kind: "bank_card" | "coupon";
  /** "NBK card · 5% (−KD 5.000)" in English. */
  line: string;
  /** The same term in Arabic, so the AR product page never prints English. */
  lineAr: string;
  /** The exact amount this offer saves, KWD 3 decimals; null for "up to X". */
  savingKwd: string | null;
  minSpendKwd: string | null;
  termsEn: string | null;
  /** The public page the term was read from. */
  sourceUrl: string;
  /** When that page was read. */
  fetchedAt: string;
  /** True when the record was last read more than 24 h ago. */
  stale: boolean;
}

export interface CatalogHistorySummary {
  firstObservedAt: string | null;
  lastObservedAt: string | null;
  observationCount: number;
  /** Days covered by our observations; null when there are none. */
  days: number | null;
  /** True when there is not yet enough history for a trend line. */
  collecting: boolean;
}

export interface CatalogProductDetail {
  product: CatalogProductSummary;
  gallery: CatalogGalleryImage[];
  offers: CatalogOffer[];
  /** Lowest total among fresh, in-stock offers; null when none qualifies. */
  bestOfferId: string | null;
  bestTotalKwd: string | null;
  offerCount: number;
  inStockOfferCount: number;
  storeCount: number;
  freshness: {
    latestOfferAt: string | null;
    freshOffers: number;
    staleOffers: number;
  };
  history: CatalogHistorySummary;
}

interface ProductRow {
  id: string;
  slug: string;
  title_en: string;
  title_ar: string | null;
  brand: string | null;
  status: string;
  attributes: Record<string, string> | null;
  category_slug: string | null;
  category_name_en: string | null;
  category_name_ar: string | null;
  category_source: string | null;
  source_category: string | null;
  brand_source: string | null;
  accessory: boolean;
}

interface ImageRow {
  id: string;
  source_url: string;
  stored_path: string | null;
  renditions: Record<string, number> | string | null;
  position: number;
  retailer_slug: string;
}

interface OfferRow {
  id: string;
  retailer_slug: string;
  retailer_name: string;
  source_url: string;
  fetched_at: Date | string;
  price_kwd: string;
  delivery_fee_kwd: string | null;
  total_kwd: string;
  delivery_eta: string | null;
  payment_methods: string[] | null;
  warranty_type: CatalogOffer["warrantyType"];
  in_stock: boolean;
  variant_unconfirmed: boolean;
  suspect: boolean;
  /** The store's own listing title and size attributes for THIS offer. */
  raw_title: string | null;
  raw_attributes: Record<string, string> | null;
}

function isoOf(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function ageHours(observedAt: string, now: Date): number {
  return (now.getTime() - new Date(observedAt).getTime()) / (60 * 60 * 1000);
}

/**
 * The stored photo a shopper's browser can actually request. `stored_path` is
 * the content hash, so the bare `/img/<sha>` path 404s: the image worker only
 * writes `<sha>-<width>.webp` (plan §3.4). Return the largest rendition it
 * recorded, else the 640 px one the worker always produces.
 */
function imageUrl(
  sourceUrl: string,
  storedPath: string | null,
  renditions: Record<string, number> | string | null,
): string {
  if (!storedPath) return sourceUrl;
  if (storedPath.startsWith("/img/") && storedPath.endsWith(".webp")) return storedPath;
  let widths: Record<string, number> = {};
  if (renditions) {
    try {
      widths = typeof renditions === "string" ? JSON.parse(renditions) : renditions;
    } catch {
      widths = {};
    }
  }
  const available = Object.keys(widths)
    .map(Number)
    .filter((width) => Number.isFinite(width) && Number(widths[String(width)]) > 0);
  const width = available.length > 0 ? Math.max(...available) : 640;
  return renditionUrl(storedPath, width);
}

async function loadProductById(db: CatalogDb, id: string): Promise<ProductRow | null> {
  const { rows } = await db.query<ProductRow>(
    `select p.id, p.slug, p.title_en, p.title_ar, p.brand, p.status, p.attributes,
            c.slug as category_slug, c.name_en as category_name_en, c.name_ar as category_name_ar,
            p.category_source, p.source_category, p.brand_source
       from products p
       left join categories c on c.id = p.category_id
      where p.status <> 'archived'
        and p.id = $1::uuid
      limit 1`,
    [id],
  );
  return rows[0] ?? null;
}

/**
 * Old live-scrape URLs are not catalog slugs (the catalog slug carries a
 * short hash). `resolveLegacyProductId` resolves the one exact identity the
 * catalog recorded for the old title; a wrong neighbour is worse than a 404.
 */

async function loadProduct(db: CatalogDb, idOrSlug: string): Promise<ProductRow | null> {
  const byId = UUID.test(idOrSlug);
  const { rows } = await db.query<ProductRow>(
    `select p.id, p.slug, coalesce(p.display_title, p.title_en) as title_en, p.title_ar, p.brand, p.status, p.attributes, p.accessory,
            c.slug as category_slug, c.name_en as category_name_en, c.name_ar as category_name_ar,
            p.category_source, p.source_category, p.brand_source
       from products p
       left join categories c on c.id = p.category_id
      where p.status <> 'archived'
        and ${byId ? "p.id = $1::uuid" : "p.slug = $1"}
      limit 1`,
    [idOrSlug],
  );
  if (rows[0]) return rows[0];
  if (byId) return null;
  const legacyId = await resolveLegacyProductId(db, idOrSlug);
  return legacyId ? loadProductById(db, legacyId) : null;
}

async function loadHistorySummary(
  db: CatalogDb,
  productId: string,
  now: Date,
): Promise<CatalogHistorySummary> {
  const { rows } = await db.query<{
    first_observed_at: Date | string | null;
    last_observed_at: Date | string | null;
    observation_count: number;
  }>(
    `select min(ph.observed_at) as first_observed_at,
            max(ph.observed_at) as last_observed_at,
            count(*)::int as observation_count
       from price_history ph
       join retailers r on r.id = ph.retailer_id
        and r.enabled and r.country = 'KW' and r.currency = 'KWD'
      where ph.product_id = $1 and ph.price_available`,
    [productId],
  );
  const row = rows[0];
  const first = row?.first_observed_at ? isoOf(row.first_observed_at) : null;
  const days = first == null ? null : Math.floor(ageHours(first, now) / 24);
  return {
    firstObservedAt: first,
    lastObservedAt: row?.last_observed_at ? isoOf(row.last_observed_at) : null,
    observationCount: row?.observation_count ?? 0,
    days,
    collecting: days == null || days < HISTORY_COLLECTING_DAYS,
  };
}

/**
 * Read one product with its gallery and every Kuwait offer. `null` when the
 * id/slug is not in the catalog.
 */
export async function readProduct(
  db: CatalogDb,
  idOrSlug: string,
  options: { now: Date },
): Promise<CatalogProductDetail | null> {
  const product = await loadProduct(db, idOrSlug);
  if (!product) return null;

  // REEA-1843 — the gallery and the offer rows are independent reads of the
  // same product id, so they run together instead of one after the other. The
  // PDP is force-dynamic and awaits this before painting, and the mobile LCP
  // gate measured the product surface just over its budget; every sequential
  // stage here is LCP.
  const [images, offers] = await Promise.all([
    db.query<ImageRow>(
      `select i.id, i.source_url, i.stored_path, i.renditions, i.position, r.slug as retailer_slug
         from images i
         join retailers r on r.id = i.retailer_id
        where i.product_id = $1 and i.status <> 'failed'
        order by (i.stored_path is null) asc, i.position asc, i.created_at asc`,
      [product.id],
    ),
    db.query<OfferRow>(
      `select o.id, r.slug as retailer_slug, r.name as retailer_name, o.source_url,
              o.fetched_at, o.price_kwd::text as price_kwd,
              o.delivery_fee_kwd::text as delivery_fee_kwd,
              (o.price_kwd + coalesce(o.delivery_fee_kwd, 0))::numeric(12,3)::text as total_kwd,
              o.delivery_eta, o.payment_methods, o.warranty_type, o.in_stock,
              o.variant_unconfirmed, o.suspect,
              ro.payload->>'title' as raw_title,
              ro.payload->'attributes' as raw_attributes
         from offers o
         join retailers r on r.id = o.retailer_id
          and r.enabled and r.country = 'KW' and r.currency = 'KWD'
         left join lateral (
           select ro.payload
             from raw_offers ro
            where ro.retailer_id = o.retailer_id
              and ro.external_id = o.external_id
            order by ro.fetched_at desc
            limit 1
         ) ro on true
        where o.product_id = $1 and o.price_available
        order by o.fetched_at desc`,
      [product.id],
    ),
  ]);

  const retailerSlugs = [...new Set(offers.rows.map((offer) => offer.retailer_slug))];
  // Same again: the store promotions and this offer's validated drops both
  // depend only on the offer rows that are already in hand.
  const [promotions, drops] = await Promise.all([
    retailerSlugs.length > 0
      ? readPromotions(db, { now: options.now, retailerSlugs })
      : Promise.resolve([] as Promotion[]),
    offers.rows.length > 0
      ? validatedDrops(db, {
          now: options.now,
          offerIds: offers.rows.map((offer) => offer.id),
          minDropPercent: 0,
        })
      : Promise.resolve([] as ValidatedDrop[]),
  ]);

  const dropByOffer = new Map<string, ValidatedDrop>();
  for (const drop of drops) dropByOffer.set(drop.offerId, drop);

  // Grocery, beauty and pharmacy compare by weight, volume or count; every
  // other department has no unit price to print. The department also decides
  // the warranty labels: a grocery offer carries none, and a regional edition
  // the store names in its own listing is international, not the store default.
  const department = departmentOf(product.category_slug);
  const unitPriceEnabled = isUnitPriceDepartment(department);

  const catalogOffers: CatalogOffer[] = offers.rows.map((offer) => {
    const fetchedAt = isoOf(offer.fetched_at);
    const drop = dropByOffer.get(offer.id);
    const listingTitle = offer.raw_title ?? product.title_en;
    const listingAttributes = offer.raw_attributes ?? product.attributes ?? undefined;
    const priced = unitPriceEnabled
      ? unitPriceOfOffer(listingTitle, listingAttributes, Number(offer.price_kwd), {
          categorySlug: product.category_slug,
          department,
        })
      : null;
    let warrantyType = offer.warranty_type;
    if (department === "groceries") warrantyType = "unknown";
    else if (
      warrantyType !== "grey_import" &&
      isImportRegionSignal(`${listingTitle} ${offer.source_url}`)
    ) {
      warrantyType = "international";
    }
    return {
      id: offer.id,
      retailer: { slug: offer.retailer_slug, name: offer.retailer_name },
      sourceUrl: offer.source_url,
      fetchedAt,
      priceKwd: offer.price_kwd,
      deliveryFeeKwd: offer.delivery_fee_kwd,
      deliveryKnown: offer.delivery_fee_kwd != null,
      deliveryEta: offer.delivery_eta,
      totalKwd: offer.total_kwd,
      inStock: offer.in_stock,
      stale: ageHours(fetchedAt, options.now) > OFFER_MAX_AGE_HOURS,
      variantUnconfirmed: offer.variant_unconfirmed,
      ...(offer.suspect ? { suspect: true } : {}),
      warrantyType,
      paymentMethods: offer.payment_methods ?? [],
      wasPriceKwd: drop?.wasPriceKwd ?? null,
      wasObservedAt: drop?.wasObservedAt ?? null,
      dropPercent: drop ? dropPercentOf(drop.currentPriceKwd, drop.wasPriceKwd) : null,
      promotions: applicablePromotions(
        { retailer: offer.retailer_slug, priceKwd: offer.price_kwd },
        promotions,
        options.now.getTime(),
      ).all.map((applied) => ({
        id: applied.promotion.id,
        kind: applied.promotion.kind,
        line: promotionLine(applied.promotion, applied.savingKwd, "en"),
        lineAr: promotionLine(applied.promotion, applied.savingKwd, "ar"),
        savingKwd: applied.savingKwd,
        minSpendKwd: applied.promotion.minSpendKwd,
        termsEn: promotionTerms(applied.promotion, "en"),
        sourceUrl: applied.promotion.sourceUrl,
        fetchedAt: applied.promotion.fetchedAt,
        stale: applied.stale,
      })),
      ...(priced?.unitPrice ? { unitPrice: priced.unitPrice } : {}),
      ...(priced?.conflict ? { sizeConflict: true } : {}),
    };
  });

  // Cheapest total first among what the shopper can actually buy now; stale
  // in-stock offers follow (they still show, but never set the best price);
  // unconfirmed variants and out-of-stock offers last so the page can show
  // them with their own badge/group.
  catalogOffers.sort((left, right) => {
    const tierOf = (offer: CatalogOffer) =>
      offer.suspect ? 4 : offer.variantUnconfirmed ? 3 : offer.inStock ? (offer.stale ? 1 : 0) : 2;
    const leftTier = tierOf(left);
    const rightTier = tierOf(right);
    if (leftTier !== rightTier) return leftTier - rightTier;
    const total = kwd3ToFils(left.totalKwd) - kwd3ToFils(right.totalKwd);
    return total !== 0 ? total : left.retailer.name.localeCompare(right.retailer.name);
  });

  // A suspect offer never headlines. When nothing in stock is corroborated,
  // the cheapest corroborated offer (possibly out of stock, badged) does, so
  // a product is not left with no price at all.
  const usable = catalogOffers.filter(
    (offer) => !offer.stale && !offer.variantUnconfirmed && !offer.suspect,
  );
  const best =
    usable.find((offer) => offer.inStock) ?? usable[0] ?? null;
  const freshOffers = catalogOffers.filter((offer) => !offer.stale).length;
  const latestOfferAt = catalogOffers.reduce<string | null>(
    (latest, offer) => (latest == null || offer.fetchedAt > latest ? offer.fetchedAt : latest),
    null,
  );
  // The card's "at N stores" counts the stores a shopper can buy from now
  // (the fresh in-stock tier the results card headlines). The page's "Prices
  // from N Kuwait stores" must use that same tier, or the card shows fewer
  // stores than the page whenever one store is out of stock. Out-of-stock
  // offers still appear in the list below, badged, but they are not a price
  // the shopper can buy at today.
  const confirmed = catalogOffers.filter(
    (offer) => !offer.suspect && !offer.variantUnconfirmed,
  );
  const freshInStock = confirmed.filter((offer) => offer.inStock && !offer.stale);
  const staleInStock = confirmed.filter((offer) => offer.inStock && offer.stale);
  const outOfStock = confirmed.filter((offer) => !offer.inStock);
  const unconfirmed = catalogOffers.filter((offer) => !offer.suspect && offer.variantUnconfirmed);
  const tier = freshInStock.length
    ? freshInStock
    : staleInStock.length
      ? staleInStock
      : outOfStock.length
        ? outOfStock
        : unconfirmed;
  const stores = new Set(tier.map((offer) => offer.retailer.slug));

  return {
    product: {
      id: product.id,
      slug: product.slug,
      titleEn: product.title_en,
      titleAr: product.title_ar,
      brand: product.brand,
      status: product.status,
      accessory: product.accessory,
      category: product.category_slug
        ? {
            slug: product.category_slug,
            nameEn: product.category_name_en ?? product.category_slug,
            nameAr: product.category_name_ar,
          }
        : null,
      categorySource: product.category_source,
      sourceCategory: product.source_category,
      brandSource: product.brand_source,
      specs: product.attributes ?? {},
    },
    gallery: images.rows.map((image) => ({
      id: image.id,
      url: imageUrl(image.source_url, image.stored_path, image.renditions),
      stored: image.stored_path != null,
      sourceUrl: image.source_url,
      retailerSlug: image.retailer_slug,
      position: image.position,
    })),
    offers: catalogOffers,
    bestOfferId: best?.id ?? null,
    bestTotalKwd: best?.totalKwd ?? null,
    offerCount: catalogOffers.length,
    inStockOfferCount: catalogOffers.filter((offer) => offer.inStock && !offer.suspect).length,
    storeCount: stores.size,
    freshness: {
      latestOfferAt,
      freshOffers,
      staleOffers: catalogOffers.length - freshOffers,
    },
    history: await loadHistorySummary(db, product.id, options.now),
  };
}

/** Resolve a product id from a catalog id or slug, or null when unknown. */
export async function catalogProductId(db: CatalogDb, idOrSlug: string): Promise<string | null> {
  const product = await loadProduct(db, idOrSlug);
  return product?.id ?? null;
}
