-- Department store coverage (Departments plan phase 2, item 5).
--
-- "Major stores" is a view of in-stock offers per store per department,
-- refreshed hourly by the ingest worker. The department page must not group
-- half a million offers on the request path, so the aggregate is
-- materialised and refreshed off-path; readers only see rows that are at
-- most one refresh old.
--
-- A store's departments come from its offers, never from a declared list:
-- a store that sells groceries and electronics appears in both.

create materialized view if not exists department_store_offers as
select d.slug as department_slug,
       r.slug as retailer_slug,
       r.name as retailer_name,
       count(*)::int as offer_count,
       count(distinct o.product_id)::int as product_count,
       max(o.fetched_at) as last_offer_at,
       now() as refreshed_at
  from offers o
  join products p on p.id = o.product_id and p.status = 'active'
  join categories d on d.id = p.department_id
  join retailers r on r.id = o.retailer_id
   and r.enabled and r.country = 'KW' and r.currency = 'KWD'
 where o.in_stock
   and o.price_available
   and o.fetched_at > now() - interval '48 hours'
 group by 1, 2, 3;

create unique index if not exists department_store_offers_key
  on department_store_offers (department_slug, retailer_slug);

-- The department page's stores strip: the biggest coverage first.
create index if not exists department_store_offers_rank
  on department_store_offers (department_slug, offer_count desc);
