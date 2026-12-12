-- Gift cards get their own category under Electronics. Kuwaiti gift cards are
-- real catalog products; SAR-priced ones leave at ingest. The department seed
-- (0013) already ran on the live catalog, so the new child is added here.
-- Idempotent: re-running refreshes the row instead of duplicating it.
insert into categories (slug, name_en, name_ar, parent_id)
select 'gift-cards', 'Gift cards', 'بطاقات الهدايا', d.id
  from categories d
 where d.slug = 'electronics'
on conflict (slug) do update set
  name_en = excluded.name_en,
  name_ar = excluded.name_ar,
  parent_id = excluded.parent_id;
