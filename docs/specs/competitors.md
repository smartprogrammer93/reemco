# Competitor teardown — Pricena Kuwait and Google Shopping Kuwait

**Owner:** Product Manager · **Issue:** [REEA-1793](/REEA/issues/REEA-1793) · **Program:** [REEA-1769](/REEA/issues/REEA-1769)
**Plan:** §5.3 (competitive angle). **Measured:** 2026-12-06, from the office
container, against the public sites — not from memory.
**Screenshots:** [`evidence/`](evidence/). **Applies to:** the five screen specs
in this folder.

This teardown answers one question: what must Reemco's screens do that the two
Kuwaiti alternatives do not? It is evidence for the acceptance criteria, not a
market essay.

## 0. Method and limits

| Item | Detail |
|---|---|
| Pricena KW | `https://kw.pricena.com/en/` and `/ar/`, search `?s=`, product and mobile-phones category pages; fetched with a real browser (Playwright Chromium) at 375 × 812 and 1440 × 900 |
| Google Shopping KW | `https://www.google.com/shopping?gl=KW&hl=en` and `hl=ar`, 375 × 812 and 1440 × 900 |
| Evidence | `evidence/pricena-home-375-en.png`, `pricena-home-375-ar.png`, `pricena-home-1440-en.png`, `pricena-search-375-en.png`, `pricena-search-1024-ar.png`, `google-shopping-375-en.png`, `google-shopping-908-ar.png`, `google-shopping-1440-en.png` |
| Canvas note | Pricena and Google Shopping both render wider than the viewport, so several shots are captured at the page's own width (1024 px Pricena, 908 px Google AR). The 375 px shots show what the shopper actually sees: a clipped left slice. |
| Not measured | Google's query-level shopping tiles: `google.com/search?...&udm=28` returned a reCAPTCHA to the office IP on this date. The `/shopping?gl=KW` landing surface rendered and is what the Google rows below describe. Re-check the query surface from a non-throttled IP before quoting Google numbers. |
| Data honesty | Every figure below is a count or a quote from the rendered page or its HTML. Where a number comes from the competitor's own copy, it is quoted as theirs, not verified against their catalog. |

## 1. Pricena Kuwait

### 1.1 What a shopper gets (measured)

| Observation | Evidence |
|---|---|
| Header claims "Search millions of products from **18 stores in Kuwait**". The Mobile Phones category copy says the category has "more than **630 products and 120 brands, sold by 9 Stores**", while the same page's result header says "**1500+ results**". The two counts describe different things (products vs offer rows) and are not reconciled. | `pricena-home-375-en.png`; `kw.pricena.com/en/mobile-tablets/mobile-phones` HTML |
| The layout is a fixed **1024 px** page. At a 375 × 812 viewport `document.documentElement.scrollWidth` is **1024** on home, search, EN and AR. The mobile shopper pans sideways; there is no 375 px design. | measured in Playwright; `pricena-home-375-en.png` (1024 px wide) |
| Search is keyword matching: `iphone 17 pro` returns phone cases, earbuds and keyboards alongside the phones. There is no family/variant grouping. The search page is **9,345 px** tall at 375. | `pricena-search-375-en.png` |
| Result rows show "from N nearby stores", the store price, "Free Shipping" / "+5.00 Shipping" and "Go to Shop". No delivery ETA, no payment marks, no warranty type on the list. | search HTML |
| The PDP has Compare Prices / Videos / Price Tracking / Specs / Ratings tabs, "Best Price from 3 online shops KWD 369.75 from Noon", 12 variants listed as 12 separate links, per-offer warranty free text ("1 year warranty", "2-year warranty if seller is noon"), payment free text ("Visa, COD, MasterCard, Amex"), "Price updated 19 hours ago", and a city/retailer filter (Kuwait City; Xcite, LuLu, Next). | `kw.pricena.com/en/product/apple-iphone-17-pro-max-price-in-kuwait` HTML |
| Price alert is email-only ("We'll send you an email when the price drops…"). Price tracking exists but excludes Amazon ("Amazon pricing is not included in price tracking/graph"). | same PDP |
| International stores are mixed in: Farfetch and Ounass appear next to Noon and Xcite in KW results. | search HTML |
| The Kuwait category copy is copied from the UAE: "be sure it works in the Kuwait with **Etisalat and Du**" — neither is a Kuwaiti telco. | `kw.pricena.com/en/mobile-tablets/mobile-phones` HTML |
| Sorts: Featured, Price Low to High, Price High to Low, Price Drop, Price Drop %, Popular, New, Rating. Filters: brand, price, store, capacity, SIM slots, OS, RAM, display size, core processor, show out of stock. | category HTML |
| Arabic site exists, but product titles stay English ("Renewed - iPhone 14 Pro Max…"), and prices are 2-decimal KWD in Arabic ("213.85 دينار"), not the 3-decimal `13.900 د.ك` format Reemco requires. | `pricena-home-375-ar.png`, `pricena-search-1024-ar.png` |
| Prices are whole-KWD or 2-decimal ("KWD 18", "KWD 10.90"), not 3 dp. Several search cards render a broken image tile with the alt text ("Aa") instead of a product photo. | `pricena-search-375-en.png` |

### 1.2 Strengths to respect

- **Depth in electronics.** Deep spec facets (RAM, OS, display size, SIM slots)
  and a price-drop sort that shoppers actually use.
- **Price tracking + alerts** exist and are visible on the PDP.
- **Retailer breadth** in phones (Noon, Xcite, LuLu, Next, Farfetch, Ounass).
- **SEO landing copy** on category pages with counts, ranges and brand lists.

### 1.3 Where Reemco beats it

| Pricena gap | Reemco requirement | Spec |
|---|---|---|
| No mobile layout: 1024 px fixed at 375, 9,345 px search page | 375 px is the primary canvas; 2-up grid, page ≤16,800 px, no horizontal scroll | [home.md](home.md) H-04, H-07; [results.md](results.md) R-01, R-03, R-15 |
| Keyword search returns accessories for a phone query; no family grouping | Generic queries are a category listing; variants grouped under one family card | [results.md](results.md) R-04, R-05 |
| Delivery fee is a shipping string, no ETA, no payment marks, no warranty type | Every offer row carries total = price + delivery, ETA, warranty type with tooltip, payment marks, stock, CTA | [product.md](product.md) P-03, P-04, P-05 |
| Warranty is free text per store ("2-year warranty if seller is noon") | Three fixed labels (Official agent / International / Grey import), grey import never hidden | [product.md](product.md) P-04 |
| Alerts are email-only | One channel at a time: email or WhatsApp | [product.md](product.md) P-08 |
| Mixed international stores in KW results | Kuwait stores only, KWD only | [results.md](results.md) R-08; [deals.md](deals.md) D-03 |
| Arabic page with English product titles, 2-decimal prices ("213.85 دينار") | Arabic-first parity: real Arabic copy, `13.900 د.ك`, mirrored layout | [home.md](home.md) H-18; every screen's EN/AR criterion |
| 2-decimal or whole-KWD prices ("KWD 18", "KWD 10.90") and broken image tiles on search cards | KWD 3 dp everywhere; every card has a real image or the committed category fallback | [results.md](results.md) R-07, R-08; [home.md](home.md) H-11 |
| UAE telcos in Kuwait copy | Copy names Kuwait and the real store count | [category.md](category.md) C-02 |
| Unreconciled counts ("630 products" vs "1500+ results") | One count line that names products, stores and freshness, from one catalog query | [results.md](results.md) R-17 |
| A retailer strikethrough is the deal | Only validated drops from Reemco's own history; no fake urgency | [deals.md](deals.md) D-01, D-02, D-06 |

## 2. Google Shopping Kuwait

### 2.1 What a shopper gets (measured)

| Observation | Evidence |
|---|---|
| `google.com/shopping?gl=KW` redirects to `udm=28` and renders a **Browse categories** carousel of global categories — Apparel, Home & Garden, Electronics, Health & Beauty, Home Improvement, Toys & Games — followed by **Web results** (deals sites, Instagram pages, local store panels). In the first 812 px there is **no KWD price at all**. | `google-shopping-375-en.png`, `google-shopping-1440-en.png` |
| The page is not a 375 px design: `scrollWidth` is **1339 px** at a 375 viewport (EN); in AR the page measured **908–1009 px**. The shopper pans sideways. | measured in Playwright |
| Arabic (`hl=ar`) translates the chrome and the categories, but the results are web results, not a Kuwaiti product grid. | `google-shopping-908-ar.png` |
| No Kuwaiti retailer logo strip, no store count, no freshness line, no delivery fee, no warranty type, no price history on the rendered surface. | screenshots above |
| Query-level shopping tiles were captcha-gated from this IP on 2026-12-06, so the query surface is the one row this teardown does not judge. | §0 |

### 2.2 Strengths to respect

- **Distribution.** It is the default place a Kuwaiti shopper starts, and it
  owns the search box on Android and Chrome.
- **Zero-effort comparison for shoppers who stay in Google**: price, seller and
  rating on one page, with local store panels and directions.
- **Global catalog** for products no Kuwaiti store stocks.

### 2.3 Where Reemco beats it

| Google gap | Reemco requirement | Spec |
|---|---|---|
| The KW shopping surface is a category browser + web results; no Kuwaiti price grid in the first viewport | The home page is a Kuwaiti product surface: hero search, 10 categories, validated drops, 23-store panel | [home.md](home.md) H-01, H-04, H-08, H-12 |
| No mobile layout (1339 px at 375) | 375 px primary canvas, no horizontal scroll | [home.md](home.md) H-07; [results.md](results.md) R-15 |
| Price without delivery fee, warranty type or price history | Total incl. delivery, warranty type, 30/90/365-day history, "good time to buy?" guidance | [product.md](product.md) P-02, P-05, P-06 |
| Global index; Kuwaiti coverage depends on Merchant Center feeds | Reemco's own catalog filled by scheduled Kuwaiti ingesters, every offer with source URL and fetched-at | [results.md](results.md) R-06, R-14; [deals.md](deals.md) D-01 |
| English-first product naming; Arabic is translated chrome | Arabic-first parity, mirrored layout, localised prices | every screen's EN/AR criterion |
| No store-level trust: no warranty clarity, no "is this the official agent?" | Warranty labels and grey-import disclosure on every offer | [product.md](product.md) P-04 |

## 3. Head-to-head

| Dimension | Pricena KW | Google Shopping KW | Reemco requirement |
|---|---|---|---|
| 375 px design | No — 1024 px fixed | No — 1339 px at 375 | Yes — 375 is the primary canvas (all specs) |
| Kuwait-only stores | No — Farfetch/Ounass mixed in | Feed-dependent, global index | Yes — zero foreign retailers (R-08, D-03, H-12) |
| True total incl. delivery | Shipping string, no ETA | Price only on the rendered surface | Total = price + delivery, 3 dp (P-02, P-05) |
| KWD 3 dp prices | No — "KWD 18", "213.85 دينار" | n/a (no KWD price in first viewport) | 3 dp everywhere, bidi-isolated (H-11, R-08, D-03) |
| Product images | Broken image tiles on search cards | Product photos where available | Real image or committed fallback, zero white boxes (R-07) |
| Warranty type | Free text per store | Not shown | Three labels + tooltip (P-04) |
| Validated price drops | Retailer strikethrough / price-drop sort | Not shown | Only observed drops, 30-day window (D-01, D-02, D-06) |
| Price history | Yes (Price Tracking, Amazon excluded) | Not on the rendered surface | Yes, 30/90/365 + guidance (P-06, P-07) |
| Alerts | Email only | No | Email or WhatsApp, one channel (P-08) |
| Arabic parity | Arabic chrome, English titles | Translated chrome | Real Arabic copy + mirrored layout (H-18, all EN/AR) |
| Store count honesty | "630 products" vs "1500+ results" | No count | One reconciled count line (R-17) |
| Mobile page length | 9,345 px search page | n/a (web results) | ≤16,800 px, 2 cards in first viewport (R-01, R-03) |

## 4. What this means for the specs

The five specs already encode the counters above. The three that matter most
for the first shopper session:

1. **First viewport, 375 px.** Home must show H1 + search (H-01); Results must
   show 2 cards with prices (R-01); PDP must show the best total (P-01). Both
   competitors fail the 375 px test before content is even considered.
2. **True total and warranty.** The offer row (P-02 to P-05) is the single
   strongest differentiator: neither competitor puts delivery, warranty type
   and payment on one comparable row in Kuwait.
3. **Validated drops only.** Pricena's "Price Drop" sort is a retailer
   strikethrough; Reemco's deals page must prove the drop from its own history
   (D-01, D-02). That is the trust claim the brand is built on.

## 5. Known limits

- Google query-level tiles were not measured on 2026-12-06 (§0). Re-run
  `google.com/search?q=…&udm=28&gl=KW` from an IP that is not captcha-gated and
  update §2.1 before quoting Google in a board deck.
- Pricena's store count is their own copy ("18 stores", "9 Stores" for phones);
  it was not reconciled against their catalog. Treat it as a claim, not a fact.
- Prices and offers change hourly; the screenshots are a 2026-12-06 snapshot.
  The structural findings (fixed width, no total/warranty on the list, email-only
  alerts) are the durable part.
