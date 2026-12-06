"use client";

/**
 * REEA-1773 (Recovery Plan §3.4) — a product photo that can never leave an
 * empty white box behind.
 *
 * The media frame used to hand every retailer image straight to the browser.
 * A 404/403 from a retailer CDN left a blank frame with no fallback at all
 * (and the `/api/image` miss path answered a 1x1 glyph, which reads the same
 * way). This component owns the whole failure path:
 *
 *  - a proxied `/api/image?u=…` source goes through ProxyRetryImage, which
 *    retries a refusal wave and then renders the neutral category glyph;
 *  - a direct retailer URL renders an <img> that swaps to the same glyph on
 *    its first error event;
 *  - no source at all renders the glyph immediately.
 *
 * The glyph is chosen from the product's own title by ProductImageFallback, so
 * it is a neutral illustration, never a stock photo or an invented product.
 *
 * Hydration safety: `failed` starts false and only changes from an event
 * handler, so the served HTML and the hydration pass render the same <img>.
 */
import { useState } from "react";
import Image from "next/image";
import { isProxiedImageSrc } from "@/lib/image-proxy";
import ProxyRetryImage from "@/components/ProxyRetryImage";
import ProductImageFallback from "@/components/ProductImageFallback";

export default function SafeProductImage({
  src,
  alt,
  title,
  width,
  height,
  sizes,
  className,
  style,
}: {
  /** Already-resolved media URL (proxied or direct). Blank = glyph only. */
  src?: string;
  alt: string;
  /** The product's own title — drives the category illustration. */
  title: string;
  width: number;
  height: number;
  sizes?: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const [failed, setFailed] = useState(false);
  const glyph = <ProductImageFallback title={title} size={Math.max(width, height)} />;

  if (!src) return glyph;
  if (failed) return glyph;

  if (isProxiedImageSrc(src)) {
    return (
      <ProxyRetryImage
        src={src}
        alt={alt}
        width={width}
        height={height}
        className={className}
        style={style}
        fallback={glyph}
      />
    );
  }

  return (
    <Image
      src={src}
      alt={alt}
      width={width}
      height={height}
      sizes={sizes}
      unoptimized
      referrerPolicy="no-referrer"
      className={className}
      style={style}
      onError={() => setFailed(true)}
    />
  );
}
