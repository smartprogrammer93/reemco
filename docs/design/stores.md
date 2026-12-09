# Kuwait store marks — logo and tile set

**Owner:** Graphic Designer · **Issue:** [REEA-1894](/REEA/issues/REEA-1894) · **Program:** [REEA-1769](/REEA/issues/REEA-1769)
**Built from:** `docs/design/assets/stores-src/` (the store's own published mark) with `node docs/design/build-store-assets.mjs`
**Consumed by:** the Frontend on the store pages and offer rows ([REEA-1890](/REEA/issues/REEA-1890), [REEA-1790](/REEA/issues/REEA-1790))

Every active Kuwait retailer in the catalog (28 on 2026-12-09, from
`GET /api/catalog/stats`) has a wordmark and a square tile. The marks are the
stores' own published assets, used unaltered; nothing is redrawn. The tile is a
composed plate (white with the store's own published square mark, or the brand
colour with the store's initial where no mark is published) — the wordmark file
itself is never recoloured.

---

## 1. Convention (what the Frontend uses)

**Location.** Static assets in `public/stores/`, served at `/stores/…`. They are
**not** fetched through `/api/image`: they are brand art, not product photos, and
must stay cacheable and available offline.

**Naming.** Content-hashed, because the service worker keeps brand files forever
and a stable name would serve stale art after a logo refresh:

| File | Use |
|---|---|
| `/stores/<slug>-<hash8>.svg` or `.png` | The store's wordmark, fitted to a 132 × 36 box (the OfferRow/StoreBadge box) |
| `/stores/<slug>-<hash8>@2x.png` | PNG fallback at 2× the box (264 × 72), for the service worker and old browsers |
| `/stores/<slug>-tile-<hash8>.png` | Square tile, 128 × 128 (2× of 64), for 16 / 24 / 32 / 64 px use |
| `/stores/manifest.json` | The lookup: slug → logo, fallback, tile, width, height, brand, ink, tile mode, source |

**Never hard-code a hashed filename.** Read `manifest.json` (or import it) and
take the entry for the retailer slug the API returns (`retailer.slug`). When a
store's art is refreshed, the hash changes and the manifest is the only thing
that changes in the app.

**Sizes.** The wordmark is drawn for a 132 × 36 box; render it at
`height: 36px` inside a 96 × 40 slot on offer rows, and at `height: 28–36px` on a
store page. The tile is 128 px; render it at 16, 24, 32 or 64 px. Never stretch:
use `object-fit: contain` and the `width`/`height` from the manifest.

**Plates.**
- `ink: "dark"` — the wordmark is dark; place it on `sand-50`/white.
- `ink: "light"` — the wordmark is white or silver (AIVI, Wibi, Zayoom); place it
  on `brand-950 #1B1614`, or use the tile instead.
- `ink: "own-plate"` — the store publishes a square mark with its own
  background (Alpha Store, IKEA, noon, Xcite); use the tile, not the wordmark.

**Tiles.** `tileMode: "mark"` means the tile carries the store's own published
square mark on a white plate with a hairline `#E9DFD2` ring; it is the only thing
a shopper can identify at 16–24 px, where a letter is a 2 px stroke and single
letters collide (A: four stores, S: four, B: four). `tileMode: "initial"` is used
for the three stores with no usable published mark (ACE Hardware, Bath & Body
Works, Lulu): the tile is the brand-colour plate with the store's initial in the
ink that clears 4.5:1. That is the fallback the ticket asks for; the measured
contrast is in the sheet below.

**AR/RTL.** The marks are brand art: never mirror them. Place them with logical
properties so the slot moves, and keep the image itself LTR. `dir="rtl"` does not
change the logo file. The tile is language-neutral; the store name next to it is
localised (`nameAr` from the catalog).

**Accessibility.** The image alt is the store name, not "logo". The tile is
decorative when the name is already next to it (`alt=""`), and carries the name
when it is the only identifier (cards).

**Dark theme.** Do not recolour a wordmark. On dark surfaces use the tile (its
white plate is deliberate: it keeps every mark legible), or the wordmark on
`brand-950` only when `ink` is `light`. The tile's white plate is the one
surface that must not be tinted.

---

## 2. Sheet — every active store, with its source

The `logo` column is the file in `public/stores/`; the `source` column is where
the mark came from. `tile` is the composed square asset. `bytes` are the shipped
file sizes (the SVGs are minified with svgo; PNGs are palette-quantised).

| Store | Slug | Logo file | Tile file | Format / box | Tile | Brand | Ink | Source kind | Source | Bytes (logo/2×/tile) |
|---|---|---|---|---|---|---|---|---|---|---|
| ACE Hardware Kuwait | `ace-hardware` | `ace-hardware-8af3c1d2.png` | `ace-hardware-tile-82cf5fd0.png` | png 66×36 | initial (4.98:1) | #E1001E | dark | site-header | https://acekuwait.com/uploads/all/Y4fJwkViunpBbWdLmL23uljJOTjsvcfxD2xRPOl7.png | 7166/7166/1639 B |
| AIVI | `aivi` | `aivi-2cfe6823.png` | `aivi-tile-9c2d1554.png` | png 61×36 | mark | #111111 | light | site-header | https://mobilecdn.6thstreet.com/config/rebrand/images/aivi_logo.png | 3534/3534/4013 B |
| Alpha Store | `alpha-store` | `alpha-store-cf4eab48.png` | `alpha-store-tile-c02dcfe9.png` | png 36×36 | mark | #111111 | own-plate | site-icon | https://www.alphastore.com.kw/favicon (192 px touch icon) | 5440/5440/8749 B |
| Astore | `astore` | `astore-02f0d5dd.png` | `astore-tile-3b97db3d.png` | png 127×36 | mark | #1F6FB2 | dark | site-header | https://astorekw.com/cdn/shop/files/Asset_1_4x_7dafe835-0983-4c10-a809-02d2cda4db03.png | 2342/2342/2126 B |
| Bath & Body Works Kuwait | `bath-body-works` | `bath-body-works-a8253133.svg` | `bath-body-works-tile-97f2fe8d.png` | svg 132×12.76 | initial (11.42:1) | #003A70 | dark | brand-asset | https://commons.wikimedia.org/wiki/File:Bath_%26_Body_Works_logo.svg | 3322/6471/1423 B |
| Best Al-Yousifi | `best` | `best-eb625fad.svg` | `best-tile-f1fd0abe.png` | svg 84.71×36 | mark | #E30613 | dark | site-header | https://mrflex.best.com.kw/medias/best-logo.svg | 3501/3506/5858 B |
| Blink | `blink` | `blink-9914b2bb.svg` | `blink-tile-a0cf8f27.png` | svg 92.49×36 | mark | #FBED21 | own-plate | site-header | https://blink.com.kw (inline header SVG) | 4705/6485/4921 B |
| Boutiqaat | `boutiqaat` | `boutiqaat-4e37413b.png` | `boutiqaat-tile-4052e795.png` | png 111×36 | mark | #AB9234 | dark | site-header | https://www.boutiqaat.com/assets/images/logo/logo-1.webp | 8392/8392/2025 B |
| Chicbom | `chicbom` | `chicbom-9d38ec9d.svg` | `chicbom-tile-a03ba468.png` | svg 132×28.25 | mark | #111111 | dark | site-header | https://www.chicbom.com/cdn/shop/files/chicbom-logo.svg | 7339/5826/8279 B |
| Eureka | `eureka` | `eureka-0472a94c.png` | `eureka-tile-dcdd7ac3.png` | png 132×36 | mark | #8DC63F | dark | site-header | https://www.eureka.com.kw/Images/eurekalogo_en.png | 2126/2126/8984 B |
| Home Centre | `home-centre` | `home-centre-6b19b8b5.svg` | `home-centre-tile-b14cb113.png` | svg 132×34.06 | mark | #A45B96 | dark | site-header | https://lmg.a.bigcontent.io/v1/static/website_images_static-pages_brand_exp_images_HomeCentre_logo_variant2 | 6660/1668/2171 B |
| IKEA Kuwait | `ikea-kw` | `ikea-kw-9a7695e2.svg` | `ikea-kw-tile-4f368b88.png` | svg 88.52×36 | mark | #0058A6 | own-plate | brand-asset | https://www.ikea.com/global/assets/logos/brand/ikea.svg | 1497/4945/6134 B |
| Jarir Kuwait | `jarir-kw` | `jarir-kw-58507110.svg` | `jarir-kw-tile-fdebdcbd.png` | svg 132×26.58 | mark | #E20714 | dark | site-header | https://www.jarir.com/assets/images/logo/jarir.svg | 4097/2353/2396 B |
| Lulu Hypermarket | `lulu` | `lulu-3e47d1cd.png` | `lulu-tile-314a1956.png` | png 109×36 | initial (5.8:1) | #00A950 | dark | brand-asset | https://commons.wikimedia.org/wiki/File:Lulu_Hypermarket_logo.png | 2296/2296/467 B |
| Nest | `nest` | `nest-96b30b6b.svg` | `nest-tile-fb4aa50d.png` | svg 77.14×36 | mark | #7A8873 | dark | site-header | https://www.neststores.com/cdn/shop/files/Nest_logo_150x70_ac8190bc-d662-4434-8ae5-75acafe6ec34.svg | 3155/5068/5942 B |
| Next Store | `next-store` | `next-store-ac404af8.svg` | `next-store-tile-1b141fc5.png` | svg 86.67×36 | mark | #14A74F | dark | site-header | https://www.nextstore.com.kw/static/version1796182386/frontend/Codazon/unlimited_megamall/en_US/images/logo.svg | 13916/7015/6643 B |
| noon Kuwait | `noon-kw` | `noon-kw-24e2c130.svg` | `noon-kw-tile-9905a7ab.png` | svg 77.56×36 | mark | #FCE819 | own-plate | brand-asset | https://commons.wikimedia.org/wiki/File:Noon_Website_Logo.svg | 2243/5161/6558 B |
| Ooredoo Kuwait | `ooredoo` | `ooredoo-889faf7a.png` | `ooredoo-tile-2489fc51.png` | png 132×26 | mark | #C8102E | dark | site-header | https://store.ooredoo.com.kw/media/logo/stores/3/Component_1600_1.png | 2407/2407/6875 B |
| Quadra Stores | `quadra` | `quadra-dd3e9d19.png` | `quadra-tile-56a0aaa7.png` | png 104×36 | mark | #31EF02 | dark | site-header | https://quadrastores.com/cdn/shop/files/logo_8_1.png | 2665/2665/2235 B |
| Sephora Kuwait | `sephora-kw` | `sephora-kw-70deb5d1.svg` | `sephora-kw-tile-3efa38df.png` | svg 132×17.11 | mark | #000000 | dark | brand-asset | https://commons.wikimedia.org/wiki/File:Sephora_logo.svg | 1625/3554/6198 B |
| stc Kuwait | `stc-kw` | `stc-kw-304d57ee.svg` | `stc-kw-tile-7f3a123a.png` | svg 72.06×36 | mark | #4F008C | dark | brand-asset | https://commons.wikimedia.org/wiki/File:STC-01.svg | 2122/4787/8927 B |
| Sultan Center | `sultan-center` | `sultan-center-b8bdc9b0.svg` | `sultan-center-tile-2393065d.png` | svg 108×36 | mark | #F2932E | dark | site-header | https://static.sultan-center.com/static/version1790678129/themes/sultan/assets/images/svg/Sultan-Logo.svg | 4538/5347/2357 B |
| Switch | `switch` | `switch-4bc0fdd7.svg` | `switch-tile-e7bc287d.png` | svg 132×34.08 | mark | #0B5FA5 | dark | site-header | https://switch.com.kw/cdn/shop/files/switch_logo-01-cropped.svg | 3310/8884/1939 B |
| Taw9eel | `taw9eel` | `taw9eel-ff76c313.png` | `taw9eel-tile-60944dbe.png` | png 132×34 | mark | #F2592A | dark | site-header | https://cdn.taw9eel.com/skin/frontend/taw9eel/default/images/T9Logo2026Ar.png | 1685/1685/5357 B |
| Wibi | `wibi` | `wibi-4df588fd.svg` | `wibi-tile-7cee1505.png` | svg 102.79×36 | mark | #FAA61C | light | site-header | https://wibi.com.kw (inline header SVG) | 4832/7080/2023 B |
| Xcite | `xcite` | `xcite-57e91a77.png` | `xcite-tile-b98d3ea6.png` | png 36×36 | mark | #003766 | own-plate | site-header | https://www.xcite.com/assets/icons/xcite-logo.png | 2696/2696/6258 B |
| Zain Kuwait | `zain-kw` | `zain-kw-94d08cae.svg` | `zain-kw-tile-b4cb7e41.png` | svg 132×35.29 | mark | #000000 | dark | site-header | https://www.zain.com/logoBlack.svg | 2367/7590/2025 B |
| Zayoom | `zayoom` | `zayoom-d3feb549.png` | `zayoom-tile-10cfbd70.png` | png 132×33 | mark | #1B1614 | light | site-header | https://zayoom.com/cdn/shop/files/Zayoom_New_02.png | 3841/3841/6781 B |

**Totals.** 28 stores, 16 vector wordmarks, 25 published-mark tiles, 3 brand-colour initial tiles. Largest shipped file: 13916 B.


---

## 3. Notes, tradeoffs and honesty

- **Where the storefront blocked this network.** Lulu (Cloudflare), stc (Akamai),
  noon (Akamai TLS stall), Sephora and Bath & Body Works block the office
  network at the edge, not just the bot. Their marks come from the brand's own
  published SVG on Wikimedia Commons (the file is the brand's official logo, not
  a redraw). Every other store's mark was taken from its live header or its
  published square icon; the exact URL is in the sheet.
- **Tiles use the store's own published square mark, not an initial.** At 16–24 px
  a letter is a 2 px stroke, and single letters collide across 28 stores (A: 4,
  S: 4, B: 4). A shopper recognises noon's yellow tile, stc's purple tile or
  Xcite's navy X; they cannot tell two brand-coloured "A"s apart. Three stores
  publish no usable mark (ACE Hardware and Lulu's favicons are Google's generic
  globe; Bath & Body Works' is a 16 px blur), so those tiles are the
  brand-colour initial the ticket specifies: ACE `#E1001E` 4.98:1, Bath
  `#003A70` 11.42:1, Lulu `#00A950` with dark ink 5.80:1 — all ≥ 4.5:1.
- **The tile plate is white with a hairline ring**, so the same file works on a
  white card and on the `sand-100` page. On dark surfaces the white plate is
  kept deliberately: it is the one surface that must not be tinted, or the marks
  disappear.
- **Ooredoo's tile red is `#C8102E`, not the logo's `#ED1C24`.** White on
  `#ED1C24` measures 4.38:1 (below AA); the darkened brand red measures 5.88:1.
  The wordmark file itself keeps the published `#ED1C24`.
- **Light-ink wordmarks (AIVI, Wibi, Zayoom) are shipped as published** (white or
  silver). The manifest marks them `ink: "light"`: place them on `brand-950`, or
  use the tile. They are not recoloured.
- **`next-store.svg` is 13.9 KB**, above the ~10 KB guidance: its wordmark is 56
  paths plus a class sheet, and inlining the classes made it larger, not smaller.
  It is one request, cached forever by the hashed name; the other 27 files are
  under 10 KB.
- **The source files are committed** in `assets/stores-src/` so the set can be
  rebuilt and audited; `build-store-assets.mjs` is the only writer of
  `public/stores/`. `proof-store-assets.mjs` renders `mockups/png/stores-assets.png`,
  the full sheet at 64/32/24/16 px on white, light grey and dark.
- **Frontend handoff.** Read `manifest.json`; never hard-code a hashed name. The
  wordmark is fitted to the 132 × 36 box, the tile is 128 px, and no file goes
  through `/api/image`. This is the convention the store pages and offer rows
  ([REEA-1890](/REEA/issues/REEA-1890)) consume.
