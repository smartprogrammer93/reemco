# Matcher golden set — labelling guide

`pairs.jsonl` holds 504 labelled offer pairs used to score the product matcher
(match precision is the scoreboard number this set protects). Every pair is two
**real Kuwait retailer titles** captured from production on 2026-12-06, plus the
retailer and the shopper query it was found under. Nothing here is invented: if
a title is not in `corpus.json`, it does not belong in the set.

## Where the titles come from

`corpus.json` (914 titles, `captured_at: 2026-12-06`) was captured from the
production results payload at `https://ns539626.ip-144-217-72.net`:

- `source: "card"` — the catalog card title the results page served (a
  retailer-sourced product title, not a hand-written one).
- `source: "offer"` — the retailer's own listing title, read from the KW offer's
  listing URL slug (e.g. `xcite.com/samsung-s26-ultra-5g-phone-6-3-12gb-512gb-white/p`).

`merchant`, `query`, `product_id` and `lang` are provenance, not identity
evidence. In `corpus.json`, `lang` is the query locale the card was served
under (`en` or `ar`); a pair side's `lang` is derived from its own title text,
so it is the title's language, not the query's.

The capture is English-dominated: of the 914 captured titles only 6 contain
Arabic characters, and all 6 appear in the set (5 pairs: Arabic-Arabic,
Arabic-English and cross-category). The set can only be as bilingual as the
payload it was drawn from; more Arabic pairs need a wider Arabic capture, not a
relabelled pair.

The set is the fixed answer key for the weekly precision sample. It must not be
edited to make the matcher look better — a pair is relabelled only when the
label was wrong, and the commit message says why. `scripts/build-golden.mjs`
regenerates the file deterministically from the corpus; the committed file is
authoritative.

## The three labels

- **`same`** — the two titles sell the same sellable SKU: same brand, same model
  family, and the same variant attributes the titles state (storage, capacity,
  platform, condition, region, pack size, stage, character). Retailer spelling,
  casing, punctuation, word order, Arabic/English and marketing prose are noise.
- **`variant`** — the same product family, but the titles state at least one
  attribute differently: storage (256GB vs 512GB), capacity (5 kg vs 7 kg),
  colour, platform (PS5 vs PS4), condition (new vs renewed), pack size
  (24 tablets vs 48 tablets), stage (infant formula stage 1 vs 3), character
  (Barbie vs Paw Patrol), or region/import variant (Kuwait/official agent vs
  "Middle East Version", "Japanese", "International", grey import). These must
  never be presented as one SKU's price comparison, but they may share one
  product-family card with a variant selector.
- **`different`** — different product. Different brand, different model family,
  a different category class (an air-fryer *seasoning* is not an air fryer), an
  accessory vs the product it fits, a consumable vs an appliance, or two
  unrelated grocery/pharmacy items.

## Decision procedure (apply in order)

1. **Identity codes first.** If both titles print a manufacturer model number
   (GTIN/EAN/MPN or a code such as `AF3500`, `QA65QN70HAU`, `MZ2005P-B5`,
   `SM-S948`), compare it. Different codes → `different` unless the codes are
   the same family with a colour/region/size suffix, in which case → `variant`.
2. **Brand + family.** Same brand and same model family → candidate for
   `same`/`variant`. A different family (iPhone 18 Pro vs iPhone 18 Pro Max,
   Galaxy S25 vs S25 Ultra) → `different`. A different brand inside one family
   (Daawat vs Indus Valley basmati) → `different`.
3. **Variant attributes.** Compare every attribute the two titles state:
   storage, capacity, screen size, platform, condition, region/import, pack size,
   stage, character, colour.
   - All stated attributes agree → `same`.
   - Any stated attribute differs → `variant`.
   - An attribute stated on one side only is **not** a difference (the titles are
     not obliged to repeat it); it does not change the label.
4. **Category guard.** If the two titles belong to different product classes
   (seasoning vs air fryer, microwave container vs microwave oven, insulated
   bottle vs vacuum cleaner) → `different`, regardless of shared brand words.
5. **Bilingual rule.** Arabic and English spellings of the same product are
   `same` (or `variant` per step 3). Arabic-Indic digits, alef/ya/ta-marbuta
   folding, and transliterations (`ايفون` = iPhone) are spelling noise. Arabic
   titles are first-class sides, not decorations: the set contains Arabic-Arabic
   and Arabic-English pairs.
6. **Do not infer.** Label only what the titles state. When the titles genuinely
   cannot be decided from their text (no code, no attribute, ambiguous family),
   do not guess: drop the pair and add a clearer one.

## Known bad case (must stay in the set)

`maggi air fryer hot buffalo mix 65 g` (Sultan Center grocery listing) vs
`black decker af3500 air fryer` (Wibi appliance listing) → **`different`**.
The board's 2026-12-06 evidence found the AF3500 card wearing the Maggi
seasoning packet photo; the production payload still serves the Maggi product
under the card title "Black+Decker AF3500 Air Fryer" with the Sultan Center
Maggi offer on it. This pair is the regression test for that class of error, and
it is `different` no matter which side's prose is used.

Other guard pairs in the set: microwave *container* vs microwave *oven*,
insulated vacuum *bottle* vs Dyson vacuum cleaner, "vacuum dates" (grocery) vs
vacuum cleaner, air-fryer *seasoning* vs air fryer, and same-brand different
category (HP laptop vs HP printer, Xiaomi router vs Xiaomi blender).

## Pair shape

```json
{"id":"g0001","category":"grocery","label":"different",
 "a":{"title":"maggi air fryer hot buffalo mix 65 g","merchant":"Sultan Center","lang":"en","query":"air fryer","product_id":"maggi-air-fryer-hot-buffalo-mix"},
 "b":{"title":"black decker af3500 air fryer","merchant":"Wibi","lang":"en","query":"air fryer","product_id":"black"},
 "note":"Different product families: maggi-airfryer-seasoning vs bd-af3500.",
 "captured_at":"2026-12-06"}
```

`note` states the basis for the label in one sentence. `merchant` is the
retailer for offer-sourced titles and `catalog` for a card title (the catalog
does not expose which retailer supplied that card's title).

## How to score it

`scripts/match-golden.ts` reads this file and runs the current matcher
(`mergeCompatible` + the category/consumable guards) over every pair:

```sh
node --experimental-strip-types --import ./scripts/ts-alias.mjs \
  scripts/match-golden.ts --golden
```

It publishes, with the exact command and window:

- **strict precision** — of pairs the matcher folds into one SKU, the share
  labelled `same`. `variant` merges count as false positives here.
- **family precision** — of pairs the matcher folds, the share labelled `same`
  or `variant` (a family card may legitimately group variants).
- recall for `same` pairs, the false-merge rate on `different` pairs, and the
  variant-merge rate, plus the ids of every false merge and missed pair.

The scoreboard number is **family precision**, because a card may group
variants; strict precision is published beside it so a variant merge is never
hidden. Both are computed from this same committed set, so a weekly change is
comparable to the baseline.

The score is the **title-only merge gate**. The served results pipeline
additionally seeds storage from the listing URL and family-folds variants before
ranking; family precision is the metric that tolerates that fold, which is why
it is the published number. Do not compare strict precision to a served card
count without saying so.

## Baseline (Matcher v2, 2026-12-06)

`--golden` on this set reports family precision 100% (162/162 merges), strict
SKU precision 88.3% (143/162), same-pair recall 79.0% (143/181), and 0 false
merges on 151 `different` pairs.

The set was revised with the board's 2026-12-06 live-data findings: 20 pairs
that stated a different colour or pack multiplier were relabelled `variant`
(colour and pack are variant axes, never one SKU — the Nivea 200 ml jar vs the
2 × 200 ml pack, the DualSense colourways, the iPhone Silver vs Cosmic Orange),
and four board-case pairs were added (`g0501` Silver × Orange iPhone, `g0502`
Galactic Purple × Volcanic Red DualSense, `g0503` M70H × M80H TV `different`,
`g0504` the old slug phrase vs the retailer's real title `same`). The earlier
92.1% / 16-false-merge baseline described the pre-v2 gate and is kept here as
the comparison point.
