# Product-photo treatment — department pages and category tiles

**Owner:** Graphic Designer · **Issue:** [REEA-1894](/REEA/issues/REEA-1894) · **Plan:** [REEA-1769 plan](/REEA/issues/REEA-1769#document-plan) §5.1–5.3
**Builds on:** [departments.md](departments.md) (the illustrated home grid), [theme.css](theme.css) `--color-photo`
**Evidence:** [`mockups/png/photos-390-en.png`](mockups/png/photos-390-en.png), `photos-390-ar.png`, `photos-1440-en.png`, `photos-1440-ar.png`, `photos-1440-en-dark.png`

Department landing pages have no imagery today. This is the treatment that puts a
**real catalog product photo** on a department page and on a category tile so
that photos from different Kuwait stores — white studio shots, grey studio shots,
retailer renders with coloured backdrops, black-backdrop packshots — read as one
system instead of a patchwork. It uses the same photo plate as the product card
and the PDP gallery; it does not invent art.

**Data rule.** The representative photo is the catalog image of the department's
top product ranked by number of Kuwait stores (`GET /api/catalog/categories/<slug>`),
never hand-picked per department and never a stock photo. It comes from the
image service (`/img/<hash>-320.webp` / `-640.webp`), which already stores one
validated copy per product. If that product has no usable image, the tile uses
the department's committed illustration ([departments.md](departments.md)) —
never a blank box.

---

## 1. Department landing header

The department page opens with a header band, not a full-bleed lifestyle photo
(we do not have lifestyle photography; we have packshots).

| Part | 390 px | 1440 px |
|---|---|---|
| Layout | stacked: copy, then photo plate 16:9 | 2 columns: copy 1fr, photo plate 4:3 at 420 px |
| Copy block | padding 16, title 26/600, count 12 muted, one primary chip row | padding 24, title 34/600, count 13 muted |
| Photo plate | `--color-photo`, radius 14, 1 px `--color-line`, 16:9 | same, 4:3, 420 × 315 |
| Photo inset | 10 % (content 80 % of the plate) | 10 % |
| Label | HTML, never baked into the photo | HTML |

- The plate is the same surface as a product card (`--color-photo`): white in
  light, warm off-white in dark. It is the one surface that is not tinted.
- The photo is **contained**, never cropped: a TV, a chair or a bottle must be
  whole to be recognisable. `object-fit: contain; object-position: center`.
- No text, price or badge is drawn into the image; labels and counts are HTML,
  so EN and AR share one photo and the accessible name is a string.
- The count is the department's catalog product count, and the store count is the
  number of Kuwait stores with a fresh offer in that department — the same numbers
  the department page (`/d/<slug>`) prints. The mockup reads them live from the
  page (2026-12-09: electronics 42,052 products · 17 stores); a department count
  is not a leaf-category count, and the tile must not show the leaf number.

## 2. Category tile

Same plate, square.

| Part | 390 px (2-col) | 1440 px (5-col) |
|---|---|---|
| Tile | 165.5 × 176 | 224 × 220 |
| Plate | 1:1, `--color-photo`, radius 14, 1 px `--color-line` | same |
| Art area | 88 × 88, inset 11 % | 120 × 120 |
| Photo | contained, centred, edge-masked (§3) | same |
| Label | 13.5/15 px 600, centred, 2 lines max | same |
| Count | 11.5 px `--color-ink-muted` | same |

- The tile is a single link; the label is its accessible name.
- The photo area is fixed, so tiles never change height with the label length or
  the photo's aspect ratio.
- The same geometry as the illustrated department grid, so a tile with a photo
  and a tile with an illustration sit in one row without reflow.
- The tile's `slug` is the live department slug, not a leaf category: `electronics`,
  `home-furniture`, `fashion`, `beauty-care`, `groceries`, `pharmacy-health`,
  `toys`. The representative photo may come from a leaf category inside the
  department (e.g. `phones` for electronics); the count and the label are the
  department's.

| Department | Live slug | Products (2026-12-09) | Stores |
|---|---|---|---|
| Electronics | `electronics` | 42,052 | 17 |
| Home & furniture | `home-furniture` | 20,097 | — |
| Fashion | `fashion` | 33,749 | — |
| Beauty | `beauty-care` | 38,580 | — |
| Grocery | `groceries` | 35,024 | — |
| Pharmacy & health | `pharmacy-health` | 5,284 | — |
| Toys, kids & more | `toys` | 13,048 | — |

## 3. Making mixed store photos consistent

What varies across stores: white studio, grey studio, coloured marketing
backdrop (Samsung TV renders), black backdrop (Home Centre table cloth), and
transparent PNG cut-outs. The treatment normalises the *placement*, not the
store's own photography:

1. **One plate, one inset, one radius.** Every photo sits on the same plate at
   the same 80 % content box, whatever its aspect ratio. That is the consistency
   a shopper reads: the product is always in the same place at the same scale.
2. **`mix-blend-mode: multiply` on the photo.** A white studio background then
   disappears into the plate (white in light, warm off-white in dark), so a
   white-background packshot and a transparent cut-out look identical. Coloured
   or black backdrops stay visible but are darkened consistently.
3. **Edge mask.** The outer 12 % of the photo fades into the plate
   (`mask-image: radial-gradient(closest-side, #000 76 %, transparent 100 %)`),
   so a coloured or black rectangle does not end in a hard edge. The mask starts
   outside the product for a contained image, so it never eats the product.
4. **No crop, no stretch, no upscale beyond 2×.** `object-fit: contain`;
   `aspect-ratio` reserved so there is no layout shift; the 320 px file is used
   at 88–120 px and the 640 px file only for the 4:3 header plate.
5. **Reject promo banners.** If the only image is a retailer banner with baked-in
   text/price (the image worker records the source), the tile uses the sibling
   offer's image for the same product, then the department illustration. This is
   the existing image-pipeline fallback chain; the design adds no new one.
6. **Never recolour a product photo.** No duotone, no tint, no white balance
   correction: the shopper must recognise the real item.

## 4. Dark theme

- The plate follows `--color-photo` (`#f2eee7` in dark). The photo is unchanged;
  multiply against the warm off-white keeps the same normalisation.
- The plate's 1 px rim uses `--color-line` (`#38332c` in dark) so the tile edge
  is legible on the dark canvas.
- No white glow, no drop shadow under the photo: the plate is the surface.

## 5. AR / RTL

- The photo is never mirrored. Tiles mirror by logical properties only
  (`margin-inline`, `inset-inline`); the image stays LTR inside its plate.
- The label sits below the art in both directions; the count under it.
- Department titles use the catalog's `nameAr`; numerals stay Western digits and
  prices remain `13.900 د.ك` with `<bdi>`.

## 6. Accessibility and performance

- Alt text is the product name for the header plate (`alt="<product title>"`);
  a tile's photo is decorative because the label already names the department
  (`alt=""`).
- The header plate is `loading="eager"` (it is above the fold); tiles are
  `loading="lazy"` and `decoding="async"`.
- 320 px WebP for tiles, 640 px for the header plate; no image over ~60 KB; the
  hero plate must not push LCP past the budget (it is below the title, not the
  LCP element).
- Contrast: the label is `--color-ink` on the canvas; the plate is a photo
  surface, so the only text on it is the label below, never over the photo.

---

## 7. Acceptance

- A department page opens with a photo header whose plate, inset and mask match
  the category tile treatment; no crop, no stretch, no baked-in text.
- Category tiles with white, grey, coloured and black-backdrop photos sit in one
  row at a constant height and constant art box; the treated tiles are visually
  consistent in the mockups.
- Every tile has a real photo or the department illustration; no blank boxes.
- EN and AR at 390 and 1440, light and dark, are in the evidence set.
- The photo is the catalog image of the top product by store count, not a
  hand-picked file.
