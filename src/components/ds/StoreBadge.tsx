import { monogram, type Locale } from "./format";

export type StoreBadgeSize = "compact" | "tile" | "wordmark";

/**
 * StoreBadge — Kuwaiti retailer identity.
 * A committed retailer mark replaces the neutral tile inside the same box; a
 * retailer without a mark gets a monogram tile, never a blank space.
 */
export function StoreBadge({
  name,
  markSrc,
  tileSrc,
  rating,
  locale,
  size = "compact",
  showName = true,
  href,
}: {
  name: string;
  markSrc?: string;
  /** The committed 128 px square tile (REEA T6); used for the small slots. */
  tileSrc?: string;
  rating?: number;
  locale: Locale;
  size?: StoreBadgeSize;
  /** False renders the mark alone (a compact offer row already names the store). */
  showName?: boolean;
  href?: string;
}) {
  const starLabel = rating !== undefined ? `${rating.toFixed(1)} / 5` : null;

  const mark =
    size === "wordmark" ? (
      <span className="flex h-10 w-24 items-center justify-center rounded-sm bg-sand-100 px-2 dark:bg-surface-sunken">
        {markSrc ? (
          <img src={markSrc} alt="" className="h-9 w-[132px] max-w-full object-contain dark:invert" />
        ) : tileSrc ? (
          // A store without a wordmark still has its published square tile:
          // show the mark instead of a two-letter monogram.
          <img src={tileSrc} alt="" className="h-10 w-10 object-contain" />
        ) : (
          <span className="numeric text-[13px] font-semibold text-ink-muted">
            {monogram(name)}
          </span>
        )}
      </span>
    ) : (
      // Small slots take the committed square tile (REEA T6). A store with no
      // tile keeps the neutral monogram tile, never a blank space. The
      // wordmark files are 132x36 and illegible below ~24 px, so they are not
      // used here.
      <span
        aria-hidden
        className={`flex shrink-0 items-center justify-center overflow-hidden rounded-sm bg-sand-100 dark:bg-surface-sunken ${
          size === "tile" ? "h-8 w-8" : "h-6 w-6"
        }`}
      >
        {tileSrc ? (
          <img
            src={tileSrc}
            alt=""
            loading="lazy"
            className="h-full w-full object-contain"
          />
        ) : (
          <span className={`numeric font-semibold text-ink-muted ${size === "tile" ? "text-[13px]" : "text-[10px]"}`}>
            {monogram(name)}
          </span>
        )}
      </span>
    );

  const body = (
    <span className="inline-flex min-w-0 items-center gap-2">
      {mark}
      {showName ? <span className="truncate text-[12px] font-semibold text-ink">{name}</span> : null}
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
