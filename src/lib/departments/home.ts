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
  readDepartmentSummaries,
  type DepartmentSummary,
} from "@/lib/catalog/departments-read";
import { readTrendingProducts, type TrendingRow } from "@/lib/catalog/stores-read";
import { cleanDisplayTitle } from "@/lib/display-title";
import { fallbackArtFor } from "@/lib/home/data";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { localizedAgeFor } from "@/lib/relative-time";
import { homeCopy } from "@/lib/home/copy";
import { departmentCategorySlugs, TILE_DEPARTMENTS } from "@/lib/department-copy";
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
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
  dropLabel: string;
}

export interface HomeDepartmentTrending {
  title: string;
  href: string;
  fromPrice: number;
  merchantCount: number;
  imageSrc?: string;
  imageAlt: string;
  fallbackSrc: string;
}

export interface HomeDepartmentSection {
  slug: string;
  productCount: number;
  storeCount: number;
  deals: HomeDepartmentDeal[];
  trending: HomeDepartmentTrending[];
}

function toDeal(row: DealRow, locale: Locale, nowMs: number): HomeDepartmentDeal {
  const title = cleanDisplayTitle(row.product.titleEn);
  const dropMs = Date.parse(row.dropObservedAt);
  return {
    productId: row.product.id,
    title,
    href: `/product/${encodeURIComponent(row.product.slug)}`,
    now: Number(row.offer.priceKwd),
    was: Number(row.wasPriceKwd),
    storeName: row.offer.retailer.name,
    imageSrc: proxiedImageSrc(row.imageUrl),
    imageAlt: title,
    fallbackSrc: fallbackArtFor(title),
    dropLabel: homeCopy(locale).dropSeen.replace(
      "{age}",
      Number.isFinite(dropMs) ? localizedAgeFor(locale, dropMs, nowMs) : "—",
    ),
  };
}

function toTrending(row: TrendingRow, locale: Locale): HomeDepartmentTrending {
  const title = cleanDisplayTitle(locale === "ar" ? row.titleAr?.trim() || row.titleEn : row.titleEn);
  return {
    title,
    href: `/product/${encodeURIComponent(row.slug)}`,
    fromPrice: Number(row.fromPriceKwd),
    merchantCount: row.storeCount,
    imageSrc: proxiedImageSrc(row.imageUrl),
    imageAlt: title,
    fallbackSrc: fallbackArtFor(title),
  };
}

/**
 * Deals, trending and the store/product counts grouped by department. One
 * catalog read serves every department: the summaries are the tile badges'
 * source and come from the SAME cached read the grid uses (React `cache` and
 * the catalog shelf), so the home page no longer runs the whole-catalog
 * aggregate twice per render; the deals/trending reads are the same validated
 * rows the department pages show.
 */
export const getHomeDepartmentSections = cache(
  async (locale: Locale): Promise<HomeDepartmentSection[]> => {
    let db: CatalogDb;
    try {
      db = catalogDb();
    } catch {
      return [];
    }
    const now = new Date();
    const nowMs = now.getTime();
    const [summaries, deals, trending] = await Promise.all([
      getDepartmentSummaries(),
      readDeals(db, { now, limit: 100, minSavedKwd: 3 }).catch(() => null),
      readTrendingProducts(db, now, 80).catch(() => [] as TrendingRow[]),
    ]);
    const summaryBySlug = new Map(summaries.map((summary) => [summary.slug, summary]));

    return TILE_DEPARTMENTS.map((department) => {
      const categories = departmentCategorySlugs(department.slug);
      const inDepartment = (categorySlug: string | null | undefined) =>
        categorySlug !== null &&
        categorySlug !== undefined &&
        categories.includes(categorySlug);

      const departmentDeals = (deals?.drops ?? [])
        .filter((drop) => inDepartment(drop.product.category?.slug))
        .slice(0, 2)
        .map((drop) => toDeal(drop, locale, nowMs));

      const departmentTrending = trending
        .filter((row) => inDepartment(row.categorySlug))
        .slice(0, 2)
        .map((row) => toTrending(row, locale));

      const summary = summaryBySlug.get(department.slug);
      return {
        slug: department.slug,
        productCount: summary?.productCount ?? 0,
        storeCount: summary?.storeCount ?? 0,
        deals: departmentDeals,
        trending: departmentTrending,
      };
    });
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
