import { DepartmentArt } from "./DepartmentArt";

/**
 * DepartmentTile — the home grid tile (departments plan D2/D3, the illustrated
 * Talabat-style major-section grid, our own art and tokens).
 *
 * One link. The art fills most of the tile; the label and badge sit in FIXED
 * slots, so a one-line and a two-line label share the same baseline and a tile
 * with a badge is exactly as tall as one without. The badge is a real catalog
 * number passed in from the server (or the Deals tile's validated drop); the
 * slot is reserved even when there is nothing to say, so the grid never jumps.
 */
export function DepartmentTile({
  href,
  label,
  symbol,
  badge,
  tone = "brand",
}: {
  href: string;
  label: string;
  /** Sprite symbol id (`dept-art-<department>`), from the committed art. */
  symbol: string;
  badge?: string;
  tone?: "brand" | "accent";
}) {
  return (
    <a
      href={href}
      data-tile={symbol}
      className="group flex h-full flex-col items-center rounded-xl border border-line bg-surface px-2 pb-2 pt-3 text-center shadow-e1 transition-[border-color,box-shadow,transform] duration-150 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-e2 focus-visible:border-brand-600 md:px-3 md:pb-3 md:pt-4"
    >
      <span className="flex h-[96px] w-full items-center justify-center md:h-[112px]">
        <DepartmentArt symbol={symbol} className="h-[96px] w-[96px] md:h-[112px] md:w-[112px]" />
      </span>
      {/* Fixed two-line label slot: the first line's baseline is the same for
          every tile, whether the label is one line or two. */}
      <span className="mt-1 flex h-[2.5rem] w-full items-start justify-center overflow-hidden text-[12px] font-semibold leading-[1.25] text-ink md:h-[2.75rem] md:text-[13.5px]">
        <span className="line-clamp-2" data-tile-label>
          <bdi>{label}</bdi>
        </span>
      </span>
      {/* Fixed badge slot: a tile without a badge keeps the same height. */}
      <span className="mt-1 flex h-[1.25rem] w-full items-center justify-center md:h-[1.5rem]">
        {badge ? (
          <span
            className={`numeric inline-flex min-h-5 items-center whitespace-nowrap rounded-pill px-2 text-[10.5px] font-semibold md:text-[11px] ${
              tone === "accent"
                ? "bg-accent-50 text-accent-700"
                : "bg-surface-sunken text-ink-muted"
            }`}
          >
            <bdi>{badge}</bdi>
          </span>
        ) : null}
      </span>
    </a>
  );
}
