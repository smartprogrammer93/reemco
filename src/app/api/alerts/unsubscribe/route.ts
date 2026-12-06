/**
 * The unsubscribe link in every alert and digest email (plan §5.4).
 *
 * One click stops the email; the token is purpose-scoped, so a confirm link
 * cannot unsubscribe anyone by accident.
 */
import { NextResponse } from "next/server";
import { alertPageFor, unsubscribeAlert } from "@/lib/alerts/subscriptions";
import { alertTokenSecret } from "@/lib/alerts/tokens";
import { catalogDb } from "@/lib/catalog/db";
import { siteOrigin } from "@/lib/site-origin";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function html(body: string, status: number): NextResponse {
  return new NextResponse(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

export async function GET(request: Request) {
  const secret = alertTokenSecret();
  if (!process.env.DATABASE_URL || !secret) {
    return html(
      alertPageFor({ status: "invalid", locale: "en", productTitle: "", productUrl: null }),
      503,
    );
  }
  const token = new URL(request.url).searchParams.get("token");
  try {
    const outcome = await unsubscribeAlert(catalogDb(), token, {
      now: new Date(),
      secret,
      origin: siteOrigin(),
    });
    return html(alertPageFor(outcome), outcome.status === "invalid" ? 400 : 200);
  } catch {
    return html(
      alertPageFor({ status: "invalid", locale: "en", productTitle: "", productUrl: null }),
      500,
    );
  }
}
