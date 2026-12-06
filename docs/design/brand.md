# Reemco brand refresh v1

**Owner:** Graphic Designer · **Issue:** [REEA-1789](/REEA/issues/REEA-1789) · **Plan:** [REEA-1769 plan](/REEA/issues/REEA-1769#document-plan) §5.2
**Status:** design system v1, ready for implementation in REEA-1790.

This replaces the "MIZAN · THE CALIBRATED MARKET" instrument look: all-caps
monospace, neon-on-black, plumbing copy. The target is a **modern, warm,
trustworthy shopping UI for Kuwait**, in English and Arabic, mobile-first at
375 px.

---

## 1. Brand idea

**Reemco is the friend who already checked every store in Kuwait.**

- **Warm, not clinical.** Sand neutrals and a saffron accent carry the "souk"
  warmth; the deep teal primary carries trust and calm. No neon, no black
  terminal surfaces.
- **Local, not generic.** Kuwait is in the wordmark lockup line, prices are
  `KD 13.900` / `13.900 د.ك`, and the only store names on a shopper surface are
  Kuwaiti stores.
- **Confident, not shouty.** One primary action per screen. Deal flags are
  saffron + green, used at card scale, never as full-width banners.

### Personality sliders (for any future asset)

| Axis | Value |
|---|---|
| Warm ↔ Clinical | 80 % warm |
| Premium ↔ Value | 55 % premium (trustworthy, not luxury) |
| Playful ↔ Serious | 40 % playful (illustration), 100 % serious for prices |
| Local ↔ Global | Kuwait-first, bilingual parity |

---

## 2. Logo system

### 2.1 The mark

A **price tag with a punched hole and a saffron spark**. The tag silhouette is
the category signal (comparison / price); the spark is the "found a better
price" moment. It is drawn on a 48 × 48 grid with a 12 px corner radius.

- The tag is **white** on the brand-700 squircle in the primary lockup.
- The hole and spark are **saffron (#D97706)**.
- The mark never rotates, never gets a gradient, never gets a drop shadow at
  sizes below 32 px.
- Clear space: 0.5 × mark height on every side. Minimum size: 24 px (digital),
  8 mm (print).

### 2.2 Lockups

| File | Use | Size |
|---|---|---|
| [`assets/logo/reemco-lockup-en.svg`](assets/logo/reemco-lockup-en.svg) | EN horizontal lockup + tagline | 320 × 96, clear space 16 px |
| [`assets/logo/reemco-lockup-ar.svg`](assets/logo/reemco-lockup-ar.svg) | AR horizontal lockup, mark on the right (RTL) | 320 × 96 |
| [`assets/logo/reemco-lockup-stacked.svg`](assets/logo/reemco-lockup-stacked.svg) | square/social avatar lockup | 512 × 512 |
| [`assets/logo/reemco-mark.svg`](assets/logo/reemco-mark.svg) | app icon, favicon source | 48 × 48 |
| [`assets/logo/reemco-mark-mono.svg`](assets/logo/reemco-mark-mono.svg) | one-colour print/embossing (`currentColor`) | 48 × 48 |
| [`assets/logo/reemco-lockup-mono.svg`](assets/logo/reemco-lockup-mono.svg) | one-colour horizontal | 320 × 96 |

**Arabic wordmark:** `ريمكو` — a phonetic transliteration, not a translation.
It is set in IBM Plex Sans Arabic SemiBold, baseline-aligned to the Latin
wordmark. Do not stretch or letter-space Arabic; it is a connected script.

**Tagline:** EN "Kuwait prices, side by side." / AR "أسعار الكويت، جنبًا إلى جنب."
Tagline is optional; it is omitted below 200 px lockup width.

### 2.3 Logo don'ts

- Do not place the mark on a photo without a solid sand-50 plate.
- Do not recolour the mark outside brand-700 / sand-900 / white / one-colour.
- Do not outline the wordmark; do not set it in all caps.
- Do not combine the tagline with a second claim in the same lockup.

---

## 3. Colour

All values below are measured with the WCAG 2.1 relative-luminance formula.
**Body text pairs are ≥ 4.5:1; large text and UI boundaries are ≥ 3:1.**
Anything below 4.5:1 is marked *large/decorative only*.

### 3.1 Primary — Dune Teal

| Token | Hex | Contrast on white | Use |
|---|---|---|---|
| `brand-950` | `#042622` | 15.5:1 | dark-mode deep surface |
| `brand-900` | `#073B36` | 12.4:1 | wordmark ink on light |
| `brand-800` | `#0A4B44` | 9.8:1 | pressed primary |
| `brand-700` | `#0E5C55` | **7.83:1** | **primary buttons, links, mark** |
| `brand-600` | `#147A6F` | **5.19:1** | hover, secondary chart line |
| `brand-500` | `#1E9C8A` | 3.40:1 | *large text / icon fill only* |
| `brand-200` | `#BFE5DA` | 1.45:1 | tinted chips, borders |
| `brand-100` | `#DFF2ED` | 1.15:1 | selected rows, category tile bg |
| `brand-50` | `#F0F9F6` | 1.05:1 | wash |

### 3.2 Warm accent — Saffron

| Token | Hex | Contrast | Use |
|---|---|---|---|
| `accent-700` | `#96470A` | 6.4:1 on white | accent text on light |
| `accent-600` | `#B45309` | **5.02:1** | warning text, deal label text |
| `accent-500` | `#D97706` | 3.19:1 on white; **4.84:1 with `#3B1D00` ink** | deal flag fill, focus ring |
| `accent-100` | `#FDEBD3` | — | deal flag background |
| `accent-50` | `#FEF7EC` | — | wash |

Saffron is the only warm accent. **One saffron-filled element per viewport
maximum** (deal flag or alert CTA, not both).

### 3.3 Neutrals — warm sand

`#FFFFFF` · `sand-50 #FBF7F2` · `sand-100 #F5EFE7` · `sand-200 #E9DFD2` ·
`sand-300 #D6C7B4` · `sand-400 #A89680` (decorative) · `sand-500 #7C6B57`
(**5.12:1**, muted text) · `sand-600 #5E5040` (**7.79:1**, secondary text) ·
`sand-700 #43392E` (**11.27:1**) · `sand-800 #2A2320` · `sand-900 #1B1614`
(**17.93:1**, primary ink) · `sand-950 #120F0D`.

### 3.4 Status

| Role | Text | Background | Measured |
|---|---|---|---|
| Price drop / deal | `#0B6B3A` (6.61:1 on white) | `#E7F4EC` | 5.84:1 |
| Warning / "prices may be old" | `#9A4E06` | `#FDF1E1` | 5.36:1 |
| Error | `#B42318` (6.57:1 on white) | `#FDECEA` | 5.75:1 |

Deal green is **only** for an observed, validated drop. Warning amber is
**only** for freshness ("Updated 2 days ago") — never for decoration.

### 3.5 Dark theme

Warm charcoal, not black: canvas `#14100D`, surface `#1D1713`, raised
`#271F1A`, line `#3A2F27`, ink `#F6EFE6` (16.6:1), muted `#C3B4A2` (9.35:1).
Primary flips to `#3FBFB8`-family: `#3FBFA9` with ink `#06231F` (6.08:1) so
buttons stay AA. Accent flips to `#F0A64B` (9.25:1 on canvas). Status colours
keep hue, lift lightness (`deal #6EE7B7`, `warning #F5B56A`, `danger #FCA5A0`).

**Dark mode is not a filter.** Every screen is designed twice; images sit on
`surface-sunken`, never on pure white.

### 3.6 Colour don'ts

- No pure `#000` or `#FFF` surfaces except image plates.
- No gradient behind text.
- No colour as the only carrier of meaning (deal badges also say "−18 %").
- No more than three saturated colours in one component.

---

## 4. Typography

### 4.1 Pair

- **Latin:** IBM Plex Sans (variable, 400–700).
- **Arabic:** IBM Plex Sans Arabic (variable, 400–700).

This is a matched superfamily: the Arabic cut shares the Latin skeleton,
x-height and stroke contrast, so an EN/AR page has the same rhythm without a
second visual language. Both are proportional. **No monospace anywhere in
shopper UI**; the only monospace-adjacent treatment permitted is
`font-variant-numeric: tabular-nums` on price and comparison columns.

Font files used by the mockups are in [`fonts/`](fonts/) (SIL OFL 1.1, subset
Latin + Arabic). Production loads them via `next/font/local` with
`display: swap`; no third-party font CDN at runtime.

### 4.2 Type scale

| Token | px / line-height | Weight | Use |
|---|---|---|---|
| `2xs` | 12 / 16 | 500 | badge labels, legal |
| `xs` | 13 / 18 | 400–500 | helper text, store meta |
| `sm` | 14 / 20 | 400–500 | offer rows, card meta |
| `base` | 16 / 25 | 400 | body, form labels |
| `lg` | 18 / 26 | 500 | card title, lead paragraph |
| `xl` | 20 / 28 | 600 | section heading (mobile) |
| `2xl` | 24 / 31 | 600 | section heading (desktop) |
| `3xl` | 30 / 36 | 600 | page title (mobile) |
| `4xl` | 36 / 41 | 600 | page title (desktop), hero |
| `5xl` | 44 / 47 | 600 | home hero only |

Weights allowed: 400, 500, 600, 700. No 300 (too light on sand), no 800/900.

### 4.3 Arabic rules

- Arabic is set at the **same optical size** as Latin: bump `line-height` by
  0.1 (e.g. 25 → 27 for base) and never letter-space.
- Arabic headings use weight 600, not 700 — Plex Arabic 700 clogs at 30 px+.
- Do **not** mirror numerals or the `KD` token. Price is rendered as one
  bidi-isolated run: EN `KD 13.900`, AR `13.900 د.ك`; the digits stay Western
  Arabic numerals (the Kuwait retail convention), LTR-isolated inside RTL text
  with `dir="ltr"` + `unicode-bidi: isolate`.
- Arabic UI strings must be written by a native reviewer, not machine-mirrored;
  the mockups use reviewed strings and are the reference.

### 4.4 Numerals

Prices: 3 decimals, always (`KD 13.900`, `13.900 د.ك`). Tabular numerals for
price columns, offer tables and charts only. Percentages: `−18 %` with a
non-breaking thin space; use the true minus sign U+2212.

---

## 5. Layout, grid and spacing

- **375 px canvas:** 4-column fluid grid, 16 px gutters, 16 px side margins,
  8 px baseline. Product grid = 2 columns, 12 px gap.
- **1440 px canvas:** 12-column grid, 1200 px content max, 32 px gutters.
  Product grid = 4 columns (5 only on Deals at ≥ 1536 px), 20 px gap.
- **Spacing scale:** 4 px base, layout rhythm 8 px. Section spacing 48 px
  mobile / 72 px desktop; card padding 16 px; inline icon gap 8 px.
- **Tap targets:** ≥ 44 × 44 px, ≥ 8 px separation. Primary CTA full-width on
  mobile, max 320 px on desktop.
- **Sticky elements:** mobile search bar sticks at top (56 px); offer summary
  sticks at 24 px offset on PDP desktop. No sticky bottom bars except the PDP
  "View offers" CTA on mobile (72 px + safe area).
- **Radius/elevation:** see [theme.css](theme.css). Cards use `radius-lg` +
  `shadow-e1`; sheets `radius-xl` + `shadow-e4`; no card gets `shadow-e3+`.

---

## 6. Imagery

- **Product photography** is the retailer's real image (image pipeline §3.4),
  on a `sand-50` plate, 4:3, `object-fit: contain`, 8 % inner padding.
- **Category illustrations** (10, in [`assets/categories/`](assets/categories/))
  are the fallback when no product image exists — never an empty white box.
  They are also the category-tile artwork.
- **Retailer marks** in [`assets/stores/`](assets/stores/) are the StoreBadge
  assets: 132 × 36 wordmark tiles and a 24 × 24 avatar crop. They are neutral
  ink tiles, sized on one grid; official brand SVGs drop into the same box
  without a layout change.
- No stock-photo people, no gradient meshes, no drop-shadowed 3D renders.

---

## 7. Voice (visual copy rules that affect layout)

- Sentence case everywhere. No ALL CAPS.
- Prices and store names are the only things allowed to be visually loud.
- One quiet freshness line: "Prices from 23 Kuwait stores · updated 1 h ago"
  (AR: "أسعار من 23 متجرًا كويتيًا · محدّثة قبل ساعة"). No counters, no
  "responding", no "checked/answered".
- Empty states explain the next action in one sentence and offer one button.

---

## 8. Acceptance for this brand layer

- [x] Logo lockups (EN, AR, stacked, mono) as SVG.
- [x] Primary + warm accent + sand neutral scale, light and dark, every text
  pair measured against WCAG AA.
- [x] Matched Latin + Arabic proportional pair; no all-caps monospace.
- [x] Tokens expressed as a Tailwind v4 `@theme` snippet ([theme.css](theme.css)).
- [x] Colour/type/spacing/radius/elevation rules an engineer can implement
  without asking a question.
