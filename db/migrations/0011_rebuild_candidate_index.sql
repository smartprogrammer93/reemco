-- Candidate lookup index for the running rebuild (REEA-1839).
--
-- The rebuild slows down as it progresses: every item that is not found by
-- family has to scan a whole brand and sort it (`order by popularity desc,
-- created_at desc limit 120`) because the brand-wide predicate is an OR the
-- planner cannot index. This index supplies the equality on the rebuild scope
-- and brand plus the sort order, so that lookup stops at the limit instead of
-- sorting every row of the brand.
create index if not exists products_rebuild_candidate
  on products (rebuild_version, brand_norm, popularity desc, created_at desc)
  where status = 'active';
