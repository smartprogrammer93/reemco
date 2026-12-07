/**
 * Price-drop alert dispatch (plan §5.4).
 *
 * Runs in the ingest worker, never on a shopper request. It reads
 * `price_history` — the prices Reemco observed itself — and emails a confirmed
 * subscriber when an offer they watch really dropped: the observation is the
 * offer's current price, the offer is in stock, the store is an enabled Kuwait
 * retailer, and the price is strictly below that offer's previous observation.
 * A retailer's compare-at claim is never involved.
 *
 * Delivery is at-most-once: `alert_deliveries` has a unique row per
 * subscription and price observation, so the sweep's one-hour overlap (which
 * absorbs concurrent commits and clock skew) cannot send the same drop twice.
 * A send that fails is recorded as failed and not retried — the next real drop
 * notifies again.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import { dropPercentOf } from "@/lib/catalog/kwd";
import type { Mailer } from "@/lib/alerts/mailer";
import { priceDropEmail, type AlertDropView } from "@/lib/alerts/templates";
import { signAlertToken } from "@/lib/alerts/tokens";
import type { Locale } from "@/lib/i18n";

/** Re-scan window: absorbs a concurrent commit that lands after its id was read. */
export const DISPATCH_OVERLAP_MS = 60 * 60 * 1000;
/** Never email a backlog older than this when the worker was down or SMTP was added late. */
export const DISPATCH_MAX_BACKLOG_MS = 24 * 60 * 60 * 1000;
/** Observations handled in one sweep; the rest wait for the next tick. */
export const DISPATCH_BATCH = 200;

const STATE_KEY = "price_drops";

export interface AlertDispatchOptions {
  now: Date;
  /** Null when the host has no SMTP configuration: the sweep is skipped. */
  mailer: Mailer | null;
  /** Null when `REEMCO_ALERT_TOKEN_SECRET` is missing: the sweep is skipped. */
  secret: string | null;
  origin: string;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

export interface AlertDispatchResult {
  skipped: boolean;
  reason?: "mailer" | "secret";
  /** New price observations examined. */
  scanned: number;
  /** Confirmed subscriptions the observation matched. */
  matched: number;
  sent: number;
  failed: number;
}

interface CandidateRow {
  observation_id: string;
  offer_id: string;
  product_id: string;
  price_kwd: string;
  prev_price_kwd: string;
  observed_at: Date | string;
  source_url: string;
  retailer_name: string;
  product_slug: string;
  title_en: string;
  title_ar: string | null;
}

interface SubscriberRow {
  id: string;
  email: string;
  locale: Locale;
  kind: "any_drop" | "target_price";
  target_price_kwd: string | null;
}

function isoOf(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

async function watermark(db: CatalogDb): Promise<Date | null> {
  const { rows } = await db.query<{ last_dispatch_at: Date | string }>(
    "select last_dispatch_at from alert_dispatch_state where key = $1",
    [STATE_KEY],
  );
  const row = rows[0];
  return row ? new Date(row.last_dispatch_at) : null;
}

async function setWatermark(db: CatalogDb, value: Date): Promise<void> {
  await db.query(
    `insert into alert_dispatch_state (key, last_dispatch_at, updated_at)
     values ($1, $2, now())
     on conflict (key) do update set last_dispatch_at = excluded.last_dispatch_at, updated_at = now()`,
    [STATE_KEY, value.toISOString()],
  );
}

function dropView(row: CandidateRow): AlertDropView {
  return {
    productTitle: row.title_en,
    productTitleAr: row.title_ar,
    productSlug: row.product_slug,
    retailerName: row.retailer_name,
    sourceUrl: row.source_url,
    currentPriceKwd: row.price_kwd,
    wasPriceKwd: row.prev_price_kwd,
    dropPercent: dropPercentOf(row.price_kwd, row.prev_price_kwd) ?? 0,
    observedAt: isoOf(row.observed_at),
  };
}

/**
 * Email every confirmed subscriber whose product really dropped since the
 * last sweep. Returns counts for the worker log.
 */
export async function dispatchPriceAlerts(
  db: CatalogDb,
  options: AlertDispatchOptions,
): Promise<AlertDispatchResult> {
  const empty: AlertDispatchResult = { skipped: true, scanned: 0, matched: 0, sent: 0, failed: 0 };
  if (!options.mailer) return { ...empty, reason: "mailer" };
  if (!options.secret) return { ...empty, reason: "secret" };

  const now = options.now;
  const last = await watermark(db);
  if (!last) {
    // No watermark yet (fresh catalog): start now, never email a backlog.
    await setWatermark(db, now);
    return { skipped: false, scanned: 0, matched: 0, sent: 0, failed: 0 };
  }
  const earliest = new Date(now.getTime() - DISPATCH_MAX_BACKLOG_MS);
  const since = new Date(Math.max(last.getTime() - DISPATCH_OVERLAP_MS, earliest.getTime()));

  const { rows: candidates } = await db.query<CandidateRow>(
    `select ph.id::text as observation_id, ph.offer_id, ph.product_id,
            ph.price_kwd::text as price_kwd, ph.observed_at,
            prev.price_kwd::text as prev_price_kwd,
            o.source_url,
            r.name as retailer_name,
            p.slug as product_slug, coalesce(p.display_title, p.title_en) as title_en, p.title_ar
       from price_history ph
       join lateral (
         select ph2.price_kwd
           from price_history ph2
          where ph2.offer_id = ph.offer_id
            and ph2.price_available
            and ph2.observed_at < ph.observed_at
          order by ph2.observed_at desc
          limit 1
       ) prev on true
       join offers o on o.id = ph.offer_id and o.price_kwd = ph.price_kwd and o.in_stock and o.price_available
       join retailers r on r.id = o.retailer_id
        and r.enabled and r.country = 'KW' and r.currency = 'KWD'
       join products p on p.id = ph.product_id and p.status = 'active'
      where ph.observed_at > $1::timestamptz
        and ph.observed_at <= $2::timestamptz
        and ph.price_available
        and ph.price_kwd < prev.price_kwd
      order by ph.id
      limit $3`,
    [since.toISOString(), now.toISOString(), DISPATCH_BATCH],
  );

  let matched = 0;
  let sent = 0;
  let failed = 0;

  if (candidates.length > 0) {
    const productIds = [...new Set(candidates.map((row) => row.product_id))];
    const { rows: subscribers } = await db.query<SubscriberRow & { product_id: string }>(
      `select id, email, locale, kind, target_price_kwd::text, product_id
         from alert_subscriptions
        where status = 'confirmed' and product_id = any($1::uuid[])`,
      [productIds],
    );
    const byProduct = new Map<string, (SubscriberRow & { product_id: string })[]>();
    for (const subscriber of subscribers) {
      const list = byProduct.get(subscriber.product_id) ?? [];
      list.push(subscriber);
      byProduct.set(subscriber.product_id, list);
    }

    for (const candidate of candidates) {
      const view = dropView(candidate);
      const watchers = byProduct.get(candidate.product_id) ?? [];
      for (const watcher of watchers) {
        if (watcher.kind === "target_price") {
          const target = Number(watcher.target_price_kwd);
          if (!Number.isFinite(target) || Number(candidate.price_kwd) > target) continue;
        }
        matched += 1;
        const { rows: claimed } = await db.query<{ id: string }>(
          `insert into alert_deliveries (subscription_id, kind, product_id, price_history_id)
           values ($1, 'price_drop', $2, $3)
           on conflict (subscription_id, price_history_id) where kind = 'price_drop' do nothing
           returning id`,
          [watcher.id, candidate.product_id, candidate.observation_id],
        );
        const deliveryId = claimed[0]?.id;
        if (!deliveryId) continue;

        const locale: Locale = watcher.locale === "ar" ? "ar" : "en";
        const unsubscribeUrl = `${options.origin}/api/alerts/unsubscribe?token=${encodeURIComponent(
          signAlertToken(watcher.id, "unsubscribe", options.secret),
        )}`;
        try {
          const message = priceDropEmail({ locale, drop: view, origin: options.origin, unsubscribeUrl });
          await options.mailer.send({ to: watcher.email, ...message });
          await db.query(
            "update alert_deliveries set status = 'sent', sent_at = $2 where id = $1",
            [deliveryId, now.toISOString()],
          );
          sent += 1;
        } catch (error) {
          failed += 1;
          await db.query(
            "update alert_deliveries set status = 'failed', error = $2 where id = $1",
            [deliveryId, error instanceof Error ? error.message : String(error)],
          );
          options.log?.("alert-send-failed", {
            subscription: watcher.id,
            observation: candidate.observation_id,
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
    }
  }

  // A full batch means more observations are waiting: advance only to the last
  // one handled so the next tick continues instead of skipping them.
  const lastObserved = candidates[candidates.length - 1]?.observed_at;
  const nextWatermark =
    candidates.length >= DISPATCH_BATCH && lastObserved ? new Date(lastObserved) : now;
  await setWatermark(db, nextWatermark);

  return { skipped: false, scanned: candidates.length, matched, sent, failed };
}
