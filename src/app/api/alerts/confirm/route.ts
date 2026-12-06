/**
 * The confirmation link from the alert email (plan §5.4).
 *
 * The token is signed, not stored; this route confirms the subscription and
 * answers with the small EN/AR page the link lands on. Idempotent: clicking the
 * link twice confirms once.
 */
import { NextResponse } from "next/server";
import { alertPageFor, confirmAlert } from "@/lib/alerts/subscriptions";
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
      alertPageFor({
        status: "invalid",
        locale: "en",
        productTitle: "",
        productUrl: null,
      }),
      503,
    );
  }
  const token = new URL(request.url).searchParams.get("token");
  try {
    const outcome = await confirmAlert(catalogDb(), token, {
      now: new Date(),
      secret,
      origin: siteOrigin(),
    });
    const status = outcome.status === "invalid" ? 400 : outcome.status === "expired" ? 410 : 200;
    return html(alertPageFor(outcome), status);
  } catch {
    return html(
      alertPageFor({ status: "invalid", locale: "en", productTitle: "", productUrl: null }),
      500,
    );
  }
}
