# Department tile art — 8 illustrated home-grid tiles

**Owner:** Graphic Designer · **Issue:** [REEA-1869](/REEA/issues/REEA-1869) · **Plan:** [departments plan](/REEA/issues/REEA-1769#document-departments) D1/D2
**Deliverable:** [`public/design/departments/departments.svg`](../../public/design/departments/departments.svg) (sprite, 7.9 KB)
**Evidence:** [`departments-contact-sheet-1440-en.png`](departments-contact-sheet-1440-en.png), [`departments-contact-sheet-375-ar.png`](departments-contact-sheet-375-ar.png)
**Wired in by:** Frontend, [REEA-1868](/REEA/issues/REEA-1868).

Eight tiles for the home grid, matching the departments plan: Electronics,
Home & furniture, Fashion, Beauty, Grocery, Pharmacy & health, Toys, kids &
more, and Deals. This is our own artwork in Reemco's palette — it is not a copy
of any reference app's icons.

The art contains **no text**. Every label is HTML in EN and AR, so the same
sprite serves both locales and the accessible name stays a string.

---

## 1. The set

| # | Department | AR | Symbol id | Plate tint | Objects |
|---|---|---|---|---|---|
| 1 | Electronics | الإلكترونيات | `dept-electronics` | `#DCEFEA` | phone with app screen, compact speaker |
| 2 | Home & furniture | المنزل والأثاث | `dept-home` | `#F5F2EC` | armchair with cushion, floor lamp |
| 3 | Fashion | الأزياء | `dept-fashion` | `#FAD7D2` | handbag with saffron clasp, sunglasses |
| 4 | Beauty | الجمال | `dept-beauty` | `#FDF1DC` | cream jar, lipstick |
| 5 | Grocery | البقالة | `dept-grocery` | `#CFE9D9` | market basket with produce, bread, greens |
| 6 | Pharmacy & health | الصيدلية والصحة | `dept-pharmacy` | `#EFF7F5` | medicine bottle with health mark, capsule |
| 7 | Toys, kids & more | الألعاب والأطفال والمزيد | `dept-toys` | `#FEF6E9` | teddy bear, toy block, sparkle |
| 8 | Deals | العروض | `dept-deals` | `#FADFAE` | price tag, price-drop badge, sparkle |

The Deals tile is the one promo tile: it carries the stronger saffron plate
(`accent-200`) and a green price-drop badge (`deal-600`), because it is the
only tile that stands for "every department on offer". The badge is a
down-arrow, not a percentage — the percentage claim belongs to the live badge
the Frontend overlays from validated drops.

`Other` has no tile, per the plan.

---

## 2. Anatomy and style

- **Canvas:** 64 × 64 units. Plate is a 64 × 64 rounded square, radius 16
  (25%). At the CategoryTile sizes that is exactly the 22 px plate at 88 px and
  the 30 px plate at 120 px specified in [components.md](components.md) §9 — the
  art drops into the existing tile geometry without a layout change.
- **Object cluster:** stays inside x 4–58, y 7–50, with a soft ground ellipse
  so the object sits on the plate rather than floating.
- **Flat-shaded 3D-ish:** each object has a light face, a base fill and a dark
  side face, plus one gloss strip. No gradients, no raster, no drop shadows, no
  external fonts — so the art stays crisp at 64 px and costs about 1 KB per
  tile. This is the "3D-ish" tier the departments plan asks for; it is a
  deliberate step up from the 10 thin-line category illustrations, which remain
  the product-image fallback and category-page art.
- **Minimum feature:** 1.5 units, so nothing turns to mush at 64 px.
- **No text, no numbers, no letters.** Symbols are pictograms only (the health
  mark is a plus, not a word).

## 3. Palette

Plates and objects use only tokens from [theme.css](theme.css):

| Role | Tokens |
|---|---|
| Plate tints | `brand-100 #DCEFEA`, `brand-50 #EFF7F5`, `sand-100 #F5F2EC`, `danger-100 #FAD7D2`, `accent-100 #FDF1DC`, `accent-200 #FADFAE`, `accent-50 #FEF6E9`, `deal-100 #CFE9D9` |
| Object inks | `brand-700 #0F5F56`, `brand-600 #157A6E`, `accent-600 #B45309`, `accent-500 #F59E0B`, `danger-600 #B42318`, `deal-500 #128A4F`, `sand-600 #5C554B`, `sand-900 #1A1714` |

Silhouettes are carried by dark inks on the pale plate; saffron sits on dark
object faces (screen, clasp, collar, cushion), so no shape depends on a
low-contrast pale-on-pale edge. The plate is decorative and carries no meaning
on its own — the label is the meaning. Red and green appear only as the real
colour of the object (tomato, lipstick, medicine capsule, basket greens), not
as UI signals: `danger-600` and `deal-500` are committed tokens, so no third
hue enters the palette. Every value above is a brand v2 token from
[theme.css](theme.css).

## 4. Weight, size and mode

| Gate | Measured |
|---|---|
| Sprite ≤ 25 KB (home page has a 120 KB weight gate) | **7.9 KB total**; largest symbol 1.3 KB |
| Readable at 64 px | checked at 64 px actual in the contact sheet; also rendered at 44 px without losing the object |
| Light mode | all fills are solid light-mode tokens; no theme dependence |
| No text in the art | 0 `<text>` elements; labels are HTML |

The art is designed light-mode, which is this ticket's gate. The pastel plate
reads as an image plate on dark chrome; the tile's dark surface stays an HTML
layer, so no dark variant of the SVG is required.

## 5. Usage

Inline the sprite once per page (the plan's Phase 3 asks for an inline sprite,
not eight image requests), then reference symbols:

```html
<svg class="tile-art" aria-hidden="true"><use href="#dept-grocery"/></svg>
```

- The tile is one link; the visible HTML label is its accessible name. The art
  is `aria-hidden`.
- The plate is part of the SVG. Do not add a second plate behind it.
- Do not crop, recolour or rotate a symbol. Scale it only.
- Do not bake a label or a live badge into the art. The badge ("13 stores",
  "Up to 40% off") is an HTML overlay fed by real data.
- RTL: the art is direction-neutral, so it needs no mirroring. Only the HTML
  labels and the tile order mirror. The contact sheet includes the AR 375
  layout for that reason.

## 6. Reproduce the contact sheet

The PNGs are rendered from the committed sprite, not hand-drawn, so the sheet
cannot drift from the file:

```sh
node docs/design/render-contact-sheet.mjs
```

It serves the repo over loopback (external `<use>` and `@font-face` need http),
writes `departments-contact-sheet-1440-en.png` and
`departments-contact-sheet-375-ar.png`, and prints the measured sprite size.
`src/lib/home/departments.test.ts` pins the eight symbol ids, the 25 KB budget
and the no-text rule.

## 7. Acceptance

- [x] 8 tiles: the 7 departments and Deals.
- [x] Own artwork, Reemco palette, friendly 3D-ish objects on a soft plate.
- [x] One optimized SVG sprite, 7.9 KB of the 25 KB budget.
- [x] Readable at 64 px, light mode, no text in the art.
- [x] Committed at `public/design/departments/departments.svg`.
- [x] Contact sheet at 1440 EN and 375 AR, attached to [REEA-1869](/REEA/issues/REEA-1869).
