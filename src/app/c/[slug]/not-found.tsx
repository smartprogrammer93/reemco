import LocaleLink from "@/components/LocaleLink";
import { CATEGORY_SURFACES, categoryHref } from "@/lib/categories";
import { resolveRequestLocale } from "@/lib/i18n-server";
import "../../globals.css";

/**
 * The `/c/<slug>` 404 body (docs/specs/category.md C-10).
 *
 * An unknown category slug is a real 404, and the body must route the shopper
 * back to the categories rather than leave them on the header nav: one clear
 * "Browse all categories" action plus the committed surface list in the
 * request locale. The root 404 keeps its example searches for non-category
 * misses.
 */
export default async function CategoryNotFound() {
  const locale = await resolveRequestLocale();
  return (
    <div className="mx-auto w-full max-w-[720px] px-4 py-12 md:px-8">
      <h1 className="text-[26px] font-semibold leading-[1.2] text-ink md:text-[32px]">
        {locale === "ar" ? "الفئة غير موجودة" : "Category not found"}
      </h1>
      <p className="mt-2 text-[14px] leading-[1.55] text-ink-muted">
        {locale === "ar"
          ? "لم نجد هذه الفئة. تصفح الفئات أدناه أو ابدأ من الصفحة الرئيسية."
          : "We couldn't find that category. Browse the categories below or start from the homepage."}
      </p>
      <LocaleLink
        href="/"
        className="mt-4 inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-5 text-[13px] font-semibold text-on-primary hover:bg-primary-hover"
      >
        {locale === "ar" ? "تصفح كل الفئات" : "Browse all categories"}
      </LocaleLink>
      <nav aria-label={locale === "ar" ? "كل الفئات" : "All categories"} className="mt-8">
        <ul className="flex list-none flex-wrap gap-x-4 gap-y-2 p-0 text-[13px]">
          {CATEGORY_SURFACES.map((surface) => (
            <li key={surface.slug}>
              <LocaleLink
                href={categoryHref(surface.slug)}
                className="text-brand-700 hover:underline dark:text-brand-300"
              >
                {locale === "ar" ? surface.label.ar : surface.label.en}
              </LocaleLink>
            </li>
          ))}
        </ul>
      </nav>
    </div>
  );
}
