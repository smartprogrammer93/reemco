import { cache } from "react";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import LocaleLink from "@/components/LocaleLink";
import { CategoryBody } from "@/components/category/CategoryBody";
import { CategoryFaq, CategoryGuide } from "@/components/category/CategoryGuide";
import { CategoryStructuredData } from "@/components/category/CategoryStructuredData";
import { catalogDb } from "@/lib/catalog/db";
import { readCategory } from "@/lib/catalog/categories-read";
import { buildCategoryView, isDeepBrowsePage, parseCategoryParams } from "@/lib/category/view";
import { paintCards, readCardPaints } from "@/lib/category/paint";
import { isDepartmentCategory } from "@/lib/catalog/departments-read";
import {
  departmentCategoryHref,
  departmentCopy,
  departmentHref,
  departmentLabel,
  isDepartmentSlug,
} from "@/lib/department-copy";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeAlternates } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";
import { buildBrandShareCard, shareCardMetadata } from "@/lib/social-card";
import { productCountPhrase } from "@/lib/count-nouns";
import "../../../globals.css";

/**
 * `/d/<dept>/<category>` — the department-scoped category page (Departments
 * plan D5). It replaces `/c/<slug>`, which 301s here. A category outside the
 * department, or an unknown department, is a real 404: the path has to mean
 * what it says.
 */
export const dynamic = "force-dynamic";

type DepartmentCategoryParams = Promise<{ dept: string; category: string }>;

const loadCategory = cache(async (slug: string) => {
  // No DATABASE_URL on a local/preview host: `catalogDb()` throws
  // synchronously, so the guard turns it into the page's 404 path. A host WITH
  // a catalog lets a read failure through: a database error is a retryable
  // 5xx, never "this category does not exist".
  if (!process.env.DATABASE_URL) return null;
  return readCategory(catalogDb(), slug, { now: new Date() });
});

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: DepartmentCategoryParams;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}): Promise<Metadata> {
  const { dept, category } = await params;
  const department = String(dept ?? "").trim().toLowerCase();
  const slug = String(category ?? "").trim().toLowerCase();
  if (!isDepartmentSlug(department) || !isDepartmentCategory(department, slug)) {
    return { title: "Not found — Reemco" };
  }
  const locale = await resolveRequestLocale();
  const read = await loadCategory(slug).catch(() => null);
  const name = locale === "ar" ? (read?.category.nameAr ?? slug) : (read?.category.nameEn ?? slug);
  const alternates = localeAlternates({
    locale,
    origin: siteOrigin(),
    path: departmentCategoryHref(department, slug),
  });
  const description =
    locale === "ar"
      ? `قارن أسعار ${name} من متاجر الكويت — التوصيل والضمان والتوفر في مكان واحد.`
      : `Compare ${name.toLowerCase()} prices from Kuwait stores — delivery, warranty and stock in one place.`;
  // The count rides the read this metadata already made, so the share card adds
  // no catalog read of its own.
  const total = read?.total ?? 0;
  const card = buildBrandShareCard({
    surface: "category",
    locale,
    origin: siteOrigin(),
    canonicalUrl: alternates.canonical,
    name,
    description,
    ...(total > 0 ? { line: productCountPhrase(total, locale) } : {}),
  });
  return {
    title: `${name} — ${departmentLabel(department, locale)} | ${locale === "ar" ? "ريمكو" : "Reemco"}`,
    description,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
    robots: isDeepBrowsePage(await searchParams) ? { index: false, follow: true } : undefined,
    ...shareCardMetadata(card),
  };
}

export default async function DepartmentCategoryPage({
  params,
  searchParams,
}: {
  params: DepartmentCategoryParams;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { dept, category } = await params;
  const department = String(dept ?? "").trim().toLowerCase();
  const slug = String(category ?? "").trim().toLowerCase();
  if (!isDepartmentSlug(department) || !isDepartmentCategory(department, slug)) notFound();
  const locale = await resolveRequestLocale();
  const copy = departmentCopy(locale);
  const read = await loadCategory(slug);
  if (!read) notFound();
  const built = buildCategoryView(
    read,
    parseCategoryParams(await searchParams),
    locale,
    // eslint-disable-next-line react-hooks/purity -- one server clock read per render; every label derives from it.
    Date.now(),
    // Every sort/filter/guide link and the infinite-scroll base stay under the
    // department path, so a tap never 301s and the address bar never rewrites
    // to the retired `/c/...?page=N`.
    departmentHref(department),
  );
  // The photo is read for the cards this page paints, not for every row of the
  // category (a 12K-row category used to run 12K image lookups per scan).
  const paints = await readCardPaints(
    catalogDb(),
    built.cards.map((card) => card.id),
    new Date(),
  );
  const view = paintCards(built, read.products, paints, locale);
  const departmentName = departmentLabel(department, locale);
  const categoryName = locale === "ar" ? (read.category.nameAr ?? slug) : read.category.nameEn;

  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6 md:px-8">
      <nav aria-label={copy.breadcrumbDepartments} className="text-[12px] text-ink-subtle">
        <ol className="flex list-none flex-wrap items-center gap-1.5 p-0">
          <li>
            <LocaleLink href="/" className="hover:underline">
              {copy.breadcrumbHome}
            </LocaleLink>
          </li>
          <li aria-hidden="true">/</li>
          <li>
            <LocaleLink href={departmentHref(department)} className="hover:underline">
              {departmentName}
            </LocaleLink>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="page">{categoryName}</li>
        </ol>
      </nav>
      <header className="mt-3">
        <h1 className="text-[28px] font-semibold leading-[1.2] text-ink md:text-[34px]">
          {categoryName}
        </h1>
        <p className="mt-1 text-[12.5px] text-ink-subtle">
          <LocaleLink href={departmentHref(department)} className="text-brand-700 hover:underline dark:text-brand-300">
            {departmentName}
          </LocaleLink>
        </p>
      </header>
      <CategoryStructuredData view={view} />
      <CategoryBody view={view} />
      <CategoryGuide view={view} />
      <CategoryFaq view={view} />
    </div>
  );
}
