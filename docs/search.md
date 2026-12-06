# Catalog search — bilingual, category-aware, fast

**Plan:** §3.1, §5.3 item 2 · **Program:** REEA-1769 · **Owner:** Fullstack · **Ticket:** REEA-1787

This is the search the results screen reads. It answers from Reemco's own
Postgres catalog; no retailer is fetched on the request path. The live
per-retailer fan-out is gone from `/results` (the one degraded path is a host
with no catalog, or a catalog read that fails mid-deploy, which keeps the old
live path so the shopper is still served).

## How a query is resolved

1. **Normalize** (`src/lib/search/normalize.ts`): case fold, Arabic
   alef/ya/ta-marbuta/hamza folding, Arabic-Indic and Persian digits,
   diacritic/tatweel strip, leading `ال` removed from Arabic words, punctuation
   collapsed. The same fold builds the stored document in Postgres
   (`reemco_search_normalize` in `db/migrations/0007_search.sql`), so the query
   and the product text are compared in one form.
2. **Expand** (`src/lib/search/synonyms.ts`): the curated EN/AR/transliteration
   table. Arabic script is bridged by `src/lib/arabic-lexicon.ts` first; the
   table adds the Kuwaiti Latin spellings (`aifon`, `ghassala`, `tilfazyoun`,
   `shasha`, `boosa`, `krem`, `ruz`, `kanaba`, `martaba`, `3etr`, `waqi shams`,
   `yad tahakom`) and the common Arabic shelf/accessory words (`مرطب`,
   `بروجكتر`, `نشافة`, `باور بانك`, `ستيم ديك`, `سجاد`, `ستائر`, …). Task words
   (`price`, `cheap`, `offers`, `سعر`, `عروض`, `مقارنة`) are dropped from the
   required terms. A comparison query is split into its two sides and OR'd.
3. **Read the catalog** (`src/lib/search/catalog-search.ts`): Postgres FTS
   (`search_vector`, GIN) and model-number identity lookup
   (`product_identities.normalized`) first. A trigram fallback (`search_text`,
   GIN `gin_trgm_ops`) runs only when the exact read is empty, so a typo can
   answer without letting a fuzzy neighbour pollute an exact query.
4. **Guard**:
   - a brand-qualified query (`nivea cream`) hard-filters to that brand's
     catalog rows, so another brand's "Cream Maker" cannot appear;
   - a device query demotes accessories (`controller`, `case`, `cable`, …) to
     the accessory band, ranked below the device and labelled "Accessory" /
     "إكسسوار" on the card;
   - a generic shelf word (`air fryer`, `غسالة`) resolves its curated category
     and returns that category ranked by Kuwait stores, offers and popularity —
     never "no exact match".
5. **Offer truth**: every card is built only from fresh (<48 h) in-stock
   Kuwait offers (`r.country = 'KW'`, `r.currency = 'KWD'`). A "was" price is
   the validated `price_history` observation (`lib/catalog/validated-price.ts`),
   never a retailer compare-at field.

## API

`GET /api/catalog/search?q=<query>[&sort=relevance|price|drop|stores][&limit=1-200]`

Returns `{ ok, query, normalized, resolved, intent, brand, category,
accessoryQuery, expansions, total, products, facets, sorts, timingMs }`.
`products[]` carries the canonical product, its fresh in-stock Kuwait offers
(source URL + fetched-at), store count, lowest listed and total price, the
validated drop, and the `isAccessory`/`scope` verdict. `facets` covers brand,
category, price bucket, storage, colour, store and in-stock; `sorts` is the
four sorts above. `503` means the host has no catalog database.

Server components import `searchCatalog` directly; the API exists for the
frontend and for measurement.

## Evidence method

`scripts/search-scorecard.mjs` reads `docs/queries/top500.csv`, calls the API
once per row with at most two concurrent requests (no retailer is touched),
and writes `docs/queries/search-scorecard.json` with the zero-result rate and
the server p50/p75. The acceptance numbers are posted on the ticket from that
run.

## Tests

- `src/lib/search/catalog-search.test.ts` — golden relevance cases: a console
  leads its controllers (accessories labelled and below), a brand-qualified
  query returns only that brand, every storage variant of a model is findable,
  generic EN/AR shelves resolve their category, Arabic-in-Latin model spellings
  bridge, a model number resolves by identity, and the facets/sorts exist.
- `src/lib/search/query.test.ts` — every one of the PM's 500 queries produces a
  non-empty tsquery, every Arabic row bridges to a Latin token, and every
  category-intent row resolves a curated shelf.

## Not in this API

- Per-retailer ingesters own catalog fill; a query answers only what the
  catalog currently holds. A category the catalog has not filled yet is an
  empty shelf, not an invented one.
- The optional bounded on-view refresh of the top 3 offers is a separate async
  path (plan §3.1); it never blocks the search read.
