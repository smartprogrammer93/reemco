# Acceptance criteria — Home

**Owner:** Product Manager · **Issue:** [REEA-1793](/REEA/issues/REEA-1793) · **Program:** [REEA-1769](/REEA/issues/REEA-1769)
**Plan:** §5.3 screen 1. **Design:** [`docs/design/screens.md`](../design/screens.md#screen-1--home), [`components.md`](../design/components.md). **Mockups:** `home-375-en.png`, `home-375-ar.png`, `home-1440-en.png`, `home-1440-ar.png`.
**Route:** `/` (EN) and `/ar` (AR). **Primary canvas:** 375 × 812.

The home page has one job: get a Kuwaiti shopper from "I want X" to a
results page in one tap, and prove on the way that Reemco knows Kuwait. The
first viewport decides whether the shopper comes back.

## 1. Content contract

Everything below is required at launch. Anything not listed is out of scope.

| # | Block | Required content | Source |
|---|---|---|---|
| 1 | Top bar, 64 px | Reemco lockup (32 px mark + 22 px wordmark), search entry, account, menu; 44 px targets; language switch reachable from the menu at 375 | static + catalog |
| 2 | Freshness line | One line, 13 px `#7C6B57`: "Prices from 23 Kuwait stores · updated 1 h ago" / "أسعار من 8 متاجر كويتية · محدّثة الآن". The Arabic count takes its counted-noun form (1 متجر واحد · 2 متجرين · 3–10 متاجر · 11+ متجرًا) and the verb agrees with `أسعار` (`محدّثة`). Store count and age come from the catalog | catalog `retailers`, `offers.fetchedAt` |
| 3 | Hero | Eyebrow, H1, sub-line, 44 px search field + saffron 44 px submit, four query chips (two EN, two AR on the AR page) | static + `docs/queries/top500.csv` |
| 4 | Category grid | The 10 committed categories with the committed SVG art: Phones, Laptops, TVs, Gaming, Appliances, Beauty, Home, Grocery, Audio, Watches. Each tile links to its `/c/<slug>` | `docs/design/assets/categories/` |
| 5 | Price drops rail | Up to 4 DealCards; every was-price observed in Reemco's own price history within 30 days; no retailer strikethrough | `price_history` |
| 6 | Trending in Kuwait | 5 ranked rows: rank, 52 px art, title, current price | catalog demand counter |
| 7 | Retailer panel | `#F0F9F6` panel, 23-store line, six retailer marks | `docs/design/assets/stores/` |
| 8 | How Reemco works | 3 steps: search → compare total price → buy at the store | static |
| 9 | Footer | sand-900, 4 columns | static |

## 2. Data rules (apply to every block)

- Kuwait stores only; every price is KWD with 3 decimals (`KD 13.900` /
  `13.900 د.ك`), isolated with `<bdi>`.
- Every offer rendered on this page must come from the catalog and carry a
  source URL and a `fetchedAt` timestamp. **An offer older than 48 h is never
  used for a price, a "from" figure or a deal.**
- A deal card's `was` price must exist in `price_history` within 30 days. A
  retailer-claimed strikethrough is never imported.
- No hand-written offer data in the page code. If the catalog is empty, say so
  (see §4), do not invent examples.

## 3. Layout contract

| Element | 375 px | 1440 px |
|---|---|---|
| Content width | 16 px margins, single column | 1200 px content, 32 px gutters |
| Hero | full-bleed `#0E5C55`, padding 28/32, H1 30/1.14 600 white, sub 15 px `#DFF2ED`, search 44 px, 4 chips 12.5 px, ≈330 px tall | 2 columns: copy 1fr (H1 44/1.08, search ≤640 px) + 380 px layered offer-card visual, 3°/ −2° rotation, `shadow-e4` |
| Category grid | 2 columns × 5 rows, 12 px gap, 165.5 × 176 px tiles, 88 px art | 5 × 2, 224 × 220 px tiles, 120 px art |
| Price drops | horizontal rail, 82 % card width, 12 px gap, 4 DealCards, overflow hidden + snap | 4 columns, 285 px |
| Trending | 5 rows × 72 px | 1.35fr list + .65fr retailer card |
| How it works | 3 stacked steps | 3 columns |
| Footer | 4 columns stacked | 4 columns |

The saffron search button and the deal flags are the only warm-saturated
elements above the fold (Von Restorff once per viewport).

## 4. State contract

| State | Required rendering | Forbidden |
|---|---|---|
| Loading | Category tiles and deal cards use `Skeleton` shapes at the final dimensions; hero is static | spinner, layout shift, blank page |
| Empty catalog | Hero + one `EmptyState` card: "No offers in Kuwait yet — the catalog is being filled." / Arabic equivalent | empty grids, "0 results" plumbing, invented demo products |
| Search error | inline field message 13 px `#B42318` under the field; hero intact; typed text kept | alert dialog, cleared input |
| Stale data (>48 h) | freshness line states the real age ("updated 2 days ago"); no price from a stale offer is shown as current | "LIVE", ticking clock |
| Missing image | committed category illustration for that tile/product | broken icon, white box |
| Reduced motion | transitions ≤120 ms or removed | shimmer under `prefers-reduced-motion` |

## 5. Copy contract

The only system-status sentence on this page is the freshness line. The
rendered page text (EN and AR) must not contain any of: `LIVE`, `MIZAN`,
`CALIBRATED`, `responding retailers`, `PARTIAL`, `checked`, `answered`,
`no offers`, `collection`, `fan-out`, `Verified`, `similar items`, `X OF Y`.
Labels are sentence case, never all-caps; no monospace outside tabular numerals.

## 6. Performance contract

- LCP ≤ 2.5 s p75 at 375 × 812, cold cache, throttled "Fast 4G"
  (1.6 Mbps down / 750 kbps up / 150 ms RTT) — plan §1 W6.
- CLS = 0.00: every image and skeleton reserves its final box.
- INP ≤ 200 ms p75 on the search field and chips.
- Server render of `/` ≤ 600 ms p75 (plan §1 search server time, W6).

## 7. Acceptance criteria

Each criterion names the route, viewport, locale and the exact measurement. A
tester who has never spoken to the PM can run every row.

| ID | Criterion | How to test |
|---|---|---|
| H-01 | Hero H1 and search are fully visible without scrolling at 375 × 812, EN and AR. | Open `/` and `/ar` at 375 × 812 with device emulation. Pass: both H1 and the search input are inside the first viewport with no scroll; fail if either is clipped. |
| H-02 | Search submits to results in both languages. | Type `iphone 17 pro` on `/`, press Enter; repeat with `ايفون 17 برو` on `/ar`. Pass: URL becomes `/results?q=iphone%2017%20pro` (resp. the AR query) and the results page renders the query in its H1. |
| H-03 | Autocomplete works in EN and AR and is keyboard operable. | Type 2 characters (`ip`, `ايف`). Pass: a list of ≤8 suggestions appears within 300 ms, covering products, brands and categories; ArrowDown/ArrowUp move the highlight, Enter opens the highlighted suggestion, Esc closes the list; each suggestion is reachable by Tab. |
| H-04 | Category grid is exactly 2-up at 375 and 5-up at 1440, and no tile exceeds 220 px height. | Measure tile count per row and heights at both widths. Pass: 2 per row at 375, 5 per row at 1440; max height 176 px (375) / 220 px (1440); all 10 categories present. |
| H-05 | Every category tile links to a real category page. | Click each of the 10 tiles. Pass: each lands on `/c/<slug>` (AR: `/ar/c/<slug>`) and the page H1 names the category; no 404. |
| H-06 | Category art is the committed SVG and is never cropped or stretched. | Inspect each tile image. Pass: `src` resolves under `docs/design/assets/categories/`; rendered aspect ratio is 1:1; no `object-fit: cover` crop. |
| H-07 | The price-drops rail never causes horizontal page scroll. | At 375, swipe the rail. Pass: `document.documentElement.scrollWidth === 375`; rail scrolls inside its own container with snap; page does not move sideways. |
| H-08 | Every deal card's was-price maps to a price-history observation ≤30 days old, and the discount matches. | For each of the 4 cards, take the product id, read its `price_history` for 30 days, recompute `1 − now/was` to whole percent. Pass: the observed was-price exists on that date and the badge equals the recomputed percent; fail if no observation exists. |
| H-09 | No offer older than 48 h is used for any price on the page. | Read the `fetchedAt` of every offer behind the 4 deal cards and the 5 trending rows. Pass: every `fetchedAt` is <48 h old at render time; a stale product is either omitted or labelled with its real age. |
| H-10 | The freshness line is the only system-status copy on the page. | Render `/` and `/ar`, take `document.body.innerText`, search for the banned strings in §5. Pass: zero hits; exactly one freshness line is present and it names a store count and an age. |
| H-11 | Prices are KWD, 3 decimals, bidi-isolated, in both languages. | Extract every price string from the rendered page. Pass: EN matches `^KD \d{1,3}(,\d{3})*\.\d{3}$`, AR matches `^\d{1,3}(,\d{3})*\.\d{3} د\.ك$`; each is inside `<bdi>`; no `$`, `SAR`, `EGP`, `AED`; no 2-decimal price. |
| H-12 | No non-Kuwaiti store appears anywhere on the page. | List every retailer name/logo rendered. Pass: all 23 names are Kuwait stores from `docs/retailers.md`; zero foreign retailers (no Nahdi, Jarun SA, Amazon.eg, Danube, Aster, BinSina). |
| H-13 | EN and AR share identical spacing and component sizes. | Overlay the EN and AR renders at 375 and 1440. Pass: top-bar height, hero height, tile width/height, rail card width and gaps differ by ≤2 px between locales; AR is mirrored (menu on the left, art at inline-start). |
| H-14 | Empty catalog renders the specified state. | Point the page at an empty catalog (staging flag or fixture). Pass: hero + one `EmptyState` card with the specified copy; no empty grid, no spinner, no invented product. |
| H-15 | A failed autocomplete/search request shows the inline error and keeps the typed value. | Block `/api/search` (DevTools request blocking), type a query. Pass: 13 px `#B42318` message under the field, input retains the text, hero intact, no dialog. |
| H-16 | Loading uses skeletons at final dimensions, never a spinner. | Throttle to Slow 4G and reload. Pass: skeleton tiles and cards match the final boxes; no spinner; CLS measured in the Performance panel = 0.00. |
| H-17 | LCP ≤ 2.5 s and INP ≤ 200 ms at 375 × 812 on Fast 4G. | Lighthouse mobile run (or Playwright trace) at 375, cold cache, 5 runs. Pass: LCP p75 ≤ 2.5 s, INP p75 ≤ 200 ms; server render ≤600 ms p75 in the same run. |
| H-18 | Arabic is real Arabic, not machine-mirrored English. | Read the AR page as a native speaker. Pass: H1, sub-line, chips, category labels, how-it-works steps and empty state are idiomatic Kuwaiti Arabic; no English string except brand names and "KD"-free prices; no letter-spacing; Arabic H1 line-height 36 px. |
| H-19 | The "How Reemco works" block has exactly 3 steps and no policy prose. | Read the block at 375 and 1440. Pass: 3 steps, each ≤12 words, naming search, total price and buying at the store; no paragraph longer than 2 lines. |
| H-20 | Keyboard and screen-reader order matches visual order, and every target is ≥44 px. | Tab through the page at 375; run axe. Pass: focus order = visual order in EN and AR; no target <44 × 44 px; axe reports 0 serious/critical issues. |

## 8. Out of scope for this ticket

Compare, wishlist, price alerts and the PWA install prompt are separate screens
(plan §5.3 item 6); they are not acceptance criteria here. Domain, affiliate
links and legal copy are deferred until after launch.
