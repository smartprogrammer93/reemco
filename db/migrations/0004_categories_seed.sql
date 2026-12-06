-- Curated category rows the catalog links products to.
--
-- Categories are curated, never invented from a retailer's taxonomy: this list
-- is the same registry the shopper browse surfaces already serve at
-- `/c/<slug>` (`src/lib/categories.ts`, plan §5.3 items 1 and 5). Seeding the
-- table lets the catalog read API return the real category tree and lets an
-- ingester whose source states one of these slugs link the product directly.
-- The matcher maps retailer taxonomy onto these slugs; nothing here is guessed.
--
-- Idempotent: a later seed (matcher work) may add rows or refine names.

insert into categories (slug, name_en, name_ar) values
  ('phones',            'Phones',               'الهواتف'),
  ('laptops',           'Laptops',              'اللابتوب'),
  ('tv',                'TVs',                  'التلفزيونات'),
  ('gaming',            'Gaming',               'الألعاب'),
  ('appliances',        'Home appliances',      'أجهزة منزلية'),
  ('beauty',            'Beauty',               'الجمال'),
  ('home',              'Home & furniture',     'المنزل والأثاث'),
  ('grocery',           'Grocery',              'البقالة'),
  ('audio',             'Audio',                'الصوتيات'),
  ('watches',           'Watches',              'الساعات'),
  ('headphones',        'Headphones & earbuds', 'السماعات والأذنيات'),
  ('air-fryers',        'Air fryers',           'القلايات الهوائية'),
  ('washing-machines',  'Washing machines',     'الغسالات'),
  ('refrigerators',     'Refrigerators',        'الثلاجات'),
  ('pharmacy',          'Pharmacy',             'الصيدلية')
on conflict (slug) do nothing;
