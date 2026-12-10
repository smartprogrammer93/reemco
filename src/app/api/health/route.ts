/**
 * Public liveness probe — cheap, static, side-effect free.
 *
 * This route used to walk the shopper funnel (home → results → product) on
 * every call, behind a shared rate limiter. Because it was public, outside
 * traffic could exhaust the shared page bucket and drive the walk to a 503,
 * which failed verify.sh and rolled back a healthy deploy (review 7, B-N2).
 * It now answers from module state only: the build stamp and the verdict. No
 * database, no page fetch, no timer hooks, no cache mutation, so no outside
 * caller can make it fail or make it expensive.
 *
 * The funnel walk that a deploy must prove lives at `/api/health/deep`, which
 * is loopback-only (see that route). deploy.sh's verify.sh gate calls it on the
 * ACTIVE slot's loopback port, and reemco-health.timer calls it twice a day.
 *
 * REEA-1591 keeps the deterministic fault switch here: `?fault=1` answers 503
 * JSON, `?fault=throw` exercises the catch, so the served stamp can prove the
 * JSON-only attestation contract on demand (scripts/smoke-check.mjs steps
 * 5/11). The healthy body stays the REEA-377 minimum `{ok, build}`.
 */
import type { NextRequest } from "next/server";
import { resolveBuildStamp } from "@/lib/build-stamp";
import { withNoStore } from "@/lib/public-diagnostics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BUILD_SHA = resolveBuildStamp();

function answer(ok: boolean, status: number, reason?: string): Response {
  return Response.json(
    ok ? { ok, build: BUILD_SHA } : { ok, build: BUILD_SHA, reason: reason ?? "health check failed" },
    { status, headers: withNoStore() },
  );
}

export async function GET(req: NextRequest): Promise<Response> {
  try {
    const fault = new URL(req.url).searchParams.get("fault");
    if (fault === "throw") throw new Error("REEA-1591 fault injection (throw)");
    if (fault !== null) return answer(false, 503, "fault-injection");
    return answer(true, 200);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    console.error(`health ERROR build=${BUILD_SHA} reason=${message}`);
    return answer(false, 503, message);
  }
}
