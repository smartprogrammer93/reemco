# Reemco scoreboard — §1 baseline

**Owner:** Product Manager. **Cadence:** one read per week, posted to the board
by the CEO at each phase gate. **Surface:** production only —
`https://ns539626.ip-144-217-72.net`. Nothing here is estimated from a local
build.

**This baseline was measured on 2026-12-06** against the served head
`65fe5053` (`GET /__commit.txt` read before and after the run; both reads
returned `65fe5053`, so the run measured one build). Raw evidence:
`docs/scoreboard-baseline.json`. Query list: `docs/queries/top500.csv`.

> **Read this before quoting a number.** Every figure below states how it was
> measured and what it does **not** measure. The served head changed three times
> while this ticket was open (`44627aaf` → `65fe5053` → `71be8373` → `65fe5053`);
> a figure is only comparable to another figure measured on the same stamp. The
> run recorded here is pinned to `65fe5053`; a second, partial read on the
> Kuwait-only build `71be8373` is quoted separately in §6.

---

## 1. Baseline against the §1 targets

Targets are copied from Recovery Plan §1 (Week 3 / Week 6 / Week 10).

| # | Metric | Baseline today | Target W3 | W6 | W10 | How this baseline was measured | What it does not measure |
|---|---|---|---|---|---|---|---|
| 1 | Kuwait retailers with fresh data (<24 h) | **13** KWD-priced retailers seen in the top-100 sample: Astore, Blink, Eureka, Lulu Hypermarket, Nest, Next Store, Ounass, Quadra Stores, Sultan Center, Wibi, Xcite, Yousifi, Zayoom — all with offers fetched <24 h before the read | 15 | 30 | 45+ | Counted distinct retailer names on offer rows whose price currency is KWD and whose `fetchedAt` is <24 h old, across the 100-query sample. Script: `offers.kwd_retailers_fresh_24h`. | Not a count of *integrated* retailers: a retailer that is integrated but answered nothing in this sample is invisible. Switch answered weekly traffic (193 offers) but did not appear here. Alpha Store, Jarir Kuwait, noon KW, Taw9eel, IKEA, Home Centre, AIVI, Faces, Ubuy, telcos, Virgin, ACE, Boutique, Sephora KW, Namshi and Talabat Mart are **not integrated at all**, so they cannot appear. |
| 2 | Products in catalog (Kuwait offers) | **0** — there is no catalog. Every offer on every card is a live fan-out read. | 50k | 200k | 400k+ | Structural fact of the served build (no catalog tables; `/api/metrics/weekly` has no catalog counters). Corroborated by offer age: p50 **18 min**, p95 **58 min** in the sample — offers are seconds-to-minutes old, i.e. fetched for this request, not stored. | The closest live-read proxy is **878 distinct product cards** observed across 100 queries. That is not a catalog size: it is what 100 demand-balanced queries surfaced today. |
| 3 | Result cards with a real product image | **50.2%** of cards carry an image URL (637 of 1,269). Of the image URLs checked through `/api/image`, **49 of 49 (100%)** returned a raster image (0 placeholders). | 90% | 97% | 99% | For every rendered `<article>` on `/results`, read the `<img src>`; then `HEAD` one image URL per page through `/api/image` and classify by `content-type` (`image/svg+xml` = the neutral placeholder glyph; any raster type = real). Script: `cards.with_image_url_rate_pct`, `image_render.real_rate_pct`. | It does **not** check that the photo is the *right* product (that is match precision), and it does not check that the photo is the *retailer's* photo. The image pass covers 49 URLs of the 637 image-bearing cards, one per page. Cards with no `<img>` at all (empty frames / monograms) are counted as missing. |
| 4 | Match precision (weekly sample of 200 cards, human/LLM judged) | **92.1%** family precision on the 500-pair golden set (202 folds: 186 correct); **92.0%** on a 200-card live sample (184 correct, automated evidence-rule triage, pending reviewer pass) — see §7. | 90% | 96% | 98% | Not measured in this run. The plan's own words for today are "unknown; visibly bad". | Until it exists, image coverage and the zero-rate are *coverage* proxies, not correctness. The Maggi-seasoning-on-an-air-fryer class of error is invisible to every number on this page. |
| 5 | Search server time p75 | **1,862 ms** server-recorded (weekly counter, 2026-W49, n=15,149 cold live-collection serves, stamp `e6a85595`). End-to-end in this run: **TTFB p75 1,421 ms**, **full document p75 6,395 ms**. | <1.5 s | <600 ms | <400 ms | Server figure: `GET /api/metrics/weekly?weeks=2` → `shopper_ttv.p75_ms`, which the build records itself. End-to-end figure: this script times request→headers (TTFB) and request→last byte over the public internet from the agent container; network floor for a static `/__commit.txt` measured **1,020 ms median** in the same run. Script: `search_time_ms`. | The end-to-end number is not server time: it includes TLS setup and WAN. It is also measured on a box whose *static-file* floor was ~1 s, so it measures box responsiveness as much as the app. Neither number covers mobile CPU/render time (see metric 7). |
| 6 | Zero/"similar items" result rate on top-500 queries | On the top-100 sample: **12% genuinely zero** (12 queries returned no cards on two consecutive attempts), **20% empty on the first attempt** (8 of those painted cards when re-asked — the page finalized before the lanes answered), **71% served the "Showing similar items — no exact match" / "عناصر مشابهة" disclaimer**, **89% zero-or-similar**. | <10% | <4% | <2% | Fetch each query's `/results?q=` in the served locale; count rendered `<article>` cards; detect the exact-match disclaimer copy in EN and AR; re-ask every zero-card query once to separate "genuinely absent" from "empty under load". Script: `zero_result`, `similar_items`. | It measures the top-100, not all 500 (the ticket scopes this read to the top 100; `--limit 500` runs the full set in 60–90 min). It does not judge whether the similar items are *useful*. A card can be wrong and still count as non-zero. |
| 7 | Mobile LCP p75 (375 px, 4G) | **No baseline yet** — this run has no browser. Upper bound proxy: full document p75 **6,395 ms**, TTFB p75 **1,421 ms**. | <3 s | <2.5 s | <2 s | Not measured here. The browser read belongs to QA's Playwright journey pass on the Phase-0 gate (375 px, throttled 4G). | LCP is not document load: a page can finish in 6 s and paint LCP at 2 s (or the reverse). Do not report the document time as LCP. |
| 8 | Foreign-market offers on shopper surfaces | **42.68%** of offer rows in the top-100 sample are priced in a non-KWD currency (706 of 1,654: SAR 356, EGP 201, AED 149) from 6 retailers (Amazon.eg, Aster Pharmacy, BinSina, Danube Home, Jarir, Nahdi). Homepage "price drops": **3 of 3 cards are Saudi** (Nahdi, SAR prices rendered as converted KD). `/price-drops` and `/deals`: 0 of 24 cards foreign. | **0** | 0 | 0 | Count offer rows in each card's shelf seed whose own price currency is not KWD; separately parse the home / price-drops / deals cards for the market label and the retailer's own currency. Script: `offers.non_kwd_rate_pct`, `surfaces`. | Currency is used as the market proxy. A Kuwait storefront that prices in SAR would count as foreign (correctly, per §1). It does not catch a foreign retailer that happens to price in KWD. |
| 9 | Shopper CTR to retailer | **No baseline** — the denominator is 57 shopper page views for 2026-W49, below the counter's own 100-serve floor, and `offer_link_clicks` is 0 for the week. | +30% | +80% | +150% | `GET /api/metrics/weekly` → `offer_link_ctr_shopper` (null) and `offer_link_ctr_shopper_null_reason`. Counter shipped 2026-11-29. | With 57 page views a single click would swing the ratio by ~2 points. Do not quote a CTR until the denominator clears the floor. |

### 1a. The demand-balanced detail behind metrics 3, 6 and 8

The top-100 is stratified across category, language and intent (see
`docs/queries/README.md`), so it shows where the failures concentrate rather
than averaging them away.

| Category | Queries | Genuinely zero | Similar-items disclaimer | Cards | Cards with image URL | Non-KWD offers | Cards with 2+ KW stores | KW stores seen |
|---|---|---|---|---|---|---|---|---|
| phones | 12 | 2 | 83% | 148 | 44.6% | 27.9% | 16.2% | Astore, Blink, Eureka, Lulu, Nest, Ounass, Wibi, Xcite, Yousifi, Zayoom |
| laptops | 14 | 1 | 64% | 200 | 54.5% | 41.4% | 1.5% | Astore, Blink, Eureka, Lulu, Nest, Next Store, Ounass, Quadra, Wibi, Xcite, Yousifi, Zayoom |
| tvs | 14 | 2 | 71% | 201 | 68.2% | 16.8% | 13.4% | Astore, Blink, Eureka, Lulu, Nest, Next Store, Ounass, Quadra, Wibi, Xcite, Yousifi, Zayoom |
| gaming | 14 | 1 | 86% | 157 | 66.9% | 29.8% | 0.6% | Astore, Blink, Eureka, Lulu, Ounass, Quadra, Wibi, Xcite, Yousifi, Zayoom |
| appliances | 13 | 3 | 69% | 172 | 72.7% | 22.4% | 7.0% | Astore, Blink, Eureka, Lulu, Nest, Ounass, Wibi, Xcite, Yousifi, Zayoom |
| beauty | 13 | 0 | 62% | 202 | 17.3% | 79.1% | 1.0% | Lulu, Ounass, Sultan Center, Wibi, Xcite, Yousifi, Zayoom |
| grocery | 10 | 2 | 60% | 84 | 34.5% | 69.3% | 1.2% | Sultan Center, Wibi, Yousifi, Zayoom |
| home | 10 | 1 | 70% | 105 | 29.5% | 66.9% | 0.0% | Astore, Lulu, Sultan Center, Wibi, Xcite, Zayoom |

By spelling form and intent (same sample):

| Slice | Queries | Genuinely zero | Similar-items disclaimer | Non-KWD offers |
|---|---|---|---|---|
| English | 38 | 0 | 82% | 43.1% |
| Arabic script | 37 | 2 | 84% | 44.5% |
| Arabic in Latin letters (`aifon`, `ghassala`, `labtob`) | 25 | **10 (40%)** | 36% | 35.4% |
| `comparison` intent ("x vs y") | 15 | 0 | **100%** | 64.3% |
| `deal` intent ("سعر …", "… price kuwait") | 17 | 0 | **100%** | 25.1% |

Three things the table says plainly:

1. **Transliteration is the single biggest hole.** 10 of 25 Arabic-in-Latin
   queries return nothing at all: `labtob`, `ghassala`, `tilfazyoun`, `jawaal`,
   `kanaba`, `aifon 17 pro`, `blaysteishan 5`, `shasha 65 boosa`, `ruz 10 kilo`,
   `ghassala 10 kilo`. A Kuwaiti shopper typing `labtob` gets an empty page while
   `laptop` returns 20 cards. This is a synonym/alias-table job, and it is the
   cheapest large win on the zero-rate metric.
2. **Every comparison and price query is answered with "similar items".** 100%
   of `x vs y` and 100% of price-led queries carry the no-exact-match
   disclaimer. Variant grouping (§3.3 item 8) and price-page matching are what
   move this.
3. **Beauty, grocery and home are foreign-dominated.** 79.1%, 69.3% and 66.9%
   of their offer rows are non-KWD, and home has **no card at all** with two
   Kuwait stores. Removing the foreign lanes (§2.5, shipped in `71be8373`) will
   turn these into empty shelves until Kuwait grocery/beauty lanes exist — see
   §6.

---

## 2. What "genuinely zero" and "flaky empty" mean here

The live fan-out is not deterministic. On the first attempt, 20 of the 100
queries rendered no cards. Re-asking each of them once:

- **12 stayed empty** → genuinely absent from the live lanes (listed above).
- **8 painted cards on the retry** → the page had finalized before the lanes
  answered: `mak book air` → 20 cards, `samsung 65 inch tv` → 20, `جوال` → 21,
  `washing machine 10kg` → 20, `vitamin c serum` → 24, `واقي شمس 50` → 10,
  `yad tahakom` → 2, `مقارنة رز و معكرونة` → 1.

A shopper sees whichever attempt they get. So the honest statement is: **12% of
this demand-balanced sample is absent, and a further 8% is empty depending on
how fast the lanes answer.** Both numbers belong on the scoreboard; quoting only
the first understates what shoppers experience.

---

## 3. Server-side counters for the same week (volume-weighted read)

From `GET /api/metrics/weekly?weeks=2` on stamp `e6a85595` (2026-W49, week in
progress, 7 of 7 UTC days recorded). These are the build's own counters, so they
are the volume-weighted complement to the demand-balanced sample above.

| Counter | Value | What it is |
|---|---|---|
| searches served | 61,562 | every served live search (bot, probe, shopper) |
| zero-offer searches | 374 (0.61%) | serves whose converged answer carried zero offers |
| shopper TTV p50 / p75 / p90 | 1,692 / 1,862 / 2,544 ms | cold live-collection serves, n=15,149 |
| latency p90 (band-interpolated) | 7,679 ms | capped at the 8.2 s recording ceiling |
| cross-market offers | 180,486 | offer rows from a cross-border retailer |
| foreign-only card share | **42.99%** (154,246 / 358,817) | served cards with no in-market Kuwait merchant |
| comparison depth (2+ KW merchants) | **14.56%** (52,243 / 358,817) | served cards with ≥2 KWD-priced merchants |
| Kuwait answer rate (top-3 shelf) | 95.34% (11,039 / 11,578) | non-bot serves whose top-3 included ≥1 KW card |
| zero-exact-match searches | 11,802 | searches answered with a similar-items shelf |
| recovery-shelf searches | 6,640 | searches served from the recovery shelf |
| offers by retailer | 20 retailers, 3,219,933 offers | foreign six: 1,543,584 (47.94%); Kuwait fourteen: 1,676,349 (52.06%) |
| coupon coverage | 2 / 358,688 | cards rendering a coupon line |
| shopper CTR | null | denominator 57 < 100 floor |

The two independent reads agree on the foreign leak: **47.94%** of weekly offer
volume and **42.68%** of the demand-balanced sample are non-KWD. That is the
strongest single confirmation in this document.

---

## 4. Reproducing this measurement

The measurement is a repeatable read of public shopper pages. Nothing is stored
server-side; nothing schedules it (it is not a monitor).

```bash
# the recorded run: top-100, one query at a time, with the zero classification
node scripts/scoreboard-baseline.mjs --limit 100 --retry-zero

# the full 500-query read (60–90 min)
node scripts/scoreboard-baseline.mjs --limit 500 --retry-zero

# re-run only the surface scan, keeping recorded query evidence
node scripts/scoreboard-baseline.mjs --reuse docs/scoreboard-baseline.json
```

Flags: `--base <url>`, `--limit <n>`, `--concurrency <n>` (default 1),
`--delay <ms>` (default 300), `--images-total <n>` (default 120),
`--retry-zero`, `--reuse <json>`, `--out <path>`. Node builtins only — no
`npm install` needed.

Method notes that make the numbers reproducible rather than merely repeatable:

- **One query at a time.** Every `/results` request fans out to ~20 retailer
  lanes. At concurrency 3 the same sample read a **70% zero rate** because pages
  finalized before lanes answered; at concurrency 1 it reads 20% first-pass. The
  script defaults to 1 and sleeps 300 ms between pages for politeness.
- **The card's own seed is the source of truth.** Each rendered card carries its
  shelf seed in the product link (`?o=<base64 JSON>`): product slug plus offers
  with retailer, price, currency, stock, source URL and fetched-at. Counting from
  it cannot disagree with what was painted.
- **Images are classified by response, not by URL.** `/api/image` always answers
  200, so the placeholder is identified by `content-type: image/svg+xml` and
  `cache-control: max-age=30`; a raster type is a real image.
- **Head churn is recorded.** The script reads `/__commit.txt` before and after
  the run and sets `head_moved_during_run`; a run that spans a deploy must be
  re-run before its numbers are quoted.

---

## 5. Gaps and the next read

| Gap | Owner | When |
|---|---|---|
| Match precision, 200-card weekly sample | Metrics & API Engineer (§3.3) | Phase 1; first read due at the Phase-1 gate |
| Mobile LCP p75 at 375 px on 4G | QA (Playwright journey pass) | Phase 0 gate |
| Full top-500 zero/similar rate | PM | next weekly read (`--limit 500`) |
| Shopper CTR | Metrics & API Engineer | once shopper page views clear 100/week |
| Kuwait stores with data after the foreign lanes are removed | PM | next weekly read |
| Beauty / grocery / home Kuwait coverage | Adapters (§4 Waves 2–3) | Phase 2/3 |

---

## 6. Side observation: the Kuwait-only build (`71be8373`)

While this ticket was open, `71be8373` (REEA-1770, foreign lanes disabled)
served for a window and then rolled back to `65fe5053`. A run against it is
recorded in the ticket comment, not in this table, because 5 of 100 queries hit
the caller rate limiter and the population differs. What it showed:

- non-KWD offer rows fell from **42.68% → 5.15%** (residual Amazon.eg, Jarir,
  Nahdi rows only);
- genuinely-zero queries rose from **12% → 25.26%**;
- cards fell from 1,269 → 596 and multi-KW-store cards rose 5.52% → 10.57%.

That trade is the expected one and it must be stated when the foreign-lane
removal is reported as a win: **the foreign leak closes, and beauty, grocery and
home lose their only offers until Kuwait lanes for those categories exist.**

---

## Changelog

- **v1 — 2026-12-06.** First baseline, stamp `65fe5053`. Query list v1 (500 rows,
  8 categories, EN/AR/transliterated). Measurement script added.

---

## 7. Match precision — golden set and weekly sampler

Weekly sample of matched production cards (>=2 KUWAIT retailers on one card), judged from retailer-side evidence. The golden-set baseline is the fixed answer key (`src/lib/match/golden/pairs.jsonl`, 500 labelled pairs); weekly rows are the live sample (`docs/match-review/<week>.jsonl`).

| Week | Population | Judged | Correct | Precision | Basis |
|---|---|---|---|---|---|
| 2026-W50 | golden set (500 labelled pairs; 202 folds) | 202 | 186 | 92.1% | baseline: family-correct merges / all merges; strict SKU 64.9%, same-pair recall 65.5% |
| 2026-W50 | production matched KW cards (200 sampled) | 200 | 184 | 92.0% | precision = correct ÷ (correct + wrong) over the sampled matched cards; an unknown card (no retailer label/URL evidence) is reported, never counted as correct; judgement source: evidence-rule triage (automated), pending reviewer pass |

The golden set is fixed; the sampler writes the weekly rows. Both are scored by `src/lib/match/golden/score.ts`, so the number a comment quotes and the number CI pins are one computation. Labelling rules and corpus provenance: `src/lib/match/golden/LABELLING.md`.

```bash
# score the golden set (fails if family precision is below MATCH_PRECISION_FLOOR)
node --experimental-strip-types --import ./scripts/ts-alias.mjs scripts/match-golden.ts --golden

# sample 200 matched production cards into docs/match-review/<week>.jsonl
node --experimental-strip-types --import ./scripts/ts-alias.mjs scripts/match-golden.ts --sample --limit 200

# score that week's judged cards and append the row to this file
node --experimental-strip-types --import ./scripts/ts-alias.mjs scripts/match-golden.ts --score --week 2026-W50 --use-suggested --write-scoreboard
```
