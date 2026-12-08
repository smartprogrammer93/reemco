-- Department ids (Recovery Plan D1, phase 1 item 2).
--
-- A product's department is derived, never declared: it is the root above its
-- `category_id` in the department tree. Keeping it on the row lets phase 2's
-- `dept` predicate go into the candidate SQL instead of filtering after the
-- 200-product cap. The trigger is the only writer, so a re-categorisation can
-- never leave a stale department behind.
--
-- The tree is two levels deep (department root -> category), so the resolver
-- reads the category's parent; a root category resolves to itself.

create or replace function category_department_id(cat uuid) returns uuid
language sql
stable
as $$
  select coalesce(parent_id, id) from categories where id = cat
$$;

alter table products add column if not exists department_id uuid
  references categories(id) on delete set null;
create index if not exists products_department on products (department_id);
create index if not exists products_department_category on products (department_id, category_id);

create or replace function products_department_sync() returns trigger
language plpgsql
as $fn$
begin
  new.department_id := category_department_id(new.category_id);
  return new;
end
$fn$;

drop trigger if exists products_department_sync on products;
create trigger products_department_sync
  before insert or update of category_id on products
  for each row
  execute function products_department_sync();

alter table product_stats add column if not exists department_id uuid
  references categories(id) on delete set null;
-- The department listing's access path: same department, ranked by store
-- coverage then cheapest total.
create index if not exists product_stats_department
  on product_stats (department_id, store_count desc, lowest_total_kwd asc);

create or replace function product_stats_department_sync() returns trigger
language plpgsql
as $fn$
begin
  new.department_id := category_department_id(new.category_id);
  return new;
end
$fn$;

drop trigger if exists product_stats_department_sync on product_stats;
create trigger product_stats_department_sync
  before insert or update of category_id on product_stats
  for each row
  execute function product_stats_department_sync();

-- Backfill the rows written before the column existed. The seed migration
-- (0013) has already set the department roots and children.
update products
   set department_id = category_department_id(category_id)
 where category_id is not null
   and department_id is null;

update product_stats
   set department_id = category_department_id(category_id)
 where category_id is not null
   and department_id is null;
