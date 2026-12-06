# Reemco header and footer v2 — design spec

**Owner:** Graphic Designer · **Issue:** [REEA-1825](/REEA/issues/REEA-1825) · **Implementation:** [REEA-1826](/REEA/issues/REEA-1826)
**Tokens:** [`theme.css`](theme.css) · **Brand:** [`brand.md`](brand.md) · **Mockups:** [`mockups/header-*.html`](mockups/), [`mockups/footer-*.html`](mockups/)

Every measurement below is in the committed mockups, and the PNGs are rendered
from that HTML — the spec and the pictures cannot drift.

---

## 1. What this replaces

The live build (`4c11ae0`) had: a header inset ~30 px from the content edge on
both sides, 12 px nav links, three boxed icon buttons (globe, moon, hamburger) on
desktop, a heavy black rule under the header, and a debug strip ("Prices from 8
Kuwait stores · updated just now"). The footer was a near-black block, unaligned,
with "Contact" twice, a "Coverage" column, a monospace letter-spaced caps line
that repeated "prices in KWD", an affiliate claim that is not true, and ~1,000 px
of one-link-per-line on mobile.

None of that survives v2.

---

## 2. Header

### 2.1 Desktop, ≥ 1024 px (1440 canvas)

One row, 72 px tall, aligned to the content grid: the content box is 1200 px and
the 32 px gutter sits **outside** it, so the mark starts at x = 120 and the last
control ends at x = 1320 on a 1440 canvas.

| Element | Position | Spec |
|---|---|---|
| Mark + wordmark | content left | mark 36 × 36 (light: brand-700 tag + white R; dark: brand-500 tag + `#06231F` R), wordmark 26 px / 600 / −0.03 em, gap 10 px |
| Nav | +40 px after the lockup | "Categories" and "Deals", 16 px / 600, ink, 26 px gap, 10 px vertical padding; "Deals" carries a 6 px accent dot after the label |
| Search | after nav, pushed right | 44 px tall, max 460 px, 1 px `line-strong` border, radius 10, white field, 18 px search icon in `ink-subtle`, 15 px placeholder in `ink-muted` |
| Language switch | right, before the content edge | text only: "العربية" on EN pages, "English" on AR pages. 15 px / 600 in `primary`, no box, no globe icon |
| Theme toggle | **not in the header** | it lives in the footer (§3.3) and in the mobile menu |
| Hamburger | **not at ≥ 1024 px** | — |

- Background: `canvas` (`#FBFAF7`). Separator: 1 px `line` (`#E7E3DB`) — a
  hairline, not a black rule.
- Sticky: `position: sticky; top: 0`, same hairline; the search field stays in
  the sticky row on Results.
- No freshness strip in the header. The one quiet freshness line belongs to the
  page body: "Prices from 23 Kuwait stores · updated 1 h ago" (AR: "أسعار من 23
  متجرًا كويتيًا · محدّثة قبل ساعة"), 13 px `ink-muted`, no dot, no clock, no caps.

### 2.2 Mobile, 375 px

Row 1: mark 28 + wordmark 19 px, left; menu button 44 × 44, right (22 px icon,
no box, no border). Row 2, on every page except Home: a full-width 44 px search
field with 16 px side margins. On Results the whole header, search row included,
is sticky.

The language switch is not in the mobile header; it is the first item in the menu
dialog and it is in the footer. The theme toggle is in the menu and the footer.

### 2.3 Search placement per page

| Page | Header search | Notes |
|---|---|---|
| Home | **no** | the hero carries the search field (v1 hero, unchanged) |
| Results | **yes**, sticky on mobile | the live build had no search box here at all; this is the fix |
| Product | yes | — |
| Category | yes | — |
| Deals | yes | — |
| About / Contact / Privacy | yes | — |

Search submits to `/results?q=`; it is a real `<form role="search">`, not a
decorative input. Focus state: 1 px `primary` border + 3 px `rgb(15 95 86 / .16)`
ring; the placeholder is a label, never the only label (the input keeps
`aria-label`).

### 2.4 States

| State | Header |
|---|---|
| Rest | canvas background, hairline, no shadow |
| Scrolled / sticky | same background, hairline; no elevation change, no shrink |
| Search focus | primary border + ring; placeholder stays |
| Nav hover | ink → `primary`; no underline animation |
| Language hover | 8 px brand-50 pill behind the text |
| Menu open (mobile) | modal dialog with scrim, focus trap, Escape to close; it lists Categories, Deals, Price drops, About, How we compare, Contact, Privacy, the language switch and the theme toggle |

### 2.5 RTL (Arabic)

- The header mirrors from `dir="rtl"`: lockup right, nav and search to its left,
  language switch at the left edge.
- The **mark does not mirror** (the tag cut stays bottom-right); the wordmark is
  `ريمكو` on the Arabic lockup, with no letter-spacing.
- Search icon and field order mirror; the icon sits at the inline start.
- Price figures inside the header's page body stay `dir="ltr"` + `unicode-bidi:
  isolate` so `13.900 د.ك` cannot reorder.
- Arabic copy is the reference set; no machine-mirrored strings.

---

## 3. Footer

### 3.1 Desktop, ≥ 1024 px

Light brand-tinted band: `--color-footer` (`#EAF3F0`), top border
`--color-footer-line`, 40 px top padding, compact. Aligned to the same 1200 px
content box (x = 120 … 1320 on a 1440 canvas).

Groups, four columns:

| Column | Links |
|---|---|
| Brand | mark 30 + wordmark 20, tagline "Kuwait prices, side by side.", settings row |
| Shop | Categories · Deals · Price drops |
| Company | About · How we compare |
| Help | Contact · Privacy |

One legal line, 13 px `--color-footer-muted`, proportional type, **no monospace,
no letter-spacing, no caps**: "© 2026 Reemco · Prices in Kuwaiti dinar (KWD), 3
decimals." (AR: "© 2026 ريمكو · الأسعار بالدينار الكويتي بثلاث خانات عشرية.")

Removed from v1: the near-black block, the "Coverage" column, the duplicate
"Contact", the mono caps line, the affiliate sentence.

### 3.2 Mobile, 375 px

Brand block (mark, tagline, settings), then **two columns of links** — Shop +
Company in the first, Help in the second — then the legal line. The whole footer
is about 470 px tall at 375, not 1,000 px of one link per line.

### 3.3 Settings in the footer

- Language: text "العربية" / "English", 13 px / 600 in `primary`.
- Theme: "Dark mode" / "الوضع الداكن" with a 15 px moon icon, a real
  `<button aria-pressed>` that writes the theme cookie; it does not sit in the
  header on desktop.

### 3.4 States

| State | Footer |
|---|---|
| Rest | light brand tint, hairline, no shadow |
| Link hover | `--color-footer-muted` → `primary` |
| Theme pressed | `aria-pressed="true"`, label flips to "Light mode" |
| Dark theme | `--color-footer` `#16211E`, line `#25342F`, links `#BFB3A4` (8.03:1) |

### 3.5 RTL (Arabic)

Mirrors from `dir="rtl"`; the Arabic wordmark sits to the right of the mark; the
legal line is right-aligned. Arabic must not receive `letter-spacing` — the
global `html[lang="ar"] * { letter-spacing: normal }` rule in `theme.css`
enforces it, because letter-spacing visibly breaks the joining of Arabic
letters.

---

## 4. Tokens used by the chrome

| Role | Light | Dark |
|---|---|---|
| Page canvas | `#FBFAF7` | `#121110` |
| Surface | `#FFFFFF` | `#1A1815` |
| Photo plate | `#FFFFFF` | `#F2EEE7` |
| Ink / muted | `#1A1714` / `#5C554B` | `#F4EFE7` / `#C2B8AA` |
| Hairline / control border | `#E7E3DB` / `#948B7C` | `#38332C` / `#8A8072` |
| Primary | `#0F5F56` | `#45C7B4` |
| Accent (deals only) | `#F59E0B` on `#2B1503` | `#F2A64B` on `#2A1603` |
| Footer | `#EAF3F0` | `#16211E` |

Spacing: 4 px base, 8 px rhythm; 72 px desktop header, 56 px mobile row 1 + 44 px
search row; 16 px mobile gutters, 32 px desktop gutters; 44 px minimum tap
target with 8 px separation.

---

## 5. Accessibility

- Every text pair in the chrome is measured against WCAG AA in
  [`mockups/chrome/contrast.mjs`](mockups/chrome/contrast.mjs): 32/32 pass.
- The menu is a real modal `<dialog>` with `aria-modal`, a focus trap, Escape and
  focus restore; the search input has an accessible name; the language switch is
  a link with the other locale as its accessible name.
- No meaning is carried by colour alone: the deal flag also shows "−18 %", the
  theme button carries its label.
- Tap targets ≥ 44 × 44 px; the header does not shrink on scroll.

---

## 6. Files and regeneration

| File | What it is |
|---|---|
| [`mockups/header-en.html`](mockups/header-en.html), [`header-ar.html`](mockups/header-ar.html) | static header + Results page body, EN/AR |
| [`mockups/footer-en.html`](mockups/footer-en.html), [`footer-ar.html`](mockups/footer-ar.html) | static page body + footer, EN/AR |
| [`mockups/icons-en.html`](mockups/icons-en.html), [`icons-ar.html`](mockups/icons-ar.html) | the icon set on light and dark browser tabs |
| [`mockups/chrome/chrome.css`](mockups/chrome/chrome.css) | the mockup stylesheet, 1:1 with `theme.css` |
| [`mockups/chrome/build.mjs`](mockups/chrome/build.mjs) | regenerates the brand SVGs, the icon set and the mockup HTML |
| [`mockups/chrome/render.mjs`](mockups/chrome/render.mjs) | renders every screen × language × width × theme to `mockups/png/` |
| [`mockups/chrome/contrast.mjs`](mockups/chrome/contrast.mjs) | the AA audit |

```sh
node docs/design/mockups/chrome/build.mjs     # assets + HTML
node docs/design/mockups/chrome/render.mjs    # PNG evidence
node docs/design/mockups/chrome/contrast.mjs  # AA audit
```

Rendered evidence: `mockups/png/header-{375,1440}-{en,ar}-{light,dark}.png`,
`footer-*`, `icons-1440-*-light.png`.

---

## 7. Acceptance mapping (REEA-1825)

| Requirement | Where |
|---|---|
| Original mark that works at 16 px; SVG wordmark and mark (light/dark) under `public/brand/` | `public/brand/`, [brand.md](brand.md) §2, `icons-*.png` |
| Full icon set: `favicon.ico` 16/32/48, `icon.svg`, `apple-icon.png` 180, PWA 192/512 + maskable, manifest; Vercel triangle gone | `src/app/`, `public/icons/`, [brand.md](brand.md) §2.4 |
| Palette v2: one brand + one accent + neutrals; white photo surface; tokens updated; AA in light and dark | [theme.css](theme.css), `src/app/theme.css`, [brand.md](brand.md) §3, `contrast.mjs` (32/32) |
| Header: one row on the grid; search on every page except Home; nav Categories + Deals; text language switch; theme toggle out; no hamburger ≥ 1024; mobile logo/search/menu; sticky search on Results | §2, `header-*.html`/`png` |
| Footer: light/brand-tinted, compact, aligned; two link columns on mobile; no mono, no Arabic letter-spacing; no affiliate claim | §3, `footer-*.html`/`png` |
| Screens at 375 + 1440, EN + AR, plus icons on light and dark tabs | `mockups/png/` (18 PNGs) |
