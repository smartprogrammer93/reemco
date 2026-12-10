-- A best-price guard: an offer that is not the product it sits under must
-- never headline a card or a product page, must not count in "N stores" and
-- must not set the "from" price or the structured data.
--
-- The matcher (lib/match) decides which offers join a product; it cannot be
-- changed while the v17 swap is frozen, so this guard is applied on the read
-- side instead. An offer is suspect when all three hold:
--   1. it is more than 2x below, or 3x above, the median of the product's
--      offers that DO carry title/model evidence (the "inlier" median);
--   2. its own barcode/GTIN/model/MPN does not match the product's title,
--      model number or published model attributes;
--   3. its own store title shares no content token with the product title.
--
-- Why the median is over inliers, not every offer: the wrong offers are
-- themselves the majority on the products this guard exists for. On the
-- Ugreen HiTune Max5 product 6 of 8 offers are HP ink/mice; the all-offer
-- median is KD 5.110 and Blink's KD 5.900 ink cartridge sits inside the 3x
-- band, so the literal rule would keep headlining it. The inlier median is
-- KD 15.900 and the ink is flagged. A genuine deal with a matching model
-- number stays an inlier and keeps the headline.
--
-- An offer with no raw title, or a product whose title has nothing to compare
-- (a brand-only title), is not suspect: absent evidence is not a defect.
--
-- The flag is derived data, recomputed by reemco_mark_suspect_offers() inside
-- the ingest write that changes an offer, and rebuilt by 0023 at deploy. It
-- is stored (like offers.variant_unconfirmed) because the category, department,
-- store, deals, similar and variant surfaces read product_stats, which exists
-- to keep those pages from re-aggregating `offers` per request.
alter table offers
  add column if not exists suspect boolean not null default false;

-- The cheapest-price rollups filter this flag; keep them a point read.
create index if not exists offers_usable_price
  on offers (product_id, price_kwd)
  where price_available and not suspect;

-- One tokenizer for the title evidence: lowercase, split on anything that is
-- not a Latin or Arabic letter/digit, drop one-character tokens. Arabic
-- punctuation (، ؛ ؟ and the Arabic full stop) is a separator, not a token.
create or replace function reemco_offer_tokens(t text) returns text[]
language sql immutable
as $fn$
  select coalesce(array_agg(x), '{}'::text[])
    from unnest(
      regexp_split_to_array(
        lower(coalesce(t, '')),
        '[^a-z0-9\u00C0-\u024F\u0621-\u064A\u0660-\u0669\u066E-\u06D3]+'
      )
    ) x
   where length(x) >= 2
$fn$;

-- Words that describe a variant rather than the product: colours, sizes and
-- units, and packaging words. Two listings that share only "white" or "5 kg"
-- are not evidence of the same item.
create or replace function reemco_title_noise(tok text) returns boolean
language sql immutable
as $fn$
  select tok = any(array[
           'black','white','blue','red','green','pink','grey','gray','silver','gold',
           'brown','purple','yellow','orange','beige','navy','teal','maroon','turquoise',
           'violet','khaki','cyan','magenta','burgundy','lilac','plum','charcoal',
           'titanium','graphite','midnight','starlight','multicolor','multicolour',
           'transparent','champagne','bronze','lavender','aqua'
         ])
      or tok ~ '^[0-9]+([.,][0-9]+)?$'
      or tok ~ '^[0-9]+([.,][0-9]+)?(kg|g|mg|ml|l|lt|cl|cm|mm|km|m|gb|tb|mb|kb|inch|in|ft|pcs|pc|pieces|piece|pkt|pack|packs|set|sets|w|v|hz|mah|watt|watts|x)$'
      or tok = any(array[
           'kg','g','mg','ml','l','lt','cl','cm','mm','km','m','gb','tb','mb','kb','inch',
           'in','ft','pcs','pc','piece','pieces','pkt','pack','packs','set','sets','x',
           'w','v','hz','mah','watt','watts','oz','lb','lbs','gram','grams','litre',
           'liter','litres','liters','gallon','gallons'
         ])
      or tok = any(array[
           'with','and','for','the','of','in','on','to','by','from','at','as','or','a',
           'an','new','original','official','version','series','edition','free','plus'
         ])
$fn$;

-- Model-like tokens: a mixed letter+digit run ("hp202", "dsw403906").
create or replace function reemco_model_tokens(t text) returns text[]
language sql immutable
as $fn$
  select coalesce(array_agg(x), '{}'::text[])
    from unnest(reemco_offer_tokens(t)) x
   where length(x) >= 4 and x ~ '[a-z]' and x ~ '[0-9]'
$fn$;

-- The catalogue's own identity normalisation: upper-case, separators stripped.
create or replace function reemco_norm_ident(v text) returns text
language sql immutable
as $fn$
  select upper(regexp_replace(coalesce(v, ''), '[^A-Za-z0-9]+', '', 'g'))
$fn$;

-- 0 = no evidence to judge (the offer has no store title, or the product title
-- has nothing to compare), 1 = comparable and no evidence, 2 = corroborated
-- (a model/barcode match, or a shared content token with the product title).
create or replace function reemco_offer_evidence(
  pt text[], pb text[], pm text[],
  o_title text, o_store text, om text[]
) returns integer
language plpgsql immutable
as $fn$
declare
  pf text[];
  ot text[];
  of_t text[];
  m text;
begin
  -- A model or barcode that the product itself states is identity evidence,
  -- and it does not depend on the wording of either title.
  if pm is not null then
    foreach m in array pm loop
      if m = any(coalesce(om, '{}'::text[])) then return 2; end if;
    end loop;
  end if;
  if o_title is null or btrim(o_title) = '' then return 0; end if;
  if pt is null or coalesce(array_length(pt, 1), 0) = 0 then return 0; end if;
  pb := coalesce(pb, '{}'::text[]);
  om := coalesce(om, '{}'::text[]);
  ot := reemco_offer_tokens(o_title);
  -- Strict set first: the product title without brand, colour, size, unit and
  -- packaging words. A product whose whole title is brand/colour/size falls
  -- back to a looser set rather than claiming it has nothing to compare.
  pf := array(select x from unnest(pt) x where x <> all(pb) and not reemco_title_noise(x));
  if coalesce(array_length(pf, 1), 0) > 0 then
    of_t := array(select x from unnest(ot) x
                   where x <> all(pb) and x <> all(reemco_offer_tokens(o_store))
                     and not reemco_title_noise(x));
  else
    pf := array(select x from unnest(pt) x where x <> all(pb));
    if coalesce(array_length(pf, 1), 0) > 0 then
      of_t := array(select x from unnest(ot) x
                     where x <> all(pb) and x <> all(reemco_offer_tokens(o_store)));
    else
      pf := pt;
      of_t := array(select x from unnest(ot) x where x <> all(reemco_offer_tokens(o_store)));
    end if;
  end if;
  if coalesce(array_length(pf, 1), 0) = 0 then return 0; end if;
  if exists (select 1 from unnest(of_t) x where x = any(pf)) then return 2; end if;
  return 1;
end
$fn$;

-- Recompute the flag for the products an offer write touched. Called inside
-- that write's transaction, before product_stats is refreshed, so a reader
-- never sees an offer that is not reflected in the aggregate it ranks by.
create or replace function reemco_mark_suspect_offers(pids uuid[]) returns integer
language plpgsql
as $fn$
declare
  marked integer;
begin
  if pids is null or coalesce(array_length(pids, 1), 0) = 0 then
    return 0;
  end if;
  update offers set suspect = false where product_id = any(pids) and suspect;
  with target as (
    select o.id, o.product_id, o.price_kwd, o.retailer_id, o.external_id,
           coalesce(nullif(p.display_title, ''), p.title_en) as p_title,
           p.title_ar as p_title_ar,
           coalesce(p.brand, '') || ' ' || coalesce(p.brand_norm, '') as p_brand,
           r.name as store_name,
           coalesce(p.attributes->>'model_number', '') as a_model,
           coalesce(p.attributes->>'model', '') as a_model2,
           coalesce(p.model_number, '') as m_num,
           coalesce(p.model_head, '') as m_head
      from offers o
      join products p on p.id = o.product_id
      join retailers r on r.id = o.retailer_id
       and r.enabled and r.country = 'KW' and r.currency = 'KWD'
     where o.price_available and o.product_id = any(pids)
  ),
  raw as (
    select distinct on (ro.retailer_id, ro.external_id)
           ro.retailer_id, ro.external_id, ro.payload
      from raw_offers ro
      join target t on t.retailer_id = ro.retailer_id and t.external_id = ro.external_id
     order by ro.retailer_id, ro.external_id, ro.fetched_at desc
  ),
  ev as (
    select t.id, t.product_id, t.price_kwd,
           t.p_title, coalesce(t.p_title_ar, '') as p_title_ar,
           coalesce(r.payload->>'title', '') as o_title,
           t.store_name,
           reemco_offer_tokens(coalesce(t.p_title, '') || ' ' || coalesce(t.p_title_ar, '')) as pt,
           reemco_offer_tokens(coalesce(t.p_brand, '')) as pb,
           reemco_model_tokens(coalesce(t.p_title, '') || ' ' || coalesce(t.p_title_ar, '')) as pm,
           (select coalesce(array_agg(distinct reemco_norm_ident(v)), '{}'::text[])
              from unnest(array[t.a_model, t.a_model2, t.m_num, t.m_head]) v
             where length(reemco_norm_ident(v)) >= 3) as pm_ident,
           reemco_model_tokens(coalesce(r.payload->>'title', '')) as om,
           (select coalesce(array_agg(distinct reemco_norm_ident(i->>'value')), '{}'::text[])
              from jsonb_array_elements(coalesce(r.payload->'identities', '[]'::jsonb)) i
             where i->>'kind' in ('gtin', 'mpn', 'model', 'part_number')
               and length(reemco_norm_ident(i->>'value')) >= 3) as om_ident
      from target t
      left join raw r on r.retailer_id = t.retailer_id and r.external_id = t.external_id
  ),
  scored as (
    select ev.id, ev.product_id, ev.price_kwd, ev.p_title, ev.p_title_ar, ev.o_title,
           reemco_offer_evidence(ev.pt, ev.pb, ev.pm || ev.pm_ident,
                                 ev.o_title, ev.store_name, ev.om || ev.om_ident) as verdict
      from ev
  ),
  band as (
    select product_id,
           percentile_cont(0.5) within group (order by price_kwd) as med,
           min(price_kwd) as cheapest_inlier
      from scored
     where verdict = 2
     group by product_id
  ),
  flags as (
    select s.id,
           case
             when s.verdict <> 1 then false
             when b.med is null then true
             when s.price_kwd < b.med * 0.5 then true
             when s.price_kwd > b.med * 3 then true
             -- A non-corroborated listing priced ABOVE a listing that IS
             -- corroborated can never be the cheapest price of this product
             -- (the band alone cannot tell a plausible wrong item at 1.7x:
             -- the Ugreen page's HP mouse sat at KD 26.800 against the real
             -- KD 15.900 headphone and stayed inside the 3x band).
             -- It is kept when its own title is still similar to the
             -- product's, so a legitimately worded offer ("For Her" vs
             -- "For Women") is not demoted just because a cheaper
             -- corroborated listing exists.
             when s.price_kwd > b.cheapest_inlier
              and greatest(
                    similarity(coalesce(s.p_title, ''), s.o_title),
                    similarity(coalesce(s.p_title_ar, ''), s.o_title)
                  ) < 0.45 then true
             else false
           end as suspect
      from scored s
      left join band b on b.product_id = s.product_id
  )
  update offers o
     set suspect = f.suspect
    from flags f
   where o.id = f.id
     and o.suspect is distinct from f.suspect;
  get diagnostics marked = row_count;
  return marked;
end
$fn$;

-- The deploy rebuild: every product, in batches, so the whole catalogue gets
-- the guard in one pass without one giant lock-taking statement per product.
create or replace function reemco_rebuild_suspect_offers() returns bigint
language plpgsql
as $fn$
declare
  ids uuid[];
  total bigint := 0;
begin
  update offers set suspect = false where suspect;
  for ids in
    select array_agg(s.id)
      from (
        select p.id, ((row_number() over (order by p.id)) - 1) / 2000 as batch
          from products p
         where p.status <> 'archived'
      ) s
     group by s.batch
     order by s.batch
  loop
    total := total + reemco_mark_suspect_offers(ids);
  end loop;
  return total;
end
$fn$;
