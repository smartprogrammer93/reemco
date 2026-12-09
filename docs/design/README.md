# Reemco design system v2

**Owner:** Graphic Designer · **Issue:** [REEA-1825](/REEA/issues/REEA-1825) · **Program:** [REEA-1769](/REEA/issues/REEA-1769)
**Status:** brand and chrome v2 committed. The Frontend Engineer implements it
sitewide in [REEA-1826](/REEA/issues/REEA-1826); CEO review stage next.

This is the v2 layer on top of design system v1 ([REEA-1789](/REEA/issues/REEA-1789)).
v1 defined the screen language (Home, Results, Product, Category, Deals), the
components and the type pair. v2 replaces the brand mark, the palette and the
page chrome, because the board rejected what production actually shipped.

- **Brand v2:** [brand.md](brand.md) — the tag-R mark, the icon set, one brand
  colour + one accent + warm neutrals, the white photo plate, measured AA.
- **Chrome v2:** [chrome.md](chrome.md) — header and footer anatomy, states,
  spacing, RTL, acceptance mapping.
- **Screens v2:** `mockups/png/header-*`, `footer-*`, `icons-*` (this ticket);
  the five v1 screens are re-rendered on the v2 tokens.

---

## Deliverables

| Deliverable | File | What it contains |
|---|---|---|
| Brand v2 | [`brand.md`](brand.md) | Tag-R mark, icon set, palette v2, AA audit, typography, photo-surface rule |
| Logo assets | [`../../public/brand/`](../../public/brand/) | mark light/dark/mono, EN and AR wordmarks, EN and AR lockups |
| Icon set | `src/app/favicon.ico`, `src/app/icon.svg`, `src/app/apple-icon.png`, `public/icons/`, `src/app/manifest.ts` | 16/32/48 favicon, any-size SVG, 180 apple, PWA 192/512 + maskable, manifest |
| Tokens v2 | [`theme.css`](theme.css), [`../../src/app/theme.css`](../../src/app/theme.css) | Tailwind v4 `@theme`: one brand, one accent, warm near-white neutrals, white photo plate, footer tint, light and dark |
| Chrome spec | [`chrome.md`](chrome.md) | Header and footer: anatomy, states, spacing, RTL, accessibility, acceptance mapping |
| Chrome screens | [`mockups/`](mockups/) + [`mockups/png/`](mockups/png/) | Header and footer at 375 and 1440, EN and AR, light and dark; icon sheet on light and dark browser tabs |
| AA audit | [`mockups/chrome/contrast.mjs`](mockups/chrome/contrast.mjs) | 32/32 token pairs measured and passing |
| Component specs (v1, v2 tokens) | [`components.md`](components.md) | 12 components with anatomy, states, AR/RTL |
| Screen specs (v1, v2 tokens) | [`screens.md`](screens.md) | Home, Results, Product, Category, Deals at 375/1440, EN/AR |
| Category illustrations | [`assets/categories/`](assets/categories/) | 10 SVGs, also the image fallback |
| Department tile art | [`../../public/design/departments/departments.svg`](../../public/design/departments/departments.svg) | 8-tile home-grid sprite (7 departments + Deals), full-colour illustrated fields, 19.3 KB of a 40 KB budget, 72/120 px on light and dark; spec in [`departments.md`](departments.md) |
| Retailer logo set (v1, neutral ink) | [`assets/stores/`](assets/stores/) | 9 neutral ink wordmark tiles + glyph crops — still what the current home rail serves |
| Store marks (REEA-1894) | [`stores.md`](stores.md), [`../../public/stores/`](../../public/stores/) | Every active Kuwait store (28): the store's own published wordmark, 2× PNG fallback, 128 px tile, source URL and the naming/caching convention; mockups `png/stores-*` |
| Product-photo treatment (REEA-1894) | [`photos.md`](photos.md) | Department header and category tiles: plate, inset, edge mask, multiply normalisation for mixed store photos, fallback to the department illustration; real catalog photos in `assets/photos/`; mockups `png/photos-*` |
| Fonts | [`fonts/`](fonts/) | Subset IBM Plex Sans + Arabic woff2, SIL OFL 1.1 |

---

## Evidence (this ticket)

Header, footer and icon sheet: 18 PNGs at 375 and 1440, EN and AR, light and
dark, in [`mockups/png/`](mockups/png/) with exact dimensions in
[`mockups/png/chrome-manifest.json`](mockups/png/chrome-manifest.json).

| Screen | EN | AR |
|---|---|---|
| Header 375 light | [`header-375-en-light.png`](mockups/png/header-375-en-light.png) | [`header-375-ar-light.png`](mockups/png/header-375-ar-light.png) |
| Header 1440 light | [`header-1440-en-light.png`](mockups/png/header-1440-en-light.png) | [`header-1440-ar-light.png`](mockups/png/header-1440-ar-light.png) |
| Header 375 dark | [`header-375-en-dark.png`](mockups/png/header-375-en-dark.png) | [`header-375-ar-dark.png`](mockups/png/header-375-ar-dark.png) |
| Header 1440 dark | [`header-1440-en-dark.png`](mockups/png/header-1440-en-dark.png) | [`header-1440-ar-dark.png`](mockups/png/header-1440-ar-dark.png) |
| Footer 375 light | [`footer-375-en-light.png`](mockups/png/footer-375-en-light.png) | [`footer-375-ar-light.png`](mockups/png/footer-375-ar-light.png) |
| Footer 1440 light | [`footer-1440-en-light.png`](mockups/png/footer-1440-en-light.png) | [`footer-1440-ar-light.png`](mockups/png/footer-1440-ar-light.png) |
| Footer 375 dark | [`footer-375-en-dark.png`](mockups/png/footer-375-en-dark.png) | [`footer-375-ar-dark.png`](mockups/png/footer-375-ar-dark.png) |
| Footer 1440 dark | [`footer-1440-en-dark.png`](mockups/png/footer-1440-en-dark.png) | [`footer-1440-ar-dark.png`](mockups/png/footer-1440-ar-dark.png) |
| Icons on tabs | [`icons-1440-en-light.png`](mockups/png/icons-1440-en-light.png) | [`icons-1440-ar-light.png`](mockups/png/icons-1440-ar-light.png) |

The five v1 screens (Home, Results, Product, Category, Deals × EN/AR × 375/1440)
are re-rendered on the v2 tokens; the PNG names and the manifest are unchanged.

---

## Regenerate

The PNGs are rendered from the committed HTML/CSS/JS, not hand-drawn, so the
spec and the pictures cannot drift.

```sh
# brand SVGs, icon set and chrome mockup HTML
node docs/design/mockups/chrome/build.mjs

# header/footer/icon screens (375 + 1440, EN + AR, light + dark)
node docs/design/mockups/chrome/render.mjs

# WCAG AA audit of every documented token pair (light and dark)
node docs/design/mockups/chrome/contrast.mjs

# the five v1 screen designs on the v2 tokens
cd docs/design/mockups && node render.mjs
```

Chromium comes from the office image through `NODE_PATH`; there is no
`npm install` and no network access in any of these scripts.

---

## Notes and honesty

- **Product images are synthetic vector stand-ins.** The design assumes the
  image-pipeline output: a retailer image on the photo plate, 4:3/1:1, with a
  category illustration fallback. The plate is white in light and warm off-white
  in dark, so a retailer photo with a white background does not read as a patch.
- **Retailer marks are neutral ink tiles**, drawn on one 132 × 36 grid. They are
  not copies of the official trademarks; official SVGs drop into the same box.
- **Arabic copy is the reference set**, written for a Kuwaiti shopper. A native
  review is still worth doing before launch; layout is unaffected.
- **Mockup data is synthetic.** Every price is KWD 3 dp, every store is Kuwaiti.
  Production offers come only from the catalog, with a source URL and a
  fetched-at time.
- **No before/after of the live site on this ticket.** The board's screenshots
  of `4c11ae0` are the "before"; these mockups and the token diff are the
  "after" reference. The live "after" belongs to [REEA-1826](/REEA/issues/REEA-1826).
- **The mark's wordmark SVGs use `<text>`** with the named Plex family, matching
  the existing retailer tiles. In the app the header composes the mark SVG with
  live HTML text, so the self-hosted face always applies.
- **The header/footer mockups are static HTML**, one file per screen and
  language, styled by `mockups/chrome/chrome.css` at 1:1 with `theme.css`.

---

## Handoff

- **Frontend Engineer:** implement [chrome.md](chrome.md) and [theme.css](theme.css)
  sitewide — icons, palette, header with search, footer. This is [REEA-1826](/REEA/issues/REEA-1826).
- **PM:** acceptance for Phase 2 screens can cite [screens.md](screens.md) and
  [chrome.md](chrome.md).
- **QA:** compare the built pages against the mockups at 375 × 812 and 1440 × 900,
  EN and AR, light and dark, on one fixed stamp.

## Font licence

IBM Plex Sans and IBM Plex Sans Arabic are licensed under the SIL Open Font
License 1.1. The subset files in [`fonts/`](fonts/) are redistributed under that
licence; see [`fonts/LICENSE.md`](fonts/LICENSE.md).


## Store marks (REEA-1894)

`stores.md` is the sheet: 28 active Kuwait stores, each with the store's own
published wordmark, a content-hashed file in `public/stores/`, a 2× PNG fallback
and a square tile for 16–64 px. The mockups `png/stores-390-*`,
`png/stores-1440-*` and `png/stores-assets.png` show the sheet, product cards,
offer rows and a store page with the shipped files. Read `manifest.json`, never
hard-code a hashed name; brand files are static, not through `/api/image`.


## Department imagery (REEA-1894)

`photos.md` is the product-photo treatment for department headers and category
tiles: one plate (`--color-photo`), one 80 % inset, multiply so white studio
backgrounds dissolve into the plate, and an edge mask so coloured or black store
backdrops do not end in a hard rectangle. It never crops, stretches or recolours
a product photo, and falls back to the department illustration. The mockups
`png/photos-390-*` and `png/photos-1440-*` render it with real catalog photos
fetched from `/api/catalog/categories/<slug>` (committed in `assets/photos/`).
