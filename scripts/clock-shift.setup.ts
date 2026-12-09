/**
 * REEA-1876 — move the process clock forward for the nightly date-bound suite.
 *
 * On 2026-12-09 two tests expired at midnight and blocked every pull request.
 * The suite is normally run on the real clock; this setup file is only loaded
 * by `vitest.clock-shift.config.ts`, which the nightly workflow runs with
 * `CLOCK_SHIFT_DAYS=14`. `Date.now()` moves too, and PGlite's `now()` follows
 * it, so SQL windows shift with the tests.
 *
 * Explicit timestamps (`new Date("2026-01-01")`, `Date.parse`) are unchanged;
 * only "now" moves.
 */
const days = Number(process.env.CLOCK_SHIFT_DAYS ?? "14");
const offset = Number.isFinite(days) ? days * 24 * 60 * 60 * 1000 : 0;

if (offset !== 0) {
  const RealDate = Date;
  class ShiftedDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length === 0) {
        super(RealDate.now() + offset);
      } else if (args.length === 1) {
        super(args[0] as number);
      } else {
        super(
          args[0] as number,
          args[1] as number,
          args[2] as number | undefined,
          args[3] as number | undefined,
          args[4] as number | undefined,
          args[5] as number | undefined,
          args[6] as number | undefined,
        );
      }
    }

    static now(): number {
      return RealDate.now() + offset;
    }
  }
  globalThis.Date = ShiftedDate as DateConstructor;
}
