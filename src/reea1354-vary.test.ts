/**
 * REEA-1354 — cache-key confusion on the REEA-1321 Arabic prefix.
 *
 * The served /ar/results and /ar/search responses carry the same public
 * s-maxage window as their bare twins and the same Accept-Language-driven
 * market chain (?c= → rc_market → region hint), but Next 16's app-router
 * response overwrites the app's declared Vary on this runtime. The edge
 * (infra/Caddyfile) re-asserts it, so the edge matcher list and the app's
 * RESULTS_PATH_SOURCES must never drift apart. This test makes that sync
 * mechanical instead of comment-only; scripts/smoke-check.mjs step 8 is the
 * on-the-wire regression test.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { RESULTS_PATH_SOURCES, sharedWindowHeaders } from "./proxy";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(path.join(repoRoot, p), "utf8");

describe("REEA-1354 edge Vary covers every results address", () => {
  const caddy = read("infra/Caddyfile");
  const smoke = read("scripts/smoke-check.mjs");

  it("re-asserts the sharedWindowHeaders() Vary on every RESULTS_PATH_SOURCES address", () => {
    const { Vary } = sharedWindowHeaders();
    // The `header` directive takes exactly one matcher token; the four
    // addresses ride one named path matcher. A multi-token matcher list like
    // `header /results* /ar/results* … Vary` is silently parsed by Caddy 2.11
    // as a header replacement (verified with `caddy adapt`), so assert the
    // named form is the one that shipped.
    const matcher = /^\s*@resultsVary\s+path\s+(.+)$/m.exec(caddy);
    expect(matcher, "Caddyfile has no @resultsVary path matcher").not.toBeNull();
    const paths = (matcher?.[1] ?? "").trim().split(/\s+/);
    for (const source of RESULTS_PATH_SOURCES) {
      expect(paths, `edge matcher misses ${source}*`).toContain(`${source}*`);
    }
    expect(caddy).toContain(`header @resultsVary Vary "${Vary}"`);
  });

  it("does not fall back to the unsupported multi-matcher header form", () => {
    expect(caddy).not.toMatch(/^\s*header\s+\/\S+\s+\/\S+/m);
  });

  it("smoke step 8 asserts the Arabic results addresses on the wire", () => {
    const step8 = smoke.slice(smoke.indexOf("await step(8,"));
    const body = step8.slice(0, step8.indexOf("await step(9,"));
    expect(body).toContain('"/ar/results"');
    expect(body).toContain('"/ar/search"');
    expect(body).toMatch(/accept-language/i);
  });
});
