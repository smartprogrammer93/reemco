import type { Locale } from "./format";

export interface ActiveFilterChip {
  /** Unique key for the chip (facet id + value). */
  key: string;
  /** The facet option's label ("Apple", "Under KD 50"). */
  label: string;
  /** The same page with this one filter removed. */
  href: string;
}

/**
 * The applied-filter row (plan D3.3 item 4): one removable chip per active
 * facet value, plus "Clear all". Every chip is a link to the same results page
 * without that value, so it works without JS, survives Back and is shareable.
 *
 * Rendered below the Filters/Sort bar on phones; the desktop facet rail
 * already shows which options are on.
 */
export function ActiveFilterChips({
  locale,
  chips,
  clearHref,
}: {
  locale: Locale;
  chips: ActiveFilterChip[];
  clearHref: string;
}) {
  if (chips.length === 0) return null;
  const t =
    locale === "ar"
      ? { remove: "أزل الفلتر", clear: "مسح الكل", label: "الفلاتر المطبقة" }
      : { remove: "Remove filter", clear: "Clear all", label: "Applied filters" };
  return (
    <div className="flex items-center gap-1.5" aria-label={t.label}>
      <ul className="flex min-w-0 list-none items-center gap-1.5 overflow-x-auto p-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
        {chips.map((chip) => (
          <li key={chip.key} className="shrink-0">
            <a
              href={chip.href}
              className="flex min-h-11 max-w-[180px] items-center gap-1.5 rounded-pill border border-line-strong bg-surface px-3 text-[12px] font-semibold text-ink"
              aria-label={`${t.remove} ${chip.label}`}
            >
              <bdi className="truncate">{chip.label}</bdi>
              <span aria-hidden className="text-ink-subtle">
                ×
              </span>
            </a>
          </li>
        ))}
      </ul>
      <a
        href={clearHref}
        className="shrink-0 px-2 text-[12px] font-semibold text-primary underline-offset-4 hover:underline"
      >
        {t.clear}
      </a>
    </div>
  );
}
