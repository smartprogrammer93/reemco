-- Human decisions on the match review queue at /admin/match.
--
-- The queue itself is derived from catalog data when the page is read (products
-- the matcher flagged, price outliers beyond the §3.3.4 guard, newly seen
-- brands); this table only records that a person decided an item, so the same
-- item is never asked twice. A decision is keyed by (kind, subject) where
-- subject is the product id, the offer id or `brand:<name>`.
--
-- No offer data is stored here: the catalog remains the single source of
-- prices, stock and source URLs.
create table if not exists match_review_decisions (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('low_confidence', 'price_outlier', 'new_brand')),
  subject text not null,
  decision text not null check (decision in ('approved', 'rejected')),
  decided_by text not null default 'admin',
  decided_at timestamptz not null default now()
);
create unique index if not exists match_review_decisions_subject
  on match_review_decisions (kind, subject);
