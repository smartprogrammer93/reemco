-- REEA-1920 — a change to a live alert is staged until the person clicks the
-- signed confirm link. Before this, POST /api/alerts rewrote a confirmed
-- alert's kind and target from the address alone, so anyone who knew the
-- address could change someone else's alert.
--
-- The three nullable columns hold a requested change; the active `kind`,
-- `target_price_kwd` and `locale` stay untouched until `confirmAlert` applies
-- the pending values and clears them. Additive: the previous build ignores
-- these columns and keeps serving.

alter table alert_subscriptions
  add column if not exists pending_kind text
    check (pending_kind is null or pending_kind in ('any_drop', 'target_price')),
  add column if not exists pending_target_price_kwd numeric(12, 3)
    check (pending_target_price_kwd is null or pending_target_price_kwd > 0),
  add column if not exists pending_locale text
    check (pending_locale is null or pending_locale in ('en', 'ar'));

-- A pending target-price change must carry a target, and an any-drop change
-- must not. Dropped and re-added so a re-run of this file is idempotent; the
-- table holds one row per product and address, so the validation scan is
-- negligible.
alter table alert_subscriptions
  drop constraint if exists alert_subscriptions_pending_target_check;
alter table alert_subscriptions
  add constraint alert_subscriptions_pending_target_check
  check (
    pending_kind is null
    or (pending_kind = 'any_drop' and pending_target_price_kwd is null)
    or (pending_kind = 'target_price' and pending_target_price_kwd is not null)
  );
