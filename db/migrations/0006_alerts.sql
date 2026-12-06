-- Price alerts and the weekly deal digest (plan §5.4).
--
-- One subscription is one product plus one email, either "any drop" or a
-- target price. Email is the only identity: there is no account and no signup
-- flow beyond the confirm link. Only a confirmed subscription is ever emailed.
--
-- Links are HMAC tokens derived from the subscription id and a server secret
-- (`REEMCO_ALERT_TOKEN_SECRET`), so no token is stored at rest; the row keeps
-- only the confirm expiry. Alert rows are driven by price_history — a drop
-- Reemco observed itself — never by a retailer's compare-at claim. WhatsApp
-- comes later.

create table if not exists alert_subscriptions (
  id uuid primary key default gen_random_uuid(),
  product_id uuid not null references products(id) on delete cascade,
  -- Normalized (trimmed, lower-cased) at the API boundary.
  email text not null check (email = lower(email) and length(email) between 3 and 254),
  locale text not null default 'en' check (locale in ('en', 'ar')),
  kind text not null check (kind in ('any_drop', 'target_price')),
  target_price_kwd numeric(12, 3) check (target_price_kwd is null or target_price_kwd > 0),
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'unsubscribed')),
  confirm_expires_at timestamptz not null,
  confirmed_at timestamptz,
  unsubscribed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  -- One alert per product per address: subscribing again edits it.
  unique (product_id, email),
  check (kind <> 'target_price' or target_price_kwd is not null)
);
create index if not exists alert_subscriptions_by_product
  on alert_subscriptions (product_id, status);
create index if not exists alert_subscriptions_confirmed
  on alert_subscriptions (status) where status = 'confirmed';

-- What was emailed, so a re-scan never sends the same drop twice and a weekly
-- digest goes out at most once per subscriber per ISO week.
create table if not exists alert_deliveries (
  id bigserial primary key,
  subscription_id uuid not null references alert_subscriptions(id) on delete cascade,
  kind text not null check (kind in ('price_drop', 'digest')),
  -- The product whose drop was emailed (price_drop only; a digest is site-wide).
  product_id uuid references products(id) on delete cascade,
  -- The price_history observation that set the new price (price_drop only).
  price_history_id bigint references price_history(id) on delete cascade,
  -- Monday of the ISO week the digest covers (digest only).
  digest_week date,
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  error text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  check (kind <> 'price_drop' or (product_id is not null and price_history_id is not null)),
  check (kind <> 'digest' or digest_week is not null)
);
create unique index if not exists alert_deliveries_drop
  on alert_deliveries (subscription_id, price_history_id) where kind = 'price_drop';
create unique index if not exists alert_deliveries_digest
  on alert_deliveries (subscription_id, digest_week) where kind = 'digest';

-- Watermark for the alert sweep. The worker scans price_history observations
-- newer than this with a one-hour overlap; the delivery unique indexes make a
-- re-scan harmless. Initialized to "now" so the first tick never emails a
-- backlog of history.
create table if not exists alert_dispatch_state (
  key text primary key,
  last_dispatch_at timestamptz not null,
  updated_at timestamptz not null default now()
);
insert into alert_dispatch_state (key, last_dispatch_at)
values ('price_drops', now())
on conflict do nothing;
