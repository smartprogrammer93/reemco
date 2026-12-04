/**
 * REEA-1407 — transient-failure diagnosis + bounded retry for the live lanes.
 *
 * Why: the board cited Xcite (the largest Kuwait electronics catalogue) as
 * missing from the shelf. `/api/lane-health` measured 38,249 attempts /
 * 12,938 failures (66.2% success) in W48 while the 50% quarantine floor called
 * the lane healthy, and the live note was the opaque `fetch failed` — a
 * `TypeError` from undici whose real cause (ECONNRESET / TLS / DNS / a
 * window abort) sat in `err.cause` and was thrown away by
 * `err instanceof Error ? err.message : String(err)`.
 *
 * This module is the ONE place that (a) walks the cause chain so the note and
 * the `/api/echo` tripwire name the actual failure class instead of "fetch
 * failed", and (b) decides how many bounded attempts a lane gets. It is pure:
 * classification is a function of the thrown value only, and the ladder is a
 * function of (merchant, class). No timers, no fetch, no store write.
 *
 * Rate-limit citizenship (company lens): the ladder is bounded and every
 * attempt still rides the adapter's own joined window; `collectSettled` stops
 * retrying when the per-query budget cannot fit another attempt. Retries are
 * polite pauses (400 ms / 1.2 s / 3 s), never a tight loop.
 *
 * Adapter symmetry: every lane keeps the shipped REEA-290 single retry. Only a
 * MUST-CARRY lane (the retailer whose absence voids the comparison — Xcite,
 * REEA-1407) gets the deeper ladder, and only for transient classes. The
 * divergence is stated here because the shelf invariant names that lane.
 */
import { isMustCarryLane } from "@/lib/collect/lane-quarantine";

/** The failure classes a lane can settle under. */
export type LaneErrorClass =
  | "transient_network"
  | "http_rate_limit"
  | "http_server"
  | "http_rejection"
  | "window_abort"
  | "blocked"
  | "unknown";

/**
 * errno / undici codes that mean "the connection, not the catalogue, failed".
 * A retry can answer these; a 404 cannot.
 */
const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ECONNABORTED",
  "ETIMEDOUT",
  "EPIPE",
  "ENETUNREACH",
  "ENETDOWN",
  "EHOSTUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EAI_FAIL",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  // REEA-1475 — the Xcite hop now rides HTTP/2. A stream reset, a GOAWAY or a
  // session error is a connection-level failure the bounded ladder can answer
  // on a fresh h2 session; without these codes a transient h2 reset would
  // classify as `unknown` and settle Xcite as no-response without a retry.
  "ERR_HTTP2_STREAM_ERROR",
  "ERR_HTTP2_GOAWAY_SESSION",
  "ERR_HTTP2_SESSION_ERROR",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "ERR_SSL_WRONG_VERSION_NUMBER",
  "ERR_SSL_DECRYPTION_FAILED_OR_BAD_RECORD_MAC",
  "ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "CERT_HAS_EXPIRED",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
]);

/** The longest cause chain walked (a cycle-guard, not a policy). */
const MAX_CAUSE_DEPTH = 5;

export interface LaneErrorCause {
  name?: string;
  code?: string;
  errno?: string | number;
  syscall?: string;
  hostname?: string;
  message?: string;
  /** AggregateError members (autoSelectFamily's per-address failures). */
  members?: LaneErrorCause[];
}

/** Walk `err.cause` (and AggregateError.errors) into a plain, log-safe shape. */
export function causeChainOf(err: unknown): LaneErrorCause[] {
  const out: LaneErrorCause[] = [];
  const seen = new Set<unknown>();
  let cur: unknown = (err as { cause?: unknown } | null | undefined)?.cause;
  let depth = 0;
  while (cur && depth < MAX_CAUSE_DEPTH && !seen.has(cur)) {
    seen.add(cur);
    depth += 1;
    const rec = cur as Record<string, unknown>;
    const cause: LaneErrorCause = {
      ...(typeof rec.name === "string" ? { name: rec.name } : {}),
      ...(typeof rec.code === "string" ? { code: rec.code } : {}),
      ...(typeof rec.errno === "string" || typeof rec.errno === "number" ? { errno: rec.errno } : {}),
      ...(typeof rec.syscall === "string" ? { syscall: rec.syscall } : {}),
      ...(typeof rec.hostname === "string" ? { hostname: rec.hostname } : {}),
      ...(typeof rec.message === "string" ? { message: rec.message.slice(0, 200) } : {}),
    };
    const members = Array.isArray(rec.errors) ? rec.errors : undefined;
    if (members && members.length > 0) {
      cause.members = members.slice(0, 4).map((m) => {
        const mr = (m ?? {}) as Record<string, unknown>;
        return {
          ...(typeof mr.name === "string" ? { name: mr.name } : {}),
          ...(typeof mr.code === "string" ? { code: mr.code } : {}),
          ...(typeof mr.message === "string" ? { message: mr.message.slice(0, 120) } : {}),
        };
      });
    }
    out.push(cause);
    cur = rec.cause;
  }
  return out;
}

/** Is this errno/undici code a connection-level failure a retry can answer? */
export function isTransientCauseCode(code: string | undefined): boolean {
  return Boolean(code && TRANSIENT_CODES.has(code));
}

/** The first non-empty code in the chain — the diagnosable identity of a
 *  network failure. AggregateError members are searched too (Node's
 *  autoSelectFamily reports each address's failure there). */
function firstCode(causes: readonly LaneErrorCause[]): string | undefined {
  for (const c of causes) {
    if (c.code) return c.code;
    for (const m of c.members ?? []) {
      if (m.code) return m.code;
    }
  }
  return undefined;
}

export function firstCauseCode(err: unknown): string | undefined {
  return firstCode(causeChainOf(err));
}

/**
 * The note/diagnostic text for a failed lane. Keeps the thrown message
 * verbatim (callers and tests read `HTTP 403` exactly as before) and appends
 * the real cause only when there is one: `fetch failed (ECONNRESET)`.
 * Bounded to 300 chars — the note is a chip tooltip, not a stack trace.
 */
export function describeLaneError(err: unknown): string {
  const base = err instanceof Error ? err.message : String(err ?? "");
  const causes = causeChainOf(err);
  const code = firstCode(causes);
  const detail = code ?? causes.find((c) => c.message)?.message;
  const text = detail && !base.includes(detail) ? `${base} (${detail})` : base;
  return text.slice(0, 300) || "unknown lane failure";
}

/** Is this class worth another attempt at all? A blocked answer or an
 *  exhausted window is terminal (the shipped REEA-1099 / REEA-1009 rules). */
export function isRetryableLaneError(errorClass: LaneErrorClass): boolean {
  return errorClass !== "blocked" && errorClass !== "window_abort";
}

/** Polite pauses before the must-carry ladder's retries (ms). */
export const MUST_CARRY_RETRY_BACKOFF_MS: readonly number[] = [400, 1_200, 3_000];
/**
 * REEA-1633 — ONE bounded retry for a must-carry lane whose hop hit its own
 * attempt window. The collector opens a FRESH `AbortSignal` per attempt, so a
 * window_abort retry gets a genuinely fresh window rather than re-entering a
 * spent one.
 *
 * REEA-1686 — the retry stays, and it is the reason the Xcite window is 7.8 s
 * rather than longer: 7.8 s + 0.4 s + 7.8 s = 16.0 s is exactly the per-query
 * budget, so the lane still gets a second attempt on a fresh socket (the shape
 * that recovers a dead connection) AND the widest first attempt the budget
 * allows. Dropping the retry to buy a 12 s first attempt was measured to
 * stretch the live collection tail without a better lane rate.
 */
export const MUST_CARRY_WINDOW_ABORT_BACKOFF_MS: readonly number[] = [400];
/** The shipped REEA-290 single retry every other lane keeps. */
export const DEFAULT_RETRY_BACKOFF_MS: readonly number[] = [700];

/**
 * The minimum remaining per-query window that makes another attempt worth
 * starting. A hop given less than this cannot answer meaningfully, so starting
 * it is pure latency burn (the REEA-1009 S1a posture).
 */
export const LANE_RETRY_MIN_ATTEMPT_MS = 800;

/** Classes where another attempt can plausibly answer. A parse error or an
 *  HTTP 4xx means the retailer DID answer — a deeper ladder would only re-pay
 *  the same answer (rate-limit citizenship). */
const TRANSIENT_CLASSES: ReadonlySet<LaneErrorClass> = new Set([
  "transient_network",
  "http_rate_limit",
  "http_server",
]);

/**
 * AC-2 — the bounded ladder for one lane failure. Empty = settle now (no
 * retry). A must-carry lane whose hop died on a TRANSIENT class gets the deep
 * ladder; every other outcome keeps the shipped single retry, so no lane's
 * behaviour changes without a stated reason.
 *
 * REEA-1633 — a must-carry lane also gets ONE retry on its own window abort.
 * The lane collector opens a fresh signal per attempt, so the retry is not the
 * "doomed retry" the REEA-1009 S1a rule forbids: it starts a new window. The
 * lane's absence voids the comparison, so it is worth one polite pause even
 * when the bet2 fail-fast flag is on.
 *
 * `failFast` carries the bet #2 flag (REEA-1009 S1a): when it is ON a
 * non-must-carry lane's exhausted window is terminal; when it is OFF the
 * shipped REEA-290 retry still runs, so the §9 rollback contract ("flag-off
 * reverts") holds.
 */
export function laneRetryDelaysMs(
  merchant: string,
  errorClass: LaneErrorClass,
  opts: { failFast?: boolean } = {},
): readonly number[] {
  if (errorClass === "blocked") return [];
  if (isMustCarryLane(merchant) && errorClass === "window_abort") {
    return MUST_CARRY_WINDOW_ABORT_BACKOFF_MS;
  }
  if (errorClass === "window_abort") return opts.failFast === false ? DEFAULT_RETRY_BACKOFF_MS : [];
  if (isMustCarryLane(merchant) && TRANSIENT_CLASSES.has(errorClass)) {
    return MUST_CARRY_RETRY_BACKOFF_MS;
  }
  return DEFAULT_RETRY_BACKOFF_MS;
}
