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
      // REEA-1591 — /__commit.txt is an attestation surface and must never
      // receive the maintenance page either; it rides the same JSON branch.
      expect(block).toMatch(/^\s*@api5xx path \/api\/\* \/__commit\.txt\s*$/m);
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
 * REEA-1591 — attestation honesty. The REEA-1638 JSON branch answered a
 * generic `{ok:false,status,...}` body, which threw away the app's own 503
 * payload (its `build` stamp). The handler now preserves an upstream response
 * that is already JSON and only replaces a non-JSON 5xx (the HTML boundary).
 * The `/__commit.txt` attestation surface rides the same branch, so an
 * upstream outage answers JSON instead of the maintenance page.
 *
 * This is a source-level pin, matching the rest of this file: the live proof
 * (fault injection on the served stamp + a dead-upstream scratch proxy) is in
 * the ticket's verification comment.
 */
describe("REEA-1591 both 5xx handlers protect the attestation surfaces", () => {
  const caddy = read("infra/Caddyfile");
  const appBlock = extractBlock(caddy, /^[ \t]*handle_response @app5xx\s*\{/m);
  const caddyBlock = extractBlock(caddy, /^[ \t]*handle_errors\s*\{/m);

  it("the app-5xx handler preserves an upstream JSON body (build stamp) instead of replacing it", () => {
    // Only a real upstream response can carry the app's JSON; match on it.
    expect(appBlock).toContain(
      '@upstreamJson expression {rp.header.Content-Type} == "application/json"',
    );
    // The preserved path must copy the upstream response, then strip the Via
    // line copy_response re-adds (verify.sh gates the no-Via contract) and
    // re-assert the single public header set — the app's own 503 carries
    // CSP/XCTO/Referrer-Policy/XFO/no-store too, so without this the response
    // would serve two conflicting CSP policies.
    const preserve = /handle @upstreamJson \{([\s\S]*?)\n\s*\}/.exec(appBlock);
    expect(preserve, "no @upstreamJson branch in handle_response @app5xx").not.toBeNull();
    expect(preserve?.[1]).toMatch(/^\s*copy_response\s*$/m);
    expect(preserve?.[1]).toMatch(/^\s*header -Via\s*$/m);
    expect(preserve?.[1]).toMatch(/^\s*header Cache-Control "no-store"\s*$/m);
    expect(preserve?.[1]).toMatch(/^\s*header X-Content-Type-Options "nosniff"\s*$/m);
    expect(preserve?.[1]).toMatch(/^\s*header Content-Security-Policy "/m);
  });

  it("the non-JSON branch still answers the generic JSON error body", () => {
    // A non-JSON upstream 5xx (the HTML boundary) must fall through to JSON.
    expect(appBlock).toMatch(/\\"ok\\":false/);
    expect(appBlock).toMatch(/\\"status\\":\{rp\.status_code\}/);
  });

  it("both handlers list /__commit.txt in the JSON path matcher", () => {
    for (const [name, block] of [
      ["handle_response @app5xx", appBlock],
      ["handle_errors @caddy5xx", caddyBlock],
    ] as const) {
      expect(block, `${name} must JSON-answer /__commit.txt on 5xx`).toMatch(
        /^\s*@api5xx path \/api\/\* \/__commit\.txt\s*$/m,
      );
    }
  });
});
