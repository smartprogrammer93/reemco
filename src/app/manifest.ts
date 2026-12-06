import type { MetadataRoute } from "next";

/**
 * Web app manifest. The icons are generated from the brand mark (see
 * docs/design/brand.md and docs/design/mockups/chrome/build.mjs); the
 * maskable pair carries the glyph inside the 80 % safe zone.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Reemco — Kuwait price comparison",
    short_name: "Reemco",
    description:
      "Compare prices from Kuwait stores in English and Arabic. Real photos, the total price with delivery, warranty type and price history.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#fbfaf7",
    theme_color: "#0f5f56",
    lang: "en",
    dir: "ltr",
    categories: ["shopping", "utilities"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-192.png", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
