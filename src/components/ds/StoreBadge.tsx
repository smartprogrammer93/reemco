import { monogram, type Locale } from "./format";

export type StoreBadgeSize = "compact" | "wordmark";

/**
 * StoreBadge — Kuwaiti retailer identity.
 * A committed retailer mark replaces the neutral tile inside the same box; a
 * retailer without a mark gets a monogram tile, never a blank space.
 */
export function StoreBadge({
  name,
  markSrc,
  rating,
  locale,
  size = "compact",
  href,
}: {
  name: string;
  markSrc?: string;
  rating?: number;
  locale: Locale;
  size?: StoreBadgeSize;
  href?: string;
}) {
  const starLabel = rating !== undefined ? `${rating.toFixed(1)} / 5` : null;

  const mark =
    size === "wordmark" ? (
      <span className="flex h-10 w-24 items-center justify-center rounded-sm bg-sand-100 px-2 dark:bg-surface-sunken">
        {markSrc ? (
          <img src={markSrc} alt="" className="h-9 w-[132px] max-w-full object-contain dark:invert" />
        ) : (
          <span className="numeric text-[13px] font-semibold text-ink-muted">
            {monogram(name)}
          </span>
        )}
      </span>
    ) : (
      // Compact 24 px tile: the committed marks are 132x36 wordmarks, which are
      // illegible at 16 px, so compact uses the neutral monogram (never blank).
      <span
        aria-hidden
        className="flex h-6 w-6 shrink-0 items-center justify-center rounded-sm bg-sand-100 text-[10px] font-semibold text-ink-muted dark:bg-surface-sunken"
      >
        {monogram(name)}
      </span>
    );

  const body = (
    <span className="inline-flex min-w-0 items-center gap-2">
      {mark}
      <span className="truncate text-[12px] font-semibold text-ink">{name}</span>
      {starLabel && (
        <span className="inline-flex shrink-0 items-center gap-0.5 text-[10.5px] text-ink-muted">
          <span aria-hidden className="text-accent-500">
            ★
          </span>
          <span className="numeric">{starLabel}</span>
        </span>
      )}
    </span>
  );

  return href ? (
    <a href={href} className="inline-flex rounded-sm hover:text-primary">
      {body}
    </a>
  ) : (
    body
  );
}

/** Three 20 px store marks for a product card; empty slots are omitted.
 *  A committed retailer mark is cropped to its glyph (the wordmark is
 *  illegible at 20 px); a store without one keeps its monogram, never blank. */
export function StoreMarkStrip({
  stores,
}: {
  stores: { name: string; markSrc?: string }[];
}) {
  return (
    <span className="inline-flex items-center gap-1">
      {stores.slice(0, 3).map((store) => (
        <span
          key={store.name}
          className="flex h-5 w-5 items-center justify-center overflow-hidden rounded-sm bg-sand-100 text-[9px] font-semibold text-ink-muted dark:bg-surface-sunken"
          aria-label={store.name}
          title={store.name}
        >
          {store.markSrc ? (
            // The committed marks are 132x36 wordmarks: the glyph sits in the
            // first ~30 units and the retailer name starts after it. A 17 px
            // window (of the 20 px tile) crops to the glyph only, so the
            // mark renders at ~15 px with no sliver of the wordmark trailing.
            <img
              src={store.markSrc}
              alt=""
              loading="lazy"
              className="h-5 w-[17px] max-w-none object-cover object-left dark:invert"
            />
          ) : (
            monogram(store.name)
          )}
        </span>
      ))}
    </span>
  );
}
