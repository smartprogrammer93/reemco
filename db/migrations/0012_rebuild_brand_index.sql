-- Correct the rebuild's candidate index (REEA-1839).
--
-- 0011 put rebuild_version first. The planner then started using it for the
-- family and exact-variant lookups (`family_key = $1 and rebuild_version = $2`),
-- where equality on rebuild_version matches every row the pass has created so
-- far — so a rare family scanned the whole rebuilt catalog and the pass fell
-- from ~800 to ~450 offers/min.
--
-- Brand first: the family and variant lookups state no brand_norm, so they
-- cannot pick this index; the brand-wide fallback states brand_norm and gets
-- its equality plus the sort order, stopping at the 120-row limit.
drop index if exists products_rebuild_candidate;

create index if not exists products_rebuild_brand
  on products (brand_norm, rebuild_version, popularity desc, created_at desc)
  where status = 'active';
