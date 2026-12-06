# Reemco design system v1

**Owner:** Graphic Designer · **Issue:** [REEA-1789](/REEA/issues/REEA-1789) · **Program:** [REEA-1769](/REEA/issues/REEA-1769)
**Status:** complete design layer, ready for implementation in [REEA-1790](/REEA/issues/REEA-1790). CEO review stage next.

This is the replacement for the "instrument" look (all-caps monospace, neon on
black, plumbing copy). It is a modern, warm, trustworthy shopping UI for Kuwait,
designed and drawn in EN and AR at 375 px and 1440 px. The primary canvas is
375 px. Kuwait only; KWD only, 3 decimals.

> **Served-build attestation:** this layer is design-only and does not change
> production. The live stamp read at the start of this review was
> `e6a85595b0cbe17e7cb9e5c16eb6ed54e7a52d09` (`/api/health` build
> `e6a85595b0cb`). No screenshots claim live behaviour; the mockups are the
> reference implementation of the spec.

---

## Deliverables

| Deliverable | File | What it contains |
|---|---|---|
| Brand refresh | [`brand.md`](brand.md) | Logo system, primary + warm accent, sand neutrals, light/dark, measured contrast |
| Logo assets | [`assets/logo/`](assets/logo/) | EN/AR/stacked/mono lockups, mark, 48 × 48 app icon source |
| Typography | [`brand.md`](brand.md#4-typography) | Matched IBM Plex Sans + IBM Plex Sans Arabic, full type scale, AR rules, 3-dp numerals |
| Tokens | [`theme.css`](theme.css) | Tailwind v4 `@theme` snippet: colour, type, spacing 4/8, radius, elevation, motion, layout; dark theme |
| Component specs | [`components.md`](components.md) | 12 components with exact px/hex/weights, states, AR/RTL, data contract, acceptance |
| Screen specs | [`screens.md`](screens.md) | Home, Results, Product, Category, Deals at 375/1440, EN/AR; layout, states, acceptance |
| Category illustrations | [`assets/categories/`](assets/categories/) | 10 SVGs (480 × 480): phones, laptops, TV, gaming, appliances, beauty, home, grocery, audio, watches — also the image fallback |
| Retailer logo set | [`assets/stores/`](assets/stores/) | 9 neutral ink wordmark tiles (132 × 36) + 24 px mark crops: Xcite, Eureka, Jarir, Sultan Center, Best, Lulu, Blink, Alpha Store, noon |
| Screen mockups | [`mockups/png/`](mockups/png/) | 20 required screen PNGs (5 screens × EN/AR × 375/1440) + 2 component specimen sheets + 2 dark-theme proofs |
| Fonts | [`fonts/`](fonts/) | Subset IBM Plex Sans + Arabic woff2, SIL OFL 1.1 |

---

## Required screen evidence (20/20)

| Screen | EN 375 | EN 1440 | AR 375 | AR 1440 |
|---|---|---|---|---|
| Home | [`home-375-en.png`](mockups/png/home-375-en.png) | [`home-1440-en.png`](mockups/png/home-1440-en.png) | [`home-375-ar.png`](mockups/png/home-375-ar.png) | [`home-1440-ar.png`](mockups/png/home-1440-ar.png) |
| Results | [`results-375-en.png`](mockups/png/results-375-en.png) | [`results-1440-en.png`](mockups/png/results-1440-en.png) | [`results-375-ar.png`](mockups/png/results-375-ar.png) | [`results-1440-ar.png`](mockups/png/results-1440-ar.png) |
| Product | [`product-375-en.png`](mockups/png/product-375-en.png) | [`product-1440-en.png`](mockups/png/product-1440-en.png) | [`product-375-ar.png`](mockups/png/product-375-ar.png) | [`product-1440-ar.png`](mockups/png/product-1440-ar.png) |
| Category | [`category-375-en.png`](mockups/png/category-375-en.png) | [`category-1440-en.png`](mockups/png/category-1440-en.png) | [`category-375-ar.png`](mockups/png/category-375-ar.png) | [`category-1440-ar.png`](mockups/png/category-1440-ar.png) |
| Deals | [`deals-375-en.png`](mockups/png/deals-375-en.png) | [`deals-1440-en.png`](mockups/png/deals-1440-en.png) | [`deals-375-ar.png`](mockups/png/deals-375-ar.png) | [`deals-1440-ar.png`](mockups/png/deals-1440-ar.png) |

Additional evidence:

- Component specimen: [`components-1440-en.png`](mockups/png/components-1440-en.png), [`components-1440-ar.png`](mockups/png/components-1440-ar.png)
- Dark theme: [`home-1440-en-dark.png`](mockups/png/home-1440-en-dark.png), [`home-1440-ar-dark.png`](mockups/png/home-1440-ar-dark.png)
- Exact pixel dimensions: [`mockups/png/manifest.json`](mockups/png/manifest.json)

---

## Acceptance mapping

| Ticket acceptance item | Where satisfied |
|---|---|
| Brand refresh: logo lockup, primary + warm accent, neutrals, light and dark | [`brand.md`](brand.md) §2–3, [`assets/logo/`](assets/logo/), [`theme.css`](theme.css) `.dark` |
| Typography: matched Latin+Arabic proportional pair; no all-caps monospace | [`brand.md`](brand.md) §4, [`fonts/`](fonts/); mockups use Plex Sans/Arabic only |
| Spacing/radius/elevation tokens as Tailwind v4 theme snippet | [`theme.css`](theme.css) |
| Component specs: ProductCard, PriceTag, StoreBadge, OfferRow, VariantPicker, FilterSheet, PriceHistoryChart, AlertButton, CategoryTile, DealCard, EmptyState, Skeleton | [`components.md`](components.md) §1–12; specimen PNGs |
| Screens: Home, Results, Product, Category, Deals at 375/1440, EN/AR | 20 PNGs above, [`screens.md`](screens.md) |
| Category illustrations 8–12 | 10 SVGs in [`assets/categories/`](assets/categories/) |
| Retailer logo set | 9 SVGs in [`assets/stores/`](assets/stores/) |
| Modern, warm, trustworthy shopping UI, not a terminal | Deep teal + saffron + sand, proportional type, product imagery, no plumbing copy in any mockup |
| Everything committed | Commit on `origin/main` (see ticket comment for SHA) |

---

## Regenerate the mockups

The PNGs are rendered from the committed HTML/CSS/JS, not hand-drawn, so the
spec and the pictures cannot drift.

```sh
cd docs/design/mockups
node render.mjs                    # all screens, EN/AR, 375/1440, + dark home
node render.mjs --only home,results
```

`render.mjs` serves the folder over loopback (ES modules do not load over
`file://`), launches the Playwright Chromium already in the office image via
`NODE_PATH`, waits for `document.fonts.ready`, and writes full-page PNGs plus
`png/manifest.json`. No `npm install` is required. 375 px renders are 2× device
scale for review legibility; 1440 px renders are 1×.

---

## Notes, tradeoffs and honesty

- **Product images are synthetic vector stand-ins.** The design assumes the real
  image pipeline (§3.4) output: retailer image on a sand plate, 4:3/1:1, with a
  category-illustration fallback. The card geometry reserves the exact space, so
  swapping in real images changes no layout.
- **Retailer marks are neutral ink wordmark tiles**, drawn on one 132 × 36 grid
  so official brand SVGs drop into the same box without reflow. They are not
  copies of the official trademarks; replace them when brand assets arrive.
- **Arabic copy is the reference set**, written for a Kuwaiti shopper and
  reviewed for register, not machine-mirrored. A native review is still worth
  doing before launch; layout is unaffected.
- **Mockup data is synthetic.** Every price is KWD 3 dp, every store is Kuwaiti.
  It is design data, not a data source — production offers come only from the
  catalog (§3.1) with source URL and fetched-at.
- **No before/after screenshots on this ticket.** This ticket creates v1; the
  baseline failure is documented in the plan (800 px cards, 16,800 px page,
  all-caps monospace). The "after" reference is the 20 mockups above. Before/
  after belongs to the Phase 2 UI tickets that consume this spec.
- **Dark mode is specified, not just tinted**: semantic tokens, status colours
  and footer/step contrast are remapped; the dark home proof is included.

---

## Handoff

- **Frontend Engineer:** implement [`theme.css`](theme.css) as the Tailwind v4
  theme and build the 12 components to [`components.md`](components.md); then
  build the 5 screens to [`screens.md`](screens.md). This is [REEA-1790](/REEA/issues/REEA-1790).
- **PM:** acceptance criteria for Phase 2 screens can cite [`screens.md`](screens.md)
  directly ([REEA-1793](/REEA/issues/REEA-1793)).
- **QA:** use the cross-screen checklist at the end of [`screens.md`](screens.md)
  at 375 × 812 and 1440 × 900, EN and AR, against one fixed stamp.

---

## Font licence

IBM Plex Sans and IBM Plex Sans Arabic are licensed under the SIL Open Font
License 1.1. The subset files in [`fonts/`](fonts/) are redistributed under that
licence; see [`fonts/LICENSE.md`](fonts/LICENSE.md).
