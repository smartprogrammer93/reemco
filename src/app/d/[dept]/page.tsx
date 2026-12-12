import type { Metadata } from "next";
import { notFound } from "next/navigation";
import LocaleLink from "@/components/LocaleLink";
import { readDepartment } from "@/lib/catalog/departments-read";
import { catalogDb } from "@/lib/catalog/db";
import {
  departmentBlurb,
  departmentCategoryHref,
  departmentCopy,
  departmentLabel,
  departmentText,
  isDepartmentSlug,
} from "@/lib/department-copy";
import { formatKwd } from "@/components/ds/format";
import { DealCard } from "@/components/ds/DealCard";
import { ProductCard } from "@/components/ds/ProductCard";
import { SwipeRow, SwipeRowItem } from "@/components/ds/SwipeRow";
import { proxiedImageSrc } from "@/lib/image-proxy";
import { categoryArtOf } from "@/lib/category-art";
import { displayCardTitle } from "@/lib/display-title";
import { localizedAgeFromStamp } from "@/lib/relative-time";
import { retailerMarkSrc } from "@/lib/results/view";
import { retailerNameAr, retailerTileSrc } from "@/lib/stores/tiles";
import { homeCopy } from "@/lib/home/copy";
import { productCountPhrase, storeCountPhrase } from "@/lib/count-nouns";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeAlternates, localeHref } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";
import { buildBrandShareCard, shareCardMetadata } from "@/lib/social-card";
import "../../globals.css";

/**
 * `/d/<dept>` — the department page (Departments plan D2/D5).
 *
 * A shopper surface, not a search: the department's own subcategories with
 * live counts, the stores that sell it, its validated deals and what is
 * popular in it. Everything is a catalog read; no retailer is fetched here.
 * An unknown department slug is a real 404.
 */
export const dynamic = "force-dynamic";

type DepartmentParams = Promise<{ dept: string }>;

export async function generateMetadata({
  params,
}: {
  params: DepartmentParams;
}): Promise<Metadata> {
  const { dept } = await params;
  const slug = String(dept ?? "").trim().toLowerCase();
  if (!isDepartmentSlug(slug)) return { title: "Not found — Reemco" };
  const locale = await resolveRequestLocale();
  const name = departmentLabel(slug, locale);
  const copy = departmentCopy(locale);
  const alternates = localeAlternates({
    locale,
    origin: siteOrigin(),
    path: `/d/${slug}`,
  });
  const description = departmentBlurb(slug, locale);
  // A branded card: mark + tagline + the department and its blurb. No second
  // catalog read here (the review measured one adding seconds to TTFB).
  const card = buildBrandShareCard({
    surface: "department",
    locale,
    origin: siteOrigin(),
    canonicalUrl: alternates.canonical,
    name,
    description,
    line: description,
  });
  return {
    title: `${departmentText(copy.title, { name })} | ${locale === "ar" ? "ريمكو" : "Reemco"}`,
    description,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
    ...shareCardMetadata(card),
  };
}

export default async function DepartmentPage({ params }: { params: DepartmentParams }) {
  const { dept } = await params;
  const slug = String(dept ?? "").trim().toLowerCase();
  if (!isDepartmentSlug(slug)) notFound();
  const locale = await resolveRequestLocale();
  const copy = departmentCopy(locale);
  const name = departmentLabel(slug, locale);
  // A host without a catalog (local dev / preview) has no DATABASE_URL, and
  // `catalogDb()` throws synchronously; that host answers 404 rather than
  // opening an error boundary. A host WITH a catalog lets the read's error
  // through: a pool timeout or a database failure is a retryable 5xx, never
  // "this department does not exist".
  const now = new Date();
  const read = process.env.DATABASE_URL
    ? await readDepartment(catalogDb(), slug, {
        now,
        limit: 12,
        // Every rule-qualified store is shown: a strip that hides 6 of 18 while
        // the header says 18 is the same dishonesty this rule exists to remove.
        storeLimit: 24,
      })
    : null;
  if (!read) notFound();
  const count = (n: number) => String(n);
  // The largest card in the first viewport is this page's LCP element: the
  // "Popular" row's square 40vw card is taller than the deals row's 4:3 card,
  // so that is the media the paint clock names. Its request was discovered
  // only when the body parsed, behind the render-blocking sheet; hoisting one
  // preload into the head starts it alongside the sheet. The card renders its
  // stored photo, or the category illustration when the catalog has no photo —
  // preload whichever it paints. A department with no popular row falls back
  // to its first deal.
  const firstTrending = read.trending[0];
  const firstDeal = read.deals[0];
  const mediaOf = (imageUrl: string | null, titleAr: string | null | undefined, titleEn: string) =>
    proxiedImageSrc(imageUrl) ??
    categoryArtOf(displayCardTitle(locale === "ar" ? titleAr?.trim() || titleEn : titleEn));
  const lcpImageSrc = firstTrending
    ? mediaOf(firstTrending.imageUrl, firstTrending.titleAr, firstTrending.titleEn)
    : firstDeal
      ? mediaOf(firstDeal.imageUrl, firstDeal.product.titleAr, firstDeal.product.titleEn)
      : undefined;

  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6 md:px-8">
      {lcpImageSrc ? <link rel="preload" as="image" href={lcpImageSrc} fetchPriority="high" /> : null}
      <nav aria-label={copy.breadcrumbDepartments} className="text-[12px] text-ink-subtle">
        <ol className="flex list-none items-center gap-1.5 p-0">
          <li>
            <LocaleLink href="/" className="hover:underline">
              {copy.breadcrumbHome}
            </LocaleLink>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="page">{name}</li>
        </ol>
      </nav>

      <header className="mt-3">
        <h1 className="text-[28px] font-semibold leading-[1.2] text-ink md:text-[34px]">{name}</h1>
        <p className="mt-1 text-[14px] leading-[1.5] text-ink-subtle">{departmentBlurb(slug, locale)}</p>
        <p className="mt-2 text-[12.5px] text-ink-subtle">
          {productCountPhrase(read.productCount, locale)} ·{" "}
          {storeCountPhrase(read.storeCount, locale)}
        </p>
      </header>

      {read.deals.length > 0 ? (
        <section className="mt-8" aria-labelledby="department-deals">
          <h2 id="department-deals" className="text-[18px] font-semibold text-ink md:text-[20px]">
            {departmentText(copy.deals, { name })}
          </h2>
          <SwipeRow label={departmentText(copy.deals, { name })}>
            {read.deals.map((deal, index) => {
              const title = displayCardTitle(
                locale === "ar"
                  ? deal.product.titleAr?.trim() || deal.product.titleEn
                  : deal.product.titleEn,
              );
              return (
                <SwipeRowItem key={deal.product.id}>
                  <DealCard
                    priority={index === 0}
                    locale={locale}
                    href={localeHref(locale, `/product/${encodeURIComponent(deal.product.slug)}`)}
                    title={title}
                    now={Number(deal.offer.priceKwd)}
                    was={Number(deal.wasPriceKwd)}
                    dropLabel={homeCopy(locale).dropSeen.replace(
                      "{age}",
                      localizedAgeFromStamp(locale, deal.dropObservedAt, now.getTime()) ?? "—",
                    )}
                    store={{
                      name: deal.offer.retailer.name,
                      nameAr: retailerNameAr(deal.offer.retailer),
                      markSrc: retailerMarkSrc(deal.offer.retailer.name),
                      tileSrc: retailerTileSrc(deal.offer.retailer),
                    }}
                    imageSrc={proxiedImageSrc(deal.imageUrl) ?? undefined}
                    imageAlt={title}
                    fallbackSrc={categoryArtOf(title)}
                  />
                </SwipeRowItem>
              );
            })}
          </SwipeRow>
        </section>
      ) : null}

      {read.trending.length > 0 ? (
        <section className="mt-8" aria-labelledby="department-trending">
          <h2 id="department-trending" className="text-[18px] font-semibold text-ink md:text-[20px]">
            {departmentText(copy.trending, { name })}
          </h2>
          <SwipeRow label={departmentText(copy.trending, { name })}>
            {read.trending.map((product, index) => {
              const title = displayCardTitle(
                locale === "ar"
                  ? product.titleAr?.trim() || product.titleEn
                  : product.titleEn,
              );
              return (
                <SwipeRowItem key={product.id}>
                  <ProductCard
                    priority={index === 0}
                    locale={locale}
                    productId={product.id}
                    href={localeHref(locale, `/product/${encodeURIComponent(product.slug)}`)}
                    title={title}
                    price={Number(product.lowestTotalKwd)}
                    stores={[]}
                    storeCount={product.storeCount}
                    brand={product.brand ?? undefined}
                    imageSrc={proxiedImageSrc(product.imageUrl) ?? undefined}
                    imageAlt={title}
                    fallbackSrc={categoryArtOf(title)}
                  />
                </SwipeRowItem>
              );
            })}
          </SwipeRow>
        </section>
      ) : null}


      {read.subcategories.length > 0 ? (
        <section className="mt-8" aria-labelledby="department-categories">
          <h2 id="department-categories" className="text-[18px] font-semibold text-ink md:text-[20px]">
            {copy.subcategories}
          </h2>
          <ul className="mt-3 grid list-none grid-cols-2 gap-3 p-0 md:grid-cols-4">
            {read.subcategories.map((category) => (
              <li key={category.slug}>
                <LocaleLink
                  href={departmentCategoryHref(slug, category.slug)}
                  className="flex min-h-[72px] flex-col justify-between rounded-xl border border-line bg-surface p-3 hover:border-brand-600"
                >
                  <span className="text-[14px] font-medium text-ink">
                    {locale === "ar" ? (category.nameAr ?? category.nameEn) : category.nameEn}
                  </span>
                  <span className="text-[12px] text-ink-subtle">{count(category.count)}</span>
                </LocaleLink>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {read.majorStores.length > 0 ? (
        <section className="mt-8" aria-labelledby="department-stores">
          <h2 id="department-stores" className="text-[18px] font-semibold text-ink md:text-[20px]">
            {departmentText(copy.majorStores, { name })}
          </h2>
          <ul className="mt-3 flex list-none flex-wrap gap-2 p-0">
            {read.majorStores.map((store) => (
              <li key={store.slug}>
                <LocaleLink
                  href={`${localeHref(locale, `/store/${encodeURIComponent(store.slug)}`)}?dept=${slug}`}
                  className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5 text-[13px] text-ink hover:border-brand-600"
                >
                  <span>{store.name}</span>
                  {/* The catalog's product count in this department. The chip
                      opens the store page scoped to this department, which
                      states the same number. */}
                  <span className="numeric text-ink-subtle">{count(store.productCount)}</span>
                </LocaleLink>
              </li>
            ))}
          </ul>
        </section>
      ) : null}


      <nav aria-label={copy.allDepartments} className="mt-10 text-[13px]">
        <LocaleLink href="/" className="text-brand-700 hover:underline dark:text-brand-300">
          {copy.allDepartments}
        </LocaleLink>
      </nav>
    </div>
  );
}
