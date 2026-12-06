import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import LocaleLink from "@/components/LocaleLink";
import { CategoryBody } from "@/components/category/CategoryBody";
import { CategoryFaq, CategoryGuide } from "@/components/category/CategoryGuide";
import { CategoryHero } from "@/components/category/CategoryHero";
import { CategoryStructuredData } from "@/components/category/CategoryStructuredData";
import { catalogDb } from "@/lib/catalog/db";
import {
  CATEGORY_READ_LIMIT,
  buildCategoryView,
  parseCategoryParams,
} from "@/lib/category/view";
import { categoryCopy, kuwaitStorePhrase, productCountLabel, storeCountLabel } from "@/lib/category/copy";
import { CATEGORY_SURFACES, categoryBySlug, categoryHref } from "@/lib/categories";
import { readCategory } from "@/lib/catalog/categories-read";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeAlternates } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";
import "../../globals.css";

type CategoryParams = Promise<{ slug: string }>;
type CategorySearchParams = Promise<{ [key: string]: string | string[] | undefined }>;

/**
 * The category landing page (plan §5.3 item 5, docs/specs/category.md).
 *
 * `/c/<slug>` is both a shopper browse surface and the SEO landing page for a
 * category in Kuwait. It reads the catalog only (no retailer fetch in the
 * request path), so the H1, the scope sentence, the guide and the FAQ are in
 * the served HTML for crawlers. An unknown slug is a real 404.
 */
export const dynamic = "force-dynamic";

/** One request-scoped catalog read shared by the head and the body. */
const loadCategory = cache(async (slug: string) => {
  return readCategory(catalogDb(), slug, {
    now: new Date(),
    limit: CATEGORY_READ_LIMIT,
  });
});

export async function generateMetadata({
  params,
}: {
  params: CategoryParams;
}): Promise<Metadata> {
  const { slug } = await params;
  const surface = categoryBySlug(slug);
  if (!surface) return { title: "Not found — Reemco" };
  const locale = await resolveRequestLocale();
  const alternates = localeAlternates({
    locale,
    origin: siteOrigin(),
    path: categoryHref(slug),
  });
  const fallbackName = locale === "ar" ? surface.label.ar : surface.label.en;
  const read = await loadCategory(slug).catch(() => null);
  if (!read) {
    // A cold catalog must not strip the canonical/hreflang pair from the head.
    return {
      title: locale === "ar" ? `${fallbackName} في الكويت | ريمكو` : `${fallbackName} prices in Kuwait | Reemco`,
      description:
        locale === "ar"
          ? `قارن أسعار ${fallbackName} من متاجر الكويت — التوصيل والضمان والتوفر في مكان واحد.`
          : `Compare ${fallbackName.toLowerCase()} prices from Kuwait stores — delivery, warranty and stock in one place.`,
      alternates: { canonical: alternates.canonical, languages: alternates.languages },
    };
  }
  const name = locale === "ar" ? (read.category.nameAr ?? surface.label.ar) : read.category.nameEn;
  const storeTotal = new Set(
    read.products.flatMap((product) => product.stores.map((store) => store.trim().toLowerCase())),
  ).size;
  const countLabel = productCountLabel(read.total, locale);
  const storeLabel = storeCountLabel(storeTotal, locale);
  const title =
    read.total === 0
      ? locale === "ar"
        ? `${name} في الكويت | ريمكو`
        : `${name} prices in Kuwait | Reemco`
      : locale === "ar"
        ? `${name} في الكويت — أسعار من ${storeLabel} | ريمكو`
        : `${name} prices in Kuwait — ${countLabel} from ${storeLabel} | Reemco`;
  const description =
    read.total === 0
      ? locale === "ar"
        ? `قارن أسعار ${name} من متاجر الكويت — التوصيل والضمان والتوفر في مكان واحد.`
        : `Compare ${name.toLowerCase()} prices from Kuwait stores — delivery, warranty and stock in one place.`
      : locale === "ar"
        ? `قارن أسعار ${name} من ${kuwaitStorePhrase(storeTotal, locale)} — التوصيل والضمان والتوفر في مكان واحد.`
        : `Compare ${name.toLowerCase()} prices from ${storeLabel} in Kuwait — delivery, warranty and stock in one place.`;
  return {
    title,
    description,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
  };
}

export default async function CategoryPage({
  params,
  searchParams,
}: {
  params: CategoryParams;
  searchParams: CategorySearchParams;
}) {
  const { slug } = await params;
  const surface = categoryBySlug(slug);
  if (!surface) notFound();
  const locale = await resolveRequestLocale();
  const copy = categoryCopy(locale);
  const parsed = await searchParams;
  const read = await loadCategory(slug);
  if (!read) notFound();
  const view = buildCategoryView(
    read,
    parseCategoryParams(parsed),
    locale,
    // eslint-disable-next-line react-hooks/purity -- one server clock read per render; every label derives from it.
    Date.now(),
  );

  return (
    <>
      <CategoryStructuredData view={view} />
      <div className="mx-auto w-full max-w-[1200px] px-4 py-6 md:px-8">
        <CategoryHero view={view} />
        <CategoryBody view={view} />
        <CategoryGuide view={view} />
        <CategoryFaq view={view} />
        <nav aria-label={copy.browseOther} className="mt-8">
          <h2 className="text-[18px] font-semibold leading-[1.25] text-ink md:text-[20px]">
            {copy.browseOther}
          </h2>
          <ul className="mt-2 flex list-none flex-wrap gap-x-4 gap-y-2 p-0 text-[13px]">
            {CATEGORY_SURFACES.filter((entry) => entry.slug !== slug).map((entry) => (
              <li key={entry.slug}>
                <LocaleLink
                  href={categoryHref(entry.slug)}
                  className="text-brand-700 hover:underline dark:text-brand-300"
                >
                  {locale === "ar" ? entry.label.ar : entry.label.en}
                </LocaleLink>
              </li>
            ))}
          </ul>
        </nav>
      </div>
    </>
  );
}
