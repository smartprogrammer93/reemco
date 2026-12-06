-- Matcher v2 (Recovery Plan §3.3): identity-first joins, variant families and
-- the review queue for decisions the matcher must not guess.
--
-- Everything here is written by the ingest worker, never from a page request.
-- A join is proposed only from the catalog's own stored titles/identities; the
-- LLM adjudication is cached in `aliases` (0001) so each pair is decided once.

-- One product family (e.g. "iPhone 17 Pro") with its variants linked to the
-- family head. A variant is its own product row (its own title, storage and
-- colour); the family id is what lets the results page offer one card with a
-- selector instead of six near-identical cards.
alter table products add column if not exists family_id uuid
  references products(id) on delete set null;
create index if not exists products_family on products (family_id);

-- Decisions that need a human. The matcher never silently guesses a join: a
-- low-confidence attribute join, an offer far below the card median, a
-- conflicting identity or an adjudication it could not get all land here with
-- the evidence that produced them.
create table if not exists review_queue (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('join', 'variant', 'price_outlier', 'conflict', 'new_brand')),
  -- The product the item joined (or the new product created when undecided).
  product_id uuid references products(id) on delete cascade,
  -- The product it was compared against, when the decision was a pair.
  candidate_product_id uuid references products(id) on delete cascade,
  retailer_id uuid references retailers(id) on delete set null,
  run_id uuid references ingest_runs(id) on delete set null,
  title text not null,
  candidate_title text,
  -- 0..1 matcher/LLM confidence; null when the decision is a hard guard.
  confidence numeric(4, 3) check (confidence is null or (confidence >= 0 and confidence <= 1)),
  reason text not null,
  evidence jsonb not null default '{}'::jsonb,
  status text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  decided_by text,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists review_queue_pending on review_queue (status, created_at desc);
create index if not exists review_queue_product on review_queue (product_id);
