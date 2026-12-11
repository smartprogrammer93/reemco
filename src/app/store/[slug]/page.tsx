import type { Metadata } from "next";
import { cache } from "react";
import { notFound } from "next/navigation";
import { StoreBody } from "@/components/store/StoreBody";
import { catalogDb } from "@/lib/catalog/db";
import { readStore } from "@/lib/catalog/store-read";
import { buildStoreView } from "@/lib/store/view";
import { paintCards, readCardPaints } from "@/lib/category/paint";
import { isDeepBrowsePage, parseCategoryParams } from "@/lib/category/view";
import { departmentLabel, isDepartmentSlug } from "@/lib/department-copy";
import { markFor } from "@/lib/home/data";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeAlternates, localeHref } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";
import { buildBrandShareCard, shareCardMetadata } from "@/lib/social-card";
import { productCountPhrase } from "@/lib/count-nouns";
import "../../globals.css";

/**
 * `/store/<slug>` — the store page (ticket D3.2 item 5).
 *
 * A store is a surface, not a filter: its name and logo, the departments it
 * earns a place in under the board's 50+ / 5% rule, the delivery and payment
 * facts its own offers state, its cheapest products, and its catalogue with
 * the same sort/filter controls as a category page. An unknown slug is a real
 * 404. `?dept=` scopes the listing to one department (a department page's
 * store chip) and the title says so.
 */
export const dynamic = "force-dynamic";

type StoreParams = Promise<{ slug: string }>;

/** The query without the store identity (it lives in the path, not in the
 *  store facet, whose values are display names). */
function storeParamsOf(searchParams: { [key: string]: string | string[] | undefined }) {
  const { store: _store, ...rest } = searchParams;
  return rest;
}

/**
 * Built once per request. `generateMetadata` and the page both need the same
 * view, and calling the builder twice meant two filter/sort/facet passes over
 * the store's whole catalogue (up to 51K rows) behind one document GET. The
 * query is part of the key, so a `?dept=`/`?sort=` address gets its own view.
 */
const loadStoreView = cache(
  async (slug: string, searchKey: string) => {
    const searchParams = JSON.parse(searchKey) as { [key: string]: string | string[] | undefined };
    const deptRaw = typeof searchParams.dept === "string" ? searchParams.dept.trim().toLowerCase() : "";
    const dept = isDepartmentSlug(deptRaw) ? deptRaw : null;
    const db = catalogDb();
    const read = await readStore(db, slug, { now: new Date(), dept });
    if (!read) return null;
    const locale = await resolveRequestLocale();
    const built = buildStoreView(read, parseCategoryParams(storeParamsOf(searchParams)), locale, Date.now(), dept);
    // The photo and the store names are read for the cards this page paints,
    // not for every row of the store's catalogue.
    const paintedIds = built.cards.map((card) => card.id);
    const paints = await readCardPaints(db, paintedIds, new Date());
    return { view: paintCards(built, read.products, paints, locale), locale };
  },
);

export async function generateMetadata({
  params,
  searchParams,
}: {
  params: StoreParams;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const sp = await searchParams;
  const loaded = await loadStoreView(slug, JSON.stringify(sp));
  if (!loaded) notFound();
  const { view, locale } = loaded;
  const deptRaw = typeof sp.dept === "string" ? sp.dept.trim().toLowerCase() : "";
  const dept = isDepartmentSlug(deptRaw) ? deptRaw : null;
  const name = dept ? `${view.storeProfile.name} · ${departmentLabel(dept, locale)}` : view.storeProfile.name;
  const alternates = localeAlternates({
    locale,
    origin: siteOrigin(),
    path: `/store/${encodeURIComponent(view.slug)}`,
    search: dept ? `?dept=${dept}` : "",
  });
  const description =
    locale === "ar"
      ? `قارن ${productCountPhrase(view.total, "ar")} من ${view.storeProfile.name} في الكويت — التوصيل والدفع والضمان.`
      : `Compare ${productCountPhrase(view.total, "en")} from ${view.storeProfile.name} in Kuwait — delivery, payment and warranty.`;
  // The store card carries the mark, the tagline and the store's own count —
  // from the view this metadata already loaded, never a second read.
  const card = buildBrandShareCard({
    surface: "store",
    locale,
    origin: siteOrigin(),
    canonicalUrl: alternates.canonical,
    name,
    description,
    ...(view.total > 0 ? { line: productCountPhrase(view.total, locale) } : {}),
  });
  return {
    title:
      locale === "ar"
        ? `${name} — أسعار الكويت | ريمكو`
        : `${name} prices in Kuwait | Reemco`,
    description,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
    robots: isDeepBrowsePage(sp) ? { index: false, follow: true } : undefined,
    ...shareCardMetadata(card),
  };
}

export default async function StorePage({
  params,
  searchParams,
}: {
  params: StoreParams;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const loaded = await loadStoreView(slug, JSON.stringify(sp));
  if (!loaded) notFound();
  const { view, locale } = loaded;
  // The committed mark when the design pack has one; otherwise the header
  // falls back to a monogram, never a broken image.
  const logo = markFor(view.store?.name ?? view.storeProfile.name).markSrc;
  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 py-6 md:px-8">
      <nav aria-label={locale === "ar" ? "مسار التنقل" : "Breadcrumb"} className="text-[12px] text-ink-subtle">
        <ol className="flex list-none items-center gap-1.5 p-0">
          <li>
            <a href={localeHref(locale, "/")} className="hover:underline">
              {locale === "ar" ? "الرئيسية" : "Home"}
            </a>
          </li>
          <li aria-hidden="true">/</li>
          <li aria-current="page">{view.storeProfile.name}</li>
        </ol>
      </nav>
      <StoreBody view={view} logo={logo} />
    </div>
  );
}
