-- Departments (Recovery Plan D1, decided with the user on 2026-12-08).
--
-- GENERATED from src/lib/departments.ts by
--   node --experimental-strip-types scripts/build-department-seed.ts
-- Do not edit by hand; change the source and regenerate.
--
-- Department roots are categories rows with parent_id null. Today's /c/
-- categories become their children; the new children are seeded now for the
-- department pages. Idempotent: re-running refreshes names and parentage
-- without duplicating rows.

insert into categories (slug, name_en, name_ar, parent_id) values
  ('electronics', 'Electronics', 'الإلكترونيات', null),
  ('home-furniture', 'Home & furniture', 'المنزل والأثاث', null),
  ('fashion', 'Fashion', 'الأزياء', null),
  ('beauty-care', 'Beauty', 'الجمال', null),
  ('groceries', 'Grocery', 'البقالة', null),
  ('pharmacy-health', 'Pharmacy & health', 'الصيدلية والصحة', null),
  ('toys', 'Toys, kids & more', 'الألعاب والأطفال والمزيد', null),
  ('other', 'Other', 'أخرى', null)
on conflict (slug) do update set
  name_en = excluded.name_en,
  name_ar = excluded.name_ar,
  parent_id = null;

insert into categories (slug, name_en, name_ar, parent_id)
select v.slug, v.name_en, v.name_ar, d.id
from (values
  ('phones', 'Phones', 'الهواتف', 'electronics'),
  ('tablets', 'Tablets', 'الأجهزة اللوحية', 'electronics'),
  ('laptops', 'Laptops', 'اللابتوب', 'electronics'),
  ('tv', 'TVs', 'التلفزيونات', 'electronics'),
  ('gaming', 'Gaming', 'الألعاب', 'electronics'),
  ('headphones', 'Headphones & earbuds', 'السماعات والأذنيات', 'electronics'),
  ('audio', 'Audio', 'الصوتيات', 'electronics'),
  ('watches', 'Watches', 'الساعات', 'electronics'),
  ('cameras', 'Cameras', 'الكاميرات', 'electronics'),
  ('electronics-accessories', 'Electronics accessories', 'ملحقات الإلكترونيات', 'electronics'),
  ('appliances', 'Home appliances', 'أجهزة منزلية', 'electronics'),
  ('washing-machines', 'Washing machines', 'الغسالات', 'electronics'),
  ('refrigerators', 'Refrigerators', 'الثلاجات', 'electronics'),
  ('air-fryers', 'Air fryers', 'القلايات الهوائية', 'electronics'),
  ('kitchen-appliances', 'Kitchen appliances', 'أجهزة المطبخ', 'electronics'),
  ('cooling', 'Cooling & air conditioning', 'التبريد والتكييف', 'electronics'),
  ('vacuums-cleaning', 'Vacuums & cleaning', 'المكانس والتنظيف', 'electronics'),
  ('gift-cards', 'Gift cards', 'بطاقات الهدايا', 'electronics'),
  ('home', 'Home & furniture', 'المنزل والأثاث', 'home-furniture'),
  ('furniture', 'Furniture', 'الأثاث', 'home-furniture'),
  ('home-decor', 'Home decor', 'ديكور المنزل', 'home-furniture'),
  ('kitchen-dining', 'Kitchen & dining', 'المطبخ والسفرة', 'home-furniture'),
  ('bedding-bath', 'Bedding & bath', 'المفروشات والحمام', 'home-furniture'),
  ('storage', 'Storage', 'التخزين', 'home-furniture'),
  ('lighting', 'Lighting', 'الإضاءة', 'home-furniture'),
  ('tools-diy', 'Tools & DIY', 'الأدوات والصيانة', 'home-furniture'),
  ('fashion-women', 'Women''s fashion', 'أزياء نسائية', 'fashion'),
  ('fashion-men', 'Men''s fashion', 'أزياء رجالية', 'fashion'),
  ('fashion-kids', 'Kids'' fashion', 'أزياء الأطفال', 'fashion'),
  ('shoes', 'Shoes', 'الأحذية', 'fashion'),
  ('bags', 'Bags', 'الحقائب', 'fashion'),
  ('watches-jewellery', 'Watches & jewellery', 'الساعات والمجوهرات', 'fashion'),
  ('beauty', 'Beauty', 'الجمال', 'beauty-care'),
  ('makeup', 'Makeup', 'المكياج', 'beauty-care'),
  ('skincare', 'Skincare', 'العناية بالبشرة', 'beauty-care'),
  ('fragrance', 'Fragrance', 'العطور', 'beauty-care'),
  ('hair', 'Hair care', 'العناية بالشعر', 'beauty-care'),
  ('personal-care', 'Personal care', 'العناية الشخصية', 'beauty-care'),
  ('grocery', 'Grocery', 'البقالة', 'groceries'),
  ('fresh', 'Fresh food', 'الأغذية الطازجة', 'groceries'),
  ('pantry', 'Pantry', 'المؤن', 'groceries'),
  ('drinks', 'Drinks', 'المشروبات', 'groceries'),
  ('snacks', 'Snacks', 'الوجبات الخفيفة', 'groceries'),
  ('household', 'Household essentials', 'مستلزمات المنزل', 'groceries'),
  ('baby-food', 'Baby food', 'أغذية الأطفال', 'groceries'),
  ('pharmacy', 'Pharmacy', 'الصيدلية', 'pharmacy-health'),
  ('medicine', 'Medicine', 'الأدوية', 'pharmacy-health'),
  ('vitamins-supplements', 'Vitamins & supplements', 'الفيتامينات والمكملات', 'pharmacy-health'),
  ('medical-devices', 'Medical devices', 'الأجهزة الطبية', 'pharmacy-health'),
  ('mother-baby', 'Mother & baby', 'الأم والطفل', 'pharmacy-health'),
  ('toys-games', 'Toys & games', 'ألعاب الأطفال', 'toys'),
  ('baby-gear', 'Baby gear', 'مستلزمات الأطفال', 'toys'),
  ('sports', 'Sports & fitness', 'الرياضة واللياقة', 'toys'),
  ('stationery-books', 'Stationery & books', 'القرطاسية والكتب', 'toys'),
  ('pets', 'Pet supplies', 'مستلزمات الحيوانات', 'toys')
) as v(slug, name_en, name_ar, department_slug)
join categories d on d.slug = v.department_slug
on conflict (slug) do update set
  name_en = excluded.name_en,
  name_ar = excluded.name_ar,
  parent_id = excluded.parent_id;
