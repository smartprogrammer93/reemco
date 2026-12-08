import { getHomeData } from "@/lib/home/data";
import { homeFreshnessLine } from "@/lib/home/copy";
import type { Locale } from "@/lib/i18n";

/**
 * The streamed freshness slot. The department grid, deals, trending and the
 * store strips live in their own components; this module keeps the ONE
 * system-status sentence and the reserved skeleton shape they stream behind.
 *
 * Everything here streams behind Suspense so the static hero paints first.
 * The freshness line sits above the hero in the design, so it gets its own
 * reserved-height boundary: the text arrives when the catalog read settles,
 * but the slot never shifts.
 */

/** The ONLY system-status sentence on this page (spec §5). */
export async function FreshnessLine({ locale }: { locale: Locale }) {
  const data = await getHomeData(locale);
  // Empty catalog: keep the reserved slot (no collapse, no layout shift) and
  // let the tiles and sections below say what is happening.
  if (data.storeCount === 0) return <FreshnessFallback />;
  return (
    <div className="mx-auto w-full max-w-[1200px] px-4 md:px-8">
      <p className="py-1.5 text-[13px] leading-[1.4] text-ink-muted">
        {homeFreshnessLine(locale, data.storeCount, data.updatedAge)}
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

const bar =
  "rounded-sm bg-surface-sunken animate-shimmer bg-[linear-gradient(90deg,var(--color-surface-sunken)_0%,var(--color-sand-100)_40%,var(--color-surface-sunken)_80%)] bg-[length:400%_100%]";

/** Skeleton shapes at final dimensions: no spinner, no layout shift (H-16). */
export function HomeLiveSkeleton({ locale }: { locale: Locale }) {
  const message = locale === "ar" ? "جارٍ تحميل العروض…" : "Loading offers…";
  return (
    <div aria-busy="true" aria-live="polite" className="mt-8 md:mt-12">
      <span className="sr-only">{message}</span>
      <div className="grid gap-3 md:grid-cols-2 md:gap-5">
        {Array.from({ length: 2 }).map((_, index) => (
          <div
            key={index}
            className="overflow-hidden rounded-lg border border-line bg-surface shadow-e1"
            aria-hidden
          >
            <div className={`aspect-[4/3] w-full ${bar}`} />
            <div className="flex flex-col gap-2 px-3.5 pb-3.5 pt-3">
              <span className={`h-3 w-[88%] ${bar}`} />
              <span className={`h-3 w-[62%] ${bar}`} />
              <span className={`h-5 w-[48%] ${bar}`} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
