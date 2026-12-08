import { formatInt, type Locale } from "./format";

/**
 * CategoryTile — home category grid.
 * Art is the committed category illustration (also the product-image
 * fallback): no emoji, no stock photo, never cropped. Single link.
 *
 * `compact` is the 375 px rail form the board asked for: the same tile, small
 * enough that a deal card reaches the first screen. At md it returns to the
 * full 1440 tile, so the two breakpoints share one component.
 */
export function CategoryTile({
  locale,
  href,
  label,
  count,
  illustrationSrc,
  compact = false,
}: {
  locale: Locale;
  href: string;
  label: string;
  /**
   * Products in this category. Omitted until the catalog can supply a real
   * number: the tile then renders no count line rather than inventing one
   * (docs/specs/home.md §2).
   */
  count?: number;
  illustrationSrc: string;
  compact?: boolean;
}) {
  const countLabel =
    count === undefined
      ? null
      : locale === "ar"
        ? `${count} منتجًا`
        : `${formatInt(count)} products`;
  return (
    <a
      href={href}
      className={`flex flex-col items-center justify-center rounded-lg border border-line bg-surface text-center shadow-e1 transition-[border-color,box-shadow] duration-[120ms] hover:border-line-strong hover:shadow-e2 ${
        compact
          ? "min-h-[88px] gap-1 px-2 pb-1.5 pt-1.5 md:min-h-[220px] md:gap-2 md:px-3.5 md:pb-3 md:pt-3.5"
          : "min-h-[176px] gap-2 px-2.5 pb-3 pt-3.5 md:min-h-[220px] md:px-3.5"
      }`}
    >
      <span
        className={`flex items-center justify-center bg-brand-50 ${
          compact
            ? "h-10 w-10 rounded-[16px] md:h-[120px] md:w-[120px] md:rounded-[30px]"
            : "h-[88px] w-[88px] rounded-[22px] md:h-[120px] md:w-[120px] md:rounded-[30px]"
        }`}
      >
        <img
          src={illustrationSrc}
          alt=""
          loading="lazy"
          className={`object-contain ${compact ? "h-7 w-7 md:h-[88px] md:w-[88px]" : "h-[64px] w-[64px] md:h-[88px] md:w-[88px]"}`}
        />
      </span>
      <span
        className={`font-semibold leading-tight text-ink ${compact ? "text-[11px] md:text-[15px]" : "text-[13.5px] md:text-[15px]"}`}
      >
        {label}
      </span>
      {count !== undefined ? (
        <span className="numeric text-[11.5px] text-ink-subtle">{countLabel}</span>
      ) : null}
      <svg
        viewBox="0 0 16 16"
        width="14"
        height="14"
        aria-hidden
        fill="none"
        stroke="currentColor"
        strokeWidth="1.8"
        className="hidden text-ink-subtle md:block rtl:-scale-x-100"
      >
        <path d="m6 3 5 5-5 5" />
      </svg>
    </a>
  );
}
