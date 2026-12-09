/**
 * Alert subscriptions (plan §5.4): one product + one email, either "any drop"
 * or a target price. Email is the only identity — no account and no signup
 * flow beyond the confirm link — and only a confirmed subscription is ever
 * emailed.
 *
 * Links are signed, not stored (see `tokens.ts`); the row keeps only the
 * confirm expiry. Subscribing again edits the existing row: a confirmed
 * address stays confirmed, a pending or unsubscribed one goes back to pending
 * with a fresh link.
 */
import type { CatalogDb } from "@/lib/catalog/db";
import type { Locale } from "@/lib/i18n";
import type { Mailer } from "@/lib/alerts/mailer";
import {
  alertPage,
  confirmEmail,
  productUrl,
  type ConfirmPageStatus,
} from "@/lib/alerts/templates";
import {
  CONFIRM_TTL_DAYS,
  normalizeEmail,
  signAlertToken,
  verifyAlertToken,
} from "@/lib/alerts/tokens";
import { kwd3 } from "@/lib/retailers/types";

export type AlertKind = "any_drop" | "target_price";
export type SubscriptionStatus = "pending" | "confirmed" | "unsubscribed";

export interface AlertProduct {
  id: string;
  slug: string;
  titleEn: string;
  titleAr: string | null;
}

interface ProductRow {
  id: string;
  slug: string;
  title_en: string;
  title_ar: string | null;
}

/** Resolve an active catalog product by id or slug. */
export async function findAlertProduct(db: CatalogDb, idOrSlug: string): Promise<AlertProduct | null> {
  const key = idOrSlug.trim();
  if (!key) return null;
  const { rows } = await db.query<ProductRow>(
    `select id, slug, coalesce(display_title, title_en) as title_en, title_ar
       from products
      where (id::text = $1 or slug = $1) and status = 'active'
      limit 1`,
    [key],
  );
  const row = rows[0];
  if (!row) return null;
  return { id: row.id, slug: row.slug, titleEn: row.title_en, titleAr: row.title_ar };
}

export type SubscribeFailure =
  | "invalid_email"
  | "invalid_kind"
  | "invalid_target"
  | "product_not_found";

/**
 * Per-address confirmation-email budget. The route supplies the shared-KV
 * counter; returning false means "the row may update, but do not send another
 * email this window". Optional so the library tests need no KV.
 */
export type SendGate = (email: string) => Promise<boolean>;

export type SubscribeOutcome =
  | {
      ok: true;
      subscriptionId: string;
      status: "pending" | "confirmed" | "unsubscribed";
      /** False when an already-confirmed address edits its alert, or when the
       *  per-address budget is spent. */
      confirmEmailSent: boolean;
    }
  | { ok: false; code: SubscribeFailure };

export interface SubscribeInput {
  /** Product id or slug. */
  product: string;
  email: unknown;
  kind: unknown;
  targetPriceKwd?: unknown;
  locale?: unknown;
  now: Date;
  origin: string;
  secret: string;
  mailer: Mailer;
  /** Checked only when a confirmation email is about to be sent. */
  sendGate?: SendGate;
}

function parseLocale(value: unknown): Locale {
  return value === "ar" ? "ar" : "en";
}

function parseTarget(value: unknown): string | null {
  if (value == null || value === "") return null;
  try {
    const amount = kwd3(typeof value === "number" ? value : String(value));
    return Number(amount) > 0 ? amount : null;
  } catch {
    return null;
  }
}

/** Create or edit the subscription for this product and address. */
export async function subscribeToAlert(db: CatalogDb, input: SubscribeInput): Promise<SubscribeOutcome> {
  const email = normalizeEmail(input.email);
  if (!email) return { ok: false, code: "invalid_email" };

  const kind: AlertKind | null =
    input.kind === "any_drop" || input.kind === "target_price" ? input.kind : null;
  if (!kind) return { ok: false, code: "invalid_kind" };

  const target = kind === "target_price" ? parseTarget(input.targetPriceKwd) : null;
  if (kind === "target_price" && !target) return { ok: false, code: "invalid_target" };

  const product = await findAlertProduct(db, input.product);
  if (!product) return { ok: false, code: "product_not_found" };

  const locale = parseLocale(input.locale);
  const expiresAt = new Date(input.now.getTime() + CONFIRM_TTL_DAYS * 24 * 60 * 60 * 1000);

  const { rows } = await db.query<{ id: string; status: SubscriptionStatus }>(
    `insert into alert_subscriptions
       (product_id, email, locale, kind, target_price_kwd, confirm_expires_at)
     values ($1, $2, $3, $4, $5, $6)
     on conflict (product_id, email) do update
        set locale = excluded.locale,
            kind = excluded.kind,
            target_price_kwd = excluded.target_price_kwd,
            -- An unsubscribe is permanent until a confirm link is clicked: a
            -- POST never flips an unsubscribed row back to pending. A
            -- confirmed row keeps its state and its original expiry.
            confirm_expires_at = case when alert_subscriptions.status = 'confirmed'
                                      then alert_subscriptions.confirm_expires_at
                                      else excluded.confirm_expires_at end,
            updated_at = now()
     returning id, status`,
    [product.id, email, locale, kind, target, expiresAt],
  );
  const subscription = rows[0];

  if (subscription.status === "confirmed") {
    return {
      ok: true,
      subscriptionId: subscription.id,
      status: "confirmed",
      confirmEmailSent: false,
    };
  }

  // Pending or unsubscribed: a fresh confirm link, subject to the per-address
  // budget. An unsubscribed row stays unsubscribed until the person clicks
  // that link — the POST alone never re-subscribes them.
  const canSend = input.sendGate ? await input.sendGate(email) : true;
  if (!canSend) {
    return {
      ok: true,
      subscriptionId: subscription.id,
      status: subscription.status,
      confirmEmailSent: false,
    };
  }

  const token = signAlertToken(subscription.id, "confirm", input.secret);
  const unsubscribeToken = signAlertToken(subscription.id, "unsubscribe", input.secret);
  const confirmUrl = `${input.origin}/api/alerts/confirm?token=${encodeURIComponent(token)}`;
  const unsubscribeUrl = `${input.origin}/api/alerts/unsubscribe?token=${encodeURIComponent(unsubscribeToken)}`;
  const message = confirmEmail({
    locale,
    productTitle: locale === "ar" ? product.titleAr?.trim() || product.titleEn : product.titleEn,
    confirmUrl,
    unsubscribeUrl,
  });
  await input.mailer.send({ to: email, ...message });

  return {
    ok: true,
    subscriptionId: subscription.id,
    status: subscription.status,
    confirmEmailSent: true,
  };
}

export interface LinkOptions {
  now: Date;
  secret: string;
  origin: string;
}

export interface LinkOutcome {
  status: ConfirmPageStatus;
  locale: Locale;
  productTitle: string;
  productUrl: string | null;
}

interface LinkRow {
  id: string;
  status: SubscriptionStatus;
  confirm_expires_at: Date | string;
  locale: Locale;
  slug: string;
  title_en: string;
  title_ar: string | null;
}

async function subscriptionForToken(
  db: CatalogDb,
  token: string | null | undefined,
  purpose: "confirm" | "unsubscribe",
  secret: string,
): Promise<LinkRow | null> {
  const id = verifyAlertToken(token, purpose, secret);
  if (!id) return null;
  const { rows } = await db.query<LinkRow>(
    `select s.id, s.status, s.confirm_expires_at, s.locale, p.slug, coalesce(p.display_title, p.title_en) as title_en, p.title_ar
       from alert_subscriptions s
       join products p on p.id = s.product_id
      where s.id = $1`,
    [id],
  );
  return rows[0] ?? null;
}

function linkOutcome(row: LinkRow, status: ConfirmPageStatus, origin: string): LinkOutcome {
  return {
    status,
    locale: row.locale === "ar" ? "ar" : "en",
    productTitle: row.locale === "ar" ? row.title_ar?.trim() || row.title_en : row.title_en,
    productUrl: productUrl(origin, row.slug),
  };
}

/** Confirm a subscription from the emailed link. Idempotent. */
export async function confirmAlert(
  db: CatalogDb,
  token: string | null | undefined,
  options: LinkOptions,
): Promise<LinkOutcome> {
  const row = await subscriptionForToken(db, token, "confirm", options.secret);
  if (!row) {
    return { status: "invalid", locale: "en", productTitle: "", productUrl: null };
  }
  if (row.status === "confirmed") return linkOutcome(row, "confirmed", options.origin);
  const expires = new Date(row.confirm_expires_at).getTime();
  if (!Number.isFinite(expires) || expires <= options.now.getTime()) {
    return linkOutcome(row, "expired", options.origin);
  }
  // A valid, unexpired confirm click is the opt-in for a pending OR a
  // previously unsubscribed row: an unsubscribe stays permanent until the
  // person clicks a fresh confirm link, never because of a bare POST.
  await db.query(
    `update alert_subscriptions
        set status = 'confirmed', confirmed_at = $2, unsubscribed_at = null, updated_at = now()
      where id = $1`,
    [row.id, options.now.toISOString()],
  );
  return linkOutcome(row, "confirmed", options.origin);
}

/** Unsubscribe from the emailed link. Idempotent. */
export async function unsubscribeAlert(
  db: CatalogDb,
  token: string | null | undefined,
  options: LinkOptions,
): Promise<LinkOutcome> {
  const row = await subscriptionForToken(db, token, "unsubscribe", options.secret);
  if (!row) {
    return { status: "invalid", locale: "en", productTitle: "", productUrl: null };
  }
  if (row.status === "unsubscribed") return linkOutcome(row, "already_unsubscribed", options.origin);
  await db.query(
    `update alert_subscriptions
        set status = 'unsubscribed', unsubscribed_at = $2, updated_at = now()
      where id = $1`,
    [row.id, options.now.toISOString()],
  );
  return linkOutcome(row, "unsubscribed", options.origin);
}

export interface SubscriptionState {
  status: SubscriptionStatus | "none";
  kind: AlertKind | null;
  targetPriceKwd: string | null;
}

/** The state the product page's alert button shows for one address. */
export async function subscriptionState(
  db: CatalogDb,
  input: { product: string; email: unknown },
): Promise<SubscriptionState | null> {
  const product = await findAlertProduct(db, input.product);
  if (!product) return null;
  const email = normalizeEmail(input.email);
  if (!email) return { status: "none", kind: null, targetPriceKwd: null };
  const { rows } = await db.query<{
    status: SubscriptionStatus;
    kind: AlertKind;
    target_price_kwd: string | null;
  }>(
    `select status, kind, target_price_kwd::text
       from alert_subscriptions
      where product_id = $1 and email = $2`,
    [product.id, email],
  );
  const row = rows[0];
  if (!row) return { status: "none", kind: null, targetPriceKwd: null };
  return { status: row.status, kind: row.kind, targetPriceKwd: row.target_price_kwd };
}

/** The HTML page a link lands on (confirm and unsubscribe routes share it). */
export function alertPageFor(outcome: LinkOutcome): string {
  return alertPage({
    locale: outcome.locale,
    status: outcome.status,
    productTitle: outcome.productTitle,
    productUrl: outcome.productUrl,
  });
}
