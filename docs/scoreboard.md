# Reemco scoreboard — §1 baseline and weekly reads

**Owner:** Product Manager. **Cadence:** one read per week, posted to the board
by the CEO at each phase gate. **Surface:** production only —
`https://ns539626.ip-144-217-72.net`.

**This week's read (2026-W49) was measured on 2026-12-06, 09:44–09:58 UTC, against
the served head `63b5d19`** (`GET /__commit.txt` read before and after the run;
both reads returned `63b5d19`, so the run measured one build). It uses the same
script, the same top-100 sample and the same request ceiling as the baseline
below, so the two columns are comparable line by line. Raw evidence:
`docs/scoreboard-2026-W49.json`. Mobile LCP is new this week (the baseline had no
browser read); its method is stated in the table.

**The baseline was measured on 2026-12-06, 05:20–05:32 UTC, against the served
head `2350ee4`** (same before/after stamp discipline; the run measured one
build). Raw evidence: `docs/scoreboard-baseline.json`. Query list:
`docs/queries/top500.csv`.

**Production cost of this week's read:** 110 production requests (100 result
pages, 3 shopper surfaces, 4 image checks, 2 stamp reads, 1 static-file read),
one request at a time, plus 5 throttled browser page loads for LCP — 115 total,
inside the board's rule of at most 2 concurrent requests and ~100 requests per
ticket. The `/api/metrics/weekly` reads are KV reads, not retailer fan-outs.

**Production cost of the baseline:** 110 production requests (100 result pages,
3 shopper surfaces, 4 image checks, 2 stamp reads, 1 static-file read), one
request at a time. A 6-request surface re-read after a parser fix and one spot
check on the newer stamp brought the ticket's total to ~117 requests.

> **Read this before quoting a number.** Every figure states how it was measured
> and what it does **not** measure. The baseline numbers are the Kuwait-only build
> `2350ee4`; production has since moved to `63b5d19`, which is what this week's
> column measured. `702d066` (REEA-1773) changed the no-image fallback and the
> provenance line, not the card/shelf DOM this measurement reads. The weekly
> counters in §2 are quoted at stamp `63b5d19`.

---

## 1. Baseline against the §1 targets

Targets are copied from Recovery Plan §1 (Week 3 / Week 6 / Week 10).

| # | Metric | Baseline 2026-12-06 (`2350ee4`) | This week 2026-W49 (`63b5d19`) | Target W3 | W6 | W10 | How measured (same method for both columns) | What it does not measure |
|---|---|---|---|---|---|---|---|---|
| 1 | Kuwait retailers with fresh data (<24 h) | **11** KWD-priced retailers seen in the top-100 sample: Astore, Blink, Eureka, Lulu Hypermarket, Next Store, Quadra Stores, Sultan Center, Wibi, Xcite, Yousifi, Zayoom — every offer fetched <24 h before the read | **12** (adds Switch): Astore, Blink, Eureka, Lulu Hypermarket, Next Store, Quadra Stores, Sultan Center, Switch, Wibi, Xcite, Yousifi, Zayoom — every offer fetched <24 h before the read | 15 | 30 | 45+ | Counted distinct retailer names on offer rows whose own price currency is KWD and whose `fetchedAt` is <24 h old, across the 100-query sample. Script: `offers.kwd_retailers_fresh_24h`. | Not a count of *integrated* retailers: a retailer that answered nothing in this sample is invisible. Nest and Ounass did not appear here; Switch answered weekly traffic (193 offers) but not this sample. Alpha Store, Jarir Kuwait, noon KW, Taw9eel, IKEA, Home Centre, AIVI, Faces, Ubuy, telcos, Virgin, ACE, Boutique, Sephora KW, Namshi and Talabat Mart are **not integrated at all**, so they cannot appear. |
| 2 | Products in catalog (Kuwait offers) | **0** — there is no catalog. Every offer on every card is a live fan-out read. | **0** — still no catalog; the same 100 queries surfaced **331 distinct product cards** (baseline 245) | 50k | 200k | 400k+ | Structural fact of the served build (no catalog tables; `/api/metrics/weekly` has no catalog counters). Corroborated by offer age: p50 **12 min**, p95 **101 min** at aggregation — offers are minutes old, i.e. fetched for this request, not stored. | The closest live-read proxy is **245 distinct product cards** at baseline and **331** this week across 100 queries. That is not a catalog size: it is what 100 demand-balanced queries surfaced that day. |
| 3 | Result cards with a real product image | **99.54%** of cards carry an image URL (434 of 436). Of the proxied image URLs checked through `/api/image`, **4 of 4 (100%)** returned a raster image (0 placeholders). | **99.49%** of cards carry an image URL (583 of 586); 4 of 4 proxied URLs checked returned a raster image (0 placeholders) | 90% | 97% | 99% | For every rendered `<article>` on `/results`, read the `<img src>`; then `HEAD` one proxied image URL per sampled page through `/api/image` and classify by `content-type` (`image/svg+xml` = the neutral placeholder glyph; any raster type = real). Script: `cards.with_image_url_rate_pct`, `image_render.real_rate_pct`. | It does **not** check that the photo is the *right* product (that is match precision), and it does not check that the photo is the *retailer's* photo. On `702d066`, 11 of 20 `iphone 17 pro` cards rendered a direct retailer URL rather than a proxied one, so the image-render check covers proxied URLs only. Cards with no `<img>` at all (the SVG fallback glyph) count as missing. |
| 4 | Match precision (weekly sample of 200 cards, human/LLM judged) | **97.8%** family precision on the 500-pair golden set (186 folds: 182 correct, re-measured on the current matcher `725de97`); **92.0%** on a 200-card live sample (184 correct, automated evidence-rule triage, pending reviewer pass) — see §6. | **92.0%** on the latest 200-card live sample (`docs/match-review/2026-W50.jsonl`, evidence-rule triage, reviewer pass pending); golden set 97.8% (re-measured on the current matcher). The sampler did not re-sample this week, so this is the latest recorded sample, not a fresh one | 90% | 96% | 98% | Measured by the match golden set and the weekly sampler (Metrics & API Engineer), not by this script; `scripts/match-golden.ts` scores both. See §6 for the population and the basis. | Family precision, not strict-SKU precision (72.0% on the golden set): a card can merge the right family and the wrong variant and still count. The live sample's judgement is automated evidence-rule triage, pending the reviewer pass. Until the reviewer pass exists, image coverage and the zero-rate are *coverage* proxies, not correctness. |
| 5 | Search server time p75 | **1,875 ms** server-recorded (weekly counter, 2026-W49, n=15,406 cold live-collection serves, stamp `702d066`). End-to-end in this run: **TTFB p75 949 ms**, **full document p75 3,444 ms**. | Server-recorded p75 **1,910 ms** (W49 counter, n=16,063 cold live-collection serves, stamp `63b5d19`). End-to-end this run: TTFB p75 **878 ms**, full document p75 **3,665 ms** | <1.5 s | <600 ms | <400 ms | Server figure: `GET /api/metrics/weekly?weeks=2` → `shopper_ttv.p75_ms`, which the build records itself. End-to-end figure: this script times request→headers (TTFB) and request→last byte over the public internet from the agent container; one static `/__commit.txt` read took **1,026 ms** in the baseline window and **650 ms** this week. Script: `search_time_ms`. | The end-to-end number is not server time: it includes TLS setup and WAN. It was also measured on a box that other agents were loading, so it measures box responsiveness as much as the app. Neither number covers mobile CPU/render time (see metric 7). |
| 6 | Zero/"similar items" result rate on top-500 queries | On the top-100 sample: **58% painted no cards** — 50 pages ended on the "Nothing matched" hero, 8 finalized with the WAITING skeleton (lanes still collecting). **34% served the "Showing similar items — no exact match" / "عناصر مشابهة" disclaimer**, **91% zero-or-similar**. | **53%** painted no cards (42 "Nothing matched", 11 finalized before the lanes answered); **41%** served the similar-items disclaimer; **92%** zero-or-similar | <10% | <4% | <2% | Fetch each query's `/results?q=` in the served locale; count rendered `<article>` cards; read the exact-match disclaimer copy in EN and AR; classify a zero page from its own final state (matched-nothing copy vs the WAITING skeleton), so no retry pass is needed. Script: `zero_result`, `similar_items`. | It measures the top-100, not all 500. It does not judge whether the similar items are *useful*. A card can be wrong and still count as non-zero. The 42 "Nothing matched" pages this week (50 at baseline) are the page's verdict; some are lane timeouts rather than absent products, and the page cannot tell the shopper which. |
| 7 | Mobile LCP p75 (375 px, 4G) | **No baseline yet** — this run has no browser. Upper bound proxy: full document p75 **3,444 ms**, TTFB p75 **949 ms**. | **4,624 ms** p75 across the top-5 queries (LCP 2,684–4,628 ms per page, 375×812, Fast 4G + 4× CPU throttle, cold cache, one page at a time) | <3 s | <2.5 s | <2 s | Not measured here. The browser read belongs to QA's Playwright journey pass on the Phase-0 gate (375 px, throttled 4G). | LCP is not document load: a page can finish in 3.4 s and paint LCP at 2 s (or the reverse). Do not report the document time as LCP. This week's read is new: Playwright Chromium at 375×812, Fast 4G emulation (1.6 Mbps down / 750 kbps up / 150 ms RTT), 4× CPU throttle, fresh context per page, LCP read from a buffered PerformanceObserver after load + 2.5 s settle, top-5 queries one page at a time. |
| 8 | Foreign-market offers on shopper surfaces | **0%** of offer rows in the top-100 sample are priced in a non-KWD currency (**0 of 563**). Homepage "price drops": **0 of 3 cards foreign** (all Eureka, `data-drop-price="kwd"`). `/price-drops` and `/deals`: **0 of 24** cards foreign each (Eureka, Switch, Wibi, Xcite, Zayoom). | **0%** — 0 of 732 offer rows non-KWD; home 0/3, `/price-drops` 0/24, `/deals` 0/24 foreign-market cards | **0** | 0 | 0 | Count offer rows in each card's shelf seed whose own price currency is not KWD; separately parse the home / price-drops / deals cards for the currency marker (`data-drop-price`) and the retailer. Script: `offers.non_kwd_rate_pct`, `surfaces`. | The weekly counter still shows **41.12% foreign-only cards week-to-date** (155,581 / 378,398, stamp `63b5d19`) because the week straddles the Kuwait-only change; the sample read is the current-build number, the weekly one is not. A foreign retailer that happens to price in KWD would not be caught by currency alone. |
| 9 | Shopper CTR to retailer | **No baseline** — the denominator is 68 shopper page views for 2026-W49, below the counter's own 100-serve floor, and `offer_link_clicks` is 0 for the week. | **0.00%** — 0 offer-link clicks over 186 shopper page views (floor cleared this week). Beacon-based only; `/go/` is not built | +30% | +80% | +150% | `GET /api/metrics/weekly` → `offer_link_ctr_shopper` (null at baseline, **0.00%** this week) and `offer_link_ctr_shopper_null_reason`. Counter shipped 2026-11-29. | With 68 page views a single click would swing the ratio by ~1.5 points. Do not quote a CTR until the denominator clears the floor. This week the floor is cleared (186 views) and the ratio is a real 0.00%; `/go/` is not built, so there is no redirect log to cross-check, and CTR cannot tell a click from a bounce. |

### 1a. The demand-balanced detail behind metrics 3, 6 and 8

The top-100 is stratified across category, language and intent (see
`docs/queries/README.md`), so it shows where the failures concentrate rather
than averaging them away. Slices are folded from `per_query` in
`docs/scoreboard-baseline.json` (rank/language/category/intent from the CSV);
this week's fold is in §1c from `docs/scoreboard-2026-W49.json`.

| Category | Queries | Nothing matched | Finalized empty | Similar disclaimer | Cards | Cards with image URL | Non-KWD offers | Cards with 2+ KW stores |
|---|---|---|---|---|---|---|---|---|
| phones | 12 | 3 | 2 | 5 | 68 | 100% | 0 | 22.1% |
| laptops | 14 | 6 | 0 | 4 | 64 | 100% | 0 | 1.6% |
| tvs | 14 | 5 | 0 | 7 | 144 | 98.6% | 0 | 6.3% |
| gaming | 14 | 6 | 3 | 5 | 53 | 100% | 0 | 0% |
| appliances | 13 | 6 | 1 | 7 | 69 | 100% | 0 | 13.0% |
| beauty | 13 | 10 | 0 | 2 | 8 | 100% | 0 | 0% |
| grocery | 10 | 6 | 1 | 3 | 26 | 100% | 0 | 0% |
| home | 10 | 8 | 1 | 1 | 4 | 100% | 0 | 0% |

By spelling form and intent (same sample):

| Slice | Queries | Nothing matched | Finalized empty | Similar disclaimer | Cards | Non-KWD offers | Cards with 2+ KW stores |
|---|---|---|---|---|---|---|---|
| English | 38 | 9 | 3 | 21 | 232 | 0 | 8.2% |
| Arabic script | 37 | 21 | 4 | 11 | 174 | 0 | 8.6% |
| Arabic in Latin letters (`aifon`, `ghassala`, `labtob`) | 25 | **20 (80%)** | 1 | 2 | 30 | 0 | 0% |
| `comparison` intent ("x vs y") | 15 | 9 | 1 | 5 | 43 | 0 | 0% |
| `deal` intent ("سعر …", "… price kuwait") | 17 | 9 | 0 | 7 | 70 | 0 | 0% |

Four things the table says plainly:

1. **Transliteration is the single biggest hole.** 20 of 25 Arabic-in-Latin
   queries paint nothing: `labtob`, `ghassala`, `tilfazyoun`, `jawaal`, `ruz`,
   `shasha`, `blaysteishan`, `aifon`, `martaba`, `krem nivea`, `waqi shams`, and
   every `… price kuwait` deal query in that spelling. A Kuwaiti shopper typing
   `labtob` gets an empty page while `laptop` returns cards. This is a
   synonym/alias-table job, and it is the cheapest large win on the zero-rate
   metric.
2. **Beauty, grocery and home are near-empty.** Beauty returns 8 cards across 13
   queries (10 paint nothing); home 4 cards across 10 (8 paint nothing); grocery
   26 cards across 10 (6 paint nothing). The foreign lanes that used to fill
   these shelves are gone (metric 8 is now 0%), and Kuwait lanes for those
   categories barely exist yet. This is the trade §4 predicted; it is now the
   scoreboard's headline risk.
3. **Comparison and price-led queries are unanswered.** 9 of 15 `x vs y` and 9
   of 17 price-led queries paint nothing; the rest carry "similar items". Variant
   grouping (§3.3 item 8) and price-page matching are what move this.
4. **Images and the foreign leak both moved decisively.** Image URL coverage is
   99.5% (target 90% already met on this sample) and no offer row on any shopper
   surface is non-KWD. Neither number says the photo is the right product
   (metric 4) or that the shelf is useful.

### 1b. The 58% zero pages, named

50 pages ended on "Nothing matched" (the page's own verdict):

- **phones (3):** `aifon 17 pro`, `jawaal`, `aifon price kuwait`
- **laptops (6):** `ماك بوك اير`, `labtob`, `macbook air m4 vs macbook pro m4`,
  `مقارنة ماك بوك اير و برو`, `ارخص لابتوب`, `labtob price kuwait`
- **tvs (5):** `tilfazyoun`, `تلفزيون 55 بوصة`, `shasha 65 boosa`,
  `shasha 165hz`, `tilfazyoun price kuwait`
- **gaming (6):** `blaysteishan 5`, `yad tahakom`, `ps5 vs xbox series x`,
  `مقارنة بلايستيشن و اكس بوكس`, `blaysteishan price kuwait`
- **appliances (6):** `غسالة سامسونج 10 كيلو`, `ghassala`, `ghassala 10 kilo`,
  `مقارنة قلاية هوائية و فرن`, `سعر غسالة`, `ghassala price kuwait`
- **beauty (10):** `nivea cream`, `كريم نيفيا`, `krem nivea`, `skincare`, `كريم`,
  `واقي شمس 50`, `waqi shams spf 50`, `مقارنة سيراف و سيتافيل`,
  `perfume price kuwait`, `سعر عطر`
- **grocery (6):** `عروض لولو`, `basmati rice`, `رز`, `ruz`, `ruz 10 kilo`,
  `مقارنة رز و معكرونة`
- **home (8):** `ikea sofa`, `كنبة ايكيا`, `sofa`, `كنبة`, `mattress 180x200`,
  `مرتبة 180x200`, `martaba 180x200`, `مقارنة مرتبة سوست و فوم`

8 more pages finalized with the WAITING skeleton before the lanes answered:
`gaming pc`, `كمبيوتر العاب`, `kanaba`, `جوال 12 جيجا رام`,
`gaming monitor 165hz`, `مكيف 1.5 طن`, `رز بسمتي 10 كيلو`,
`iphone 17 pro vs 17 pro max`. A shopper sees whichever attempt they get; both
lists are shopper-visible failures.

### 1c. This week's slices (2026-W49, stamp `63b5d19`)

Same fold over this week's `per_query` (`docs/scoreboard-2026-W49.json`); §1a
holds the baseline for comparison.

| Slice | Queries | Nothing matched | Finalized empty | Similar disclaimer | Cards | Non-KWD offers | Cards with 2+ KW stores |
|---|---|---|---|---|---|---|---|
| English | 38 | 4 | 4 | 24 | 327 | 0 | 12.5% |
| Arabic script | 37 | 19 | 4 | 15 | 206 | 0 | 8.3% |
| Arabic in Latin letters (`aifon`, `ghassala`, `labtob`) | 25 | **19 (76%)** | 3 | 2 | 53 | 0 | 15.1% |
| `comparison` intent ("x vs y") | 15 | 7 | 3 | 6 | 46 | 0 | 0% |
| `deal` intent ("سعر …", "… price kuwait") | 17 | 7 | 1 | 9 | 95 | 0 | 0% |

What moved: cards rose (436 → 586) and English zero pages halved (12 → 8), while
Arabic-script and transliterated spellings did not move (22 of 25 transliterated
queries still paint nothing). Zero pages by category: phones 5 (was 5), laptops 5
(6), tvs 5 (5), gaming 8 (9), appliances 7 (7), beauty 9 (10), grocery 7 (6),
home 7 (8). No category improved materially; the extra cards come from lanes
answering more often on pages that already matched, not from wider coverage.
Transliteration is still the cheapest large win on metric 6.

---

## 2. Server-side counters for the same week (volume-weighted read)

From `GET /api/metrics/weekly?weeks=2` at stamp `63b5d19` (2026-W49, week in
progress, 7 of 7 UTC days recorded). These are the build's own counters, so they
are the volume-weighted complement to the demand-balanced sample above.

| Counter | Value | What it is |
|---|---|---|
| searches served | 65,495 | every served live search (bot, probe, shopper) |
| bot / probe serves | 50,390 / 948 | health checks and probes dominate the volume |
| shopper serves | 162 | real shopper page views for the week (was 59 at the baseline stamp) |
| zero-offer searches | 374 (0.57%) | serves whose converged answer carried zero offers |
| zero-exact-match searches | 13,132 | searches answered with a similar-items shelf |
| recovery-shelf searches | 6,954 | searches served from the recovery shelf |
| shopper TTV p50 / p75 / p90 | 1,704 / 1,910 / 2,635 ms | cold live-collection serves, n=16,063 |
| latency p90 (band-interpolated) | 7,679 ms | capped at the 8.2 s recording ceiling |
| foreign-only card share | **41.12%** (155,581 / 378,398) | week-to-date; the week straddles the Kuwait-only change, so this is not the current-build rate (the sample read is 0%) |
| Kuwait-price comparison depth | **15.47%** (58,533 / 378,398) | cards with ≥2 distinct KWD-priced retailers, week-to-date |
| Kuwait answer rate (top-3 shelf) | 95.14% (12,596 / 13,239) | non-bot serves whose top-3 included ≥1 KW card |
| cross-market offers | 180,486 | offer rows from a cross-border retailer, week-to-date |
| offers by retailer | 20 retailers, 3,365,980 offers | foreign six still dominate the weekly volume because the week predates the lane change |
| coupon coverage | 50 / 378,267 | cards rendering a coupon line |
| shopper CTR | **0.00%** (0 / 186) | 0 offer-link clicks over shopper page views + PDP views; floor cleared |

The weekly and sample reads disagree on the foreign leak (41.12% vs 0%) for one
reason only: the weekly counter is a seven-day aggregate that mostly covers the
old build. The sample read is the current build. Do not quote 41.12% as today's
shelf.

The shopper CTR counter cleared its 100-serve floor this week (186 views) and
reads a genuine 0.00%: no shopper clicked an offer link. That is the moment of
truth §1 is about — shoppers arrive, nothing is clicked. `/go/` is not built yet,
so there is no redirect log to cross-check against the beacons.

---

## 3. Reproducing this measurement

The measurement is a repeatable read of public shopper pages. Nothing is stored
server-side; nothing schedules it (it is not a monitor).

```bash
# this week's recorded run: top-100, one query at a time, 110-request ceiling
node scripts/scoreboard-baseline.mjs --limit 100 --max-requests 110 \
  --images-total 4 --floor 1 --out docs/scoreboard-2026-W49.json

# re-run only the surface scan, keeping recorded query evidence
node scripts/scoreboard-baseline.mjs --reuse docs/scoreboard-2026-W49.json

# the full 500-query read (several hours; use --max-requests 500)
node scripts/scoreboard-baseline.mjs --limit 500 --max-requests 500
```

Mobile LCP is a separate browser read, 5 production page loads: Chromium at
375×812, Fast 4G emulation (1.6 Mbps down / 750 kbps up / 150 ms RTT), 4× CPU
throttle, fresh context per page, LCP read from a buffered PerformanceObserver
after load + 2.5 s settle, on the top-5 queries one page at a time. The p75 is
the 4th of 5 sorted samples.

Flags: `--base <url>`, `--limit <n>`, `--max-requests <n>` (default 110, hard
cap), `--concurrency <n>` (default 1, clamped to 2), `--delay <ms>` (default
300), `--images-total <n>` (default 4), `--floor <n>` (default 1),
`--retry-zero`, `--reuse <json>`, `--out <path>`. Node builtins only — no
`npm install` needed.

Method notes that make the numbers reproducible rather than merely repeatable:

- **The run counts and caps its own production requests.** `requests.used` and
  `requests.by_phase` are in the output; `--max-requests` trims the query sample
  to fit, so a run cannot overrun the board's ceiling. Concurrency is clamped to
  2.
- **One query at a time.** Every `/results` request fans out to every live lane.
  At concurrency 3 the same sample read a 70% zero rate because pages finalized
  before lanes answered; the script defaults to 1 and sleeps 300 ms between
  pages for politeness.
- **The card's own seed is the source of truth.** Each rendered card carries its
  shelf seed in the product link (`?o=<base64 JSON>`): product slug plus offers
  with retailer, price, currency, stock, source URL and fetched-at. Counting from
  it cannot disagree with what was painted.
- **Images are classified by response, not by URL.** `/api/image` always answers
  200, so the placeholder is identified by `content-type: image/svg+xml`; a raster
  type is a real image.
- **Zero pages are classified from their own final state.** "Nothing matched" /
  "لا شيء يطابق" is the page's verdict; the WAITING skeleton means the page
  finalized before the lanes answered. No retry pass is spent on the distinction.
- **Head churn is recorded.** The script reads `/__commit.txt` before and after
  the run and sets `head_moved_during_run`; a run that spans a deploy must be
  re-run before its numbers are quoted.

---

## 4. What changed against the pre-Kuwait-only build (`65fe5053`)

The earlier read in this ticket (stamp `65fe5053`, before REEA-1770 disabled the
six foreign/out-of-scope lanes) is kept here as the comparison, not as a current
number:

| Metric | `65fe5053` (24 lanes, foreign on) | `2350ee4` (Kuwait-only) | Direction |
|---|---|---|---|
| zero/"similar items" on top-100 | 12% genuine zero, 20% first-pass empty, 71% similar | **58% no cards, 34% similar** | much worse — the foreign lanes were the only answer for beauty/grocery/home/comparison |
| image URL coverage | 50.2% (637/1,269) | **99.54% (434/436)** | much better — REEA-1772 image work landed |
| non-KWD offer rows | 42.68% (706/1,654) | **0% (0/563)** | closed |
| cards with 2+ Kuwait stores | 5.52% | **7.8%** | better, on a Kuwait-only denominator |
| cards in the sample | 1,269 | 436 | fewer, because foreign cards are gone |
| KWD retailers with fresh data | 13 | 11 | fewer, for the same reason |
| TTFB p75 / document p75 | 1,421 / 6,395 ms | **949 / 3,444 ms** | better, but the box was less loaded during this read |

The trade is explicit: **the foreign leak is closed and images are fixed, and
the zero rate rose from 12% to 58%.** Beauty, grocery and home lost their only
offers; transliterated spellings and comparison queries were never covered by
Kuwait lanes. Until those lanes and the alias table exist, the zero rate stays
the number to beat.

---

## 5. Gaps and the next read

| Gap | Owner | When |
|---|---|---|
| Match precision reviewer pass (the automated triage reads 92.0% on 200 cards; the human/LLM pass is pending, and the sampler did not re-sample this week) | Metrics & API Engineer (§3.3) | Phase 1 |
| Mobile LCP confirmation: the PM read is 4,624 ms p75 on 5 pages with emulated Fast 4G and 4× CPU; QA's journey pass should confirm at 375 px before the Phase-0 gate | QA (Playwright journey pass) | Phase 0 gate |
| Full top-500 zero/similar rate | PM | next weekly read (`--limit 500 --max-requests 500`) |
| Shopper CTR: floor is cleared and reads 0.00%; `/go/` click-out redirect is not built, so the beacon is the only source | Metrics & API Engineer | when `/go/` ships |
| Beauty / grocery / home Kuwait coverage | Adapters (§4 Waves 2–3) | Phase 2/3 |
| Transliteration alias table (22/25 empty this week) | Fullstack Coder (§3.3) | Phase 1 |

---

## 6. Match precision — golden set and weekly sampler

Weekly sample of matched production cards (>=2 KUWAIT retailers on one card), judged from retailer-side evidence. The golden-set baseline is the fixed answer key (`src/lib/match/golden/pairs.jsonl`, 500 labelled pairs); weekly rows are the live sample (`docs/match-review/<week>.jsonl`). No new sample was taken for this week's read; the rows below are the latest recorded sample, and they are the number this week's column quotes.

| Week | Population | Judged | Correct | Precision | Basis |
|---|---|---|---|---|---|
| 2026-W50 | golden set (500 labelled pairs; 186 folds) | 186 | 182 | 97.8% | baseline re-measured on the current matcher (`725de97` matching guards): family-correct merges / all merges; strict SKU 72.0%, same-pair recall 67.0%, 4 false merges on 150 different pairs |
| 2026-W50 | production matched KW cards (200 sampled) | 200 | 184 | 92.0% | precision = correct ÷ (correct + wrong) over the sampled matched cards; an unknown card (no retailer label/URL evidence) is reported, never counted as correct; judgement source: evidence-rule triage (automated), pending reviewer pass |

The golden set is fixed; the sampler writes the weekly rows. Both are scored by `src/lib/match/golden/score.ts`, so the number a comment quotes and the number CI pins are one computation. The golden row was re-measured on 2026-12-06 against the current matcher (`725de97`): it replaces the earlier 92.1% / 202-fold row, which described the pre-guard matcher, rather than sitting beside it. Labelling rules and corpus provenance: `src/lib/match/golden/LABELLING.md`.

```bash
# score the golden set (fails if family precision is below MATCH_PRECISION_FLOOR)
node --experimental-strip-types --import ./scripts/ts-alias.mjs scripts/match-golden.ts --golden

# sample 200 matched production cards into docs/match-review/<week>.jsonl
node --experimental-strip-types --import ./scripts/ts-alias.mjs scripts/match-golden.ts --sample --limit 200

# score that week's judged cards and append the row to this file
node --experimental-strip-types --import ./scripts/ts-alias.mjs scripts/match-golden.ts --score --week 2026-W50 --use-suggested --write-scoreboard
```

---

## Changelog

- **v3 — 2026-12-06 (2026-W49).** Weekly read added as its own column, measured on
  `63b5d19` with the same script, sample and request ceiling as the baseline.
  Mobile LCP measured for the first time (4,624 ms p75, 5 pages, emulated Fast 4G
  + 4× CPU). Raw evidence: `docs/scoreboard-2026-W49.json`. The match sampler was
  not re-sampled this week; §6 keeps its latest recorded row.
- **v2 — 2026-12-06.** Baseline re-measured on the Kuwait-only build `2350ee4`
  (the v1 read was on `65fe5053` and no longer describes the served shelf). The
  measurement now counts and caps its production requests (110, one at a time),
  classifies zero pages from their own final state instead of a retry pass, and
  reads the design-system currency marker on the home/price-drops/deals cards.
  Keeps the Metrics & API Engineer's match-precision baseline (§6) from the
  REEA-1785 golden set.
- **v1 — 2026-12-06.** First baseline, stamp `65fe5053`. Query list v1 (500 rows,
  8 categories, EN/AR/transliterated). Measurement script added.
