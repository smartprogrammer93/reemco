# Screen designs v1 — Home, Results, Product, Category, Deals

**Owner:** Graphic Designer · **Issue:** [REEA-1789](/REEA/issues/REEA-1789) · **Plan:** §5.3
**Implementation:** [REEA-1790](/REEA/issues/REEA-1790) (design system in code) and the Phase 2 UI tickets.
**Canvases:** 375 px (primary) and 1440 px, in EN (LTR) and AR (RTL).
**Visual evidence:** 20 rendered PNGs in [`mockups/png/`](mockups/png/); the manifest with pixel heights is [`mockups/png/manifest.json`](mockups/png/manifest.json).

Every screen obeys the same shell: white top bar with the Reemco lockup, one
quiet freshness line ("Prices from 23 Kuwait stores · updated 1 h ago"), the
page body, and the sand-900 footer. There is no ticker, no "LIVE", no
checked/answered counters, and no all-caps labels.

---

## Screen 1 — Home

| Variant | File | Canvas |
|---|---|---|
| EN 375 | [`home-375-en.png`](mockups/png/home-375-en.png) | 375 × 3938 |
| EN 1440 | [`home-1440-en.png`](mockups/png/home-1440-en.png) | 1440 × 2666 |
| AR 375 | [`home-375-ar.png`](mockups/png/home-375-ar.png) | 375 × 3936 |
| AR 1440 | [`home-1440-ar.png`](mockups/png/home-1440-ar.png) | 1440 × 2666 |

### 375 layout (single column, 16 px margins, 8 px baseline)

1. **Top bar** 64 px: 32 px mark + 22 px wordmark; search, account, menu 44 px
   targets. Language pill is hidden at 375; the menu carries it.
2. **Freshness line** 12.5 px `#7A7266`, one line.
3. **Hero** full-bleed `#0F5F56`, padding 28/32: eyebrow 12.5 px, H1 30/1.14
   600 white, sub 15 px `#DCEFEA`, search field 44 px white + saffron 44 px
   button, four query chips 12.5 px. Total height ≈ 330 px.
4. **Category grid** 2 columns × 5 rows, 12 px gap, 165.5 px tiles with 88 px
   illustrations.
5. **Price drops** horizontal rail, 82 % card width, 12 px gap, 4 DealCards.
6. **Trending** 5 rows 72 px with rank, 52 px art, title, price.
7. **Retailer panel** `#EFF7F5`, 23-store line, six logos visible.
8. **How Reemco works** 3 stacked steps.
9. **Footer** sand-900, 4 columns stacked.

### 1440 layout (1200 content, 32 px gutters)

Hero becomes a 2-column composition: copy 1fr (H1 44/1.08, search 640 px max)
and a 380 px layered offer-card visual (two cards, 3°/ −2° rotation, `shadow-e4`).
Category grid 5 × 2 at 224 px tiles with 120 px illustrations. Price drops
4 columns at 285 px. Trending 1.35fr + retailer card .65fr. How-it-works 3
columns. Footer 4 columns.

### Hierarchy (two-second read)

Hero H1 → search → category art → saffron deal flags → price. The saffron
search button and deal flags are the only warm-saturated elements above the
fold; everything else is sand/teal. Von Restorff is used once per viewport.

### States

- Empty catalog: hero + a single EmptyState card ("No offers in Kuwait yet —
  the catalog is being filled") instead of empty grids.
- Loading: category tiles and deal cards use Skeleton shapes, never spinners.
- Search error: inline field message 13 px `#B42318` under the field, hero
  stays intact.
- AR: identical order, mirrored; Arabic H1 at 30/36 with 0.1 extra line-height;
  no letter-spacing.

### Acceptance

- Hero H1 and search are fully visible without scroll at 375 × 812.
- Category tiles are 2-up at 375 and 5-up at 1440; no tile exceeds 220 px height.
- Deal rail does not cause horizontal page scroll (overflow hidden, snap).
- Freshness line is the only system-status copy on the screen.
- EN/AR share identical spacing and component sizes.

---

## Screen 2 — Results grid

| Variant | File | Canvas |
|---|---|---|
| EN 375 | [`results-375-en.png`](mockups/png/results-375-en.png) | 375 × 2728 |
| EN 1440 | [`results-1440-en.png`](mockups/png/results-1440-en.png) | 1440 × 1688 |
| AR 375 | [`results-375-ar.png`](mockups/png/results-375-ar.png) | 375 × 2745 |
| AR 1440 | [`results-1440-ar.png`](mockups/png/results-1440-ar.png) | 1440 × 1688 |

### Layout

- Breadcrumb 12 px; H1 26 px (375) / 34 px (1440); one quiet line
  "128 products · 23 Kuwait stores · updated 1 h ago".
- Controls: at 375 only **Filters** (36 px pill) and **Lowest price** sort are
  visible; facets live in the FilterSheet. At 1440 the facet chips are inline:
  Category, Brand, Price, Store, In stock, Official warranty, Delivery today.
- Grid: 2 columns at 375 (165.5 px, 12 px gap), 4 at 1440 (285 px, 20 px gap).
- Card anatomy exactly as [ProductCard](components.md#1-productcard).
- Result count line 12.5 px above the grid; "Show more products" 44 px ghost
  button centred after 8 cards.

### Content rules

- A generic query ("air fryer", "غسالة") is a category listing; never
  "no exact match".
- Every card has a real image or the category fallback; no white boxes.
- "from" is the minimum total incl. delivery among in-stock KW offers.
- Variants are grouped under one card (family card), not six near-identical
  cards.
- Deal flag only for drops observed in our own history.

### States

- 0 results: EmptyState with the query echoed and one action ("Browse air
  fryers") — no "similar items" apology copy.
- Partial image load: category illustration, never a broken icon.
- Slow catalog: 8 Skeleton cards matching final dimensions.
- AR: grid order mirrors; facet chips read right-to-left; prices isolated.

### Acceptance

- 2 cards visible in the first 375 × 812 viewport with title and price; 4 at 1440.
- No card exceeds 440 px; grid never renders more than 16,800 px of page for a
  single query (the old failure).
- Filters button opens the FilterSheet; count on the apply button matches the
  header count.
- Sorting control is reachable and announces the selected sort.

---

## Screen 3 — Product page

| Variant | File | Canvas |
|---|---|---|
| EN 375 | [`product-375-en.png`](mockups/png/product-375-en.png) | 375 × 3898 |
| EN 1440 | [`product-1440-en.png`](mockups/png/product-1440-en.png) | 1440 × 2095 |
| AR 375 | [`product-375-ar.png`](mockups/png/product-375-ar.png) | 375 × 3964 |
| AR 1440 | [`product-1440-ar.png`](mockups/png/product-1440-ar.png) | 1440 × 2095 |

### 375 layout

Gallery 4:3 (343 × 257) + 4 thumbnails 64 px; title 24/1.22, clamped to two
lines at 375; sub 13.5; rating 12.5; VariantPicker (storage, colour); buybox with
best total price 32 px, store, delivery, full-width CTA, trust badges; Offers
section stacked (OfferRow mobile form); price history chart; AlertButton; similar
products 2-up; footer. At 375 the buy side (title, picker, buybox) paints before
the gallery so the price and CTA land in the first viewport (board decision
2026-12-07); the gallery follows immediately below it.

### 1440 layout

Two columns 1.15fr / .85fr: gallery 4:3 and thumbs left, title/variants/buybox
right (buybox sticky at 24 px, 22 px padding). Offers + chart side by side
(1.45fr / .55fr): offers table 4 columns, chart and alert stacked right.
Similar products 4-up.

### Offer table rules

- Sorted by **total price including delivery**, ascending; the best row is
  marked and keeps its warranty badge visible.
- Each row shows store logo, total, price + delivery, ETA, warranty type,
  payment methods, stock, and one CTA.
- Warranty labels: Official agent / International / Grey import / Warranty not
  stated — with a tooltip explaining each in one sentence. Grey import is never
  hidden. "Warranty not stated" means the store does not publish a warranty on
  the product page, so the shopper checks it at checkout.
- In-stock rows come first, sorted by total; out-of-stock rows follow under
  their own small "Out of stock" heading.
- Kuwait only, KWD only.

### Price history and alert

- 90-day default, 30/365 switch; guidance states whether now is a good time and
  why, in one sentence; the chart is LTR in both languages.
- Alert CTA uses the outlined saffron variant when the page already has a
  saffron deal flag.

### States

- No KW offers: EmptyState replaces the table, gallery and history stay; CTA
  becomes "Browse similar products".
- Out of stock: price shown with "Out of stock" badge; no fake urgency.
- Missing image: category fallback + "Image via <retailer>" only in the gallery.
- AR: mirror the two-column layout; title 24/28; the offer rows stack at 375
  with the store at inline-start.

### Acceptance

- The best total and its "Go to store" CTA are visible without scrolling at
  375 × 812, on a multi-offer page and on a page with the variant picker.
- Every offer row has delivery, warranty and payment data; none is a dash.
- The chart and guidance agree; no "was" price without an observed history.
- EN/AR identical structure and component sizes.

---

## Screen 4 — Category page

| Variant | File | Canvas |
|---|---|---|
| EN 375 | [`category-375-en.png`](mockups/png/category-375-en.png) | 375 × 3648 |
| EN 1440 | [`category-1440-en.png`](mockups/png/category-1440-en.png) | 1440 × 2347 |
| AR 375 | [`category-375-ar.png`](mockups/png/category-375-ar.png) | 375 × 3666 |
| AR 1440 | [`category-1440-ar.png`](mockups/png/category-1440-ar.png) | 1440 × 2347 |

### Layout

Category hero `#EFF7F5` with the committed category illustration (96 px mobile,
160 px desktop), H1 26/40, one sentence of scope, and two trust badges. Facet
controls, top-products grid (same ProductCard), buying guide 3 cards, FAQ
accordion. Breadcrumb and `/c/<slug>` canonical are implementation details.

### Content rules

- Category copy names Kuwait and the store count ("Compare 84 laptops from 12
  Kuwait stores").
- Buying guide is three concrete decisions, not marketing prose.
- FAQ answers the warranty/delivery/freshness questions a Kuwaiti shopper
  actually asks.
- The category illustration doubles as the image fallback for its products.

### States

- Empty category: hero + EmptyState + guide (guide stays useful).
- Loading: skeleton grid, hero is static.
- AR: hero mirrors (art at inline-start), guide cards order mirrors.

### Acceptance

- Category hero art is never cropped or stretched.
- Grid matches Results at both widths.
- Guide and FAQ are readable at 375 without horizontal scroll.
- SEO landing content is present in both languages.

---

## Screen 5 — Deals / price drops

| Variant | File | Canvas |
|---|---|---|
| EN 375 | [`deals-375-en.png`](mockups/png/deals-375-en.png) | 375 × 2105 |
| EN 1440 | [`deals-1440-en.png`](mockups/png/deals-1440-en.png) | 1440 × 1787 |
| AR 375 | [`deals-375-ar.png`](mockups/png/deals-375-ar.png) | 375 × 2085 |
| AR 1440 | [`deals-1440-ar.png`](mockups/png/deals-1440-ar.png) | 1440 × 1787 |

### Layout

H1 + one line explaining validation; category chips; deal list rows (96 px art
mobile / 132 px desktop, title, store, now + was, drop timestamp, −% badge,
CTA); validation note card; "View all 214 drops" button.

### Rules

- Only validated drops: the was-price must exist in our own price history within
  30 days. A retailer's strikethrough is ignored and never imported.
- Kuwait only; KWD 3 dp; "Drop seen 3 h ago" uses relative time.
- The validation note is plain shopper language, not a policy essay.
- No fake urgency ("only 2 left" only when stock says so).

### States

- No drops today: EmptyState "No verified drops today — check back after 6 pm"
  with a link to all deals.
- Stale data: row keeps the price but the freshness line says "updated 2 days
  ago"; a drop older than 48 h is not labelled "today".
- AR: mirrored list, timestamp localised, price isolated.

### Acceptance

- Every visible was-price maps to a price-history observation.
- Discount % matches now/was.
- No non-KW store or non-KWD price appears.
- Rows are 44 px+ tappable and the CTA is a separate target.

---

## Cross-screen design QA (hand to QA with exact viewports)

Run at **375 × 812** and **1440 × 900**, EN and AR, against one fixed
`/__commit.txt` stamp:

1. Hero/home first paint: H1 + search visible, no plumbing copy.
2. Results: 2/4-up grid, real images or fallbacks, prices 3 dp, store logos.
3. PDP: offers sorted by total, warranty/delivery/payment visible, chart LTR in AR.
4. Category: hero art, guide, FAQ, no horizontal scroll.
5. Deals: validated was-prices, relative timestamps.
6. Empty/loading/error states: same care, no spinner, no layout shift.
7. Contrast spot-check: `#7A7266` on `#FBFAF7` (5.0:1), `#0F5F56` on white
   (7.83:1), saffron flags with `#2B1503` ink (4.84:1), deal green on
   `#E7F4EC` (5.84:1).

Report any deviation from the specified px values as a visual defect with the
screen, viewport, language and the component name.
