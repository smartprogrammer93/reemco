# Reemco brand v2

**Owner:** Graphic Designer · **Issue:** [REEA-1825](/REEA/issues/REEA-1825) · **Plan:** [REEA-1769 plan](/REEA/issues/REEA-1769#document-plan) §5.2
**Status:** brand and chrome v2. Assets and tokens are committed; the Frontend
Engineer implements them sitewide in [REEA-1826](/REEA/issues/REEA-1826).

This replaces brand v1 (Dune Teal + saffron + sand, which passed review but was
not what production shipped) and the "Mizan" beam glyph that production still
served. The board's findings on the live build are answered one by one below.

---

## 1. What changed and why

| Board finding (live build `4c11ae0`) | v2 answer |
|---|---|
| `/favicon.ico` was still the Vercel triangle; `icon.png` was a periwinkle "T" | The Vercel files are deleted. The icon set is generated from the new mark (§2.4): `favicon.ico` 16/32/48, `icon.svg`, `apple-icon.png` 180, PWA 192/512 + maskable, `manifest.ts`. |
| The logo was the same blue "T" with a blue dot, off-palette, no presence | New original mark: a price tag with a punched-out R, in brand teal (§2). The wordmark is set in the brand face, not a coloured dot. |
| Five unrelated colours (cream, dark teal, orange, periwinkle, near-black footer) | Two colours only: one brand (Souk Teal) and one accent (Saffron), plus a warm neutral scale (§3). Periwinkle is gone; the footer is a light brand tint (§3.5). |
| Product photos have white backgrounds, so every image showed as a white patch on the cream page | The page canvas is near-white and the photo plate is pure white (§3.4). A retailer photo now sits on the same white as the card. |
| Header not on the grid, tiny nav, three boxed icon buttons, globe for language, heavy black rule, debug strip | One-row header on the content grid, 16 px/600 nav, text language switch, theme toggle out of the header, hairline instead of a black rule, no debug strip (§5, [chrome.md](chrome.md)). |
| Footer near-black, unaligned, duplicate "Contact", "Coverage" column, mono letter-spaced caps, affiliate claim, 1,000 px on mobile | Light brand-tinted footer, aligned, four real groups, one legal line in proportional type, no affiliate claim, two columns on mobile (§5, [chrome.md](chrome.md)). |

---

## 2. Logo and mark

### 2.1 The mark

A **price tag with a punched-out "R"**: the tag silhouette carries the category
(comparison, price) and the R carries the name. It is one flat shape, drawn on a
48-unit grid, with a 45° cut corner. It is legible at **16 px** because the glyph
is solid white on a solid brand tile, and it never depends on a gradient, shadow
or thin stroke.

Geometry (committed in `docs/design/mockups/chrome/mark.mjs`, the single source
for every raster in this repo):

- tile: rounded 48 × 48 tag, corner radius 11, bottom-right corner cut 12/12;
- R: solid white glyph, placed at 85 % scale inside the tag;
- no rotation, no gradient, no drop shadow at any size;
- clear space: 0.5 × mark height on every side; minimum digital size 16 px.

### 2.2 Files

| File | Use |
|---|---|
| [`public/brand/reemco-mark.svg`](../../public/brand/reemco-mark.svg) | light surfaces, header, favicon source |
| [`public/brand/reemco-mark-dark.svg`](../../public/brand/reemco-mark-dark.svg) | dark surfaces (light teal tile, dark R) |
| [`public/brand/reemco-mark-mono.svg`](../../public/brand/reemco-mark-mono.svg) | one-colour print/embossing, `currentColor`, R is a hole |
| [`public/brand/reemco-wordmark-en-light.svg`](../../public/brand/reemco-wordmark-en-light.svg) / `-dark.svg` | "reemco" wordmark |
| [`public/brand/reemco-wordmark-ar-light.svg`](../../public/brand/reemco-wordmark-ar-light.svg) / `-dark.svg` | "ريمكو" wordmark |
| [`public/brand/reemco-lockup-en-*.svg`](../../public/brand/) / `ar-*.svg` | horizontal lockups, 320 × 64, mark left (EN) or right (AR) |

**Arabic wordmark:** `ريمكو`, a phonetic transliteration, set in IBM Plex Sans
Arabic SemiBold with no letter-spacing. Do not stretch it.

The lockup SVGs set the wordmark in `<text>` with the named family, matching the
existing retailer tiles in this repo. In the app the header composes the mark SVG
with live HTML text, so the self-hosted face always applies.

### 2.3 Don'ts

- Do not recolour the mark outside brand-700 / brand-500 / white / one-colour.
- Do not put it on a photo without a solid plate.
- Do not add a dot, glow or outline; the tag cut is the only detail.
- Do not set the wordmark in all caps or letter-space the Arabic.

### 2.4 The icon set (generated, not hand-exported)

`node docs/design/mockups/chrome/build.mjs` regenerates every file below from
the same geometry, so the favicon cannot drift from the header mark:

| File | Sizes | Notes |
|---|---|---|
| `src/app/favicon.ico` | 16, 32, 48 (PNG entries) | the mark, tag tile, on light |
| `src/app/icon.svg` | any | the mark |
| `src/app/apple-icon.png` | 180 | full-bleed teal, white R; iOS masks it |
| `public/icons/icon-192.png`, `icon-512.png` | 192, 512 | "any": the tag tile |
| `public/icons/icon-maskable-192.png`, `icon-maskable-512.png` | 192, 512 | full-bleed, glyph inside the 80 % safe zone |
| `src/app/manifest.ts` | — | name, colours, icons, `standalone` |

The old `src/app/icon.png` (the pale periwinkle "T") is deleted. Rendered proof,
light and dark browser tabs: [`mockups/png/icons-1440-en-light.png`](mockups/png/icons-1440-en-light.png)
and [`icons-1440-ar-light.png`](mockups/png/icons-1440-ar-light.png).

---

## 3. Colour v2

**One brand colour, one accent, one neutral scale.** The accent is for deals and
the single CTA only — never body text, never a second filled button in the same
viewport.

### 3.1 Brand — Souk Teal

| Token | Hex | Contrast on white | Use |
|---|---|---|---|
| `brand-950` | `#062A26` | 15.9:1 | dark-mode deep surface |
| `brand-900` | `#0A3F39` | 12.1:1 | wordmark ink, pressed |
| `brand-800` | `#0C4E47` | 9.9:1 | hover |
| `brand-700` | `#0F5F56` | **7.52:1** | **mark tile, primary buttons, links** |
| `brand-600` | `#157A6E` | 5.1:1 | secondary actions |
| `brand-500` | `#1F9A8A` | 3.2:1 | *large text / icon fill only* |
| `brand-200` | `#B7DFD6` | 1.5:1 | tinted borders |
| `brand-100` | `#DCEFEA` | 1.2:1 | selected rows, chips |
| `brand-50` | `#EFF7F5` | 1.1:1 | wash |

### 3.2 Accent — Saffron

| Token | Hex | Contrast | Use |
|---|---|---|---|
| `accent-ink` | `#B45309` | **5.02:1** on white | accent text, deal labels |
| `accent-700` | `#8A4308` | 6.5:1 | warning text |
| `accent` | `#F59E0B` | fill; **8.07:1** with `on-accent #2B1503` | deal flag, one CTA |
| `accent-100` | `#FDF1DC` | — | deal wash |

### 3.3 Neutrals — warm near-white, not cream

`#FFFFFF` (surface, photo plate) · `sand-50 #FBFAF7` (page canvas) ·
`sand-100 #F5F2EC` · `sand-200 #E7E3DB` · `sand-300 #D3CDC2` ·
`sand-400 #A39B8E` · `sand-500 #7A7266` (**4.55:1**) · `sand-600 #5C554B`
(**7.04:1**) · `sand-700 #433D35` · `sand-800 #2A2621` · `sand-900 #1A1714`
(**17.10:1**, ink) · `sand-950 #100E0C`.

`line-strong #948B7C` is the input/chip boundary: **3.36:1** on white and
**3.22:1** on the canvas, so a form control is identifiable without a heavy box
(WCAG 1.4.11).

### 3.4 Product imagery surfaces

- `--color-photo: #FFFFFF` in light. The card surface is also white, so a
  retailer photo with a white background blends into the card instead of
  showing as a patch.
- `--color-photo: #F2EEE7` in dark. It is a deliberate warm photo plate, not the
  page colour, so images read as images on a dark card.
- The plate is 4:3 with 8 % inner padding; the fallback is the category
  illustration, never an empty box.
- **Department tiles** (8, in
  [`../../public/design/departments/`](../../public/design/departments/)): full-bleed
  illustrated fields with a rim, ground shadow and a large object cluster, one
  field per department, no text in the art; labels are HTML. Spec:
  [departments.md](departments.md).

### 3.5 Footer

`--color-footer: #EAF3F0` (light brand tint) · `--color-footer-line: #CFE3DD` ·
`--color-footer-muted: #4F5754` (**6.58:1**). Dark: `#16211E`, `#25342F`,
`#BFB3A4` (**8.03:1**). Never near-black.

### 3.6 Dark theme

Warm charcoal, not black: canvas `#121110`, surface `#1A1815`, raised `#241F1B`,
line `#38332C`, ink `#F4EFE7` (**16.48:1**), muted `#C2B8AA` (**9.64:1**).
Primary flips to `#45C7B4` with `on-primary #06231F` (**7.95:1**); accent flips
to `#F2A64B` with `on-accent #2A1603` (**8.51:1**); status colours keep hue and
lift lightness.

### 3.7 Measured AA audit

Every pair below is measured, not estimated, by
[`mockups/chrome/contrast.mjs`](mockups/chrome/contrast.mjs), which parses
`theme.css` and fails on a miss. The current run: **32/32 pairs pass**
(16 light, 16 dark). Highlights:

| Pair | Light | Dark |
|---|---|---|
| body text / page | 17.10:1 | 16.48:1 |
| secondary text / page | 7.04:1 | 9.64:1 |
| primary link / surface | 7.52:1 | 8.50:1 |
| primary button label | 7.52:1 | 7.95:1 |
| accent text / surface | 5.02:1 | 8.72:1 |
| deal CTA label | 8.07:1 | 8.51:1 |
| deal text / deal tint | 5.84:1 | 10.69:1 |
| footer link / footer | 6.58:1 | 8.03:1 |
| input boundary / surface | 3.36:1 | 4.56:1 |

### 3.8 Colour don'ts

- No third hue. Periwinkle, navy, purple and pure black are out.
- No accent body text; no accent as a background for anything but a deal flag
  or the one CTA.
- No gradient behind text; no colour as the only carrier of meaning.

---

## 4. Typography (unchanged from v1, restated)

- **Latin:** IBM Plex Sans (400–700). **Arabic:** IBM Plex Sans Arabic (400–700).
  Matched superfamily, proportional, no monospace anywhere in shopper UI.
- Scale: 12/13/14/16/18/20/24/30/36/44; weights 400/500/600/700 only.
- Arabic: no letter-spacing (the joining breaks), line-height +0.1, headings at
  weight 600.
- Prices: `KD 13.900` / `13.900 د.ك`, 3 decimals, tabular numerals in price and
  comparison columns only, rendered as one `dir="ltr"` bidi-isolated run so the
  currency and digits never reorder.

---

## 5. Header and footer

Full spec, anatomy, states, spacing and RTL notes: [chrome.md](chrome.md).
Screens at 375/1440, EN/AR, light and dark: `mockups/png/header-*` and
`mockups/png/footer-*`.

---

## 6. Acceptance for this brand layer

- [x] Original mark that is legible at 16 px; SVG wordmark and mark in light,
      dark and one-colour under `public/brand/`.
- [x] Full icon set from the mark: `favicon.ico` 16/32/48, `icon.svg`,
      `apple-icon.png` 180, PWA 192/512 + maskable, `manifest.ts`; the Vercel
      triangle and the periwinkle `icon.png` are deleted.
- [x] Palette v2: one brand colour, one accent, warm neutrals, a white photo
      plate, light and dark; 32/32 AA pairs measured and passing.
- [x] Tokens updated in `docs/design/theme.css` and `src/app/theme.css`.
- [x] Header and footer designs at 375 and 1440 in EN and AR, light and dark,
      plus the icon set on light and dark browser tabs.
