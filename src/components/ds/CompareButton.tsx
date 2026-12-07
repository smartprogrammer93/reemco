"use client";

import { useShopperLists } from "@/components/shopper/useShopperLists";
import { fillCopy, shopperCopy } from "@/lib/shopper-copy";
import { MAX_COMPARE, type SavedProduct } from "@/lib/shopper-list";
import type { Locale } from "./format";

/**
 * CompareButton — adds one product to the side-by-side table.
 *
 * The table has four columns (plan §5.3 item 6), so the control has three
 * states: add, added (press again to remove) and full (a fifth add is
 * refused with a reason, never silently dropped). 44 px target, `aria-pressed`
 * for the added state, and the full state is announced through the disabled
 * button's own label so the shopper is never left guessing.
 */
export function CompareButton({
  locale,
  item,
  className = "",
}: {
  locale: Locale;
  item: SavedProduct;
  className?: string;
}) {
  const t = shopperCopy(locale);
  const { lists, toggle } = useShopperLists();
  const added = lists.compare.some((entry) => entry.id === item.id);
  const full = !added && lists.compare.length >= MAX_COMPARE;

  const label = added
    ? fillCopy(t.compareRemoveAria, { x: item.title })
    : fillCopy(t.compareAria, { x: item.title });

  return (
    <button
      type="button"
      onClick={() => toggle("compare", item)}
      aria-pressed={added}
      aria-label={label}
      title={full ? fillCopy(t.compareFullHint, { n: MAX_COMPARE }) : undefined}
      disabled={full}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-md border px-4 text-[13px] font-semibold transition-colors duration-[120ms] ${
        added
          ? "border-brand-600 bg-brand-50 text-brand-700 dark:bg-brand-950 dark:text-brand-200"
          : full
            ? "cursor-not-allowed border-line bg-surface-sunken text-ink-subtle"
            : "border-line-strong bg-surface text-ink hover:border-primary hover:text-primary"
      } ${className}`}
    >
      {added ? (
        <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={2}>
          <path d="m3 8.5 3.2 3L13 4.5" />
        </svg>
      ) : (
        <svg viewBox="0 0 16 16" width={16} height={16} aria-hidden="true" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round">
          <path d="M8 3v10M3 8h10" />
        </svg>
      )}
      {added ? t.compareAdded : full ? t.compareFull : t.compareAdd}
    </button>
  );
}

/** The count-aware link to the compare table, shown once something is added. */
export function CompareLink({ locale }: { locale: Locale }) {
  const t = shopperCopy(locale);
  const { lists } = useShopperLists();
  const count = lists.compare.length;
  if (count === 0) return null;
  return (
    <a
      href={locale === "ar" ? "/ar/compare" : "/compare"}
      className="inline-flex min-h-11 items-center gap-1 px-1 text-[13px] font-semibold text-primary underline-offset-4 hover:underline"
    >
      {fillCopy(t.compareOpen, { n: count })}
    </a>
  );
}
