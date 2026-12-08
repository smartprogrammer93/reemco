import { Skeleton } from "@/components/ds/Skeleton";
import type { Locale } from "@/components/ds/format";

/**
 * Results loading state: the fixed header is already painted above this, and
 * the skeleton mirrors the final card dimensions exactly (1:1 plate, two-line
 * title, price bar, store line) so the grid cannot shift when the catalogue
 * answer lands. No spinner.
 */
export function ResultsSkeleton({ locale }: { locale: Locale }) {
  const message = locale === "ar" ? "جارٍ تحميل المنتجات…" : "Loading products…";
  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start lg:gap-6">
      <div className="hidden lg:block lg:w-[230px] lg:shrink-0">
        <div className="flex flex-col gap-3 rounded-lg border border-line bg-surface p-4 shadow-e1">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex flex-col gap-2" aria-hidden>
              <span className="h-3 w-[52%] rounded-sm bg-surface-sunken" />
              <span className="h-3 w-[84%] rounded-sm bg-surface-sunken" />
              <span className="h-3 w-[68%] rounded-sm bg-surface-sunken" />
            </div>
          ))}
        </div>
      </div>
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] text-ink-subtle">{message}</p>
        <div className="mt-2">
          <Skeleton locale={locale} variant="card" count={8} plateSrc="/design/categories/home.svg" />
        </div>
      </div>
    </div>
  );
}
