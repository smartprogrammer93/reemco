-- REEA-1911 item 1 — the scoped matcher re-check queue.
--
-- Every matcher-version bump used to clear the shadow assignment catalog-wide
-- and re-resolve 362K offers (about 17 h). A rules change can only move the
-- offers it actually touches, so a bump declares a scope and enqueues just the
-- offers in the products that scope can regroup. The worker drains this queue
-- in place: it re-resolves each offer from its own raw payload and moves only
-- that offer, so every other product keeps its grouping.
--
-- Additive: the previous build ignores the table, so it is safe to deploy
-- before the code that uses it. The row dies with its offer.
create table if not exists match_recheck (
  offer_id uuid primary key references offers(id) on delete cascade,
  reason text not null,
  matcher_version integer not null,
  -- The product's live store count: a card more shoppers can see is drained
  -- first, so a stopped drain still improves the worst cards.
  priority integer not null default 0,
  enqueued_at timestamptz not null default now()
);
create index if not exists match_recheck_order
  on match_recheck (priority desc, enqueued_at asc);
