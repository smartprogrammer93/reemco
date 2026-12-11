/**
 * Progress watchdog for a long catalog sweep.
 *
 * A wall-clock cap cannot tell "the store is yielding slowly" apart from "the
 * store stopped answering": it cuts a healthy 40-minute sweep short and records
 * it `ok`, so part of the shelf is missing while the run looks healthy. This
 * watchdog measures PROGRESS instead: the timer re-arms whenever an item is
 * stored or an HTTP response arrives. Only a sweep that makes no progress for
 * `stallMs` is aborted, with a named `sweep_stalled` error, and the job is
 * requeued with its saved cursor. The overall ceiling is a high backstop for a
 * source that yields forever without ever finishing, never a 15-minute cap.
 *
 * A backoff wait does not re-arm the watchdog: a store that rides out 5xx
 * bursts (Alpha Store's origin 502s) must get a response within the stall
 * window, so a real refusal fails the run instead of parking a worker slot.
 */

/** A sweep that makes no progress for this long is stalled, not slow. */
export const SWEEP_STALL_MS = 10 * 60 * 1000;
/** High backstop for a source that keeps yielding and never finishes. */
export const SWEEP_CEILING_MS = 3 * 60 * 60 * 1000;

export type SweepStallReason = "stall" | "ceiling";

/** The named error a stalled sweep ends with. The run is never `ok`. */
export class SweepStalledError extends Error {
  readonly code = "sweep_stalled";
  readonly reason: SweepStallReason;

  constructor(reason: SweepStallReason, stallMs: number, ceilingMs: number) {
    super(
      reason === "ceiling"
        ? `sweep_stalled: the sweep ran past its ${Math.round(ceilingMs / 60_000)} min ceiling without finishing`
        : `sweep_stalled: no progress for ${Math.round(stallMs / 60_000)} min`,
    );
    this.name = "SweepStalledError";
    this.reason = reason;
  }
}

/** Timer source, injectable so a test can advance a manual clock. */
export interface WatchdogClock {
  setTimeout(callback: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const systemClock: WatchdogClock = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface SweepWatchdog {
  /** Aborts when the sweep stalls or hits the ceiling. */
  signal: AbortSignal;
  /** Record progress: re-arm the stall timer. Called on every stored item and HTTP response. */
  arm(): void;
  /** Stop the timers once the sweep ends. */
  dispose(): void;
  /** True once the watchdog aborted the sweep. */
  readonly stalled: boolean;
  /** Why it aborted, or null. */
  readonly reason: SweepStallReason | null;
  /** The error the run should record, once stalled. */
  error(): SweepStalledError | null;
}

export interface SweepWatchdogOptions {
  stallMs?: number;
  ceilingMs?: number;
  clock?: WatchdogClock;
}

export function createSweepWatchdog(options: SweepWatchdogOptions = {}): SweepWatchdog {
  const stallMs = options.stallMs ?? SWEEP_STALL_MS;
  const ceilingMs = options.ceilingMs ?? SWEEP_CEILING_MS;
  const clock = options.clock ?? systemClock;
  const controller = new AbortController();
  let stallTimer: unknown = null;
  let ceilingTimer: unknown = null;
  let reason: SweepStallReason | null = null;
  let disposed = false;

  const abort = (why: SweepStallReason) => {
    if (reason || disposed) return;
    reason = why;
    controller.abort(new SweepStalledError(why, stallMs, ceilingMs));
  };

  const arm = () => {
    if (disposed || reason) return;
    if (stallTimer !== null) clock.clearTimeout(stallTimer);
    stallTimer = clock.setTimeout(() => abort("stall"), stallMs);
  };

  ceilingTimer = clock.setTimeout(() => abort("ceiling"), ceilingMs);
  arm();

  return {
    signal: controller.signal,
    arm,
    dispose() {
      if (disposed) return;
      disposed = true;
      if (stallTimer !== null) clock.clearTimeout(stallTimer);
      if (ceilingTimer !== null) clock.clearTimeout(ceilingTimer);
      stallTimer = null;
      ceilingTimer = null;
    },
    get stalled() {
      return reason !== null;
    },
    get reason() {
      return reason;
    },
    error() {
      return reason ? new SweepStalledError(reason, stallMs, ceilingMs) : null;
    },
  };
}
