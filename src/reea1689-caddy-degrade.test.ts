/**
 * REEA-1689 — the proxy must let a BUSY window through instead of replacing
 * the shelf with its own bare 503 page.
 *
 * Measured 2026-12-05: five shopper queries (and `GET /__commit.txt` itself)
 * answered the 443-byte Caddy maintenance page during a collection burst, then
 * the same head answered 200 minutes later. The app is one Node process; a
 * burst can delay accepting a new connection, and without a retry window Caddy
 * failed the request immediately. The fix is a bounded retry at the proxy
 * (`lb_try_duration`/`lb_try_interval`) so the app's own degrade path — the
 * last-good shelf + PARTIAL stamp — gets the request, plus a JSON 503 naming
 * the reason on the attestation stamp if the upstream is genuinely down.
 *
 * Source-level pins, because this failure mode lives only in the edge config.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const caddyfile = readFileSync(path.join(repoRoot, "infra", "Caddyfile"), "utf8");

function directive(name: string): string | undefined {
  return new RegExp(`^\\s*${name}\\s+(\\S+)\\s*$`, "m").exec(caddyfile)?.[1];
}

describe("REEA-1689 proxy retry window", () => {
  it("retries a busy upstream instead of failing the request immediately", () => {
    const duration = directive("lb_try_duration") ?? "";
    expect(duration).toMatch(/^\d+(?:\.\d+)?s$/);
    // Inside the REEA-1697 health tolerance (30 s), long enough to clear a
    // measured collection burst, short enough that a dead slot still fails.
    expect(Number.parseFloat(duration)).toBeGreaterThanOrEqual(30);
    expect(directive("lb_try_interval")).toMatch(/^\d+(?:\.\d+)?(?:ms|s)$/);
  });
});

describe("REEA-1689 attestation stamp never gets the HTML page", () => {
  it("answers /__commit.txt as JSON naming the reason on both 5xx paths", () => {
    const stampBranches = caddyfile.match(/^\s*@stamp5xx path \/__commit\.txt\s*$/gm) ?? [];
    // handle_response (app 5xx) and handle_errors (Caddy's own error).
    expect(stampBranches).toHaveLength(2);
    const reasonBodies = caddyfile.match(/\\"reason\\":\\"upstream unavailable\\"/g) ?? [];
    expect(reasonBodies).toHaveLength(2);
    // The JSON status must echo the real error status, not a hardcoded 503.
    expect(caddyfile).toMatch(/\\"status\\":\{rp\.status_code\}/);
    expect(caddyfile).toMatch(/\\"status\\":\{err\.status_code\}/);
  });

  it("keeps the readable HTML page for non-API, non-stamp paths", () => {
    expect(caddyfile).toContain("temporarily unavailable");
    expect(caddyfile).toContain("Reload the home page");
  });
});
