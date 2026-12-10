/**
 * The home page's department data seam: the live tile badges and the
 * deals/trending grouped by department.
 *
 * The department page reads are phase 2's (`lib/catalog/departments-read.ts`);
 * this module composes the home view from the same catalog, one read per
 * request, and never invents a number. A host without a catalog returns the
 * empty shape, so the tiles render without badges instead of with zeros.
 */
import { cache } from "react";
import { catalogDb, type CatalogDb } from "@/lib/catalog/db";
import { readDeals, type DealRow } from "@/lib/catalog/deals-read";
import {
  readDepartmentShowcase,
  readDepartmentSummaries,
  type DepartmentShowcaseProduct,
  type DepartmentSummary,
} from "@/lib/catalog/departments-read";
import { displayCardTitle } from "@/lib/display-title";
import { fallbackArtFor, markFor } from "@/lib/home/data";
import { retailerNameAr, retailerTileSrc } from "@/lib/stores/tiles";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { localizedAgeFor } from "@/lib/relative-time";
import { homeCopy } from "@/lib/home/copy";
import { TILE_DEPARTMENTS } from "@/lib/department-copy";
import { departmentBySlug } from "@/lib/departments";
import type { Locale } from "@/lib/i18n";

/** Every tile department with its live catalog size, for the home tiles. */
export const getDepartmentSummaries = cache(async (): Promise<DepartmentSummary[]> => {
  let db: CatalogDb;
  try {
    db = catalogDb();
  } catch {
    return [];
  }
  return readDepartmentSummaries(db, { now: new Date() }).catch(() => []);
});

/** Biggest validated drop across every department (the Deals tile). */
export const getDealsMaxDropPercent = cache(async (): Promise<number | null> => {
  let db: CatalogDb;
  try {
    db = catalogDb();
  } catch {
    return null;
  }
  const read = await readDeals(db, {
    now: new Date(),
    limit: 100,
    minSavedKwd: 3,
  }).catch(() => null);
  let max: number | null = null;
  for (const drop of read?.drops ?? []) {
    if (drop.dropPercent > (max ?? 0)) max = drop.dropPercent;
  }
  return max;
});

export interface HomeDepartmentDeal {
  productId: string;
  title: string;
  href: string;
  now: number;
  was: number;
  storeName: string;
  storeNameAr?: string;
  storeMarkSrc?: string;
  storeTileSrc?: string;
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
  dropLabel: string;
}

export interface HomeDepartmentProduct {
  productId: string;
  title: string;
  href: string;
  price: number;
  stores: { name: string }[];
  storeCount: number;
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
}

export interface HomeDepartmentSection {
  slug: string;
  productCount: number;
  storeCount: number;
  products: HomeDepartmentProduct[];
}

export interface HomeDepartmentSections {
  /** Up to six validated drops, one card per product title. */
  deals: HomeDepartmentDeal[];
  /** Every department with at least four photographed, fresh products. */
  departments: HomeDepartmentSection[];
}

function toDeal(row: DealRow, locale: Locale, nowMs: number): HomeDepartmentDeal {
  // The Arabic home page must show the Arabic deal title; `titleEn` here was
  // the one card in the Arabic section that stayed English.
  const title = displayCardTitle(
    locale === "ar" ? row.product.titleAr?.trim() || row.product.titleEn : row.product.titleEn,
  );
  const dropMs = Date.parse(row.dropObservedAt);
  return {
    productId: row.product.id,
    title,
    href: `/product/${encodeURIComponent(row.product.slug)}`,
    now: Number(row.offer.priceKwd),
    was: Number(row.wasPriceKwd),
    storeName: row.offer.retailer.name,
    storeNameAr: retailerNameAr(row.offer.retailer),
    storeMarkSrc: markFor(row.offer.retailer.name).markSrc,
    storeTileSrc: retailerTileSrc({ name: row.offer.retailer.name }),
    imageSrc: proxiedImageSrc(row.imageUrl),
    imageAlt: title,
    fallbackSrc: fallbackArtFor(title),
    dropLabel: homeCopy(locale).dropSeen.replace(
      "{age}",
      Number.isFinite(dropMs) ? localizedAgeFor(locale, dropMs, nowMs) : "—",
    ),
  };
}

function toShowcaseProduct(row: DepartmentShowcaseProduct, locale: Locale): HomeDepartmentProduct {
  const title = displayCardTitle(locale === "ar" ? row.titleAr?.trim() || row.titleEn : row.titleEn);
  return {
    productId: row.productId,
    title,
    href: `/product/${encodeURIComponent(row.slug)}`,
    price: Number(row.fromPriceKwd),
    stores: row.storeNames.map((name) => ({ name })),
    storeCount: row.storeCount,
    imageSrc: proxiedImageSrc(row.imageUrl),
    imageAlt: title,
    fallbackSrc: fallbackArtFor(title),
  };
}

function normalizeTitleKey(title: string): string {
  return title.toLowerCase().replace(/\s+/g, " ").trim();
}

/**
 * The home department rows: a balanced grid of four to six real, photographed
 * products per qualifying department, plus the validated Deals row. A
 * department with fewer than four good products is hidden instead of padded
 * with another department's stock; a deal without a photo is not painted.
 *
 * One catalog read serves every department: the summaries are the tile badges'
 * source and come from the SAME cached read the grid uses (React `cache` and
 * the catalog shelf), so the home page does not run the whole-catalog
 * aggregate twice per render.
 */
export const getHomeDepartmentSections = cache(
  async (locale: Locale): Promise<HomeDepartmentSections> => {
    const empty: HomeDepartmentSections = { deals: [], departments: [] };
    let db: CatalogDb;
    try {
      db = catalogDb();
    } catch {
      return empty;
    }
    const now = new Date();
    const nowMs = now.getTime();
    const [summaries, dealsRead, showcase] = await Promise.all([
      getDepartmentSummaries(),
      readDeals(db, { now, limit: 120, minSavedKwd: 3 }).catch(() => null),
      readDepartmentShowcase(db, { now, perDepartment: 12 }).catch(
        () => [] as DepartmentShowcaseProduct[],
      ),
    ]);
    const summaryBySlug = new Map(summaries.map((summary) => [summary.slug, summary]));
    const showcaseBySlug = new Map<string, DepartmentShowcaseProduct[]>();
    for (const row of showcase) {
      const list = showcaseBySlug.get(row.departmentSlug) ?? [];
      list.push(row);
      showcaseBySlug.set(row.departmentSlug, list);
    }

    const seenDeal = new Set<string>();
    const deals = (dealsRead?.drops ?? [])
      .map((drop) => toDeal(drop, locale, nowMs))
      .filter((deal) => {
        if (!deal.imageSrc) return false;
        const key = normalizeTitleKey(deal.title);
        if (seenDeal.has(key)) return false;
        seenDeal.add(key);
        return true;
      })
      .slice(0, 8);

    const departments = TILE_DEPARTMENTS.flatMap((department) => {
      const products = (showcaseBySlug.get(department.slug) ?? [])
        .map((row) => toShowcaseProduct(row, locale))
        .filter((product) => product.imageSrc)
        .slice(0, 8);
      if (products.length < 4) return [];
      const summary = summaryBySlug.get(department.slug);
      return [
        {
          slug: department.slug,
          productCount: summary?.productCount ?? 0,
          storeCount: summary?.storeCount ?? 0,
          products,
        },
      ];
    });

    return { deals, departments };
  },
);

/** The department's live store count, or 0 when the catalog is unreachable. */
export async function departmentStoreCount(slug: string): Promise<number> {
  const summaries = await getDepartmentSummaries();
  return summaries.find((summary) => summary.slug === slug)?.storeCount ?? 0;
}

/** True when the slug is a tile department the home grid renders. */
export function isTileDepartment(slug: string): boolean {
  return departmentBySlug(slug)?.tile === true;
}
