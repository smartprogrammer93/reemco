/**
 * REEA-1713 — the 5xx counter for the human-probe population.
 *
 * The REEA-1708 day-14 gate read asks for "503 incidence" over real human
 * sessions tagged `probe=human`. A serve that ends in a 5xx never reaches the
 * results page's after() tail with a usable render, so the serve fold alone
 * cannot see it. Next's `onRequestError` hook is the server's own capture
 * point for a failed request; here it folds one aggregate integer
 * (`human_probe_days["<UTC day>:5xx"]`) when the failing request carries the
 * explicit human label. No error text, no path, no identifier is stored.
 *
 * Scope: only the results/search surfaces (the population `human_probe.n`
 * measures). An error on any other route is not part of that population.
 * Best-effort: instrumentation must never fail a request, so every store
 * write is wrapped and the metrics module is imported dynamically (it is
 * server-only; the edge runtime never loads it).
 */
import { probeLabelOf } from "@/lib/probe";

/**
 * The department page's catalog read is cached for five minutes, but its first
 * scan after a slot starts costs seconds. Warm the department roots in the
 * background as the server starts, so a shopper arriving after a restart does
 * not pay it. Fire-and-forget: startup must never wait on the catalog, and a
 * failure only means the first request does the scan itself.
 */
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.DATABASE_URL) return;
  try {
    const { warmDepartmentShelf } = await import("@/lib/catalog/departments-read");
    void warmDepartmentShelf();
  } catch {
    // best-effort: the page's own read will warm it
  }
}

/** The results/search addresses the human-probe window measures. */
const HUMAN_PROBE_RESULT_PATHS: readonly string[] = [
  "/results",
  "/search",
  "/ar/results",
  "/ar/search",
];

/** Normalize a pathname for the fixed list above (no trailing slash). */
function normalizedPathname(pathname: string): string {
  if (pathname.length > 1 && pathname.endsWith("/")) return pathname.slice(0, -1);
  return pathname || "/";
}

export async function onRequestError(
  _error: unknown,
  request: Readonly<{
    path: string;
    method: string;
    headers: Record<string, string | string[] | undefined>;
  }>,
): Promise<void> {
  // The metrics store is node-only (node:fs); the edge runtime skips it.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;

  let url: URL;
  try {
    url = new URL(request.path, "http://localhost");
  } catch {
    return;
  }
  if (!HUMAN_PROBE_RESULT_PATHS.includes(normalizedPathname(url.pathname))) return;

  const headerValue = request.headers["x-reemco-probe"];
  const label = probeLabelOf(
    Array.isArray(headerValue) ? headerValue[0] : headerValue,
    url.searchParams.get("probe"),
  );
  // Only the explicit HUMAN population; the synthetic probe's 5xx is not part
  // of the REEA-1708 window read.
  if (label !== "human") return;

  try {
    const { recordHumanProbe5xx } = await import("@/lib/metrics");
    await recordHumanProbe5xx();
  } catch {
    // best-effort: a store hiccup must never fail the request
  }
}
