# Acceptance criteria — Product page

**Owner:** Product Manager · **Issue:** [REEA-1793](/REEA/issues/REEA-1793) · **Program:** [REEA-1769](/REEA/issues/REEA-1769)
**Plan:** §5.3 screen 3. **Design:** [`docs/design/screens.md`](../design/screens.md#screen-3--product-page), [`components.md`](../design/components.md#4-offerrow). **Mockups:** `product-375-en.png`, `product-375-ar.png`, `product-1440-en.png`, `product-1440-ar.png`.
**Route:** `/product/<productId>` (EN) and `/ar/product/<productId>` (AR). **Primary canvas:** 375 × 812.

This page is where Reemco wins or loses the sale: every Kuwait store that sells
the item, the true total including delivery, the warranty type in plain words,
and an honest answer to "is now a good time to buy?".

## 1. Content contract

| # | Block | Required content |
|---|---|---|
| 1 | Gallery | 4:3 main image (343 × 257 at 375) + 4 thumbnails 64 px; retailer image first; category fallback if missing |
| 2 | Identity | Title 24/1.22, sub-line 13.5 px (brand, model, key spec), rating 12.5 px |
| 3 | VariantPicker | Storage / colour / size as specified in `components.md` §5; unavailable options visible but disabled with a reason |
| 4 | Buybox | Best **total** price 32 px, store, delivery, full-width CTA, trust badges |
| 5 | Offers | Every in-stock Kuwaiti offer, sorted by total incl. delivery ascending; best row marked; each row: store wordmark, total, price + delivery, ETA, warranty type, payment marks, stock, one CTA |
| 6 | Price history | 30/90/365-day chart, 90-day default, one-sentence guidance |
| 7 | Alert | Create/edit price alert, one channel at a time (email or WhatsApp) |
| 8 | Similar products | Same category only, 2-up at 375 / 4-up at 1440 |
| 9 | Q&A / FAQ | Warranty, delivery, freshness questions a Kuwaiti shopper actually asks |

## 2. Data rules

- Kuwait stores only; KWD only; 3 decimals; bidi-isolated.
- Total = price + delivery, to 3 dp. The best row is the lowest **total**, not
  the lowest sticker price. A grey-import offer may win on price, but its badge
  stays visible next to the price.
- Every offer carries a source URL and `fetchedAt`. **Offers older than 48 h do
  not count for the buybox, the best row or the "from" figure.**
- Warranty labels are exactly: Official agent / International / Grey import,
  each with a one-sentence tooltip. Grey import is never hidden.
- Delivery: show the fee as a value ("Free delivery" is a value, not an empty
  cell); if the ETA is unknown, show "Delivery confirmed at checkout" — never a
  dash.
- Payment marks: KNET, Apple Pay, Tabby/Taly/Deema, COD — only those the store
  actually accepts.
- A "was" price appears only if Reemco observed it in `price_history`.
- Price history is Reemco's own observations. If history <14 days, show "We are
  still collecting prices for this product" instead of a misleading line.

## 3. Layout contract

| Element | 375 px | 1440 px |
|---|---|---|
| Gallery | 4:3, 343 × 257, 4 × 64 px thumbs; collapses to a 200 px media band so the buybox is above the fold | 1.15fr column, 4:3 gallery + thumbs |
| Buybox | full-width CTA, best total 32 px | .85fr column, sticky at 24 px, 22 px padding |
| Offers | single-column OfferRow stack, store at inline-start | 4-column table (1.05fr / .55fr / .95fr / auto), best row border `#1E9C8A` + `#DFF2ED` ring |
| Chart + alert | stacked below offers | side by side (1.45fr / .55fr) |
| Similar | 2-up | 4-up |

The price-history chart is always LTR (`direction="ltr"` on the SVG) in both
languages; axes do not clip in AR.

## 4. State contract

| State | Required rendering | Forbidden |
|---|---|---|
| No KW offers | EmptyState replaces the offer table; gallery and history stay; CTA becomes "Browse similar products" | empty table, dash rows, hidden page |
| Out of stock | Price shown with "Out of stock" badge; no fake urgency | "only 2 left" when stock does not say so |
| Missing image | Category fallback in the gallery + "Image via <retailer>" | broken icon, white box |
| History <14 days | The collecting-prices message, no line | invented trend, flat line claiming stability |
| Loading | Skeletons matching gallery, buybox, offer rows; one live "Loading offers…" | spinner per row |
| Stale offers | Real age shown; stale offers excluded from best/total | presenting a 3-day-old price as current |
| Variant switch | Price, offers, gallery update in place | navigation, full reload |

## 5. Performance contract

- Server render of the PDP ≤600 ms p75.
- LCP ≤2.5 s p75 at 375 × 812 on Fast 4G, cold cache.
- CLS = 0.00; INP ≤200 ms p75 (variant picker, alert dialog).
- Gallery images served as WebP at 640 px (plan §3.4 image worker).

## 6. Acceptance criteria

| ID | Criterion | How to test |
|---|---|---|
| P-01 | The best total price is visible without scrolling at 375 × 812. | Open a PDP with ≥3 KW offers at 375 × 812. Pass: the buybox total (32 px) and its CTA are inside the first viewport; fail if the shopper must scroll to see the price. |
| P-02 | Offers are sorted by total including delivery, ascending, and the first row is the true minimum. | Read every row's price + delivery, recompute totals. Pass: rows are non-decreasing by total; row 1 equals min(total) among in-stock offers with `fetchedAt` <48 h; the best row is marked. |
| P-03 | Every offer row exposes store, total, delivery fee, ETA, warranty type, payment methods, stock and CTA — none is a dash. | Inspect each row at 375 and 1440. Pass: all 8 fields present for every row; unknown ETA reads "Delivery confirmed at checkout"; no empty cell, no "—", no "N/A". |
| P-04 | Warranty labels are the three specified types and grey import is never hidden. | Find a grey-import offer. Pass: the row shows "Grey import" with a tooltip explaining it in one sentence; the label is visible next to the price even when that row is best; no "Verified" or "Middle East Version" without explanation. |
| P-05 | The offer total always equals price + delivery to 3 dp. | For 5 rows, add the displayed price and delivery. Pass: the displayed total equals the sum exactly at 3 dp; no rounding to 2 dp; no hidden fee. |
| P-06 | The price-history chart and the guidance agree, and no "was" price lacks an observation. | For a product with ≥30 days of history, read the chart data and the guidance sentence. Pass: the guidance's direction matches the plotted trend; every "was" value exists in `price_history`; the chart's average line is computed from the plotted points. |
| P-07 | The chart is LTR in AR and its axis labels do not clip. | Open the AR PDP at 375 and 1440. Pass: the SVG has `direction="ltr"`; time runs left→right; no label overlaps or clipping; tooltip shows date + price 3 dp. |
| P-08 | A price alert can be created with one channel, and the state is honest. | Tap "Create alert", choose Email, submit a valid address. Pass: exactly one channel is selectable; success shows "Alert created" and is announced via `aria-live="polite"`; an invalid address shows an error and keeps the value; the alert is persisted (reload shows the created state). |
| P-09 | When the page already shows a saffron deal flag, the alert uses the outlined variant. | Open a product with a deal flag. Pass: only one saffron-filled element is visible; the alert button is the 1 px saffron outline variant. |
| P-10 | Similar products come from the same category only. | Open 5 PDPs across categories. Pass: every similar-product card belongs to the PDP's category; zero cross-category items (no phone cases under a laptop). |
| P-11 | No KW offers renders the specified EmptyState and keeps the gallery and history. | Open a product with zero in-stock KW offers. Pass: EmptyState replaces only the offer table; gallery and history remain; the CTA reads "Browse similar products" and lands on the category. |
| P-12 | A product with <14 days of history shows the collecting-prices message, not a trend. | Open a recently added product. Pass: the message appears; no line chart claiming a trend; no "good time to buy" verdict. |
| P-13 | Every price is KWD 3 dp and no foreign store or currency appears. | Extract all prices and store names. Pass: EN prices match `^KD \d{1,3}(,\d{3})*\.\d{3}$`, AR `^\d{1,3}(,\d{3})*\.\d{3} د\.ك$`; zero SAR/EGP/AED/USD; every store is a Kuwait store. |
| P-14 | EN and AR have identical structure and component sizes. | Overlay the EN/AR renders at 375 and 1440. Pass: gallery, buybox, offer rows and chart differ by ≤2 px; AR mirrors the two-column layout; offer rows stack with store at inline-start; prices `<bdi>`-isolated. |
| P-15 | Variant selection updates price, offers and gallery in place, without navigation. | Select a different storage on a phone PDP. Pass: URL does not change; price, offer set and gallery update; unavailable variants stay visible and disabled with the reason on focus. |
| P-16 | The page carries schema.org `Product` with `Offer`/`AggregateOffer` in both languages. | Read the rendered HTML (`curl` the page) and validate with Google's Rich Results test. Pass: one `Product` object with name, image, `offers` (priceCurrency KWD, price 3 dp, availability, seller) and `aggregateOffer` low/high; no error in the validator. |
| P-17 | Keyboard order, tap targets and contrast pass. | Tab through the page in EN and AR; run axe; spot-check contrast. Pass: focus order = visual order; targets ≥44 × 44 px; axe 0 serious/critical; `#7C6B57` on `#FBF7F2` ≥4.5:1, `#0E5C55` on white ≥4.5:1. |
| P-18 | Server render ≤600 ms p75, LCP ≤2.5 s p75, CLS = 0.00. | Measure 10 PDPs server-side; Lighthouse mobile 5× at 375 Fast 4G. Pass: p75 server ≤600 ms, p75 LCP ≤2.5 s, CLS 0.00. |

## 7. Out of scope

Compare (up to 4 products) and wishlist are separate screens. Reviews beyond the
rating line are not required by this ticket.
