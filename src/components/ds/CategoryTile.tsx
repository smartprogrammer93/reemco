import { formatInt, type Locale } from "./format";

/**
 * CategoryTile — home category grid.
 * Art is the committed category illustration (also the product-image
 * fallback): no emoji, no stock photo, never cropped. Single link.
 */
export function CategoryTile({
  locale,
  href,
  label,
  count,
  illustrationSrc,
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
      className="flex min-h-[176px] flex-col items-center justify-center gap-2 rounded-lg border border-line bg-surface px-2.5 pb-3 pt-3.5 text-center shadow-e1 transition-[border-color,box-shadow] duration-[120ms] hover:border-line-strong hover:shadow-e2 md:min-h-[220px] md:px-3.5"
    >
      <span className="flex h-[88px] w-[88px] items-center justify-center rounded-[22px] bg-brand-50 md:h-[120px] md:w-[120px] md:rounded-[30px]">
        <img src={illustrationSrc} alt="" className="h-[64px] w-[64px] object-contain md:h-[88px] md:w-[88px]" />
      </span>
      <span className="text-[13.5px] font-semibold leading-tight text-ink md:text-[15px]">{label}</span>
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
