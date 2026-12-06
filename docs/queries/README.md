# Top-500 shopper query list (EN + AR)

Recovery Plan §1/§7 — owned by the Product Manager. This list is the fixed
yardstick the scoreboard is measured against: the zero/"similar items" rate,
image coverage, Kuwait-store coverage and search latency in `docs/scoreboard.md`
are all read over this file, so the numbers stay comparable week to week.

## Files

- `top500.csv` — 500 rows, columns `rank,query,language,category,intent`.
- Measured with `scripts/scoreboard-baseline.mjs` (see `docs/scoreboard.md` for
  the method and the current numbers).

## Schema

| column | values | meaning |
|---|---|---|
| `rank` | 1–500 | position in the measurement order. Ranks 1–100 are the "top 100" the scoreboard measures; see *How the order is built*. |
| `query` | free text | the exact string typed into the search box. Arabic rows are in Arabic script; `ar-latin` rows are Arabic words typed in Latin letters. |
| `language` | `en`, `ar`, `ar-latin` | spelling form of the query. `ar` rows are served with `Accept-Language: ar` when measured, so the Arabic surface is what gets scored. |
| `category` | `phones`, `laptops`, `tvs`, `gaming`, `appliances`, `beauty`, `grocery`, `home` | the shelf the query belongs to. |
| `intent` | `brand-model`, `category`, `spec`, `comparison`, `deal` | what the shopper is trying to do. See *Intent taxonomy*. |

## Intent taxonomy

- `brand-model` — a named product or model: "iphone 17 pro", "ماك بوك اير".
  Navigational; the shopper already knows what they want.
- `category` — a generic shelf word: "air fryer", "غسالة", "لابتوب". These are
  the queries where the current build answers "Showing similar items — no exact
  match", so they carry the zero/similar-items metric.
- `spec` — attribute-driven: "tv 65 inch 4k", "لابتوب رام 16". Tests whether
  facets and Arabic attribute terms resolve.
- `comparison` — two named products: "iphone 17 pro vs 17 pro max". Tests
  whether the shelf separates variants instead of merging them.
- `deal` — price-led: "سعر غسالة", "ghassala price kuwait". Tests the price
  presentation and the "is now a good time to buy" path.

## Composition

- 500 queries, exactly balanced by category: 63 phones, 63 laptops, 63 TVs,
  63 gaming, 62 appliances, 62 beauty, 62 grocery, 62 home.
- 216 English, 181 Arabic-script, 103 Arabic-in-Latin-letters (transliterated
  spellings a Kuwaiti shopper actually types, e.g. `aifon 17 pro`, `ghassala`,
  `tilfazyoun`, `kart shasha`).
- Intent spread over the whole file: 124 brand-model, 184 category, 107 spec,
  32 comparison, 53 deal.

## How the order is built

The live search log cannot rank 500 terms: `/api/metrics/weekly` holds 36
non-bot, non-probe term rows and 161 shopper serves for 2026-W49, and the top
row ("sony", 110) is a probe artefact of the current traffic mix. So the order
is a **stratified demand sample, not a frequency ranking**:

1. Each category is written out in Kuwait demand order (what a shopper reaches
   for first), in three spelling forms (EN, AR, transliterated).
2. Rows are drawn round-robin across category × language × intent cells, one
   query per cell per pass. Ranks 1–100 therefore hold one query from every
   populated cell: all 8 categories, all 3 spelling forms and all 5 intents.
3. The remainder continues the same rotation until the 500 cap, so no category
   or intent is starved and no cell dominates.

The consequence is deliberate: the top 100 is a **coverage sample**, not "the
100 most searched terms". Read a scoreboard number from it as "over a
category-, language- and intent-balanced sample of Kuwait shopper demand", and
say so when quoting it. The search-log Pareto stays the source for actual
traffic volume; this file is the source for surface quality.

## Maintenance

- The list is frozen for the 10-week plan so week-over-week numbers are
  comparable. Do not reorder it mid-cycle.
- If a query is replaced (a model is discontinued, a category changes), swap it
  in place and keep the same rank; note the swap in the scoreboard's changelog.
- Seasonal demand (Ramadan, Eid, back-to-school, National Day) is added as a
  separate seasonal overlay list, not by rewriting the 500.

## How it is measured

`node scripts/scoreboard-baseline.mjs --limit 100 --max-requests 110` fetches
`/results?q=<query>` for ranks 1–100 on the production host, in the served
locale, and reads the rendered cards, the shelf seeds and the image proxy. It
writes `docs/scoreboard-baseline.json`. Nothing about the measurement is stored
server-side: it is a repeatable read of the same public pages a shopper gets.

Production is one shared box and every `/results` request fans out to every live
retailer, so the run counts every request it makes, never exceeds its
`--max-requests` ceiling (110), never runs more than 2 concurrent requests, and
records the spend in the output (`requests.used`, `requests.by_phase`). Reuse a
recorded run with `--reuse docs/scoreboard-baseline.json` when only a surface
parser changed.

