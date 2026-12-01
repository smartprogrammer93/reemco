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
 *   quarantined[LaneQuarantineEntry], lanes[LaneHealthRow],
 *   today{day,partial,policy,lanes[LaneTodayRow],breaches[]}
 *
 * REEA-1329 — `today` is the CURRENT partial UTC bucket, published because the
 * rolling window deliberately excludes it: after a store reset (or on the day a
 * lane fix ships) the complete-week table is empty, so `lanes: []` made the
 * served head blind to a must-carry lane failing every attempt TODAY. The today
 * block is observational — it never quarantines — but its `breaches` are the
 * lanes below their floor / at literal zero with enough attempts to be
 * evidence, which is the fast-feedback half the shelf-integrity monitor files
 * against.
 *
 * REEA-1447 — the ZERO-SUCCESS rule. `breaches` now names every lane with
 * `attempts >= 100` and `successRate = 0` in the trailing-24h (today) bucket,
 * with merchant, attempts, failures and the window, independent of the
 * rolling-week window fix in REEA-1441. A lane at literal zero contributes no
 * offers, so it is a breach even when it is not must-carry (Alghanim
 * Electronics measured 4,176/4,176 failures and 0 offers while only Xcite was
 * required). The rule reads the same per-lane daily evidence the serve tail
 * already writes; it adds no store round trip and no per-query write.
 *
 * `store_reachable: false` means the shared store could not be read; the
 * payload then answers with an empty table rather than 503, exactly like the
 * serve path fails open (nothing extra is quarantined). A genuinely empty
 * store is not a failure — the table is simply empty.
 */
import { DEFAULT_RETIRED_LANES, readLaneHealth, utcDayOf } from "@/lib/collect/lane-health";
// REEA-1527 — the shared diagnostic gate: no-store on every answer plus the
// namespaced REEA-827 caller budget, enforced BEFORE the shared-store read.
import {
  LANE_HEALTH_RATE_LIMIT,
  diagnosticDenied,
  gateDiagnostic,
} from "@/lib/public-diagnostics";
import {
  LANE_QUARANTINE_MIN_ATTEMPTS,
  LANE_QUARANTINE_OWNER,
  LANE_QUARANTINE_SUCCESS_FLOOR,
  LANE_REQUIRED_FLOORS,
  LANE_TODAY_MIN_ATTEMPTS,
  LANE_ZERO_SUCCESS_MIN_ATTEMPTS,
  computeLaneQuarantine,
  laneBreaches,
  laneHealthTable,
  laneQuarantineWindow,
  laneTodayBreaches,
  laneTodayTable,
} from "@/lib/collect/lane-quarantine";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(req?: Request): Promise<Response> {
  // REEA-1527 — the gate sits ahead of `readLaneHealth()`: a spent caller
  // answers 429 without touching Valkey. The bucket is namespaced
  // (`lane-health:<ip>`) so it cannot drain /api/health's bare-IP budget.
  const gate = await gateDiagnostic(req, "lane-health", LANE_HEALTH_RATE_LIMIT);
  if (!gate.allowed) return diagnosticDenied(gate);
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
        // REEA-1447 — the zero-success rule is published with the same policy
        // block so a board reader can see the threshold the served head used.
        zero_success: {
          min_attempts: LANE_ZERO_SUCCESS_MIN_ATTEMPTS,
          window: "trailing_24h",
          note: "every lane with attempts >= 100 and successRate = 0 in today's bucket is a breach, must-carry or not",
        },
        // REEA-1447 — the lanes the served head no longer dispatches. Published
        // so a reader can reconcile the configured lane set with the advertised
        // store count (AC-3) without a second source.
        retired_lanes: [...DEFAULT_RETIRED_LANES],
        source:
          "per-lane attempts/failures recorded by the results after() tail (the same fold /api/metrics/weekly publishes)",
      },
      quarantined: quarantine.lanes,
      // REEA-1407 — a must-carry lane below ITS floor is a breach even while
      // the lane is not quarantined (66% Xcite was the defect this names).
      // REEA-1447 — merged with the zero-success rule (one lane, one entry);
      // a lane at literal zero headlines its trailing-24h attempts/failures.
      breaches: laneBreaches(state, now),
      lanes: laneHealthTable(state, now),
      // REEA-1329 — today's PARTIAL bucket. The complete-week table above is
      // empty right after a store reset (or on the day a lane fix ships), so
      // without this the served head cannot show Xcite failing every attempt
      // today. Observational only: quarantine still reads the seven complete
      // days. `breaches` is the zero-success / must-carry set with enough
      // attempts today to be evidence, and it is what the shelf-integrity
      // monitor files.
      today: {
        day: utcDayOf(now),
        partial: true,
        policy: {
          min_attempts: LANE_TODAY_MIN_ATTEMPTS,
          zero_success_min_attempts: LANE_ZERO_SUCCESS_MIN_ATTEMPTS,
          note: "today's partial UTC bucket; observational only — the seven complete days still decide quarantine",
        },
        lanes: laneTodayTable(state, now),
        breaches: laneTodayBreaches(state, now),
      },
    },
    { status: 200, headers: gate.headers },
  );
}
