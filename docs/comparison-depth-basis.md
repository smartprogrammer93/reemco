# Comparison-depth basis — REEA-1645 (v15)

This is the v15 basis note for the R6/R2 depth numbers. It supersedes the
pre-v15 wording on `/api/metrics/weekly` (`comparison_depth.definition`), which
read "≥2 distinct in-market Kuwait retailers" and was read as *retailer HQ*.

## The two numbers, never one

`/api/metrics/weekly` publishes both on the same served stamp and the same ISO
week, each with numerator, denominator, ratio, arithmetic and its own coverage
window:

1. **Kuwait-price depth** — `comparison_depth.kuwait_price_depth`
   (`cards_multi_retailer ÷ cards_total`). A card counts only when ≥2 distinct
   retailers carry a non-flagged offer whose **own price currency is KWD**.
   This is the shopper's honest comparison basis and the numerator
   `comparison_depth` publishes.
2. **In-market (retailer-lane) depth** — `comparison_depth.in_market_retailer_depth`
   (`cards_multi_lane_retailer ÷ lane_basis_cards_total`). A card counts when
   ≥2 distinct **Kuwait-serving lanes** carry an offer (the REEA-1589
   `kwServingRetailers` stamp), even when those rows price in SAR/AED. This is
   the retailer-HQ basis the old wording invited; it is larger than the
   Kuwait-price number by construction. Its numerator and denominator are a
   **paired** counter (`cards_multi_lane_retailer` / `lane_basis_cards_total`)
   that increments together on the same serves, so a week straddling the
   2026-12-04 ship day is a partial-window rate over that post-ship population
   — never a 1-day numerator over the full-week `cards_total`, and never a
   numerator that predates its denominator. The earlier lane counter is
   published as `legacy_numerator` only; the full-window card total is
   `full_window_cards_total` for context only.
3. **Cross-border offer share** — `comparison_depth.cross_border_offer_share`
   (`offers_cross_border ÷ offers_total`) over the same served shelf cards:
   deduped offer rows whose own price currency is a known non-KWD currency.

The two depth numbers are **not** the same predicate: the lane basis counts
Kuwait-serving answers (sanity flags not filtered, the match-floor criterion);
the price basis counts comparable Kuwait prices (flags filtered).

## Test vectors (served stamp measured by `scripts/reea1645-depth-basis.mjs`)

- **Samsung Galaxy A07** — Yousifi KD 36.9 | Danube Home SAR 599 | Jarir SAR
  1359. In-market retailer depth for this card: **3 lanes**. Kuwait-price depth:
  **1**. It contributes **0** to `cards_multi_retailer`, not 1.
- **`tv`** — a card with one KD price and one Jarir Saudi price is **1**
  Kuwait-price lane and **2** in-market lanes: it is not a Kuwait-price
  comparison.

## Migration and floors

- `comparison_depth` keeps its name and its card denominator, but its numerator
  is now explicitly the Kuwait-price basis. The pre-v15 ambiguous wording is
  retired.
- The retailer-lane numerator and the offer-share terms are new counters
  (shipped 2026-12-04). A week that straddles that date is **partial** for them
  and publishes its own coverage window; do not blend it with the older
  2026-11-30 window.
- **No floor is changed.** A lower Kuwait-price number is the intended outcome,
  not a regression to be argued away.

## Where the gate reads it

- Endpoint: `GET /api/metrics/weekly` → `weeks[<week>].comparison_depth`
  (`kuwait_price_depth`, `in_market_retailer_depth`, `cross_border_offer_share`)
  and `methodology.comparison_depth`.
- Served card: `data-in-market-retailers-kw` (KWD price market) and
  `data-in-market-retailers-serves-kw` (Kuwait-serving lanes) are already
  shipped on every result card; cross-border rows keep the "Saudi price" /
  customs labels.
