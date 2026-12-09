/**
 * Recovery Plan §5.4 — `/go/<offer>` click-out.
 *
 * The offer CTAs on every shopper surface navigate here instead of straight to
 * the retailer. The route validates the token (lib/go.ts host allowlist), logs
 * one anonymous click-out row, and 302s to the retailer's product URL through
 * the affiliate hook. `cache-control: no-store` keeps a browser/proxy from
 * caching one shopper's redirect over another's; a token is stateless, so the
 * render path never writes to a store.
 *
 * Probe hygiene (Working Rules: synthetic traffic never counts as shopper
 * traffic): a bot User-Agent or an explicit synthetic probe
 * (`X-Reemco-Probe: 1` / `?probe=1`) still redirects but does not log. The
 * `?probe=human` label is a real person and counts.
 *
 * An unknown/invalid token redirects home rather than dead-ending a shopper
 * click. The logging write is fire-and-forget: the redirect is never held up
 * by the store, and a store hiccup never fails a click-out.
 */
import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { appendEvents } from "@/lib/event-store";
import { applyAffiliate, decodeGoToken } from "@/lib/go";
import { isBotUserAgent } from "@/lib/bot-ua";
import { PROBE_HEADER, PROBE_QUERY_PARAM, probeLabelOf } from "@/lib/probe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(
  req: NextRequest,
  ctx: { params: Promise<{ token: string }> },
): Promise<Response> {
  const { token } = await ctx.params;
  const target = decodeGoToken(token);
  if (target === null) {
    // A relative Location keeps the shopper on the host they actually used.
    // Building it from `req.url` sent them to the container's bind address
    // (`https://0.0.0.0:3000/`) because Caddy hands the app an internal URL.
    return new Response(null, {
      status: 302,
      headers: { location: "/", "cache-control": "no-store" },
    });
  }

  const probe = probeLabelOf(
    req.headers.get(PROBE_HEADER),
    req.nextUrl.searchParams.get(PROBE_QUERY_PARAM),
  );
  const counted = probe !== "synthetic" && !isBotUserAgent(req.headers.get("user-agent"));
  if (counted) {
    // Fire-and-forget: the redirect is never held up by the store, and a
    // store hiccup never fails a click-out.
    void appendEvents([{ type: "offer_click", retailer: target.retailer }]).catch((err) =>
      console.error("offer_click write failed", err),
    );
  }

  return NextResponse.redirect(applyAffiliate(target.url, target.retailer), {
    status: 302,
    headers: { "cache-control": "no-store" },
  });
}
