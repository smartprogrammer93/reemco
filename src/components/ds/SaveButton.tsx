"use client";

import { useShopperLists } from "@/components/shopper/useShopperLists";
import { shopperCopy, fillCopy } from "@/lib/shopper-copy";
import type { SavedProduct } from "@/lib/shopper-list";
import type { Locale } from "./format";

/**
 * SaveButton — the wishlist control.
 *
 * Design system §1 (ProductCard anatomy): the card's save button sits at
 * top-inline-end 6, is a 32 × 32 white 92 % pill with a 17 px heart that turns
 * saffron when saved. The *tap target* is 44 px: the button is 44 × 44 and the
 * visible pill is centred inside it, so the pill's edge lands exactly 6 px from
 * the card corner while the hit area still meets the mobile minimum.
 *
 * It is a separate button beside the card's one link — never nested inside the
 * anchor — and carries `aria-pressed`, so a screen reader announces the saved
 * state instead of a decorative heart.
 *
 * Hydration: the store's server snapshot is empty, so the server paints the
 * unsaved outline and React swaps in the device state after hydration. No
 * storage read happens in render on the server.
 */
export function SaveButton({
  locale,
  item,
  variant = "overlay",
  className = "",
}: {
  locale: Locale;
  item: SavedProduct;
  /** `overlay` is the card pill; `inline` is the PDP action row. */
  variant?: "overlay" | "inline";
  className?: string;
}) {
  const t = shopperCopy(locale);
  const { lists, toggle } = useShopperLists();
  const saved = lists.wishlist.some((entry) => entry.id === item.id);
  const label = saved
    ? fillCopy(t.unsaveAria, { x: item.title })
    : fillCopy(t.saveAria, { x: item.title });

  const heart = (
    <svg
      viewBox="0 0 24 24"
      width={variant === "overlay" ? 17 : 18}
      height={variant === "overlay" ? 17 : 18}
      aria-hidden="true"
      fill={saved ? "currentColor" : "none"}
      stroke="currentColor"
      strokeWidth={saved ? 0 : 1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M12 20.3 4.9 13.5a4.4 4.4 0 0 1 0-6.3 4.5 4.5 0 0 1 6.3 0l.8.8.8-.8a4.5 4.5 0 0 1 6.3 0 4.4 4.4 0 0 1 0 6.3Z" />
    </svg>
  );

  if (variant === "overlay") {
    return (
      <button
        type="button"
        onClick={() => toggle("wishlist", item)}
        aria-pressed={saved}
        aria-label={label}
        title={saved ? t.saved : t.save}
        className={`group inline-flex h-11 w-11 items-center justify-center rounded-pill focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary ${className}`}
      >
        <span
          className={`flex h-8 w-8 items-center justify-center rounded-pill bg-white/92 shadow-e1 transition-colors duration-[120ms] ${
            saved ? "text-accent-500" : "text-sand-500 group-hover:text-ink-muted"
          }`}
        >
          {heart}
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      onClick={() => toggle("wishlist", item)}
      aria-pressed={saved}
      aria-label={label}
      className={`inline-flex min-h-11 items-center justify-center gap-2 rounded-md border px-4 text-[13px] font-semibold transition-colors duration-[120ms] ${
        saved
          ? "border-accent-500 bg-accent-50 text-accent-ink dark:bg-accent-900/30 dark:text-accent-300"
          : "border-line-strong bg-surface text-ink hover:border-primary hover:text-primary"
      } ${className}`}
    >
      {heart}
      {saved ? t.saved : t.save}
    </button>
  );
}
