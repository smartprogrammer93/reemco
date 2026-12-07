"use client";

import { useState } from "react";
import { categoryArtOf } from "@/lib/category-art";
import type { Locale } from "@/lib/i18n";

export interface GalleryShot {
  /** Same-origin stored rendition or the retailer's source URL. */
  src: string;
  /** Retailer label for the "Photo via" credit. */
  retailer: string;
  /** True when the src is our stored WebP rendition. */
  stored: boolean;
}

/**
 * Product gallery — 4:3 main image plus four 64 px thumbnails, matching the
 * design spec (`docs/design/screens.md` §Screen 3).
 *
 * The first shot is the retailer image the catalog stored first. A missing or
 * broken shot falls back to the committed category illustration, never a white
 * box; the credit line names the retailer whose photo is showing. Selection is
 * local state only, so SSR and hydration render the same first image.
 */
export function CatalogGallery({
  locale,
  title,
  shots,
  fallbackSrc,
}: {
  locale: Locale;
  title: string;
  shots: GalleryShot[];
  fallbackSrc?: string;
}) {
  const [active, setActive] = useState(0);
  const [broken, setBroken] = useState<Record<number, boolean>>({});
  const t = locale === "ar" ? { via: "الصورة من", thumb: "اعرض الصورة" } : { via: "Photo via", thumb: "Show image" };
  const fallback = fallbackSrc ?? categoryArtOf(title);
  const current = shots[active];
  const src = current && !broken[active] ? current.src : fallback;

  return (
    <section className="flex flex-col gap-3" aria-label={title}>
      <div className="relative h-[200px] w-full overflow-hidden rounded-lg border border-line bg-white lg:h-auto lg:aspect-[4/3]">
        <img
          src={src}
          alt={`${title} — product image`}
          fetchPriority="high"
          className="absolute inset-0 h-full w-full object-contain p-4"
          onError={() => setBroken((prev) => ({ ...prev, [active]: true }))}
        />
      </div>
      {current ? (
        <p className="text-[11.5px] text-ink-subtle">
          {t.via} <bdi>{current.retailer}</bdi>
        </p>
      ) : null}
      {shots.length > 1 ? (
        <ul className="flex gap-2" aria-label={title}>
          {shots.slice(0, 4).map((shot, index) => (
            <li key={`${shot.src}-${index}`}>
              <button
                type="button"
                aria-label={`${t.thumb} ${index + 1}`}
                aria-pressed={index === active}
                onClick={() => setActive(index)}
                className={`relative h-16 w-16 overflow-hidden rounded-sm border bg-white ${
                  index === active ? "border-brand-700 ring-1 ring-brand-700" : "border-line"
                }`}
              >
                <img
                  src={broken[index] ? fallback : shot.src}
                  alt=""
                  loading="lazy"
                  className="absolute inset-0 h-full w-full object-contain p-1"
                  onError={() => setBroken((prev) => ({ ...prev, [index]: true }))}
                />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
