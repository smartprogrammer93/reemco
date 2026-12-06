/**
 * P1.6 — the stored-image URL contract (Recovery Plan §3.4).
 *
 * Kept in its own module because it is imported by BOTH sides of the
 * pipeline: the ingest worker (which writes the files, via store.ts) and the
 * app (which resolves a shopper-visible photo to its stored rendition, via
 * resolve.ts). The app must not pull `sharp` into the standalone bundle, so
 * nothing sharp-specific lives here.
 */

/** The rendition widths the image worker produces. */
export const IMAGE_WIDTHS = [160, 320, 640] as const;
export type ImageWidth = (typeof IMAGE_WIDTHS)[number];

/** The width a results card renders; the largest a card ever needs. */
export const CARD_IMAGE_WIDTH: ImageWidth = 320;

export function renditionFileName(sha: string, width: number): string {
  return `${sha}-${width}.webp`;
}

/** The public path a shopper's browser requests; Caddy serves it from the volume. */
export function renditionUrl(sha: string, width: number): string {
  return `/img/${renditionFileName(sha, width)}`;
}

/** True when a media URL is already one of our stored renditions. */
export function isStoredImageUrl(src: string | null | undefined): boolean {
  return typeof src === "string" && src.startsWith("/img/");
}
