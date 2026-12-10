// REEA-1395 — the root layout now imports globals.css directly, so the sheet
// is a build-emitted, content-hashed static asset referenced by one <link>.
// This import is kept (deduped by the bundler) so the 404 route's graph also
// names the sheet explicitly; the layout link is what every document carries.
import "./globals.css";
import LocaleLink from "@/components/LocaleLink";
import { getStrings, type Locale } from "@/lib/i18n";
import { EXAMPLE_QUERIES } from "@/lib/example-queries";
import { resolveRequestLocale } from "@/lib/i18n-server";
import { localeHref } from "@/lib/locale-url";

/* Theme v1 §3.5: not-found gets the same care as the happy path. REEA-1818 —
   the example pills follow the page language, like the home hero. REEA-1917 —
   the page sits in the same gutter as every other surface (it used to run
   edge to edge) and its links are 44 px targets, not 21 px text. */

export default async function NotFound() {
  const locale = await resolveRequestLocale();
  const t = getStrings(locale);
  return (
    <div className="mx-auto flex w-full max-w-[720px] flex-col items-center px-4 py-16 text-center md:px-8 md:py-24">
      <h1 className="text-[30px] font-bold leading-[1.15] text-ink md:text-[40px]">
        {t.notFoundTitle}
      </h1>
      <p className="mt-3 max-w-[52ch] text-[15px] leading-[1.6] text-ink-muted">
        {t.notFoundBody}
      </p>
      <div className="mt-6 flex flex-wrap justify-center gap-2">
        {(EXAMPLE_QUERIES[locale as Locale] ?? EXAMPLE_QUERIES.en).map((q) => (
          <LocaleLink
            key={q}
            href={`/results?q=${encodeURIComponent(q)}`}
            className="inline-flex min-h-11 items-center rounded-full border border-line-strong bg-surface px-4 text-[14px] font-semibold text-ink hover:border-primary hover:text-primary"
          >
            {q}
          </LocaleLink>
        ))}
      </div>
      <LocaleLink
        href={localeHref(locale, "/")}
        className="mt-8 inline-flex min-h-11 items-center text-[14px] font-semibold text-brand-700 underline underline-offset-4 dark:text-brand-300"
      >
        {locale === "ar" ? "الرئيسية" : "Home"}
      </LocaleLink>
    </div>
  );
}
