-- REEA-1898 — model-number recall.
--
-- The review found 2,005 groups of products that print the same brand and the
-- same long model number but sit on separate cards (the Anker B2697KZ1 charger
-- is four products). The matcher now blocks candidates by that code as well as
-- by family/model head, so a new offer from another store joins the row that
-- already prints it.
--
-- The repair pass that joins the rows already stored writes one row per merge
-- here: the owner, the archived orphan, the offers it moved and the matcher
-- version that decided it. A later split can move those offers back onto the
-- orphan, so a bad batch is reversible. The pair key makes the pass idempotent:
-- a repeated run over an already-joined pair is a no-op.
create index if not exists products_brand_model_number
  on products (brand_norm, model_number)
  where status = 'active' and model_number <> '';

create table if not exists match_merges (
  id uuid primary key default gen_random_uuid(),
  owner_product_id uuid not null,
  orphan_product_id uuid not null,
  orphan_title text not null,
  offer_ids jsonb not null default '[]'::jsonb,
  matcher_version integer not null,
  reason text not null,
  evidence jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  reverted_at timestamptz
);

create unique index if not exists match_merges_pair
  on match_merges (owner_product_id, orphan_product_id)
  where reverted_at is null;
create index if not exists match_merges_version on match_merges (matcher_version, created_at desc);
