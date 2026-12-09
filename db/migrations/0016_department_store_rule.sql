-- Department store rule (board decision 2026-12-09, Departments fix round).
--
-- A store is listed under a department, and counted in "N stores", only when
-- it carries at least 50 in-stock products there AND those products are at
-- least 5% of the store's own in-stock catalogue. The rule is a property of
-- the catalog, not of a copy of it: it is applied once, in this view, so the
-- department page, the home tile badges and every other "N stores" line read
-- the same population.
--
-- Both sides of the ratio are in-stock, price-available, fresh (< 48 h),
-- enabled Kuwait (KWD) offers — the same population the coverage view counts.
-- A product with no department still belongs to the store's catalogue: the
-- denominator must not be smaller than the catalogue it divides.

create materialized view if not exists retailer_in_stock_catalog as
select r.slug as retailer_slug,
       count(distinct o.product_id)::int as product_count,
       now() as refreshed_at
  from offers o
  join products p on p.id = o.product_id and p.status = 'active'
  join retailers r on r.id = o.retailer_id
   and r.enabled and r.country = 'KW' and r.currency = 'KWD'
 where o.in_stock
   and o.price_available
   and o.fetched_at > now() - interval '48 hours'
 group by 1;

create unique index if not exists retailer_in_stock_catalog_key
  on retailer_in_stock_catalog (retailer_slug);

-- The stores that earn a place in a department, and the count every "N
-- stores" line for that department reads. `product_count` is the department
-- figure, `store_product_count` the store's whole catalogue.
create or replace view department_major_stores as
select s.department_slug,
       s.retailer_slug,
       s.retailer_name,
       s.offer_count,
       s.product_count,
       s.last_offer_at,
       s.refreshed_at,
       c.product_count as store_product_count
  from department_store_offers s
  join retailer_in_stock_catalog c on c.retailer_slug = s.retailer_slug
 where s.product_count >= 50
   and s.product_count::numeric * 100 >= 5 * c.product_count;

-- Re-parenting a category moves its products' department. 0014's trigger
-- fires only when a PRODUCT's category changes, so a category moved between
-- departments (the seed regenerates `parent_id`) left every existing product
-- on the old department: Fashion scoped search, chips and /d counts missed
-- them while the JS tree said Fashion. The category is the authority here.
create or replace function categories_department_resync() returns trigger
language plpgsql
as $fn$
begin
  update products
     set department_id = coalesce(new.parent_id, new.id)
   where category_id = new.id;
  update product_stats
     set department_id = coalesce(new.parent_id, new.id)
   where category_id = new.id;
  return null;
end
$fn$;

drop trigger if exists categories_department_resync on categories;
create trigger categories_department_resync
  after update of parent_id on categories
  for each row
  when (old.parent_id is distinct from new.parent_id)
  execute function categories_department_resync();

-- An unconditional backfill: a row that was written while the tree still said
-- something else is corrected here, not only a NULL one.
update products
   set department_id = category_department_id(category_id)
 where category_id is not null
   and department_id is distinct from category_department_id(category_id);

update product_stats
   set department_id = category_department_id(category_id)
 where category_id is not null
   and department_id is distinct from category_department_id(category_id);
