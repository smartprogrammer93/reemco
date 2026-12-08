# Component specifications v1

**Owner:** Graphic Designer · **Issue:** [REEA-1789](/REEA/issues/REEA-1789) · **Implements in:** [REEA-1790](/REEA/issues/REEA-1790)
**Tokens:** [`theme.css`](theme.css) · **Visual reference:** [`mockups/png/components-1440-en.png`](mockups/png/components-1440-en.png), [`components-1440-ar.png`](mockups/png/components-1440-ar.png)

Every value below is production-ready: hex, px/rem, weight, state. Where a
component shows a price, the rule is **KWD only, 3 decimals**, EN `KD 13.900` /
AR `13.900 د.ك`, isolated with `<bdi>` so bidi cannot reorder the digits and the
currency token.

Shared constraints for all 12 components:

- Tap target ≥ 44 × 44 px; adjacent targets ≥ 8 px apart.
- Focus ring: 2 px `#F59E0B` outline + 3 px 35 % saffron glow, offset 2 px.
- Text contrast ≥ 4.5:1; large text ≥ 3:1; borders/icons ≥ 3:1.
- Radius from the scale only: chips 6, inputs 10, cards 14, sheets 20.
- Cards use `shadow-e1`; sheets `shadow-e4`; nothing else.
- Arabic uses the same component with `dir="rtl"`; no separate component.
- Reduced motion: all transitions ≤ 120 ms or removed.

---

## 1. ProductCard

**Use:** results grid, category grid, similar-products rail. Never on the PDP
hero.

**Anatomy (375 px, 2-col grid: 165.5 × ~326 px; 1440 px 4-col: 285 × ~420 px):**

| Part | Spec |
|---|---|
| Container | `#FFFFFF`, 1 px `#E7E3DB`, radius 14, `shadow-e1`, overflow hidden |
| Image plate | 1:1, `#FBFAF7`, product image `object-fit: contain`, 11 % padding |
| Deal flag | top-inline-start 8, `#F59E0B` fill, `#2B1503` text, 11 px/700, padding 4×7, radius 4, label `−18 %` |
| Save button | top-inline-end 6, 32 × 32, white 92 %, radius pill, heart 17 px `#7A7266` |
| Title | 13.5 px/1.32, 600, `#1A1714`, 2-line clamp, min-height 36 px |
| "from" | 11 px, 500, `#7A7266` |
| Price | 18 px/1.2, 700, tabular, `#1A1714` |
| Store count | 11.5 px, `#5C554B`, `at 7 stores` / `في 7 متاجر` |
| Store marks | 3 × 20 px tiles, radius 6, `#F5F2EC` fill, mark 15 px `#5C554B` |
| Badges | 10.5 px/600; Official = `#0F5F56` on `#EFF7F5`; delivery = `#5C554B` on `#F5F2EC` |
| Body padding | 10 px inline-start/end 12 px bottom 12 px |

**Rules:** price is always "from" (the minimum total incl. delivery across
in-stock KW offers); never show a retailer-claimed was-price; the deal flag only
appears when the drop is in our own price history. If fewer than 3 stores, show
the stores that exist and omit empty tiles. Card height must not change between
loading and loaded states.

**States:** default; hover (border `#D3CDC2`, `shadow-e2`, 120 ms); focus-visible
(ring); saved (heart filled `#F59E0B`); out-of-stock (image 60 % opacity, price
`#7A7266`, badge "Out of stock" / "غير متوفر"); image fallback (category
illustration, never a blank box); variant-group card (adds "6 colours" chip, one
card per family).

**AR/RTL:** mirrored by logical properties; the deal flag sits top-right; store
marks order reverses; numerals stay Western Arabic digits and the price string is
bidi-isolated. Title clamp stays 2 lines — do not shorten Arabic titles by
truncating mid-word.

**A11y:** card is one link with an accessible name
`"<title>, from KD 429.900, at 7 stores, 9 % off"`; the save button is a separate
button with `aria-pressed`; images have alt text of the product, not "image".

**Acceptance:** at 375 px two cards fit with 12 px gap and 16 px margins; at
1440 px four fit at 285 px with 20 px gap; no card exceeds 440 px height; price
uses `.numeric`; no layout shift when the image loads (aspect-ratio reserved).

---

## 2. PriceTag

**Use:** product cards, deal cards, offer rows, PDP buybox, price history.

**Spec:** now-price 18 px (card) / 20 px (deal) / 32 px (PDP), weight 700,
letter-spacing −0.3 px, tabular numerals. Was-price 13 px, 400, `#7A7266`,
line-through. Discount badge 10.5–12 px, 700, `#8A4308` on `#FDF1DC`, radius 5,
label `−18 %` with U+2212 and a thin space before `%`. Currency token is part of
the same isolated run: `<bdi>KD 13.900</bdi>` / `<bdi>13.900 د.ك</bdi>`.

**Do not:** round to 2 decimals, drop trailing zeros, show `KD 13.9`, use
monospace, put the currency on a separate line, or colour the whole price green.

**Acceptance:** every price string matches `^(KD )?\d{1,3}(,\d{3})*\.\d{3}$` in
EN and `^\d{1,3}(,\d{3})*\.\d{3} د\.ك$` in AR; no bidi reordering at any width;
tabular alignment across a column of ≥ 3 prices.

---

## 3. StoreBadge

**Use:** offer rows, product cards (compact), deals, retailer strip.

**Spec:** compact avatar 24 × 24, radius 6, `#F5F2EC`, mark 16 px `#5C554B`;
name 12 px/600 `#1A1714`; optional rating 10.5 px with 11 px star `#F59E0B`.
Full wordmark form is 132 × 36 in a 96 × 40 box for OfferRow; official retailer
SVG replaces the neutral tile inside the same box — no reflow.

**Rules:** Kuwaiti stores only. A store with no logo gets a monogram tile, never
a blank space. Never stretch a logo; preserve 132:36. On dark theme the mark
flips to `#F4EFE7` via `currentColor`. Official logos must not be recoloured.

**Acceptance:** all nine Wave-1/2 KW marks render at 24 px without clipping;
name + mark fit one line at 375 px; contrast of mark ≥ 3:1 on its tile.

---

## 4. OfferRow

**Use:** PDP offers table. Sorted by **total = price + delivery**, ascending.

**Desktop anatomy (1200 content, 4 columns 1.05fr / .55fr / .95fr / auto):**
padding 14; border 1 px `#E7E3DB`; radius 14; gap 12; best row border
`#1F9A8A` + 1 px `#DCEFEA` ring; store wordmark 96 × 40; total price 20 px/700;
breakdown 11.5 px (`KD 429.900 + KD 1.500 delivery · tomorrow`); warranty badge
(Official `#0F5F56`/`#EFF7F5`, International `#5C554B`/`#F5F2EC`, Grey import
`#8A4308`/`#FDF1E1`, Warranty not stated `#5C554B`/`#F5F2EC`); payment icons
KNET, Apple Pay, Tabby/Taly/Deema, COD as 14 px marks + label; stock badge; CTA
36 px high `#0F5F56` white, label `Go to store` / `إلى المتجر`.

**Mobile (375):** single column stack: store row (wordmark + best badge), price,
facts, full-width CTA; 14 px padding; no horizontal scroll; no truncation of the
warranty label.

**Rules:** the best row is the lowest total, not the lowest sticker price; a grey
import may win on price but the badge must remain visible next to it. Never hide
delivery fee; "free delivery" is a value, not an empty cell. If delivery ETA is
unknown, show "Delivery confirmed at checkout" rather than a dash. A bank-card or
coupon term that applies to the row is shown under the store wordmark, 12 px
semibold, underlined, linked to the page it was read from; an aged term keeps its
own checked age. A promotion never changes the price or the total.

**Acceptance:** a row's total always equals price + delivery to 3 dp; sorting
places the cheapest total first; every row exposes store, total, delivery, ETA,
warranty, payment, stock, CTA; keyboard order = visual order in both directions;
every applicable card or coupon term is visible on its row and links to its
source.

---

## 5. VariantPicker

**Use:** PDP storage/colour/size selection.

**Spec:** label 13 px/600 with a right/inline-end hint 12 px `#7A7266`;
option chips min-height 40, padding 0 14, radius 6, border 1 px `#D3CDC2`,
text 13 px/500. Selected: 1 px inset `#0F5F56` + `#EFF7F5` fill + 600 weight.
Swatches 34 × 34, 2 px white ring + 1 px `#D3CDC2`; selected 2 px `#0F5F56`
ring. Disabled option: 45 % opacity + 1 px diagonal strike, `aria-disabled`.

**Rules:** never hide unavailable variants — show them disabled with a reason on
focus ("Out of stock in Kuwait"). Selecting a variant updates price, offers and
gallery in place; do not navigate. Variant values come from stored identities,
not parsed titles.

**AR/RTL:** chips mirror; numerals in storage values stay Western digits; the
Arabic label reads `السعة` and the hint sits inline-end.

**Acceptance:** 44 px tap height including padding; selected state has a
non-colour cue (weight + inset border); all options keyboard reachable; the
picked variant is announced to screen readers.

---

## 6. FilterSheet

**Use:** mobile results/category filters. Desktop uses an inline facet rail with
the same controls.

**Spec:** bottom sheet, 375 wide, radius 20 20 0 0, `shadow-e4`, max-height 85 vh,
grab handle 40 × 4 `#D3CDC2`, title 16 px/600, Reset 13 px `#0F5F56`, option rows
min-height 44 with 20 × 20 checkbox radius 5, selected `#0F5F56` fill + white
check, count/label 13 px. Apply button 44 px full width `#0F5F56`, label
`Show 128 products` / `عرض 128 منتجًا`; close 44 × 44 top-inline-end.

**Rules:** filters are Kuwait-only (no Saudi/Egypt country facet). Show the live
result count on the apply button; never an empty count. Selecting an option does
not apply until the button is pressed; the sheet keeps its scroll position.
Backdrop `rgb(27 22 20 / .45)`, tap closes, Escape closes, focus trap.

**Acceptance:** every facet has ≥ 44 px rows; count matches the results header;
sheet never covers the top search bar; AR layout mirrors with the close button
top-left.

---

## 7. PriceHistoryChart

**Use:** PDP, below offers.

**Spec:** card 1 px border, radius 14, padding 16; title 15 px/600; ranges 30/90/
365 as 11.5 px chips, active `#F5F2EC` + 600; plot 560 × 234 viewBox at 100 %
width; line 3 px `#0F5F56`, area `#0F5F56` at 10 %; 90-day average dashed 1.6 px
`#F59E0B`; last point 6 px with 3 px white ring; axes 11 px `#7A7266`; grid
dashed `#E7E3DB`. Guidance card: `#E7F4EC`, spark 20 px, title 13 px/600
`#0B6B3A`, body 11.5 px.

**Rules:** the chart is always LTR (time reads left→right in both languages) even
inside an RTL page — set `direction="ltr"` on the SVG. Never show a "was" line
that we did not observe. No red/green-only encoding: the guidance text carries
the meaning. If history < 14 days, show "We are still collecting prices for this
product" instead of a misleading line.

**Acceptance:** x-axis labels do not clip in AR; average line and guidance agree
with the data; tooltip (tap/hover) shows date + price 3 dp; chart has a text
alternative describing the trend.

---

## 8. AlertButton

**Use:** PDP price alert.

**Spec:** default 44 px, saffron `#F59E0B` fill, ink `#2B1503`, 600, radius 10,
label `Create alert` / `إنشاء تنبيه`; secondary variant is a 1 px saffron border
on white. Created state: deal-green outline, check 16 px, label `Alert created` /
`تم إنشاء التنبيه`, and a "Edit" text button. Loading: 18 px spinner, label
unchanged, disabled 60 %.

**Rules:** only one saffron-filled element per viewport; if the deal flag on the
same screen is saffron-filled, the alert uses the outlined variant. Ask for one
channel at a time (email or WhatsApp), never both at once. No dark pattern:
the alert is optional and dismissible.

**Acceptance:** tap target 44; channel choice is a radio group with labels;
success is announced with `aria-live="polite"`; error keeps the entered value.

---

## 9. CategoryTile

**Use:** home category grid.

**Spec:** 375: 2 columns, 165.5 × 176; 1440: 5 columns, ~224 × 220. Container
white, 1 px `#E7E3DB`, radius 14, padding 14 10 12; illustration 88 px mobile /
120 px desktop, radius 22/30, `#EFF7F5` plate; label 13.5/15 px 600 centred;
count 11.5 px `#7A7266`; chevron 14 px inline-end on desktop only.

**Rules:** illustration is the committed category SVG (also the product-image
fallback). No emoji, no stock photo. Counts are products in the KW catalog, not
offers. Tile is a single link; label is the accessible name.

**Acceptance:** all 10 categories present; art never cropped; tile height does
not vary by label length (min-height 176/220); RTL mirrors the chevron.

---

## 10. DealCard

**Use:** home price-drops rail, deals grid.

**Spec:** 4:3 image plate `#FBFAF7`; saffron flag `−18 %` at 12 px/700; heart
36 px; body padding 12 14 14; title 14 px/600 clamp 2; now 20 px/700; was 13 px
strikethrough `#7A7266`; store badge 20 px; "Drop seen 3 h ago" 11.5 px/600
`#0B6B3A` with check 11 px.

**Rules:** the was-price must come from `price_history`, never a retailer
strikethrough; a drop older than 30 days is not a "today" deal. Kuwait only,
KWD only.

**Acceptance:** discount % = 1 − now/was rounded to whole percent and matches the
flag; timestamp is relative and localised; card links to the product, not the
retailer.

---

## 11. EmptyState

**Use:** no results, no KW offers, product unavailable, category with no stock.

**Spec:** container white, 1 px dashed `#D3CDC2`, radius 20, padding 48 20;
illustration 120 px (category art); title 18 px/600; body 13 px `#7A7266`, max
34 ch; one primary button 44 px. Copy states the cause and the next action, e.g.
"No offers in Kuwait right now — we could not find this product in stock at a
Kuwait store. Try a similar model." / Arabic equivalent.

**Rules:** never "no exact match" for a generic query — a generic query shows the
category listing instead. Never show a spinner in an empty state. Never blame the
shopper.

**Acceptance:** one clear action; illustration has empty alt; the state is
reachable by keyboard; copy names Kuwait, not "our retailers".

---

## 12. Skeleton

**Use:** results, PDP, category while catalog data loads.

**Spec:** shapes match the final layout exactly: image plate 1:1, title 12 px bar
at 88 %, meta 62 %, price 18 px bar at 44 %, badge 72 %; base `#F5F2EC` with a
`#FBFAF7` shimmer at 400 % background-size, 1.6 s linear infinite; radius 6.
Card container identical to ProductCard. `aria-busy="true"` on the region; one
`aria-live` "Loading offers…" / "جارٍ تحميل العروض…" outside the skeleton.

**Rules:** no spinner, no layout shift when content replaces it, max 3 skeleton
rows visible; under `prefers-reduced-motion` the shimmer is removed (static
`#F5F2EC`).

**Acceptance:** skeleton and loaded card have identical outer dimensions; CLS = 0
in a throttled test; screen readers hear one loading message, not 20.

---

## Cross-component QA checklist (for REEA-1790 and QA)

- [ ] Every price is 3 dp KWD, bidi-isolated, tabular; no `$`, `SAR`, `EGP`, `AED`.
- [ ] Only Kuwaiti store names/logos on shopper surfaces.
- [ ] No ALL CAPS, no monospace, no "LIVE", "verified", "responding", "partial".
- [ ] All 12 components exist with the states above; no per-screen hard-coded hex.
- [ ] EN and AR at 375 and 1440 match the mockups within 2 px of the specified
      grid, gutter and card width.
- [ ] Focus order and tap targets pass; AA contrast holds in light and dark.
- [ ] Empty, loading and error states use the same care as the happy path.
