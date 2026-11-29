/**
 * REEA-1312 — GET /api/lane-health: the lane-health SLO table behind the
 * quarantine the results page enforces.
 *
 * The shopper-facing consequence is enforced at render time (a lane below the
 * 50% weekly-success floor is excluded from the "N carry this" denominator and
 * from "N failed", and named as temporarily unavailable with a re-check date).
 * This route publishes the SAME derivation so a board reader or QA pass can
 * see, without a browser, which lanes the served head currently quarantines,
 * their measured attempts/failures in the rolling window, the owner and the
 * re-check date. It reads the existing per-lane daily evidence the serve tail
 * already writes — no new storage, no new per-query write, no rate-limit INCR
 * (read-only like /api/deploys).
 *
 * Payload:
 *   generated_at, store_reachable, window{start,end,days},
 *   policy{success_floor,min_attempts,owner,auto_release},
 *   quarantined[LaneQuarantineEntry], lanes[LaneHealthRow]
 *
 * `store_reachable: false` means the shared store could not be read; the
 * payload then answers with an empty table rather than 503, exactly like the
 * serve path fails open (nothing extra is quarantined). A genuinely empty
 * store is not a failure — the table is simply empty.
 */
import { readLaneHealth } from "@/lib/collect/lane-health";
import {
  LANE_QUARANTINE_MIN_ATTEMPTS,
  LANE_QUARANTINE_OWNER,
  LANE_QUARANTINE_SUCCESS_FLOOR,
  LANE_REQUIRED_FLOORS,
  computeLaneQuarantine,
  laneHealthTable,
  laneQuarantineWindow,
  requiredLaneBreaches,
} from "@/lib/collect/lane-quarantine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const now = Date.now();
  const read = await readLaneHealth();
  const state = read.reachable ? read.state : { version: 1 as const, lanes: {} };
  const window = laneQuarantineWindow(now);
  const quarantine = computeLaneQuarantine(state, now);
  return Response.json(
    {
      generated_at: new Date(now).toISOString(),
      store_reachable: read.reachable,
      window: {
        start: window.start,
        end: window.end,
        days: window.days.length,
      },
      policy: {
        success_floor: LANE_QUARANTINE_SUCCESS_FLOOR,
        min_attempts: LANE_QUARANTINE_MIN_ATTEMPTS,
        owner: LANE_QUARANTINE_OWNER,
        // REEA-1407 AC-3 — the must-carry floors with their reasoning, so the
        // raised policy is readable from the served head itself (not a comment
        // on the ticket) and the monitor files against the same number.
        required_lanes: LANE_REQUIRED_FLOORS.map((f) => ({
          merchant: f.merchant,
          success_floor: f.successFloor,
          reason: f.reason,
        })),
        auto_release:
          "derived per request from the rolling window; a lane leaves quarantine when its weekly success clears its floor",
        source:
          "per-lane attempts/failures recorded by the results after() tail (the same fold /api/metrics/weekly publishes)",
      },
      quarantined: quarantine.lanes,
      // REEA-1407 — a must-carry lane below ITS floor is a breach even while
      // the lane is not quarantined (66% Xcite was the defect this names).
      breaches: requiredLaneBreaches(state, now),
      lanes: laneHealthTable(state, now),
    },
    { status: 200, headers: { "cache-control": "no-store" } },
  );
}
