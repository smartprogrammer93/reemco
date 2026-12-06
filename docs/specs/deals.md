# Acceptance criteria — Deals / price drops

**Owner:** Product Manager · **Issue:** [REEA-1793](/REEA/issues/REEA-1793) · **Program:** [REEA-1769](/REEA/issues/REEA-1769)
**Plan:** §5.3 screen 4. **Design:** [`docs/design/screens.md`](../design/screens.md#screen-5--deals--price-drops), [`components.md`](../design/components.md#10-dealcard). **Mockups:** `deals-375-en.png`, `deals-375-ar.png`, `deals-1440-en.png`, `deals-1440-ar.png`.
**Route:** `/deals` and `/price-drops` (EN), `/ar/deals` and `/ar/price-drops` (AR). **Primary canvas:** 375 × 812.

A "deal" is only a deal if Reemco watched the price fall. This screen is the
proof of that promise: every was-price is an observation from our own history,
never a retailer's strikethrough.

## 1. Content contract

| # | Element | Required content |
|---|---|---|
| 1 | H1 + line | H1 26 px (375) / 34 px (1440) and one line explaining that drops are validated against Reemco's own price history |
| 2 | Category chips | All categories that currently have validated drops; selected chip filters the list |
| 3 | Deal rows | 96 px art at 375 / 132 px at 1440, title, store, now price, was price, "Drop seen 3 h ago" relative timestamp, −% badge, CTA |
| 4 | Validation note | One short card in shopper language explaining what "validated" means here (we watched the price fall) |
| 5 | All drops | "View all 214 drops" 44 px button |

## 2. Data rules

- A drop qualifies only when the `was` price exists in Reemco's own
  `price_history` **within 30 days** of the observation. A retailer's
  strikethrough is ignored and never imported.
- Kuwait only; KWD only; 3 decimals; bidi-isolated.
- Relative time is real: "Drop seen 3 h ago" must match `now − observedAt`.
  A drop older than 48 h is not labelled "today"; it keeps its real relative
  time and the freshness line states the catalog age.
- Discount % = `1 − now/was`, rounded to whole percent, with U+2212 and a thin
  space before `%`. The badge must equal the arithmetic.
- No fake urgency: "only 2 left" only when stock says so.
- Every row links to the product page, not straight to the retailer.

## 3. Layout contract

| Element | 375 px | 1440 px |
|---|---|---|
| Row art | 96 px | 132 px |
| Row body | title, store, now + was, timestamp, −% badge, CTA; ≥44 px row height | same fields, wider |
| Chips | horizontal scroll inside the container, no page scroll | wrapped row |
| Validation note | card, plain shopper language | same |

## 4. State contract

| State | Required rendering | Forbidden |
|---|---|---|
| No drops today | EmptyState: "No verified drops today — check back after 6 pm" / Arabic equivalent, with a link to all deals | empty list, spinner, invented drop |
| Stale catalog | rows keep their prices; the freshness line states the real age ("updated 2 days ago") | "today" label on a 2-day-old drop |
| Loading | 6 skeleton rows at final dimensions | spinner |
| Image failure | committed category illustration | broken icon, white box |
| AR | mirrored list, localised timestamp, isolated price | English timestamp |

## 5. Performance contract

- Server render ≤600 ms p75.
- LCP ≤2.5 s p75 at 375 × 812 on Fast 4G, cold cache.
- CLS = 0.00; INP ≤200 ms p75.

## 6. Acceptance criteria

| ID | Criterion | How to test |
|---|---|---|
| D-01 | Every visible was-price maps to a `price_history` observation within 30 days. | For 10 rows, take the product id and read `price_history`. Pass: each `was` value appears as an observation dated ≤30 days before the row's timestamp; fail if any `was` has no observation. |
| D-02 | The −% badge equals `1 − now/was` rounded to whole percent. | Recompute for 10 rows. Pass: every badge matches; the glyph is U+2212 with a thin space before `%`. |
| D-03 | No non-Kuwaiti store and no non-KWD price appears. | Extract all rows. Pass: every store is in `docs/retailers.md`; every price matches EN `^KD \d{1,3}(,\d{3})*\.\d{3}$` / AR `^\d{1,3}(,\d{3})*\.\d{3} د\.ك$`; zero SAR/EGP/AED. |
| D-04 | Relative timestamps are truthful and localised. | Compare each "Drop seen …" string with `now − observedAt`. Pass: within 1 minute of the real delta at render time; EN/AR strings localised; a drop older than 48 h is not labelled "today". |
| D-05 | The list does not include a drop whose was-price is older than 30 days. | Open the list and inspect the oldest row. Pass: every was-price observation is ≤30 days old; older drops are absent (not relabelled). |
| D-06 | A drop with no history renders as no deal. | Seed a product whose retailer claims a discount but Reemco has no observed was-price. Pass: the product is absent from `/deals`; its PDP shows no "was" line. |
| D-07 | Rows are ≥44 px tappable and the CTA is a separate target. | Tap the row body and then the CTA. Pass: row opens the product page; the CTA is a distinct ≥44 × 44 px target that does not fire the row; adjacent targets ≥8 px apart. |
| D-08 | Empty state renders the specified copy and a way forward. | Force zero validated drops. Pass: the exact EmptyState copy; one link to all deals; no spinner; no invented row. |
| D-09 | Stale catalog is labelled with its real age. | Force the catalog to 2 days old. Pass: rows keep their prices; the freshness line reads "updated 2 days ago"; no row says "today". |
| D-10 | `/deals` and `/price-drops` show the same validated set. | Compare the two routes at 375 and 1440. Pass: identical product ids and order; no route shows an unvalidated was-price. |
| D-11 | The validation note is shopper language, not a policy essay. | Read the note. Pass: ≤2 sentences, no jargon ("fan-out", "lane", "verified"), explains that Reemco watched the price fall; no link required. |
| D-12 | Category chips filter the list and never produce an empty list. | Select each chip. Pass: the list shows only that category; a chip with zero drops is not shown; the count on the "View all" button matches the unfiltered list. |
| D-13 | EN and AR are structurally identical and mirrored. | Overlay the EN/AR renders. Pass: row art, gaps and heights differ by ≤2 px; AR mirrored; timestamps Arabic; prices `<bdi>`-isolated. |
| D-14 | Keyboard order, tap targets and contrast pass. | Tab through the list in EN and AR; run axe. Pass: focus order = visual order; targets ≥44 × 44 px; axe 0 serious/critical; deal green on `#E7F4EC` ≥4.5:1. |
| D-15 | Server render ≤600 ms p75, LCP ≤2.5 s p75, CLS = 0.00. | Measure 10 loads server-side; Lighthouse mobile 5× at 375 Fast 4G. Pass: p75 server ≤600 ms, p75 LCP ≤2.5 s, CLS 0.00. |

## 7. Out of scope

The weekly deal digest (email/WhatsApp) is a growth feature (§5.4), not this
screen. Coupons and bank offers are separate badges on the offer row, not deal
rows.
