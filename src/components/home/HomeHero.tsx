import LocaleLink from "@/components/LocaleLink";
import { formatKwd, storeCountLabel } from "@/components/ds/format";
import { HomeSearch } from "@/components/home/HomeSearch";
import { HomeThumb } from "@/components/home/HomeThumb";
import { homeCopy, isLatinText } from "@/lib/home/copy";
import { getHomeData } from "@/lib/home/data";
import type { Locale } from "@/lib/i18n";
import type { ReactNode } from "react";

/**
 * Home hero (docs/specs/home.md §1 item 3, §3 layout, H-01/H-02).
 *
 * Fully static: the eyebrow, H1, sub-line, search and chips are committed
 * copy, so the first viewport paints before any collection starts. That is the
 * LCP answer — the old home page awaited a live fan-out before sending its
 * first byte.
 *
 * The 1440-only offer-card visual is streamed separately (below) because it
 * carries real prices: it must not invent an example, and at 375 it is hidden
 * so it can never be the LCP element (H-17).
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
        <div className="flex flex-wrap gap-2 pb-5 md:pb-7">
          {copy.chips.map((query) => (
            <LocaleLink
              key={query}
              href={`/results?q=${encodeURIComponent(query)}`}
              className="inline-flex min-h-11 items-center rounded-pill border border-white/25 bg-white/10 px-4 text-[12.5px] font-medium text-brand-50 transition-colors duration-[120ms] hover:bg-white/20"
            >
              <bdi>{query}</bdi>
            </LocaleLink>
          ))}
        </div>
      </div>
    </section>
  );
}

/** Reserved box for the 1440 visual so streaming cannot shift the layout. */
export function HomeHeroVisualFallback() {
  return (
    <div className="hidden md:block">
      <div className="relative h-[300px] w-[380px]" aria-hidden />
    </div>
  );
}

/**
 * The 1440 hero visual: two layered offer cards built from the SAME live rows
 * the page paints — never a hand-written example price.
 */
export async function HomeHeroVisual({ locale }: { locale: Locale }) {
  const data = await getHomeData(locale);
  const rows = data.trending.slice(0, 2);
  // Keep the reserved box when there is nothing to show: the hero grid must
  // not reflow when the visual resolves empty.
  if (rows.length === 0) return <HomeHeroVisualFallback />;

  const [front, back] = rows;
  return (
    <div className="relative h-[300px] w-[380px]" aria-hidden>
      {back ? (
        <div className="absolute start-2 top-0 w-[300px] rotate-[3deg] rounded-xl border border-line bg-surface p-4 shadow-e3">
          <div className="flex items-center gap-3">
            <HomeThumb
              src={back.imageSrc}
              fallbackSrc={back.fallbackSrc}
              alt=""
              size={48}
              className="h-12 w-12 shrink-0 object-contain"
            />
            <div className="min-w-0">
              <p
                dir={isLatinText(back.title) ? "ltr" : undefined}
                className={`line-clamp-2 text-[13px] font-semibold leading-[1.3] text-ink ${
                  isLatinText(back.title) ? "text-left" : ""
                }`}
              >
                {back.title}
              </p>
              <bdi className="numeric text-[13px] text-ink-subtle">{formatKwd(back.fromPrice, locale)}</bdi>
            </div>
          </div>
        </div>
      ) : null}
      <div className="absolute bottom-0 end-0 w-[340px] -rotate-[2deg] rounded-xl border border-line bg-surface p-4 shadow-e4">
        <div className="flex items-start gap-3">
          <HomeThumb
            src={front.imageSrc}
            fallbackSrc={front.fallbackSrc}
            alt=""
            size={56}
            className="h-14 w-14 shrink-0 object-contain"
          />
          <div className="min-w-0 flex-1">
            <p
              dir={isLatinText(front.title) ? "ltr" : undefined}
              className={`line-clamp-2 text-[14px] font-semibold leading-[1.3] text-ink ${
                isLatinText(front.title) ? "text-left" : ""
              }`}
            >
              {front.title}
            </p>
            <bdi className="numeric mt-1 block text-[20px] font-bold text-ink">
              {formatKwd(front.fromPrice, locale)}
            </bdi>
            <p className="mt-1 text-[11.5px] font-semibold text-ink-subtle">
              {storeCountLabel(front.merchantCount, locale)}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
