/**
 * The committed category illustration for a product title.
 *
 * Extracted from the results view module so a small client surface (the
 * wishlist and compare pages) can resolve the same fallback art without
 * pulling the whole results data path into its bundle. Pure in (title): no
 * clock, no random value, no locale formatter.
 */
import { categoryGlyphOf } from "@/components/ProductImageFallback";

const CATEGORY_ART: Record<string, string> = {
  phone: "/design/categories/phones.svg",
  laptop: "/design/categories/laptops.svg",
  tv: "/design/categories/tv.svg",
  appliance: "/design/categories/appliances.svg",
  audio: "/design/categories/audio.svg",
  beauty: "/design/categories/beauty.svg",
  grocery: "/design/categories/grocery.svg",
  gaming: "/design/categories/gaming.svg",
  camera: "/design/categories/home.svg",
  default: "/design/categories/home.svg",
};

/** The committed category illustration for a product title. Never a white box. */
export function categoryArtOf(title: string): string {
  return CATEGORY_ART[categoryGlyphOf(title)] ?? CATEGORY_ART.default;
}
