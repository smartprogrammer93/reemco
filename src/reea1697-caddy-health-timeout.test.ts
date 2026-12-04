/**
 * REEA-1697 — the active upstream health check must tolerate a busy app.
 *
 * On 2026-12-04 the proxy's health checker read the static /__commit.txt with a
 * 5 s timeout. The app is one Node process: a burst of concurrent /results
 * walks blocks its event loop, so even a static file answered later than 5 s.
 * Caddy then ejected a LIVE upstream and served its own 503 page for 5-27 s:
 *
 *   - 14:23:01 the incoming slot was ejected during a deploy; the post-flip
 *     shopper-surface probe recorded a 503 and deploy.sh auto-reverted;
 *   - 14:30:23 the SERVING slot was ejected and real shoppers got 503s.
 *
 * The defect was not the probe (it did its job) nor the app (it answered, just
 * late); it was the check turning "slow" into "down". This pins the real
 * Caddyfile so a future edit cannot quietly restore a sub-second-scale
 * tolerance. Mirrors src/reea1638-caddy-5xx-headers.test.ts: the edge config is
 * the only place this failure mode lives.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const caddyfile = readFileSync(path.join(repoRoot, "infra", "Caddyfile"), "utf8");

/** The proxy's active health-check directives, as configured. */
function healthCheck(): {
  uri?: string;
  interval?: string;
  timeout?: string;
  fails?: string;
} {
  const uri = /^\s*health_uri\s+(\S+)\s*$/m.exec(caddyfile)?.[1];
  const interval = /^\s*health_interval\s+(\S+)\s*$/m.exec(caddyfile)?.[1];
  const timeout = /^\s*health_timeout\s+(\S+)\s*$/m.exec(caddyfile)?.[1];
  const fails = /^\s*health_fails\s+(\S+)\s*$/m.exec(caddyfile)?.[1];
  return { uri, interval, timeout, fails };
}

describe("REEA-1697 proxy health check tolerance", () => {
  it("checks the static stamp, not a live walk", () => {
    expect(healthCheck().uri).toBe("/__commit.txt");
  });

  it("gives a busy upstream at least 30 s to answer before ejecting it", () => {
    const timeout = healthCheck().timeout ?? "";
    expect(timeout).toMatch(/^\d+(?:\.\d+)?s$/);
    // 22.8 s was the worst observed burst response on 2026-12-04; 5 s ejected it.
    expect(Number.parseFloat(timeout)).toBeGreaterThanOrEqual(30);
  });

  it("keeps the check interval at 30 s so a real hang is still caught promptly", () => {
    expect(healthCheck().interval).toBe("30s");
  });

  // REEA-1700: one missed check removed the sole upstream and answered 503 for
  // every route. Caddy 2.11.9's active-check `health_fails` is the consecutive
  // failure count (`caddy adapt` -> active.fails), so require at least 2.
  it("requires consecutive failures before removing the only upstream", () => {
    const fails = healthCheck().fails ?? "";
    expect(fails).toMatch(/^\d+$/);
    expect(Number.parseInt(fails, 10)).toBeGreaterThanOrEqual(2);
  });
});
