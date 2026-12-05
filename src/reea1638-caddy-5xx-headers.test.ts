/**
 * REEA-1638 — the public 5xx maintenance surface must carry the same header set
 * as 2xx/4xx, and /api/* must never receive the HTML page on an error path.
 *
 * R7 of the Public-Readiness Gate claims a uniform public security-header set.
 * It was uniform on 2xx/4xx but not on the 5xx path every deploy slot swap
 * produces: both Caddy 5xx handlers (handle_response @app5xx for an upstream
 * 5xx, handle_errors @caddy5xx for a proxy-origin error) emitted only
 * -Server/Retry-After/Content-Type. The site block's `header` directive does
 * not apply to handle_errors responses, and the app's middleware never runs
 * because the proxy generates the body. Found live during the REEA-1628 R7
 * re-check on the frozen candidate 329a2465.
 *
 * This test parses infra/Caddyfile and pins the pair: both handlers must set
 * the identical static-page header set, branch on /api/*, and answer JSON
 * there. scripts/smoke-check.mjs step 10 is the on-the-wire regression test
 * (the @probe5xx `error` route forces a real 503 through handle_errors).
 *
 * Mirrors src/reea1354-vary.test.ts: a source-level assertion, because the
 * served surface is the only place a missing edge header shows up.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(path.join(repoRoot, p), "utf8");

/** The six headers REEA-1638 requires inside BOTH 5xx handlers. */
const REQUIRED_HEADERS = {
  "Strict-Transport-Security": "max-age=63072000; includeSubDomains; preload",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "X-Frame-Options": "DENY",
  "Cache-Control": "no-store",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; base-uri 'none'; form-action 'self'",
} as const;

/**
 * Extract one directive block from a Caddyfile: from the directive line to the
 * matching closing brace. Quoted strings (including the escaped quotes and
 * `{placeholder}` braces inside the maintenance page) are skipped so brace
 * counting only sees real block structure.
 */
function extractBlock(source: string, opener: RegExp): string {
  const match = opener.exec(source);
  expect(match, `Caddyfile has no ${opener}`).not.toBeNull();
  const start = match?.index ?? 0;
  const open = source.indexOf("{", start);
  expect(open, `${opener} has no opening brace`).toBeGreaterThanOrEqual(0);
  let depth = 0;
  let quote: '"' | "`" | null = null;
  for (let i = open; i < source.length; i += 1) {
    const ch = source[i];
    if (quote) {
      if (quote === '"' && ch === "\\") {
        i += 1; // escaped quote inside the maintenance-page HTML
        continue;
      }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "`") {
      quote = ch;
      continue;
    }
    if (ch === "{") depth += 1;
    else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  throw new Error(`unterminated Caddyfile block for ${opener}`);
}

/** The header directives in one block, as name -> served value. */
function headerValues(block: string): Record<string, string> {
  const values: Record<string, string> = {};
  for (const line of block.split("\n")) {
    const match = /^\s*header\s+([A-Za-z-]+)\s+"([^"]*)"\s*$/.exec(line);
    if (match) values[match[1]] = match[2];
  }
  return values;
}

describe("REEA-1638 both Caddy 5xx handlers serve the public header set", () => {
  const caddy = read("infra/Caddyfile");
  const smoke = read("scripts/smoke-check.mjs");

  const appBlock = extractBlock(caddy, /^[ \t]*handle_response @app5xx\s*\{/m);
  const caddyBlock = extractBlock(caddy, /^[ \t]*handle_errors\s*\{/m);

  for (const [name, block] of [
    ["handle_response @app5xx", appBlock],
    ["handle_errors @caddy5xx", caddyBlock],
  ] as const) {
    it(`${name} carries the six-header static-page set`, () => {
      const headers = headerValues(block);
      for (const [header, value] of Object.entries(REQUIRED_HEADERS)) {
        expect(headers[header], `${name} is missing ${header}`).toBe(value);
      }
      // REEA-1262 behaviour must survive: same Retry-After, and no Server leak.
      expect(headers["Retry-After"]).toBe("5");
      expect(block).toMatch(/^\s*header -Server\s*$/m);
    });

    it(`${name} answers JSON on /api/* instead of the HTML page`, () => {
      // REEA-1591 — /__commit.txt is an attestation surface too; it is handled
      // by the separate @stamp5xx JSON branch (pinned below), not by @api5xx.
      expect(block).toMatch(/^\s*@api5xx path \/api\/\*\s*$/m);
      expect(block).toContain('header Content-Type "application/json"');
      // The Caddyfile string form escapes the JSON quotes (`\"ok\":false`).
      expect(block).toContain('\\"ok\\":false');
      expect(block).toContain('\\"retry_after_s\\":5');
      // The JSON status must echo the real error status, not a hardcoded 503.
      expect(block).toMatch(/\\"status\\":\{(?:rp|err)\.status_code\}/);
      // The HTML branch must remain for non-API paths.
      expect(block).toContain('header Content-Type "text/html; charset=utf-8"');
      expect(block).toContain("temporarily unavailable");
    });
  }

  it("sets the identical header set in both handlers", () => {
    const app = headerValues(appBlock);
    const caddyValues = headerValues(caddyBlock);
    for (const header of Object.keys(REQUIRED_HEADERS)) {
      expect(app[header], `app handler value for ${header}`).toBe(caddyValues[header]);
    }
  });

  it("forces the 5xx path deterministically for the deploy gate", () => {
    // Without a forced error the smoke can only see this surface during an
    // outage; the `error` directive travels the real handle_errors path.
    expect(caddy).toMatch(/^\s*@probe5xx path \/__5xx \/api\/__5xx\s*$/m);
    expect(caddy).toMatch(/^\s*error @probe5xx 503\s*$/m);
  });

  it("smoke step 10 asserts the header set on a forced 5xx", () => {
    const start = smoke.indexOf("await step(10,");
    expect(start, "smoke-check.mjs has no step 10").toBeGreaterThan(-1);
    const body = smoke.slice(start, smoke.indexOf('console.log(`SMOKE PASSED'));
    expect(body).toContain('"/__5xx"');
    expect(body).toContain('"/api/__5xx"');
    for (const header of ["content-security-policy", "strict-transport-security", "x-content-type-options", "referrer-policy", "x-frame-options", "cache-control"]) {
      expect(body).toContain(header);
    }
    expect(body).toContain("application/json");
    expect(body).toContain("no-store");
  });
});

/**
 * REEA-1591 — attestation honesty on the stamp surface. `/__commit.txt` must
 * never answer the HTML maintenance page on a 5xx: a reader then cannot tell
 * "wrong build" from "box restarting". Both handlers carry a dedicated
 * @stamp5xx branch that answers JSON naming the reason (REEA-1689), and the
 * @api5xx branch above covers `/api/health` (REEA-1638). Together every 5xx
 * answer on an attestation path is JSON; the app-side fault injection
 * (`?fault=1` / `?fault=throw`) proves the route contract on a served stamp
 * (src/reea1591-health-json-boundary.test.ts).
 */
describe("REEA-1591 both 5xx handlers protect the attestation stamp surface", () => {
  const caddy = read("infra/Caddyfile");
  const appBlock = extractBlock(caddy, /^[ \t]*handle_response @app5xx\s*\{/m);
  const caddyBlock = extractBlock(caddy, /^[ \t]*handle_errors\s*\{/m);

  for (const [name, block, statusPlaceholder] of [
    ["handle_response @app5xx", appBlock, "rp"],
    ["handle_errors @caddy5xx", caddyBlock, "err"],
  ] as const) {
    it(`${name} answers /__commit.txt with JSON naming the reason on a 5xx`, () => {
      expect(block, `${name} must carry a @stamp5xx JSON branch`).toMatch(
        /^\s*@stamp5xx path \/__commit\.txt\s*$/m,
      );
      const stamp = /handle @stamp5xx \{([\s\S]*?)\n\s*\}/.exec(block);
      expect(stamp, `${name} has no @stamp5xx branch`).not.toBeNull();
      expect(stamp?.[1]).toContain('header Content-Type "application/json"');
      expect(stamp?.[1]).toContain('\\"ok\\":false');
      expect(stamp?.[1]).toContain('\\"reason\\":\\"upstream unavailable\\"');
      expect(stamp?.[1]).toContain(`\\"status\\":{${statusPlaceholder}.status_code}`);
      // The HTML maintenance page must remain for non-attestation paths.
      expect(block).toContain("temporarily unavailable");
    });
  }
});
