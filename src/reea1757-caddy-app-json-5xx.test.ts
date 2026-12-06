/**
 * REEA-1757 — the app-JSON 5xx path on the Caddyfile must (a) keep the app's
 * own 503 body (build + reason) and (b) serve exactly ONE value per public
 * header, even though `copy_response` re-adds the app's middleware headers.
 *
 * History that this test pins:
 *  - REEA-1591's first cut matched `/api/* /__commit.txt` in `@api5xx` and used
 *    `copy_response` followed by a plain `header` re-assert. Live on 5d87ee4
 *    that answered TWO `content-security-policy` values plus duplicate XFO,
 *    XCTO, Referrer-Policy and Cache-Control, because the plain re-assert runs
 *    BEFORE `copy_response` appends the upstream set (D1). It also shadowed the
 *    REEA-1689 `@stamp5xx` reason body (D2).
 *  - REEA-1591's second cut (9dd4738e) dropped the copy path entirely: D1/D2
 *    were fixed, but the app's own `{"ok":false,"build":…,"reason":…}` body was
 *    replaced by the proxy's 43-byte generic JSON (D6), so a verifier lost the
 *    build stamp it came for.
 *
 * This file pins the restored shape: a content-type-gated `copy_response`
 * branch whose header re-assert uses Caddy's deferred (`>`) form — the same
 * mechanism the REEA-1547 Vary line uses to replace a copied header at write
 * time — plus the generic JSON fallback for a non-JSON app 5xx. It fails on
 * both earlier Caddyfiles (5d87ee4: plain re-assert; 9dd4738e: no copy path).
 *
 * The on-the-wire half is scripts/smoke-check.mjs step 11, which forces the
 * app's deterministic 503 (`/api/health?fault=1`) and measures the body and
 * the single-value header set.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(path.join(repoRoot, p), "utf8");

/** The headers the 5xx path must carry exactly once. */
const SINGLE_HEADERS = [
  "Retry-After",
  "Strict-Transport-Security",
  "X-Content-Type-Options",
  "Referrer-Policy",
  "X-Frame-Options",
  "Cache-Control",
  "Content-Security-Policy",
] as const;

/**
 * Return the brace-balanced block starting at `startIndex` (the directive
 * line). Quoted strings — including the escaped quotes and `{placeholder}`
 * braces inside the maintenance page — are skipped so brace counting only
 * sees real block structure.
 */
function balancedBlock(source: string, startIndex: number): string {
  const open = source.indexOf("{", startIndex);
  expect(open, "block has no opening brace").toBeGreaterThanOrEqual(0);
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
      if (depth === 0) return source.slice(startIndex, i + 1);
    }
  }
  throw new Error(`unterminated Caddyfile block at ${startIndex}`);
}

function blockAfter(source: string, opener: RegExp): string {
  const match = opener.exec(source);
  expect(match, `Caddyfile has no ${opener}`).not.toBeNull();
  return balancedBlock(source, match?.index ?? 0);
}

/** The content INSIDE the block opened by `opener`. */
function innerBlock(source: string, opener: RegExp): string {
  const outer = blockAfter(source, opener);
  return outer.slice(outer.indexOf("{") + 1, outer.lastIndexOf("}"));
}

describe("REEA-1757 D6: the app's own JSON 5xx body is preserved", () => {
  const caddy = read("infra/Caddyfile");
  const appBlock = innerBlock(caddy, /^[ \t]*handle_response @app5xx\s*\{/m);
  const apiBlock = innerBlock(appBlock, /^[ \t]*handle @api5xx\s*\{/m);
  const jsonBranch = innerBlock(apiBlock, /^[ \t]*handle @upstreamJson\s*\{/m);

  it("gates the copy on the upstream's own JSON content type", () => {
    expect(apiBlock).toMatch(
      /^\s*@upstreamJson expression \{rp\.header\.Content-Type\} == "application\/json"\s*$/m,
    );
  });

  it("copies the upstream response instead of replacing it with a generic body", () => {
    expect(jsonBranch).toMatch(/^\s*copy_response\s*$/m);
    // No `respond` inside the JSON-preserving branch: the copied body stands.
    expect(jsonBranch).not.toMatch(/^\s*respond\s/m);
  });

  it("keeps the generic JSON fallback for a non-JSON app 5xx", () => {
    // The branch after @upstreamJson still answers JSON for an HTML boundary.
    const after = apiBlock.slice(apiBlock.indexOf("handle @upstreamJson"));
    expect(after).toMatch(/^\s*header Content-Type "application\/json"\s*$/m);
    expect(after).toContain('\\"ok\\":false');
    expect(after).toContain('\\"retry_after_s\\":5');
    expect(after).toMatch(/\\"status\\":\{rp\.status_code\}/);
  });

  it("matches the JSON branch BEFORE the generic fallback", () => {
    // Caddy evaluates handle_response sub-handlers in written order, so the
    // content-type-gated copy must precede the catch-all JSON respond.
    const jsonAt = apiBlock.indexOf("handle @upstreamJson");
    const fallbackAt = apiBlock.indexOf('header Content-Type "application/json"');
    expect(jsonAt).toBeGreaterThan(-1);
    expect(fallbackAt).toBeGreaterThan(jsonAt);
  });
});

describe("REEA-1757 D1: the copied headers are replaced, not duplicated", () => {
  const caddy = read("infra/Caddyfile");
  const appBlock = innerBlock(caddy, /^[ \t]*handle_response @app5xx\s*\{/m);
  const apiBlock = innerBlock(appBlock, /^[ \t]*handle @api5xx\s*\{/m);
  const jsonBranch = innerBlock(apiBlock, /^[ \t]*handle @upstreamJson\s*\{/m);

  it("re-asserts every public header with Caddy's deferred (write-time) form", () => {
    for (const header of SINGLE_HEADERS) {
      // `header >Name "value"` applies after copy_response, replacing the
      // copied value. A plain `header Name "value"` runs before the copy and
      // leaves the duplicate this ticket exists to remove.
      expect(jsonBranch, `@upstreamJson must defer ${header}`).toMatch(
        new RegExp(`^\\s*header >${header} "`, "m"),
      );
      expect(jsonBranch, `@upstreamJson must not plain-set ${header}`).not.toMatch(
        new RegExp(`^\\s*header ${header} "`, "m"),
      );
    }
  });

  it("still strips Server and Via from the copied response", () => {
    expect(jsonBranch).toMatch(/^\s*header -Server\s*$/m);
    expect(jsonBranch).toMatch(/^\s*header -Via\s*$/m);
  });

  it("does not touch the app's singular nonce CSP on 2xx surfaces", () => {
    // The deferred set lives only inside handle_response @app5xx; the site
    // block still leaves CSP to the app's middleware (only HSTS + -Server).
    const beforeProxy = caddy.slice(0, caddy.indexOf("reverse_proxy"));
    expect(beforeProxy).not.toMatch(/^\s*header >?Content-Security-Policy\s/m);
    expect(beforeProxy).toContain("Strict-Transport-Security");
    // The site-level `header { … }` block keeps its own `-Server` shorthand.
    expect(beforeProxy).toMatch(/^\s*-Server\s*$/m);
  });
});

describe("REEA-1757 D2: the stamp surface stays on its reason-bearing branch", () => {
  const caddy = read("infra/Caddyfile");

  it("keeps /__commit.txt out of @api5xx in both handlers", () => {
    const apiPaths = caddy.match(/^\s*@api5xx path (.+)$/gm) ?? [];
    expect(apiPaths).toHaveLength(2);
    for (const line of apiPaths) expect(line.trim()).toBe("@api5xx path /api/*");
  });

  it("keeps a reachable @stamp5xx branch with the reason body in both handlers", () => {
    const stampBranches = caddy.match(/^\s*@stamp5xx path \/__commit\.txt\s*$/gm) ?? [];
    expect(stampBranches).toHaveLength(2);
    const reasonBodies = caddy.match(/\\"reason\\":\\"upstream unavailable\\"/g) ?? [];
    expect(reasonBodies).toHaveLength(2);
    // The stamp branch must not be shadowed by the /api/* matcher: it comes
    // after a path-scoped @api5xx that cannot match /__commit.txt.
    expect(caddy).toMatch(/\\"status\\":\{rp\.status_code\}/);
    expect(caddy).toMatch(/\\"status\\":\{err\.status_code\}/);
  });
});

describe("REEA-1757 smoke step 11 measures the restored contract", () => {
  const smoke = read("scripts/smoke-check.mjs");
  const step11 = (() => {
    const start = smoke.indexOf("await step(11,");
    expect(start, "smoke-check.mjs has no step 11").toBeGreaterThan(-1);
    return smoke.slice(start, smoke.indexOf("console.log(`SMOKE PASSED"));
  })();

  it("forces the app's JSON 503 and asserts build + reason in the body", () => {
    expect(step11).toContain("/api/health?fault=1");
    expect(step11).toContain("build");
    expect(step11).toContain("reason");
  });

  it("asserts exactly ONE value for every public header", () => {
    for (const header of [
      "content-security-policy",
      "x-frame-options",
      "x-content-type-options",
      "referrer-policy",
      "cache-control",
      "strict-transport-security",
      "retry-after",
    ]) {
      expect(step11).toContain(header);
    }
    // The single-value assertion must compare the whole header value, not a
    // regex that a comma-joined duplicate would still satisfy.
    expect(step11).toMatch(/headers\.get\(name\)/);
  });

  it("keeps step 10 on the forced 5xx header set", () => {
    const start = smoke.indexOf("await step(10,");
    expect(start).toBeGreaterThan(-1);
    const body = smoke.slice(start, smoke.indexOf("await step(11,"));
    expect(body).toContain('"/__5xx"');
    expect(body).toContain('"/api/__5xx"');
  });
});
