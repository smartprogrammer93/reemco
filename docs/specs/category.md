# Acceptance criteria — Category page

**Owner:** Product Manager · **Issue:** [REEA-1793](/REEA/issues/REEA-1793) · **Program:** [REEA-1769](/REEA/issues/REEA-1769)
**Plan:** §5.3 screen 5 and §5.4 SEO. **Design:** [`docs/design/screens.md`](../design/screens.md#screen-4--category-page). **Mockups:** `category-375-en.png`, `category-375-ar.png`, `category-1440-en.png`, `category-1440-ar.png`.
**Route:** `/c/<slug>` (EN) and `/ar/c/<slug>` (AR). **Primary canvas:** 375 × 812.

A category page is both a shopper's browse surface and Reemco's SEO landing
page. It must rank for "laptops Kuwait" in English and Arabic, and it must help
a shopper decide — not read marketing prose.

## 1. Content contract

| # | Block | Required content |
|---|---|---|
| 1 | Category hero | `#F0F9F6`, committed category illustration (96 px mobile / 160 px desktop), H1 26/40, one sentence naming Kuwait and the store count ("Compare 84 laptops from 12 Kuwait stores" / Arabic equivalent), two trust badges |
| 2 | Breadcrumb | 12 px, home → category |
| 3 | Facet controls | Same facet set as Results: brand, price, storage/size/colour, store, in stock, official warranty, delivery today |
| 4 | Top products | Same ProductCard grid as Results (2-up at 375, 4-up at 1440) |
| 5 | Buying guide | 3 cards, each one concrete decision with a spec threshold (e.g. "Choose 16 GB RAM if you edit video") |
| 6 | FAQ | Accordion, ≥4 questions covering warranty, delivery, price freshness and returns |
| 7 | SEO | `Product`/`ItemList` structured data, canonical `/c/<slug>`, `hreflang` EN↔AR, indexable in both languages |

## 2. Data rules

- Kuwait stores only; KWD only; 3 decimals; bidi-isolated.
- Counts in the hero and the grid come from the catalog, not from a lane run.
- "from" prices obey the Results rule: min total incl. delivery among in-stock
  KW offers fetched <48 h ago.
- The category illustration is also the image fallback for its products.
- Copy names Kuwait and the store count; no "our retailers", no coverage
  explanation.

## 3. Layout contract

| Element | 375 px | 1440 px |
|---|---|---|
| Hero | `#F0F9F6`, 96 px art at inline-start, H1 26 px, 2 badges | 160 px art, H1 40 px, 2 badges |
| Grid | identical to Results: 2 columns, 165.5 px, 12 px gap | 4 columns, 285 px, 20 px gap |
| Guide | 3 cards stacked | 3 cards in a row |
| FAQ | accordion, 44 px rows | accordion, 44 px rows |

## 4. State contract

| State | Required rendering | Forbidden |
|---|---|---|
| Empty category | hero + EmptyState + the guide (the guide stays useful) | blank page, hidden FAQ |
| Loading | skeleton grid at final dimensions; hero static | spinner, layout shift |
| Image failure | committed category illustration | broken icon |
| Stale data | real age in the freshness line; stale offers excluded from "from" | presenting a 3-day-old price as current |
| Unknown slug | 404 page with a link to all categories | empty hero, "no results" |

## 5. Performance contract

- Server render ≤600 ms p75 (SEO pages must be fast and server-rendered).
- LCP ≤2.5 s p75 at 375 × 812 on Fast 4G, cold cache.
- CLS = 0.00.
- Content is present in the server HTML for crawlers (no client-only render).

## 6. Acceptance criteria

| ID | Criterion | How to test |
|---|---|---|
| C-01 | The hero art is the committed SVG, never cropped or stretched. | Open `/c/laptops` and `/ar/c/laptops` at 375 and 1440. Pass: the image resolves to `docs/design/assets/categories/laptops.svg`; aspect ratio 1:1; no `object-fit: cover` crop; rendered size 96 px (375) / 160 px (1440). |
| C-02 | The H1 and the scope sentence name Kuwait and the real store count. | Read the hero copy. Pass: H1 names the category; the sentence contains "Kuwait" (AR: "الكويت") and a store count that equals the distinct KW retailers with in-stock offers on the page; no "our retailers", no coverage caveat. |
| C-03 | The product grid matches Results at both widths. | Compare `/c/laptops` with `/results?q=laptops`. Pass: same card component, same 2-up/4-up grid, same 165.5/285 px card widths, same 12/20 px gaps (≤2 px difference). |
| C-04 | Facets work and match the Results facet set. | Open the filter sheet at 375 and the inline chips at 1440. Pass: brand, price, storage/size/colour, store, in stock, official warranty, delivery today are present; applying a filter updates the grid and the count; no country facet. |
| C-05 | The buying guide has exactly 3 decisions, each with a spec threshold. | Read the guide. Pass: 3 cards; each states a decision and a measurable threshold (RAM, screen size, storage); no card is pure marketing prose; each links to a filtered subset or a product. |
| C-06 | The FAQ answers warranty, delivery, freshness and returns in ≤60 words each. | Open the accordion. Pass: ≥4 questions covering those four topics; each answer ≤60 words, names Kuwait where relevant, and matches the PDP/offer data (no contradiction with the offer table). |
| C-07 | No horizontal scroll at 375 in EN or AR, and the guide/FAQ are readable. | At 375, measure `document.documentElement.scrollWidth`. Pass: exactly 375 in both locales; guide and FAQ text wraps without clipping; AR mirrors the hero (art at inline-start) and the guide order. |
| C-08 | SEO content is present in both languages in the server HTML. | `curl` `/c/laptops` and `/ar/c/laptops` without JS. Pass: H1, scope sentence, guide and FAQ text are in the HTML; `canonical` points to the locale's own URL; `hreflang` alternates EN↔AR; JSON-LD `ItemList`/`Product` validates. |
| C-09 | Empty category renders the specified state and keeps the guide. | Open a category with zero in-stock KW offers. Pass: hero + EmptyState + guide + FAQ; no blank grid; no spinner. |
| C-10 | An unknown slug returns 404 with a route back. | Open `/c/not-a-category`. Pass: HTTP 404; the page offers a link to all categories; no empty hero. |
| C-11 | Loading uses a skeleton grid at final dimensions and the hero is static. | Throttle to Slow 4G and reload. Pass: skeleton cards match final boxes; hero does not move; CLS = 0.00; no spinner. |
| C-12 | Every price is KWD 3 dp and every store is Kuwaiti. | Extract prices and stores from the grid. Pass: regex match in EN and AR; zero foreign currency or retailer. |
| C-13 | EN and AR share identical spacing and component sizes. | Overlay the EN/AR renders at 375 and 1440. Pass: hero, grid and guide differ by ≤2 px between locales; AR mirrored; prices `<bdi>`-isolated. |
| C-14 | Server render ≤600 ms p75 and LCP ≤2.5 s p75. | Measure 10 category pages server-side; Lighthouse mobile 5× at 375 Fast 4G. Pass: p75 server ≤600 ms, p75 LCP ≤2.5 s, CLS 0.00. |

## 7. Out of scope

Compare and wishlist. Category *listing* pagination beyond the first page is
governed by the Results "Show more" rule; no new pagination widget here.
