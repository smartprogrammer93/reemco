import LocaleLink from "@/components/LocaleLink";
import { DealCard, EmptyState } from "@/components/ds";
import { formatKwd } from "@/components/ds/format";
import { HomeThumb } from "@/components/home/HomeThumb";
import { fillHomeCopy, homeCopy, isLatinText } from "@/lib/home/copy";
import { groupDigits, getHomeData, type HomePageData } from "@/lib/home/data";
import { homeCategoryTiles } from "@/lib/home/categories";
import { localeHref } from "@/lib/locale-url";
import type { Locale } from "@/lib/i18n";

/**
 * The live half of the home page: freshness line, price-drops rail, trending
 * rows and the retailer panel.
 *
 * Everything here streams behind Suspense so the static hero paints first.
 * The freshness line sits above the hero in the design, so it gets its own
 * reserved-height boundary: the text arrives when the collection settles, but
 * the slot never shifts.
 */

/** The ONLY system-status sentence on this page (spec §5). */
export async function FreshnessLine({ locale }: { locale: Locale }) {
  const data = await getHomeData(locale);
  const copy = homeCopy(locale);
  // Empty catalog: keep the reserved slot (no collapse, no layout shift) and
  // let the EmptyState below say what is happening.
  if (data.storeCount === 0) return <FreshnessFallback />;
  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 md:px-8">
      <p className="py-1.5 text-[13px] leading-[1.4] text-ink-muted">
        {fillHomeCopy(copy.freshness, {
          count: groupDigits(data.storeCount),
          age: data.updatedLabel ?? "",
        })}
      </p>
    </div>
  );
}

/** Reserved slot: same height as the line, so the hero cannot move. */
export function FreshnessFallback() {
  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 md:px-8" aria-hidden>
      <div className="h-[28px]" />
    </div>
  );
}

function PriceDropsRail({ locale, data }: { locale: Locale; data: HomePageData }) {
  const copy = homeCopy(locale);
  return (
    <section aria-labelledby="home-drops-title" className="mt-4 md:mt-12">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2
            id="home-drops-title"
            className="text-[20px] font-semibold leading-[1.25] text-ink md:text-[24px]"
          >
            {copy.dropsTitle}
          </h2>
          <p className="mt-1 text-[13px] leading-[1.45] text-ink-subtle">{copy.dropsSub}</p>
        </div>
        <LocaleLink
          href="/price-drops"
          className="inline-flex min-h-11 items-center text-[13px] font-semibold text-brand-700 hover:underline dark:text-brand-300"
        >
          {copy.seeAllDrops}
        </LocaleLink>
      </div>
      {/* 375: a snap rail inside its own scroller — the page never scrolls
          sideways (H-07). 1440: the same four cards as a grid. */}
      {data.deals.length === 0 ? (
        <p className="mt-4 rounded-lg border border-dashed border-line-strong bg-surface px-4 py-5 text-[13px] leading-[1.45] text-ink-subtle">
          {copy.dropsEmpty}
        </p>
      ) : (
      <div className="mt-4 flex snap-x snap-mandatory gap-3 overflow-x-auto pb-1 md:grid md:grid-cols-4 md:gap-5 md:overflow-visible">
        {data.deals.map((deal) => (
          <div key={deal.productId} className="w-[82%] shrink-0 snap-start md:w-auto">
            <DealCard
              locale={locale}
              href={localeHref(locale, deal.href)}
              title={deal.title}
              now={deal.now}
              was={deal.was}
              dropLabel={deal.dropLabel}
              store={{ name: deal.storeName, markSrc: deal.storeMarkSrc }}
              imageSrc={deal.imageSrc}
              imageAlt={deal.imageAlt}
              fallbackSrc={deal.fallbackSrc}
            />
          </div>
        ))}
      </div>
      )}
    </section>
  );
}

function TrendingList({ locale, data }: { locale: Locale; data: HomePageData }) {
  const copy = homeCopy(locale);
  if (data.trending.length === 0) return null;
  return (
    <section aria-labelledby="home-trending-title" className="min-w-0">
      <h2
        id="home-trending-title"
        className="text-[20px] font-semibold leading-[1.25] text-ink md:text-[24px]"
      >
        {copy.trendingTitle}
      </h2>
      <ul className="mt-3 list-none p-0">
        {data.trending.map((row) => (
          <li key={row.href}>
            <LocaleLink
              href={row.href}
              className="flex min-h-[72px] items-center gap-3 border-b border-line py-2"
            >
              <span className="numeric w-5 shrink-0 text-[12px] font-semibold text-ink-subtle">
                {row.rank}
              </span>
              <HomeThumb
                src={row.imageSrc}
                fallbackSrc={row.fallbackSrc}
                alt={row.imageAlt}
                size={52}
                className="h-[52px] w-[52px] shrink-0 rounded-sm bg-canvas object-contain p-1"
              />
              <span className="min-w-0 flex-1">
                {/* A Latin title inside the RTL row is laid out LTR with an
                    end-ellipsis, so its start ("TCL Front Load…") survives
                    the clamp (board review, 2026-12-06). */}
                <span
                  dir={isLatinText(row.title) ? "ltr" : undefined}
                  className={`line-clamp-2 text-[14px] font-semibold leading-[1.35] text-ink ${
                    isLatinText(row.title) ? "text-left" : ""
                  }`}
                >
                  {row.title}
                </span>
                <span className="mt-0.5 block text-[12.5px] text-ink-subtle">
                  {copy.from}{" "}
                  <bdi className="numeric font-semibold text-ink">
                    {formatKwd(row.fromPrice, locale)}
                  </bdi>
                </span>
              </span>
              <svg
                viewBox="0 0 16 16"
                width="16"
                height="16"
                aria-hidden
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                className="shrink-0 text-ink-subtle rtl:-scale-x-100"
              >
                <path d="m6 3 5 5-5 5" />
              </svg>
            </LocaleLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

function RetailerPanel({ locale, data }: { locale: Locale; data: HomePageData }) {
  const copy = homeCopy(locale);
  if (data.retailers.length === 0) return null;
  return (
    <aside className="min-w-0 rounded-xl bg-brand-50 p-5 dark:bg-brand-950 md:p-6">
      <h2 className="text-[17px] font-semibold leading-[1.3] text-ink">
        {fillHomeCopy(copy.retailersTitle, { count: groupDigits(data.storeCount) })}
      </h2>
      <p className="mt-1 text-[13px] leading-[1.45] text-ink-subtle">{copy.retailersSub}</p>
      <ul className="mt-4 flex list-none flex-wrap gap-3 p-0">
        {data.retailers.map((retailer) => (
          <li
            key={retailer.name}
            className="flex h-11 w-[96px] items-center justify-center rounded-md border border-line bg-surface px-2"
          >
            {retailer.markSrc ? (
              <img
                src={retailer.markSrc}
                alt={retailer.name}
                className="h-6 max-w-[80px] object-contain dark:invert"
              />
            ) : (
              <span className="truncate text-[11.5px] font-semibold text-ink-muted">{retailer.name}</span>
            )}
          </li>
        ))}
      </ul>
    </aside>
  );
}

/** Empty catalog: hero + ONE EmptyState, never an empty grid (spec §4/H-14). */
function EmptyCatalog({ locale }: { locale: Locale }) {
  const copy = homeCopy(locale);
  const phones = homeCategoryTiles(locale).find((tile) => tile.slug === "phones");
  return (
    <div className="mt-8 md:mt-12">
      <EmptyState
        title={copy.emptyTitle}
        body={copy.emptyBody}
        actionLabel={copy.emptyAction}
        href={localeHref(locale, phones?.href ?? "/c/phones")}
        illustrationSrc={phones?.artSrc ?? "/design/categories/phones.svg"}
      />
    </div>
  );
}

/**
 * The streamed live half. One cached `getHomeData` call feeds the freshness
 * line and this block, so the page pays one fan-out, not two.
 */
export async function HomeLiveSections({ locale }: { locale: Locale }) {
  const data = await getHomeData(locale);
  // The catalog can carry validated deals while the live lanes are down:
  // that is not an empty catalog, so keep the rail and drop only the blocks
  // that have no rows.
  if (data.storeCount === 0 && data.deals.length === 0) return <EmptyCatalog locale={locale} />;
  return (
    <>
      <PriceDropsRail locale={locale} data={data} />
      {data.trending.length > 0 || data.retailers.length > 0 ? (
        <section className="mt-8 grid gap-6 md:mt-12 md:grid-cols-[1.35fr_.65fr] md:gap-8">
          <TrendingList locale={locale} data={data} />
          <RetailerPanel locale={locale} data={data} />
        </section>
      ) : null}
    </>
  );
}

const bar =
  "rounded-sm bg-surface-sunken animate-shimmer bg-[linear-gradient(90deg,var(--color-surface-sunken)_0%,var(--color-sand-100)_40%,var(--color-surface-sunken)_80%)] bg-[length:400%_100%]";

/** Skeleton shapes at final dimensions: no spinner, no layout shift (H-16). */
export function HomeLiveSkeleton({ locale }: { locale: Locale }) {
  const message = locale === "ar" ? "جارٍ تحميل العروض…" : "Loading offers…";
  return (
    <div aria-busy="true" aria-live="polite" className="mt-4 md:mt-12">
      <span className="sr-only">{message}</span>
      <div className="flex gap-3 overflow-hidden md:grid md:grid-cols-4 md:gap-5">
        {Array.from({ length: 4 }).map((_, index) => (
          <div
            key={index}
            className="w-[82%] shrink-0 overflow-hidden rounded-lg border border-line bg-surface shadow-e1 md:w-auto"
            aria-hidden
          >
            <div className={`aspect-[4/3] w-full ${bar}`} />
            <div className="flex flex-col gap-2 px-3.5 pb-3.5 pt-3">
              <span className={`h-3 w-[88%] ${bar}`} />
              <span className={`h-3 w-[62%] ${bar}`} />
              <span className={`h-5 w-[48%] ${bar}`} />
              <span className={`h-3 w-[70%] ${bar}`} />
            </div>
          </div>
        ))}
      </div>
      <div className="mt-8 grid gap-6 md:mt-12 md:grid-cols-[1.35fr_.65fr] md:gap-8">
        <div className="flex flex-col gap-3" aria-hidden>
          {Array.from({ length: 5 }).map((_, index) => (
            <div key={index} className="flex min-h-[72px] items-center gap-3 border-b border-line py-2">
              <span className={`h-4 w-4 ${bar}`} />
              <span className={`h-[52px] w-[52px] ${bar}`} />
              <span className="flex flex-1 flex-col gap-2">
                <span className={`h-3 w-[72%] ${bar}`} />
                <span className={`h-3 w-[38%] ${bar}`} />
              </span>
            </div>
          ))}
        </div>
        <div className="rounded-xl bg-brand-50 p-5 md:p-6" aria-hidden>
          <span className={`block h-4 w-[64%] ${bar}`} />
          <span className={`mt-2 block h-3 w-[48%] ${bar}`} />
          <div className="mt-4 flex flex-wrap gap-3">
            {Array.from({ length: 6 }).map((_, index) => (
              <span key={index} className={`h-11 min-w-[76px] rounded-md ${bar}`} />
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
