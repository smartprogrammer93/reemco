import type { Metadata } from "next";
import { notFound, permanentRedirect } from "next/navigation";
import { categoryBySlug } from "@/lib/categories";
import { departmentCategoryHref, isDepartmentSlug } from "@/lib/department-copy";
import { departmentOf } from "@/lib/departments";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeAlternates } from "@/lib/locale-url";
import { siteOrigin } from "@/lib/site-origin";

type CategoryParams = Promise<{ slug: string }>;

/**
 * The legacy category address. Departments plan D5 makes
 * `/d/<department>/<category>` the category page; this route keeps every old
 * link working with a permanent redirect (308, the permanent form that
 * preserves the method) and never renders a second copy of the page.
 */
export const dynamic = "force-dynamic";

/** The canonical for a legacy address is the department category it redirects
 *  to, so a crawler that followed the old URL records one address. */
export async function generateMetadata({
  params,
}: {
  params: CategoryParams;
}): Promise<Metadata> {
  const { slug } = await params;
  const surface = categoryBySlug(slug);
  if (!surface) return { title: "Not found — Reemco" };
  const department = departmentOf(slug);
  const locale = await resolveRequestLocale();
  const path = isDepartmentSlug(department)
    ? departmentCategoryHref(department, slug)
    : `/c/${slug}`;
  const alternates = localeAlternates({ locale, origin: siteOrigin(), path });
  const name = locale === "ar" ? surface.label.ar : surface.label.en;
  return {
    title:
      locale === "ar" ? `${name} في الكويت | ريمكو` : `${name} prices in Kuwait | Reemco`,
    description:
      locale === "ar"
        ? `قارن أسعار ${name} من متاجر الكويت — التوصيل والضمان والتوفر في مكان واحد.`
        : `Compare ${name.toLowerCase()} prices from Kuwait stores — delivery, warranty and stock in one place.`,
    alternates: { canonical: alternates.canonical, languages: alternates.languages },
  };
}

export default async function LegacyCategoryPage({ params }: { params: CategoryParams }) {
  const { slug } = await params;
  const surface = categoryBySlug(slug);
  if (!surface) notFound();
  const department = departmentOf(slug);
  if (!isDepartmentSlug(department)) notFound();
  permanentRedirect(departmentCategoryHref(department, slug));
}
