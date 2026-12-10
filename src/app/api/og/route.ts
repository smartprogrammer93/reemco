/**
 * REEA-1335 AC-5 — `GET /api/og?…` renders the deterministic share card.
 *
 * Not a per-share generator: every parameter comes from the page render's own
 * asserted figures (lib/social-card.ts encodes them into the URL), so the
 * image, the og:title and the og:description describe one state. The route is
 * server-only, needs no client JS, and always answers a 1200x630 PNG (a
 * malformed parameter degrades to the honest pending card rather than a 500).
 */
import type { NextRequest } from "next/server";
import { renderShareCardPng, type OgSurface } from "@/lib/og-image";

export const runtime = "nodejs";
// Query-driven per-request render: never prerendered at build.
export const dynamic = "force-dynamic";

function readNumber(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") return null;
  const n = Number(raw);
  return Number.isFinite(n) ? n : null;
}

const SURFACES: readonly OgSurface[] = [
  "product",
  "results",
  "category",
  "department",
  "store",
  "home",
];

function readSurface(raw: string | null): OgSurface {
  // The browse and brand surfaces render the mark + tagline card; product and
  // results render the price card. An unknown value is a product card.
  return SURFACES.find((surface) => surface === raw) ?? "product";
}

export async function GET(req: NextRequest) {
  const params = req.nextUrl.searchParams;
  const lang = params.get("lang") === "ar" ? "ar" : "en";
  const surface = readSurface(params.get("s"));
  // Page names are short; cap so a hostile query cannot bloat the render.
  const name = (params.get("name") ?? "Reemco").slice(0, 160);
  const line = params.get("line")?.slice(0, 160) ?? undefined;
  const price = readNumber(params.get("price"));
  const curRaw = (params.get("cur") ?? "KWD").trim().toUpperCase();
  const currency = /^[A-Z]{3}$/.test(curRaw) ? curRaw : "KWD";
  const min = readNumber(params.get("min"));
  const max = readNumber(params.get("max"));
  const retailersRaw = readNumber(params.get("n"));
  const retailers = Math.max(
    0,
    Math.min(99, Math.floor(retailersRaw ?? 0)),
  );
  const ageRaw = readNumber(params.get("age"));
  const ageMinutes =
    ageRaw === null || ageRaw < 0 ? null : Math.min(60 * 24 * 30, Math.floor(ageRaw));

  const image = await renderShareCardPng({
    lang,
    surface,
    name,
    line,
    price: price !== null && price > 0 ? price : null,
    currency,
    min,
    max,
    retailers,
    ageMinutes,
  });

  const headers = new Headers(image.headers);
  headers.set(
    "cache-control",
    "public, max-age=3600, s-maxage=86400, stale-while-revalidate=604800",
  );
  headers.set(
    "x-og-card",
    `${lang}:${surface}:${price !== null && price > 0 ? price : "pending"}:${retailers}`,
  );
  return new Response(image.body, { status: 200, headers });
}
