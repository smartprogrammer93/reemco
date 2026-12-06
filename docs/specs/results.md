# Acceptance criteria — Results

**Owner:** Product Manager · **Issue:** [REEA-1793](/REEA/issues/REEA-1793) · **Program:** [REEA-1769](/REEA/issues/REEA-1769)
**Plan:** §5.3 screen 2. **Design:** [`docs/design/screens.md`](../design/screens.md#screen-2--results-grid), [`components.md`](../design/components.md#1-productcard). **Mockups:** `results-375-en.png`, `results-375-ar.png`, `results-1440-en.png`, `results-1440-ar.png`.
**Route:** `/results?q=<query>` (EN) and `/ar/results?q=<query>` (AR). **Primary canvas:** 375 × 812.

This is the Moment of Truth. A shopper who searched "air fryer" or "غسالة" must
see real Kuwaiti products with real photos and real totals in the first
viewport — not a disclaimer, not an 800 px card, not an empty box.

## 1. Content contract

| # | Element | Required content |
|---|---|---|
| 1 | Breadcrumb | 12 px, home → query; AR mirrored |
| 2 | H1 | The query, verbatim (26 px at 375 / 34 px at 1440) |
| 3 | Count line | One 12.5 px line: "128 products · 23 Kuwait stores · updated 1 h ago" / Arabic equivalent. Counts come from the catalog result set |
| 4 | Controls | 375: a **Filters** pill (36 px) and a sort control. 1440: inline facet chips — Category, Brand, Price, Store, In stock, Official warranty, Delivery today |
| 5 | Grid | ProductCard, exactly as `components.md` §1: image or category fallback, title (2-line clamp), "from **KD n.nnn**", "at 7 stores", up to 3 store marks, deal badge only for an observed drop |
| 6 | Variants | One family card per product with a "6 colours"/"4 storage" chip; not six near-identical cards |
| 7 | More | "Show more products" 44 px ghost button after 8 cards |
| 8 | Sorts | Relevance, lowest price, biggest drop, most stores |

## 2. Data rules

- Kuwait stores only, KWD only, 3 decimals, bidi-isolated.
- "from" = the minimum **total including delivery** among in-stock Kuwaiti
  offers. A cheaper sticker price with a delivery fee does not win.
- An offer older than 48 h never sets "from", the store count or a deal badge.
- A deal badge appears only when the drop exists in `price_history` (30 days).
- Every offer carries a source URL and `fetchedAt`; no invented data, no
  retailer-claimed strikethrough.
- No country facet (Saudi/Egypt are gone). Kuwait is the only market.

## 3. Layout contract

| Element | 375 px | 1440 px |
|---|---|---|
| Content | 16 px margins | 1200 px content, 32 px gutters |
| Grid | 2 columns, 165.5 px cards, 12 px gap | 4 columns, 285 px cards, 20 px gap |
| Card height | ≤440 px, image box 1:1 reserved | ≤440 px |
| Controls | Filters pill + sort only; facets in FilterSheet | inline facet chips |
| Page length | first page 8 cards + "Show more"; never >16,800 px for one query | same cap |

## 4. State contract

| State | Required rendering | Forbidden |
|---|---|---|
| Loading | 8 Skeleton cards at final dimensions; count line may show "Loading products…" once | spinner, blank grid, layout shift |
| 0 results | EmptyState echoing the query + one action ("Browse air fryers" → the category page) | "no exact match", "similar items" apology, invented products |
| Generic query ("air fryer", "غسالة") | The category listing for that category | zero results, disclaimer copy |
| Image failure | Committed category illustration for that category | broken icon, white box, placeholder glyph |
| Out of stock | Card keeps the product; price shown with "Out of stock" badge | hidden product, fake urgency |
| Partial data | A card with no store count is not rendered as "0 stores"; show the stores that exist | dash, "—" |
| Slow lane | Results stream from the catalog; a late lane never blanks an already-painted card | page finalising empty before data arrives |
| Reduced motion | shimmer removed under `prefers-reduced-motion` | infinite animation |

## 5. Performance contract

- Server render of `/results` ≤600 ms p75 (plan §1, W6).
- LCP ≤2.5 s p75 at 375 × 812 on Fast 4G, cold cache.
- CLS = 0.00; INP ≤200 ms p75.
- The first 8 cards must be server-rendered or streamed; no client-only shell.

## 6. Acceptance criteria

| ID | Criterion | How to test |
|---|---|---|
| R-01 | At 375 × 812, two cards are visible in the first viewport with title and price. | Open `/results?q=iphone+17+pro` at 375 × 812. Pass: ≥2 cards fully visible with image, title and "from" price; fail if the first card is cut off or price is below the fold. |
| R-02 | At 1440 × 900, four cards are visible in the first viewport. | Same query at 1440. Pass: 4 cards with title and price above the fold; grid width 285 px, gap 20 px. |
| R-03 | No card exceeds 440 px and no single query renders a page taller than 16,800 px. | Measure every card's `getBoundingClientRect().height` and `document.documentElement.scrollHeight` on 5 queries from `docs/queries/top500.csv` (one per category). Pass: max card height ≤440 px; page height ≤16,800 px before "Show more". |
| R-04 | A generic query returns the category listing, not a zero-result page. | Open `/results?q=air+fryer`, `/results?q=غسالة`, `/results?q=nivea+cream`. Pass: each renders ≥8 cards whose category matches the query's category; the string "no exact match" / "عناصر مشابهة" never appears. |
| R-05 | Variants are grouped under one family card. | Search a variant-heavy model (e.g. `iphone 16`). Pass: one card per family with a variant chip ("6 colours"); the count of near-identical cards for the same family is 1, not 6. |
| R-06 | Every "from" price equals the minimum total incl. delivery among in-stock KW offers fetched <48 h ago. | Pick 5 cards, open each product page, read the offer table, recompute min(price + delivery) among in-stock rows with `fetchedAt` <48 h. Pass: the card's "from" equals that figure to 3 dp; a stale or out-of-stock offer never wins. |
| R-07 | Every card has a real image or the committed category fallback — zero white boxes. | On 20 queries across the 8 categories, count cards whose image is blank/broken. Pass: 0 cards with an empty image box; failures show the category SVG. |
| R-08 | No non-KWD price and no non-Kuwaiti store appears in the grid. | Extract all prices and retailer names from 10 queries. Pass: every price matches `^KD \d{1,3}(,\d{3})*\.\d{3}$` (AR: `… د\.ك`); every store is in `docs/retailers.md`; zero SAR/EGP/AED, zero Nahdi/Amazon.eg/Jarir SA. |
| R-09 | Filters open, apply and count correctly at 375. | Tap Filters, select Brand = Apple and In stock. Pass: FilterSheet opens with ≥44 px rows; the Apply button reads "Show N products"; after applying, the header count equals N and the grid contains only in-stock Apple products. |
| R-10 | The sort control changes order and announces the selection. | Switch to "Lowest price". Pass: first card's "from" is the lowest of the set; the control exposes the selected value to assistive tech (`aria-selected`/`aria-pressed` or a live announcement); switching back to Relevance restores the original order. |
| R-11 | Facets are Kuwait-only and include the required set. | Open the filter sheet at 375 and the inline chips at 1440. Pass: Category, Brand, Price, Store, In stock, Official warranty, Delivery today are present; no Country/السوق facet; no Saudi/Egypt option anywhere. |
| R-12 | 0 results renders the specified EmptyState. | Search a nonsense string (`zzzzqqq`). Pass: one EmptyState with the query echoed and one action button; no spinner; the action lands on a real category page. |
| R-13 | Loading uses 8 skeletons at final dimensions. | Throttle to Slow 4G and reload. Pass: 8 skeletons, identical outer dimensions to loaded cards, no spinner, CLS = 0.00. |
| R-14 | A stale catalog never presents an old offer as current. | Force a fixture where the only offer is 72 h old. Pass: the card shows the offer with its real age in the freshness line, and "from" does not use it as a live price. |
| R-15 | EN and AR are structurally identical and mirrored. | Overlay `results-375-en` and `results-375-ar` renders. Pass: same number of rows/columns, same card width/gap within 2 px; facet chips read right-to-left in AR; prices are `<bdi>`-isolated; title clamp still 2 lines. |
| R-16 | Keyboard order equals visual order and every target is ≥44 px. | Tab through the grid and controls in EN and AR. Pass: focus order matches visual order; no target <44 × 44 px; axe reports 0 serious/critical issues. |
| R-17 | The count line is the only system-status copy on the page. | Take `document.body.innerText` and search for `LIVE`, `MIZAN`, `responding`, `PARTIAL`, `checked`, `answered`, `no offers`, `collection`, `fan-out`, `Verified`, `similar items`. Pass: zero hits; the single count line names products, stores and freshness. |
| R-18 | Server render ≤600 ms p75 and LCP ≤2.5 s p75. | Run 10 queries through the box, record server time; run Lighthouse mobile 5× at 375 Fast 4G. Pass: p75 server ≤600 ms, p75 LCP ≤2.5 s, CLS 0.00. |

## 7. Out of scope

Compare and wishlist are separate screens. Category-page SEO copy is covered by
`category.md`. No new coverage-counting copy, no lane-status widgets.
