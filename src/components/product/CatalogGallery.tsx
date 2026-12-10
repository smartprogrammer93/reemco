"use client";

import { useEffect, useRef, useState } from "react";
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
 * Product gallery.
 *
 * Phone (< 768 px): a 290 px swipeable strip with scroll-snap and position
 * dots, the way a shopping app opens a product. Desktop keeps the design
 * spec's 4:3 main image with four 64 px thumbnails.
 *
 * The strip is ONE scroll container for both layouts: a thumbnail or a dot
 * calls `scrollIntoView`, so nothing computes `scrollLeft` by hand — that
 * value is negative in Chrome under RTL and differs between engines. The
 * active position comes from an IntersectionObserver on the slides, so it is
 * correct in both directions without arithmetic. Selection is local state, so
 * SSR and hydration paint the first image.
 *
 * A missing or broken shot falls back to the committed category illustration,
 * never a white box; the credit line names the retailer whose photo is showing.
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
  const scrollerRef = useRef<HTMLDivElement>(null);
  const slideRefs = useRef<Array<HTMLDivElement | null>>([]);
  const t =
    locale === "ar"
      ? { via: "الصورة من", thumb: "اعرض الصورة", dot: "اذهب إلى الصورة", swipe: "اسحب لعرض المزيد" }
      : { via: "Photo via", thumb: "Show image", dot: "Go to image", swipe: "Swipe for more photos" };
  const fallback = fallbackSrc ?? categoryArtOf(title);

  useEffect(() => {
    const root = scrollerRef.current;
    if (!root || shots.length < 2 || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting || entry.intersectionRatio < 0.6) continue;
          const index = Number((entry.target as HTMLElement).dataset.slide);
          if (Number.isInteger(index) && index >= 0) setActive(index);
        }
      },
      { root, threshold: [0.6] },
    );
    for (const slide of slideRefs.current) if (slide) observer.observe(slide);
    return () => observer.disconnect();
  }, [shots.length]);

  // An image that failed before hydration cannot replay its error event, so a
  // broken shot would keep its empty box. The slide's ref checks the mounted
  // image for that already-failed state and swaps in the category
  // illustration. (A ref, not an effect: setState there is a commit-time
  // update, not a cascading render.)
  const checkFailed = (el: HTMLImageElement | null, index: number) => {
    if (!el || !el.complete || el.naturalWidth > 0) return;
    setBroken((prev) => (prev[index] ? prev : { ...prev, [index]: true }));
  };

  const show = (index: number) => {
    slideRefs.current[index]?.scrollIntoView({
      behavior: "smooth",
      inline: "center",
      block: "nearest",
    });
    setActive(index);
  };

  const current = shots[active];
  const dots = shots.length <= 8 ? shots : shots.slice(0, 8);

  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <div className="relative">
        <div
          ref={scrollerRef}
          tabIndex={0}
          role="region"
          aria-label={shots.length > 1 ? t.swipe : title}
          className="flex h-[280px] w-full snap-x snap-mandatory gap-0 overflow-x-auto overflow-y-hidden rounded-lg border border-line bg-white [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:aspect-[4/3] md:h-auto"
        >
        {shots.length === 0 ? (
          <div className="relative h-full w-full shrink-0 snap-center">
            <img
              src={fallback}
              alt={`${title} — product image`}
              fetchPriority="high"
              className="absolute inset-0 h-full w-full object-contain p-4"
            />
          </div>
        ) : (
          shots.map((shot, index) => (
            <div
              key={`${shot.src}-${index}`}
              data-slide={index}
              ref={(el) => {
                slideRefs.current[index] = el;
              }}
              className="relative h-full w-full shrink-0 snap-center"
            >
              {/* The category illustration paints under the photo, so a photo
                  that 404s (or is still in flight) never leaves an empty box
                  and the first screen has a contentful paint from the start. */}
              {index === 0 ? (
                <img
                  src={fallback}
                  alt=""
                  aria-hidden
                  fetchPriority="high"
                  className="absolute inset-0 h-full w-full object-contain p-4"
                />
              ) : null}
              <img
                ref={(el) => checkFailed(el, index)}
                src={broken[index] && index > 0 ? fallback : shot.src}
                alt={`${title} — product image ${index + 1}`}
                fetchPriority={index === 0 ? "high" : "auto"}
                loading={index === 0 ? "eager" : "lazy"}
                className={`absolute inset-0 h-full w-full object-contain p-4 ${
                  broken[index] && index === 0 ? "opacity-0" : ""
                }`}
                onError={() => setBroken((prev) => ({ ...prev, [index]: true }))}
              />
            </div>
          ))
        )}
        </div>
        {current ? (
          <span className="absolute start-2 top-2 rounded-pill bg-surface/90 px-2 py-1 text-[10.5px] text-ink-muted md:hidden">
            {t.via} <bdi>{current.retailer}</bdi>
          </span>
        ) : null}
        {/* Position dots overlay the photo's bottom edge, the way a shopping
            app shows them, so they cost no vertical space on a phone. */}
        {shots.length > 1 ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center md:hidden">
            <div className="pointer-events-auto flex items-center gap-0.5 rounded-pill bg-surface/90 px-1.5 py-1 shadow-e1">
              {dots.map((_, index) => (
                <button
                  key={index}
                  type="button"
                  aria-label={`${t.dot} ${index + 1}`}
                  aria-pressed={index === active}
                  onClick={() => show(index)}
                  className="flex h-6 w-6 items-center justify-center"
                >
                  <span
                    aria-hidden
                    className={`block rounded-pill transition-[width] ${
                      index === active ? "h-2 w-4 bg-primary" : "h-2 w-2 bg-line-strong"
                    }`}
                  />
                </button>
              ))}
              {shots.length > dots.length ? (
                <span className="numeric ms-1 text-[11px] text-ink-subtle">
                  {active + 1}/{shots.length}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
      {current ? (
        <p className="hidden text-[11.5px] text-ink-subtle md:block">
          {t.via} <bdi>{current.retailer}</bdi>
        </p>
      ) : null}
      {shots.length > 1 ? (
        <ul className="hidden gap-2 md:flex" aria-label={title}>
          {shots.slice(0, 4).map((shot, index) => (
            <li key={`${shot.src}-thumb-${index}`}>
              <button
                type="button"
                aria-label={`${t.thumb} ${index + 1}`}
                aria-pressed={index === active}
                onClick={() => show(index)}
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
