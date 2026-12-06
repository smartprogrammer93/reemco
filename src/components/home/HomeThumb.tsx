"use client";

import { useState } from "react";

/**
 * A 52 px product thumb for the home trending rows.
 *
 * The committed category illustration is the fallback, so a dead retailer CDN
 * can never leave a broken icon or a white box (spec §4 "Missing image").
 * Hydration-safe: the initial source is a prop, and the swap only happens in
 * an error handler.
 */
export function HomeThumb({
  src,
  fallbackSrc,
  alt,
  size,
  className,
}: {
  src?: string;
  fallbackSrc: string;
  alt: string;
  size: number;
  className?: string;
}) {
  const [current, setCurrent] = useState(src ?? fallbackSrc);
  return (
    <img
      src={current}
      alt={alt}
      width={size}
      height={size}
      loading="lazy"
      decoding="async"
      onError={() => {
        if (current !== fallbackSrc) setCurrent(fallbackSrc);
      }}
      className={className}
    />
  );
}
