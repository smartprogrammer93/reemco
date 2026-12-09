import { formatKwd, storeCountLabel } from "@/components/ds/format";
import { HomeSearch } from "@/components/home/HomeSearch";
import { HomeThumb } from "@/components/home/HomeThumb";
import { homeCopy, isLatinText } from "@/lib/home/copy";
import { getHomeData } from "@/lib/home/data";
import { localeHref } from "@/lib/locale-url";
import type { Locale } from "@/lib/i18n";
import type { ReactNode } from "react";

/**
 * Home hero (docs/specs/home.md §1 item 3, §3 layout, H-01/H-02).
 *
 * Fully static: the eyebrow, H1, sub-line and search are committed copy, so
 * the first viewport paints before any collection starts. That is the LCP
 * answer — the old home page awaited a live fan-out before sending its first
 * byte.
 *
 * The 1440-only card is streamed separately (below) because it carries a real
 * price: it must not invent an example, and at 375 it is hidden so it can
 * never be the LCP element (H-17). The card shows ONE catalog row with a clean
 * display title (brand + model + one key spec), localised for Arabic, in a
 * straight (not tilted) frame that sits inside the hero and never touches the
 * header.
 */
export function HomeHero({
  locale,
  probe,
  visual,
  tiles,
}: {
  locale: Locale;
  probe?: string | null;
  visual?: ReactNode;
  /** The department grid, streamed under the search box (departments plan D2). */
  tiles?: ReactNode;
}) {
  const copy = homeCopy(locale);
  const ar = locale === "ar";
  return (
    <section className="bg-brand-700 text-white" aria-labelledby="home-hero-title">
      <div className="mx-auto w-full max-w-[1200px] px-4 md:px-8">
        <div className="grid gap-10 py-7 md:grid-cols-[minmax(0,1fr)_380px] md:items-center md:py-12">
          <div className="min-w-0">
            <p className="text-[12.5px] font-medium text-brand-100">{copy.eyebrow}</p>
            <h1
              id="home-hero-title"
              className={`mt-2 text-[30px] font-semibold text-white! md:text-[44px] ${
                ar
                  ? "tracking-normal! leading-[1.2] md:leading-[1.2]"
                  : "leading-[1.14] md:leading-[1.08]"
              }`}
            >
              {copy.h1}
            </h1>
            <p className="mt-3 max-w-[46ch] text-[15px] leading-[1.5] text-brand-100">{copy.sub}</p>
            <div className="mt-5 max-w-[640px]">
              <HomeSearch locale={locale} probe={probe} />
            </div>
          </div>
          {visual ? <div className="hidden md:block">{visual}</div> : null}
        </div>
        {tiles}
      </div>
    </section>
  );
}

/** Reserved box for the 1440 card so streaming cannot shift the layout. */
export function HomeHeroVisualFallback() {
  return (
    <div className="hidden md:block">
      <div className="h-[400px] w-[380px]" aria-hidden />
    </div>
  );
}

/**
 * The 1440 hero card: ONE real catalog row from the same trending read the
 * page paints — never a hand-written example price. The title is the clean
 * card title (brand + model + one key spec) and the Arabic page uses the
 * Arabic title. No rotation, no second card, no overlap with the header.
 */
export async function HomeHeroVisual({ locale }: { locale: Locale }) {
  const data = await getHomeData(locale);
  const row = data.trending[0];
  // Keep the reserved box when there is nothing to show: the hero grid must
  // not reflow when the visual resolves empty.
  if (!row) return <HomeHeroVisualFallback />;
  return (
    <a href={localeHref(locale, row.href)} className="block h-[400px] w-[380px]">
      <div className="flex h-full flex-col overflow-hidden rounded-xl border border-line bg-surface shadow-e3 transition-shadow hover:shadow-e4">
        <div className="relative aspect-[4/3] w-full bg-white">
          <HomeThumb
            src={row.imageSrc}
            fallbackSrc={row.fallbackSrc}
            alt={row.imageAlt}
            size={380}
            className="absolute inset-0 h-full w-full object-contain p-7"
          />
        </div>
        <div className="flex flex-1 flex-col p-4">
          <p className="text-[11.5px] font-semibold text-ink-muted">
            {locale === "ar" ? "الأكثر رواجًا في الكويت" : "Popular in Kuwait"}
          </p>
          <p
            dir={isLatinText(row.title) ? "ltr" : undefined}
            className={`mt-1 line-clamp-2 text-[14px] font-semibold leading-[1.3] text-ink ${
              isLatinText(row.title) ? "text-left" : ""
            }`}
          >
            {row.title}
          </p>
          <bdi className="numeric mt-1 block text-[20px] font-bold text-ink">
            {formatKwd(row.fromPrice, locale)}
          </bdi>
          <p className="mt-1 text-[11.5px] font-semibold text-ink-subtle">
            {storeCountLabel(row.merchantCount, locale)}
          </p>
        </div>
      </div>
    </a>
  );
}
