# Department tile art — v2: 8 illustrated home-grid tiles

**Owner:** Graphic Designer · **Issue:** [REEA-1877](/REEA/issues/REEA-1877) · **Plan:** [departments plan](/REEA/issues/REEA-1769#document-departments) D1/D2
**Deliverable:** [`public/design/departments/departments.svg`](../../public/design/departments/departments.svg) (sprite, **19.3 KB**)
**Evidence:** [`departments-contact-sheet-1440-en.png`](departments-contact-sheet-1440-en.png), [`departments-contact-sheet-375-ar.png`](departments-contact-sheet-375-ar.png)
**Wired in by:** Frontend, [REEA-1878](/REEA/issues/REEA-1878) (D3.1).

Eight tiles for the home grid, matching the departments plan: Electronics,
Home & furniture, Fashion, Beauty, Grocery, Pharmacy & health, Toys, kids &
more, and Deals. This is our own artwork in Reemco's palette — it is not a copy
of any reference app's icons, characters or styling.

This is the v2 art from the board's round-5 direction: large, full-colour
object clusters that fill the tile, in the spirit of the best GCC shopping
apps, instead of the small line icons of v1. The art contains **no text**. Every
label is HTML in EN and AR, so the same sprite serves both locales and the
accessible name stays a string.

---

## 1. The set

| # | Department | AR | Symbol id | Field | Objects |
|---|---|---|---|---|---|
| 1 | Electronics | الإلكترونيات | `dept-art-electronics` | brand-950 `#062A26` | phone with app screen, over-ear headphones, compact appliance |
| 2 | Home & furniture | المنزل والأثاث | `dept-art-home-furniture` | sand-800 `#2A2621` | armchair with cushion, floor lamp |
| 3 | Fashion | الأزياء | `dept-art-fashion` | danger-700 `#921D14` | folded clothes stack, sneaker, handbag |
| 4 | Beauty | الجمال | `dept-art-beauty-care` | accent-900 `#5A2D09` | perfume bottle, lipstick, cream jar |
| 5 | Grocery | البقالة | `dept-art-groceries` | deal-700 `#08562F` | paper bag with produce, bottle, lemon |
| 6 | Pharmacy & health | الصيدلية والصحة | `dept-art-pharmacy-health` | brand-200 `#B7DFD6` | medicine bottle with health cross, blister pack, plaster |
| 7 | Toys, kids & more | الألعاب والأطفال والمزيد | `dept-art-toys` | accent-200 `#FADFAE` | teddy bear, toy blocks, ball |
| 8 | Deals | العروض | `dept-art-deals` | accent-400 `#F59E0B` | price tag with a percent, price-drop badge, sparkles |

The Deals tile is the one promo tile: it carries the strong saffron field and a
green price-drop badge (`deal-600`), because it is the only tile that stands for
"every department on offer". The percentage claim on the live tile belongs to
the HTML badge the Frontend overlays from validated drops; the art's percent is
the universal deals symbol, drawn as shapes, not a text glyph.

`Other` has no tile, per the plan.

---

## 2. Anatomy and style

- **Canvas:** 120 × 120 units. The illustration is a full-bleed rounded field
  (radius 24, 20%) with a thin rim, a soft glow, a ground shadow and the object
  cluster. The field is part of the art; the tile's HTML surface sits behind it.
- **Object cluster:** fills roughly 70% of the tile width and most of its
  height, with a soft ground ellipse so the objects sit on the field rather
  than float.
- **Flat-shaded 3D-ish:** every object has a light face, a base fill and a dark
  side face, plus one gloss strip. No gradients, no raster, no drop-shadow
  filters, no external fonts — so the art stays crisp at 72 px and 120 px and
  costs about 2–3 KB per tile.
- **Minimum feature:** 2 units, so nothing turns to mush at 72 px.
- **Consistent treatment:** the same field geometry, rim, glow, ground shadow,
  two-tone shading and gloss language across all eight tiles. The hues vary by
  department; the drawing style does not.
- **No text, no numbers, no letters.** Symbols are pictograms only (the health
  mark is a plus, the deals mark is a drawn percent, the blocks carry dots and
  stars).

## 3. Palette

Fields and objects use the brand v2 tokens in [theme.css](theme.css), plus
their tints and shades for depth:

| Role | Values |
|---|---|
| Fields | `brand-950 #062A26`, `sand-800 #2A2621`, `danger-700 #921D14`, `accent-900 #5A2D09`, `deal-700 #08562F`, `brand-200 #B7DFD6`, `accent-200 #FADFAE`, `accent-400 #F59E0B` |
| Object inks | `brand-700 #0F5F56`, `brand-600 #157A6E`, `brand-400 #45B7A5`, `brand-300 #8BCCC0`, `accent-400 #F59E0B`, `accent-300 #F9C26A`, `accent-600 #B45309`, `danger-600 #B42318`, `danger-100 #FAD7D2`, `deal-500 #128A4F`, `sand-100 #F5F2EC`, `sand-300 #D3CDCA`, `sand-400 #A39B8E`, `sand-600 #5C554B`, `sand-900 #1A1714` |

Silhouettes are carried by dark inks on the light fields and by cream/saffron
inks on the deep fields; no shape depends on a low-contrast pale-on-pale edge.
Red and green appear only as the real colour of the object (tomato, lipstick,
medicine cross, basket greens, price-drop badge), not as UI signals: the
committed `danger` and `deal` tokens are used, so no new brand hue enters the
palette. The deep fields carry a 1.5-unit white rim at 14% so the tile edge is
legible on a dark page; the light fields carry a 1.5-unit dark rim at 12% so
the edge is legible on a light page.

## 4. Weight, size and mode

| Gate | Measured |
|---|---|
| Sprite ≤ 40 KB | **19.3 KB total** (19,770 bytes); largest symbol 3.3 KB (Fashion) |
| Readable at 72 px (375) and 120 px (1440) | checked at both actual sizes in the contact sheet, on light and dark surfaces |
| Light and dark backgrounds | the deep fields carry a light rim; the light fields carry a dark rim; every object stays legible on both |
| No text in the art | 0 `<text>` elements; labels are HTML |

The art is one sprite for both themes. There is no separate dark variant: the
field and rim are chosen to read on the light page canvas and on the warm
charcoal dark surface, and the contact sheet proves both.

## 5. Usage

Inline the sprite once per page (the plan's Phase 3 asks for an inline sprite,
not eight image requests), then reference symbols:

```html
<svg class="tile-art" aria-hidden="true"><use href="#dept-art-groceries"/></svg>
```

- The tile is one link; the visible HTML label is its accessible name. The art
  is `aria-hidden`.
- Render the art at the tile art box: **72 px at 375** and **120 px at 1440**,
  with the label below. The field is full-bleed and already rounded; do not add
  a second pale plate or a border behind it.
- Do not crop, recolour or rotate a symbol. Scale it only.
- Do not bake a label or a live badge into the art. The badge ("13 stores",
  "Up to 40% off") is an HTML overlay fed by real data.
- RTL: the art is direction-neutral, so it needs no mirroring. Only the HTML
  labels and the tile order mirror.
- `src/components/ds/DepartmentArt.tsx` inlines this same committed file, so the
  component and the contact sheet cannot drift. The ids match
  `lib/departments.ts` `artSymbol`.

## 6. Reproduce the contact sheet

The PNGs are rendered from the committed sprite, not hand-drawn, so the sheet
cannot drift from the file:

```sh
node docs/design/render-contact-sheet.mjs
```

It serves the repo over loopback (external `<use>` and `@font-face` need http),
writes `departments-contact-sheet-1440-en.png` and
`departments-contact-sheet-375-ar.png`, and prints the measured sprite size.
The sheet shows 72 px and 120 px on light and dark, plus a 240 px detail row.
`src/lib/home/departments.test.ts` pins the eight symbol ids, the 40 KB budget,
the 120 px grid and the no-text rule.

## 7. Acceptance

- [x] 8 tiles: the 7 departments and Deals.
- [x] Own artwork, Reemco palette, full-colour object clusters that fill the tile.
- [x] One optimized SVG sprite, 19.3 KB of the 40 KB budget.
- [x] Readable at 72 px and 120 px on light and dark backgrounds.
- [x] No text in the art; labels are HTML, EN and AR.
- [x] Committed at `public/design/departments/departments.svg`.
- [x] Contact sheet at both sizes on light and dark, attached to [REEA-1877](/REEA/issues/REEA-1877).
- [x] Frontend has the ids, geometry and usage for [REEA-1878](/REEA/issues/REEA-1878) (D3.1).
