/**
 * Alert subscriptions (plan §5.4).
 *
 * `POST` creates an alert for one product and address and emails the
 * confirmation link. It also requests a change: a pending row is edited
 * directly, but a confirmed or unsubscribed row's live values are only staged
 * and take effect when the person clicks the signed link. `GET` returns the
 * state the product page's alert button shows. Email is the only identity: no
 * account, no signup flow beyond the confirm link.
 *
 * `503` means this host cannot run alerts yet (no catalog database, no signing
 * secret, or no SMTP configuration); nothing is stored in that case.
 */
import { NextResponse } from "next/server";
import { smtpMailer } from "@/lib/alerts/mailer";
import {
  alertClientKey,
  allowAlertConfirmEmail,
  checkAlertIp,
} from "@/lib/alerts/rate-limit";
import { subscribeToAlert, subscriptionState, type SubscribeFailure } from "@/lib/alerts/subscriptions";
import { alertTokenSecret } from "@/lib/alerts/tokens";
import { catalogDb } from "@/lib/catalog/db";
import { rateLimitHeaders } from "@/lib/rate-limit";
import { siteOrigin } from "@/lib/site-origin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const FAILURE_STATUS: Record<SubscribeFailure, number> = {
  invalid_email: 400,
  invalid_kind: 400,
  invalid_target: 400,
  product_not_found: 404,
};

function serverError(error: unknown): NextResponse {
  return NextResponse.json(
    { ok: false, error: error instanceof Error ? error.message : String(error) },
    { status: 500 },
  );
}

export async function POST(request: Request) {
  // The caller gate answers BEFORE any DB, secret or SMTP work: a script
  // cannot hold the box, and the address budget is only spent by a caller
  // that got through. A denial carries the REEA-837 wire shape.
  const gate = await checkAlertIp(alertClientKey(request));
  if (!gate.allowed) {
    return NextResponse.json(
      { ok: false, error: "too many alert sign-ups, try again shortly" },
      { status: 429, headers: rateLimitHeaders(gate) },
    );
  }
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  const secret = alertTokenSecret();
  if (!secret) {
    return NextResponse.json({ ok: false, error: "REEMCO_ALERT_TOKEN_SECRET is not set" }, { status: 503 });
  }
  const mailer = smtpMailer();
  if (!mailer) {
    return NextResponse.json({ ok: false, error: "SMTP is not configured" }, { status: 503 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: "body must be JSON" }, { status: 400 });
  }

  try {
    const outcome = await subscribeToAlert(catalogDb(), {
      product: typeof body.product === "string" ? body.product : "",
      email: body.email,
      kind: body.kind,
      targetPriceKwd: body.targetPriceKwd ?? body.target_price_kwd,
      locale: body.locale,
      now: new Date(),
      origin: siteOrigin(),
      secret,
      mailer,
      // A victim's address gets at most five confirmation emails a day, even
      // from a distributed burst of callers.
      sendGate: allowAlertConfirmEmail,
    });
    if (!outcome.ok) {
      return NextResponse.json(
        { ok: false, code: outcome.code, error: outcome.code.replace(/_/g, " ") },
        { status: FAILURE_STATUS[outcome.code] },
      );
    }
    return NextResponse.json({
      ok: true,
      status: outcome.status,
      confirmEmailSent: outcome.confirmEmailSent,
      changePending: outcome.changePending,
    });
  } catch (error) {
    return serverError(error);
  }
}

export async function GET(request: Request) {
  if (!process.env.DATABASE_URL) {
    return NextResponse.json({ ok: false, error: "DATABASE_URL is not set" }, { status: 503 });
  }
  if (!alertTokenSecret()) {
    return NextResponse.json({ ok: false, error: "REEMCO_ALERT_TOKEN_SECRET is not set" }, { status: 503 });
  }
  const search = new URL(request.url).searchParams;
  const product = search.get("product")?.trim() ?? "";
  if (!product) {
    return NextResponse.json({ ok: false, error: "product is required" }, { status: 400 });
  }
  try {
    const state = await subscriptionState(catalogDb(), { product, email: search.get("email") });
    if (!state) {
      return NextResponse.json({ ok: false, error: "product not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true, ...state });
  } catch (error) {
    return serverError(error);
  }
}
