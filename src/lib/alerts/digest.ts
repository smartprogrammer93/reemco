/**
 * The weekly deal digest (plan §5.4): one email per confirmed subscriber per
 * ISO week, listing the validated price drops Reemco observed in the last
 * seven days — the same definition the deals page uses
 * (`validated-price.ts`), so the email can never call something a deal that
 * the site would not.
 *
 * A subscriber's own watched products are called out at the top when they are
 * among this week's drops. A week with no validated drops sends nothing: an
 * empty digest is noise, not news.
 *
 * Runs in the ingest worker (or `worker/index.mjs --digest`), never on a
 * shopper request. `alert_deliveries` makes a repeated tick in the same week a
 * no-op.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import {
  MIN_VALIDATED_DROP_PERCENT,
  validatedDrops,
  type ValidatedDrop,
} from "@/lib/catalog/validated-price";
import type { Mailer } from "@/lib/alerts/mailer";
import { digestEmail, type AlertDropView } from "@/lib/alerts/templates";
import { signAlertToken } from "@/lib/alerts/tokens";
import type { Locale } from "@/lib/i18n";

/** The digest covers this many trailing days. */
export const DIGEST_WINDOW_DAYS = 7;
/** Rows in one email; the rest are on the deals page. */
export const DIGEST_MAX_DROPS = 10;
/** Recipients per sweep; the next tick continues in the same week. */
export const DIGEST_MAX_RECIPIENTS = 500;

export interface DigestOptions {
  now: Date;
  mailer: Mailer | null;
  secret: string | null;
  origin: string;
  log?: (message: string, data?: Record<string, unknown>) => void;
}

export interface DigestResult {
  skipped: boolean;
  reason?: "mailer" | "secret";
  /** Monday of the ISO week (UTC) this send belongs to. */
  weekStart: string;
  drops: number;
  recipients: number;
  sent: number;
  failed: number;
}

/** Monday of the ISO week containing `now`, as a UTC date string. */
export function isoWeekMonday(now: Date): string {
  const offset = (now.getUTCDay() + 6) % 7;
  const monday = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - offset),
  );
  return monday.toISOString().slice(0, 10);
}

interface ProductRow {
  id: string;
  slug: string;
  title_en: string;
  title_ar: string | null;
}

interface SubscriberRow {
  id: string;
  email: string;
  locale: Locale;
  product_id: string;
}

/** The biggest validated drop per product inside the trailing window. */
async function digestDrops(db: CatalogDb, now: Date): Promise<ValidatedDrop[]> {
  const windowStart = new Date(now.getTime() - DIGEST_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const all = await validatedDrops(db, { now, minDropPercent: MIN_VALIDATED_DROP_PERCENT });
  const seen = new Set<string>();
  const picked: ValidatedDrop[] = [];
  for (const drop of all) {
    if (drop.dropObservedAt < windowStart) continue;
    if (seen.has(drop.productId)) continue;
    seen.add(drop.productId);
    picked.push(drop);
    if (picked.length >= DIGEST_MAX_DROPS) break;
  }
  return picked;
}

/**
 * Send this week's digest to every confirmed subscriber who has not received
 * one yet. Returns counts for the worker log.
 */
export async function sendWeeklyDigest(db: CatalogDb, options: DigestOptions): Promise<DigestResult> {
  const weekStart = isoWeekMonday(options.now);
  const empty: DigestResult = {
    skipped: true,
    weekStart,
    drops: 0,
    recipients: 0,
    sent: 0,
    failed: 0,
  };
  if (!options.mailer) return { ...empty, reason: "mailer" };
  if (!options.secret) return { ...empty, reason: "secret" };

  const drops = await digestDrops(db, options.now);
  if (drops.length === 0) {
    return { skipped: false, weekStart, drops: 0, recipients: 0, sent: 0, failed: 0 };
  }

  const { rows: products } = await db.query<ProductRow>(
    `select id, slug, coalesce(display_title, title_en) as title_en, title_ar
       from products
      where id = any($1::uuid[]) and status = 'active'`,
    [drops.map((drop) => drop.productId)],
  );
  const productById = new Map(products.map((product) => [product.id, product]));

  // Every row links to the offer's own public page, the URL we recorded.
  const { rows: offers } = await db.query<{ id: string; source_url: string }>(
    "select id, source_url from offers where id = any($1::uuid[])",
    [drops.map((drop) => drop.offerId)],
  );
  const sourceByOffer = new Map(offers.map((offer) => [offer.id, offer.source_url]));

  const views: { productId: string; view: AlertDropView }[] = [];
  for (const drop of drops) {
    const product = productById.get(drop.productId);
    if (!product) continue;
    views.push({
      productId: drop.productId,
      view: {
        productTitle: product.title_en,
        productTitleAr: product.title_ar,
        productSlug: product.slug,
        retailerName: drop.retailerName,
        sourceUrl: sourceByOffer.get(drop.offerId) ?? "",
        currentPriceKwd: drop.currentPriceKwd,
        wasPriceKwd: drop.wasPriceKwd,
        dropPercent: drop.dropPercent,
        observedAt: drop.dropObservedAt,
      },
    });
  }
  if (views.length === 0) {
    return { skipped: false, weekStart, drops: 0, recipients: 0, sent: 0, failed: 0 };
  }

  const { rows: subscribers } = await db.query<SubscriberRow>(
    `select id, email, locale, product_id
       from alert_subscriptions
      where status = 'confirmed'
      order by created_at
      limit $1`,
    [DIGEST_MAX_RECIPIENTS],
  );

  let sent = 0;
  let failed = 0;
  for (const subscriber of subscribers) {
    const { rows: claimed } = await db.query<{ id: string }>(
      `insert into alert_deliveries (subscription_id, kind, digest_week)
       values ($1, 'digest', $2::date)
       on conflict (subscription_id, digest_week) where kind = 'digest' do nothing
       returning id`,
      [subscriber.id, weekStart],
    );
    const deliveryId = claimed[0]?.id;
    if (!deliveryId) continue;

    const locale: Locale = subscriber.locale === "ar" ? "ar" : "en";
    const unsubscribeUrl = `${options.origin}/api/alerts/unsubscribe?token=${encodeURIComponent(
      signAlertToken(subscriber.id, "unsubscribe", options.secret),
    )}`;
    const watched = views.filter((entry) => entry.productId === subscriber.product_id);
    try {
      const message = digestEmail({
        locale,
        drops: views.map((entry) => entry.view),
        watched: watched.map((entry) => entry.view),
        origin: options.origin,
        unsubscribeUrl,
      });
      await options.mailer.send({ to: subscriber.email, ...message });
      await db.query(
        "update alert_deliveries set status = 'sent', sent_at = $2 where id = $1",
        [deliveryId, options.now.toISOString()],
      );
      sent += 1;
    } catch (error) {
      failed += 1;
      await db.query(
        "update alert_deliveries set status = 'failed', error = $2 where id = $1",
        [deliveryId, error instanceof Error ? error.message : String(error)],
      );
      options.log?.("digest-send-failed", {
        subscription: subscriber.id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return {
    skipped: false,
    weekStart,
    drops: views.length,
    recipients: subscribers.length,
    sent,
    failed,
  };
}
