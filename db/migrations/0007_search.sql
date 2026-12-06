-- Catalog search (Recovery Plan §3.1, §5.3 item 2).
--
-- The request path must answer from Postgres only: no retailer fetch, no
-- live fan-out. This migration adds the index the search service reads:
--  - one immutable normalization function (Arabic alef/ya/ta-marbuta folding,
--    Arabic-Indic digits, diacritic/tatweel strip, punctuation collapse) shared
--    by the stored document and the query builder;
--  - a generated `search_text`/`search_vector` on products, maintained by
--    Postgres itself so an ingest write can never forget to refresh the index;
--  - GIN indexes for full-text and trigram (typo/transliteration) matching.
--
-- Synonyms (EN/AR and Kuwaiti transliterations) live in
-- `src/lib/search/synonyms.ts`: they are query-time expansions, curated, and
-- deployed with the code. No new table, no write from the request path.

create extension if not exists pg_trgm;

-- Fold the Arabic comparison forms and keep only word characters. Marked
-- IMMUTABLE because generated columns require it; the function reads no
-- session state.
create or replace function reemco_search_normalize(t text) returns text
language sql immutable parallel safe as $$
  select btrim(
    regexp_replace(
      regexp_replace(
        regexp_replace(
          regexp_replace(
            translate(
              lower(coalesce(t, '')),
              'أإآٱةىؤئ٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹',
              'ااااهيوي01234567890123456789'
            ),
            '[ً-ٰـ]', '', 'g'
          ),
          '[^a-z0-9\u0600-\u06FF]+', ' ', 'g'
        ),
        '(^| )ال([\u0600-\u06FF]{2,})', '\1\2', 'g'
      ),
      '\s+', ' ', 'g'
    )
  )
$$;

-- The product document the search reads. Title, brand and the structured
-- attributes (storage, colour, size, model) are indexed together; the
-- attributes are what make a 512 GB / 1 TB variant findable by its spec.
alter table products add column if not exists search_text text
  generated always as (
    reemco_search_normalize(
      coalesce(title_en, '') || ' ' ||
      coalesce(title_ar, '') || ' ' ||
      coalesce(brand, '') || ' ' ||
      coalesce(attributes::text, '')
    )
  ) stored;

alter table products add column if not exists search_vector tsvector
  generated always as (
    to_tsvector(
      'simple',
      reemco_search_normalize(
        coalesce(title_en, '') || ' ' ||
        coalesce(title_ar, '') || ' ' ||
        coalesce(brand, '') || ' ' ||
        coalesce(attributes::text, '')
      )
    )
  ) stored;

create index if not exists products_search_vector
  on products using gin (search_vector);
create index if not exists products_search_text_trgm
  on products using gin (search_text gin_trgm_ops);
create index if not exists products_brand_lower
  on products (lower(brand)) where brand is not null;

-- Model numbers are identities, not title tokens: an exact identity lookup is
-- the strongest candidate source the search has, and this index already exists
-- on (kind, normalized) from 0001. The product-side lookup uses
-- product_identities_product; nothing new is needed here.
