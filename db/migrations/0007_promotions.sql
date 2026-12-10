-- Bank-card offers and retailer coupons (plan §5.4).
--
-- A promotion is a published term, not a price: it never creates an offer and
-- never moves the comparison price. It attaches to the offers of the retailer
-- it names and is shown there only while it applies (inside its stated window,
-- at or above its stated minimum spend, for a store that accepts the card).
--
-- Source fidelity is the same rule as offers: every row carries the public URL
-- it was read from (`source_url`) and when we read it (`fetched_at`). A row
-- that was re-checked is stamped `validated_at`; the renderer shows that stamp.
-- Kuwait only, KWD with 3 decimals; a retailer row is already KW/KWD.

create table if not exists bank_card_offers (
  id uuid primary key default gen_random_uuid(),
  -- The issuing bank. `other` keeps the model honest for a card network or a
  -- bank we do not track yet.
  bank text not null check (bank in ('nbk', 'kfh', 'boubyan', 'gulf_bank', 'other')),
  -- The eligible card set as the bank states it ("KFH credit and prepaid cards").
  card_label text not null,
  card_network text check (card_network is null or card_network in ('visa', 'mastercard', 'any')),
  retailer_id uuid not null references retailers(id) on delete cascade,
  discount_kind text not null check (discount_kind in ('percent', 'fixed')),
  -- Percent points for `percent`, KWD for `fixed`.
  discount_value numeric(12, 3) not null check (discount_value > 0),
  -- The source says "up to": the figure is a ceiling, not a guaranteed amount.
  up_to boolean not null default false,
  min_spend_kwd numeric(12, 3) check (min_spend_kwd is null or min_spend_kwd >= 0),
  max_discount_kwd numeric(12, 3) check (max_discount_kwd is null or max_discount_kwd > 0),
  terms_en text,
  terms_ar text,
  starts_at timestamptz,
  ends_at timestamptz,
  source_url text not null,
  fetched_at timestamptz not null,
  validated_at timestamptz,
  status text not null default 'active' check (status in ('active', 'expired', 'unverified')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists bank_card_offers_once
  on bank_card_offers (retailer_id, bank, card_label, discount_kind, discount_value,
                       coalesce(ends_at, 'infinity'::timestamptz));
create index if not exists bank_card_offers_retailer on bank_card_offers (retailer_id);

-- A retailer-published coupon code. A row is written only after we read it
-- from the retailer's own page; `validated_at` records that read. A coupon
-- with no code (auto-applied promotion) keeps `code` null.
create table if not exists retailer_coupons (
  id uuid primary key default gen_random_uuid(),
  retailer_id uuid not null references retailers(id) on delete cascade,
  code text,
  description_en text not null,
  description_ar text,
  discount_kind text not null check (discount_kind in ('percent', 'fixed')),
  discount_value numeric(12, 3) not null check (discount_value > 0),
  up_to boolean not null default false,
  min_spend_kwd numeric(12, 3) check (min_spend_kwd is null or min_spend_kwd >= 0),
  max_discount_kwd numeric(12, 3) check (max_discount_kwd is null or max_discount_kwd > 0),
  terms_en text,
  terms_ar text,
  starts_at timestamptz,
  ends_at timestamptz,
  source_url text not null,
  fetched_at timestamptz not null,
  validated_at timestamptz,
  status text not null default 'active' check (status in ('active', 'expired', 'unverified')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists retailer_coupons_once
  on retailer_coupons (retailer_id, coalesce(code, ''), coalesce(ends_at, 'infinity'::timestamptz));
create index if not exists retailer_coupons_retailer on retailer_coupons (retailer_id);

-- Seed: the campaigns we read from the banks' own public pages on 2026-12-06.
-- Each insert selects its retailer by slug, so a catalog that has not ingested
-- that retailer yet simply gets no row (never a dangling one). A re-run of the
-- migration is skipped by schema_migrations, so these are one-time seeds; the
-- promotions loader (src/lib/promotions/write.ts) refreshes them afterwards.
--
-- A promotion must state when it ends (0024_promotions_expiry.sql). A bank
-- page that states no end is given a conservative 30-day validity from the
-- read that stored it; the loader must re-read the source inside that window.

-- NBK Al Manzel Program at Xcite: 5% off purchases KD 1,000–10,000 and 10%
-- above KD 10,000. Source: NBK rewards search (brand Xcite).
insert into bank_card_offers
  (bank, card_label, retailer_id, discount_kind, discount_value, up_to,
   min_spend_kwd, max_discount_kwd, terms_en, terms_ar,
   starts_at, ends_at, source_url, fetched_at, validated_at)
select 'nbk', 'NBK cards (Al Manzel Program)', r.id, 'percent', 5, false,
       1000, null,
       '5% off Xcite purchases from KD 1,000 to KD 10,000 under the NBK Al Manzel Program.',
       'خصم 5% على مشتريات Xcite من 1,000 د.ك إلى 10,000 د.ك ضمن برنامج المنزل من بنك الكويت الوطني.',
       null, now() + interval '30 days',
       'https://www.nbk.com/kuwait/nbk-rewards/search-offers.html',
       now(), now()
  from retailers r where r.slug = 'xcite'
on conflict do nothing;

insert into bank_card_offers
  (bank, card_label, retailer_id, discount_kind, discount_value, up_to,
   min_spend_kwd, max_discount_kwd, terms_en, terms_ar,
   starts_at, ends_at, source_url, fetched_at, validated_at)
select 'nbk', 'NBK cards (Al Manzel Program)', r.id, 'percent', 10, false,
       10000, null,
       '10% off Xcite purchases above KD 10,000 under the NBK Al Manzel Program.',
       'خصم 10% على مشتريات Xcite التي تتجاوز 10,000 د.ك ضمن برنامج المنزل من بنك الكويت الوطني.',
       null, now() + interval '30 days',
       'https://www.nbk.com/kuwait/nbk-rewards/search-offers.html',
       now(), now()
  from retailers r where r.slug = 'xcite'
on conflict do nothing;

-- KFH at Alpha Store: up to 15% for all KFH cards, valid until 31 Dec 2026.
insert into bank_card_offers
  (bank, card_label, retailer_id, discount_kind, discount_value, up_to,
   min_spend_kwd, max_discount_kwd, terms_en, terms_ar,
   starts_at, ends_at, source_url, fetched_at, validated_at)
select 'kfh', 'KFH credit and prepaid cards', r.id, 'percent', 15, true,
       null, null,
       'Up to 15% discount for all KFH cards at Alpha Store, valid until 31 December 2026.',
       'خصم يصل إلى 15% لجميع بطاقات بيتك في Alpha Store، ساري حتى 31 ديسمبر 2026.',
       null, '2026-12-31T23:59:59+03:00'::timestamptz,
       'https://www.kfh.com/en/home/Personal/Cards/Promotions/Cards-Offers-Promotions/Alpha-Store.html',
       now(), now()
  from retailers r where r.slug = 'alpha-store'
on conflict do nothing;

-- Gulf Bank LuLu Prepaid Cashback Card: up to 5% cashback at LuLu Hypermarket
-- (annual cashback cap KD 600, stated on the card's own page).
insert into bank_card_offers
  (bank, card_label, retailer_id, discount_kind, discount_value, up_to,
   min_spend_kwd, max_discount_kwd, terms_en, terms_ar,
   starts_at, ends_at, source_url, fetched_at, validated_at)
select 'gulf_bank', 'Gulf Bank LuLu Prepaid Cashback Card', r.id, 'percent', 5, true,
       null, null,
       'Up to 5% cashback on purchases at LuLu Hypermarket with the LuLu Prepaid Cashback Card (annual cashback cap KD 600).',
       'استرداد نقدي يصل إلى 5% على مشتريات LuLu Hypermarket ببطاقة LuLu مسبقة الدفع (بحد أقصى 600 د.ك سنوياً).',
       null, now() + interval '30 days',
       'https://www.e-gulfbank.com/en/personal/cards/prepaidcards/lulu-prepaid-cashback-card/',
       now(), now()
  from retailers r where r.slug = 'lulu'
on conflict do nothing;

-- Boubyan at JYSK: 5% for Boubyan credit and prepaid cardholders, valid until
-- 31 Dec 2026 (Boubyan's public discounts list). JYSK is not ingested yet; the
-- row is kept so the bank is represented and shows up when JYSK joins.
insert into bank_card_offers
  (bank, card_label, retailer_id, discount_kind, discount_value, up_to,
   min_spend_kwd, max_discount_kwd, terms_en, terms_ar,
   starts_at, ends_at, source_url, fetched_at, validated_at)
select 'boubyan', 'Boubyan credit and prepaid cards', r.id, 'percent', 5, false,
       null, null,
       '5% discount for Boubyan credit and prepaid cardholders at JYSK, valid until 31 December 2026.',
       'خصم 5% لحاملي بطاقات بوبيان الائتمانية ومسبقة الدفع في JYSK، ساري حتى 31 ديسمبر 2026.',
       null, '2026-12-31T23:59:59+03:00'::timestamptz,
       'https://www.bankboubyan.com/en/discounts-offers',
       now(), now()
  from retailers r where r.slug = 'jysk'
on conflict do nothing;
