import { defineConfig, mergeConfig } from "vitest/config";
import baseConfig from "./vitest.config";

/**
 * REEA-1876 — the nightly suite that catches tests bound to today's date.
 *
 * It is the normal suite with one setup file that moves `Date` forward (and
 * `Date.now`, which PGlite's `now()` follows, so SQL time windows shift too).
 * The shift is `CLOCK_SHIFT_DAYS` (default 14). It is deliberately a separate
 * config so the deploy/merge gate keeps testing the real clock.
 */
export default mergeConfig(
  baseConfig,
  defineConfig({
    test: {
      setupFiles: ["./scripts/clock-shift.setup.ts"],
    },
  }),
);
