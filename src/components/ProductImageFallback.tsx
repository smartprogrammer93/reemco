import type { ReactNode } from "react";

/**
 * REEA-1773 (Recovery Plan §3.4/§5.1) — the neutral fallback a card, a drop row
 * or a product hero renders when there is no usable product photo. Never a
 * blank white box, never a broken-image icon, never an invented product shot.
 *
 * The illustration is picked deterministically from the product's own title
 * (EN and AR keywords), so a phone card shows a phone outline, a grocery row a
 * basket, and anything unrecognised the neutral shopping-bag mark. Pure in
 * (title) — no clock, no random value, no locale-dependent formatting — so SSR
 * and hydration always agree.
 */

type Glyph =
  | "phone"
  | "laptop"
  | "tv"
  | "appliance"
  | "audio"
  | "beauty"
  | "grocery"
  | "gaming"
  | "camera"
  | "default";

const RULES: { glyph: Glyph; words: string[] }[] = [
  { glyph: "phone", words: ["iphone", "phone", "galaxy s", "galaxy a", "pixel", "هاتف", "جوال", "ايفون", "آيفون"] },
  { glyph: "laptop", words: ["laptop", "macbook", "notebook", "ideapad", "thinkpad", "لابتوب", "حاسوب", "لابتوب"] },
  { glyph: "tv", words: ["tv", "television", "qled", "oled", "تلفاز", "تلفزيون", "شاشة"] },
  { glyph: "appliance", words: ["air fryer", "fryer", "washer", "washing", "fridge", "refrigerator", "microwave", "vacuum", "blender", "oven", "غسالة", "ثلاجة", "مقلاة", "فرن", "مكنسة", "خلاط"] },
  { glyph: "audio", words: ["headphone", "earbud", "airpods", "speaker", "soundbar", "سماعة", "سماعات", "مكبر"] },
  { glyph: "beauty", words: ["cream", "serum", "perfume", "shampoo", "lotion", "makeup", "lipstick", "كريم", "عطر", "شامبو", "مكياج"] },
  { glyph: "grocery", words: ["milk", "rice", "oil", "water", "coffee", "tea", "chocolate", "snack", "حليب", "أرز", "زيت", "قهوة", "شاي", "شوكولاتة"] },
  { glyph: "gaming", words: ["playstation", "xbox", "nintendo", "console", "controller", "بلايستيشن", "يد تحكم"] },
  { glyph: "camera", words: ["camera", "lens", "كاميرا", "عدسة"] },
];

export function categoryGlyphOf(title: string): Glyph {
  const t = (title ?? "").toLowerCase();
  for (const rule of RULES) {
    if (rule.words.some((w) => t.includes(w))) return rule.glyph;
  }
  return "default";
}

const PATHS: Record<Glyph, ReactNode> = {
  phone: (
    <>
      <rect x="7" y="2.5" width="10" height="19" rx="2.5" />
      <path d="M10.5 5.2h3M12 18.6h.01" />
    </>
  ),
  laptop: (
    <>
      <rect x="4" y="5" width="16" height="10.5" rx="1.5" />
      <path d="M2.5 18.5h19" />
    </>
  ),
  tv: (
    <>
      <rect x="3" y="4.5" width="18" height="12" rx="1.5" />
      <path d="M9 20h6M12 16.5V20" />
    </>
  ),
  appliance: (
    <>
      <rect x="5" y="3.5" width="14" height="17" rx="2" />
      <path d="M5 9h14M9 6.2h.01M9 12.5h.01" />
    </>
  ),
  audio: (
    <>
      <path d="M4 13v-1a8 8 0 0 1 16 0v1" />
      <rect x="3" y="13" width="4" height="7" rx="1.6" />
      <rect x="17" y="13" width="4" height="7" rx="1.6" />
    </>
  ),
  beauty: (
    <>
      <rect x="8" y="9" width="8" height="12" rx="2" />
      <path d="M10 9V5.5h4V9M12 3v2.5" />
    </>
  ),
  grocery: (
    <>
      <path d="M3.5 8.5h17l-1.6 11H5.1L3.5 8.5Z" />
      <path d="M8 8.5V6a4 4 0 0 1 8 0v2.5" />
    </>
  ),
  gaming: (
    <>
      <rect x="3" y="7" width="18" height="10" rx="4" />
      <path d="M7.5 12h2M8.5 11v2M16 11.2h.01M18 13.2h.01" />
    </>
  ),
  camera: (
    <>
      <rect x="3" y="6.5" width="18" height="12" rx="2" />
      <circle cx="12" cy="12.5" r="3.2" />
      <path d="M8 6.5l1.4-2h5.2l1.4 2" />
    </>
  ),
  default: (
    <>
      <path d="M4 7.5h16l-1.5 12.5H5.5L4 7.5Z" />
      <path d="M9 7.5V6a3 3 0 0 1 6 0v1.5" />
    </>
  ),
};

export default function ProductImageFallback({
  title,
  size = 64,
  className,
  ariaHidden = true,
}: {
  /** The product's own title — the only input the illustration choice reads. */
  title: string;
  size?: number;
  className?: string;
  /** Decorative by default; the card's title already names the product. */
  ariaHidden?: boolean;
}) {
  const glyph = categoryGlyphOf(title);
  return (
    <span
      className={className ? `rc-media-glyph ${className}` : "rc-media-glyph"}
      data-image-fallback={glyph}
      aria-hidden={ariaHidden ? true : undefined}
      // REEA-1773 — never overflow the media frame: the illustration is capped
      // to its container (the PDP frame is 112–280 px, not the 320 px nominal
      // hero size), so it can never be clipped into a broken-looking shape.
      style={{ width: size, height: size, maxWidth: "100%", maxHeight: "100%" }}
    >
      <svg viewBox="0 0 24 24" width="55%" height="55%" fill="none" stroke="currentColor" strokeWidth={1.3} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
        {PATHS[glyph]}
      </svg>
    </span>
  );
}
