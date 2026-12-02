/**
 * REEA-84 W1 T6 — POST /api/collect-jobs/:jobId/retry
 *
 * Per-retailer retry: body { retailer }. Re-runs only that retailer's scrape
 * on a terminal job and re-evaluates job status. The client resumes polling
 * GET /api/collect-jobs/:jobId for the updated snapshot.
 *
 * REEA-1597 — this was the last expensive public route with no admission
 * control ([REEA-1587](/REEA/issues/REEA-1587) production baseline):
 *  - unauthenticated and ungated: one gated collect POST buys a job id, and the
 *    job stays readable in Redis for 24 h, so that one 30/min slot bought
 *    unlimited retries;
 *  - no single-flight: the `job.status === "collecting"` guard in
 *    `retryRetailer` is a read-modify-write race, so N concurrent retries on
 *    one job each ran their own live scrape (measured: 100 concurrent -> 100x
 *    200, ~12x wall inflation).
 *
 * Both are fixed here, ahead of every scrape:
 *  1. A shared per-caller gate (`collect-retry:<clientKey>`, 30/min) mirroring
 *     the collect/echo/og/followup siblings. A spent caller answers 429 with
 *     the REEA-837 wire headers and does ZERO retailer work. Every call
 *     consumes a slot — there is no `force` bypass on this route.
 *  2. A per-job in-flight promise (the `/api/image` single-flight shape). A
 *     concurrent retry on the same job JOINS the pending run instead of
 *     starting a second scrape; the success body stays the same job snapshot
 *     and every answer stays `no-store` (the PDP restart flow depends on it).
 */
import { resolveProductIdentity } from "@/lib/product-identity";
import { retryRetailer } from "@/lib/collect/runner";
import { getJob } from "@/lib/collect/store";
import { checkRateLimitShared } from "@/lib/rate-limit-kv";
import { rateLimitHeaders } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** REEA-1597 — per-caller budget for the expensive retry POST. */
export const COLLECT_RETRY_RATE_LIMIT = { limit: 30, windowMs: 60_000 };

/** Same caller key as the sibling gated routes (first X-Forwarded-For hop). */
function clientKey(req: Request): string {
  const fwd = req.headers.get("x-forwarded-for");
  return (fwd ? fwd.split(",")[0].trim() : "") || req.headers.get("x-real-ip") || "unknown";
}

/** A route answer captured so a joined caller can replay it without sharing a
 *  consumed Response body. */
type RetryOutcome = { status: number; body: unknown };

/**
 * REEA-1597 — one in-flight retry per job id (same shape as the /api/image
 * single-flight map). Concurrent callers on the same job await this promise
 * and answer with the same snapshot; they never start a second scrape for the
 * same retailer on the same job.
 */
const inFlightRetries = new Map<string, Promise<RetryOutcome>>();

/** Test helper: clear the single-flight registry between cases. */
export function resetRetrySingleFlightForTests(): void {
  inFlightRetries.clear();
}

function respond(outcome: RetryOutcome, gateHeaders: Record<string, string>): Response {
  return Response.json(outcome.body, {
    status: outcome.status,
    headers: { ...gateHeaders, "Cache-Control": "no-store" },
  });
}

async function performRetry(jobId: string, request: Request): Promise<RetryOutcome> {
  const job = await getJob(jobId);
  if (!job) {
    return { status: 404, body: { error: "Unknown collect job" } };
  }
  if (job.status === "collecting") {
    return { status: 409, body: { error: "Job still in progress" } };
  }

  let retailer: string | undefined;
  try {
    const body = (await request.json()) as { retailer?: string } | null;
    retailer = body?.retailer;
  } catch {
    /* handled below */
  }
  if (!retailer) {
    return { status: 400, body: { error: "retailer is required" } };
  }

  const product = await resolveProductIdentity(job.productId);
  if (!product) {
    return { status: 404, body: { error: "Unknown product" } };
  }

  const updated = await retryRetailer(job, product, retailer);
  if (!updated) {
    return { status: 400, body: { error: `No retailer "${retailer}" on this job` } };
  }

  // Retailer retries run inline (single fetch, <=20 s bounded) so the response
  // can carry the fresh snapshot directly; no follow-up polling round-trip needed.
  return { status: 200, body: updated };
}

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/collect-jobs/[jobId]/retry">,
) {
  // REEA-1597 — gate ahead of every expensive step (job read, identity walk,
  // live scrape): a spent caller answers 429 and does none of it.
  const gate = await checkRateLimitShared(
    `collect-retry:${clientKey(request)}`,
    Date.now(),
    COLLECT_RETRY_RATE_LIMIT,
  );
  if (!gate.allowed) {
    return Response.json(
      { error: "rate limit exceeded" },
      { status: 429, headers: { ...rateLimitHeaders(gate), "Cache-Control": "no-store" } },
    );
  }
  const gateHeaders = rateLimitHeaders(gate);

  const { jobId } = await ctx.params;

  // Single-flight: a retry already running for this job is joined, not
  // duplicated. The check-and-register pair is synchronous, so two requests
  // cannot both miss it.
  const pending = inFlightRetries.get(jobId);
  if (pending) {
    return respond(await pending, gateHeaders);
  }

  const started = performRetry(jobId, request).finally(() => {
    inFlightRetries.delete(jobId);
  });
  inFlightRetries.set(jobId, started);

  return respond(await started, gateHeaders);
}
