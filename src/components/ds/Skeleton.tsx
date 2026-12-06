import type { Locale } from "./format";

const bar = "rounded-sm bg-surface-sunken animate-shimmer bg-[linear-gradient(90deg,var(--color-surface-sunken)_0%,var(--color-sand-100)_40%,var(--color-surface-sunken)_80%)] bg-[length:400%_100%] dark:bg-[linear-gradient(90deg,var(--color-surface-raised)_0%,var(--color-line)_40%,var(--color-surface-raised)_80%)]";

/**
 * Skeleton — results/PDP/category loading.
 * The shapes match the final card exactly (1:1 plate, 2-line title, price bar)
 * so content replacing it cannot shift layout. Screen readers hear one loading
 * message, not one per placeholder.
 */
export function Skeleton({
  locale,
  variant = "card",
  count = 2,
}: {
  locale: Locale;
  variant?: "card" | "row";
  count?: number;
}) {
  const message = locale === "ar" ? "جارٍ تحميل العروض…" : "Loading offers…";
  return (
    <div aria-busy="true" aria-live="polite">
      <span className="sr-only">{message}</span>
      <div className={variant === "card" ? "grid grid-cols-2 gap-3 md:grid-cols-4 md:gap-5" : "flex flex-col gap-3"}>
        {Array.from({ length: count }).map((_, i) =>
          variant === "card" ? (
            <div key={i} className="flex flex-col overflow-hidden rounded-lg border border-line bg-surface shadow-e1" aria-hidden>
              <div className={`aspect-square w-full ${bar}`} />
              <div className="flex flex-col gap-2 px-2.5 pb-3 pt-2.5">
                <span className={`h-3 w-[88%] ${bar}`} />
                <span className={`h-3 w-[62%] ${bar}`} />
                <span className={`h-[18px] w-[44%] ${bar}`} />
                <span className={`h-3 w-[72%] ${bar}`} />
              </div>
            </div>
          ) : (
            <div key={i} className="grid gap-3 rounded-lg border border-line bg-surface p-3.5 md:grid-cols-[1.05fr_.55fr_.95fr_auto]" aria-hidden>
              <span className={`h-10 w-24 ${bar}`} />
              <span className={`h-5 w-28 ${bar}`} />
              <span className={`h-5 w-full ${bar}`} />
              <span className={`h-9 w-24 ${bar}`} />
            </div>
          ),
        )}
      </div>
    </div>
  );
}
