import { NextResponse } from "next/server";
import { suggest } from "@/lib/search/suggest";
import { isDepartmentSlug } from "@/lib/department-copy";
import type { Locale } from "@/lib/i18n";

/**
 * Search suggestions for the home hero (REEA-1796 H-03).
 *
 * Today it serves the committed index in `lib/search/suggest.ts`; when the
 * catalog search API (REEA-1787) lands, this handler is the one place that
 * changes. The response shape is stable, so the hero never learns where the
 * rows came from.
 *
 * The hero renders its own instant answer from the same module and calls this
 * route as the authoritative confirmation: if the call fails, the field shows
 * its inline error (H-15) while the typed text stays.
 */
export async function GET(request: Request): Promise<NextResponse> {
  const url = new URL(request.url);
  const q = url.searchParams.get("q") ?? "";
  const rawLocale = url.searchParams.get("l") ?? request.headers.get("x-locale");
  const locale: Locale = rawLocale === "ar" ? "ar" : "en";
  const deptRaw = (url.searchParams.get("dept") ?? "").trim().toLowerCase();
  const dept = isDepartmentSlug(deptRaw) ? deptRaw : null;

  return NextResponse.json(
    { suggestions: suggest(q, locale, 8, dept) },
    {
      headers: {
        // The index is committed, not per-request: a short shared cache keeps
        // a keystroke burst from waking the box on every character.
        "Cache-Control": "public, max-age=30, stale-while-revalidate=60",
      },
    },
  );
}
