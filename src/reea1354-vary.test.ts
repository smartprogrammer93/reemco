/**
 * REEA-1354 / REEA-1499 / REEA-1547 — cache-key confusion on the crawl-shelf
 * addresses.
 *
 * The served shelf responses carry the same public s-maxage window as their
 * bare twins and the same Accept-Language-driven locale chain, but Next 16's
 * app-router response overwrites the app's declared Vary on this runtime. The
 * edge (infra/Caddyfile) re-asserts it, so the edge matcher list and the app's
 * shelf path sources must never drift apart. This test makes that sync
 * mechanical instead of comment-only; scripts/smoke-check.mjs step 8 is the
 * on-the-wire regression test for the results addresses.
 *
 * REEA-1547 — the shelf document also varies on the rc_locale/rc_theme cookies
 * (lang/dir and data-theme), so the edge key must carry Cookie, and the edge
 * must collapse the renderer's duplicate Vary line into one.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  CRAWL_SHELF_CATEGORY_PATH_SOURCES,
  CRAWL_SHELF_CORE_PATH_SOURCES,
  CRAWL_SHELF_PRODUCT_PATH_SOURCES,
} from "./lib/crawl-shelf";
import { RESULTS_PATH_SOURCES, sharedWindowHeaders } from "./proxy";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (p: string) => readFileSync(path.join(repoRoot, p), "utf8");

/** Every app-declared shelf source, in the shape the edge matcher must cover. */
const SHELF_SOURCES = [
  ...CRAWL_SHELF_CORE_PATH_SOURCES,
  ...CRAWL_SHELF_PRODUCT_PATH_SOURCES,
  ...CRAWL_SHELF_CATEGORY_PATH_SOURCES,
  ...RESULTS_PATH_SOURCES,
];

/** Caddy's `path` matcher glob form for a Next `source` pattern. */
function edgePathCovers(edgePaths: readonly string[], source: string): boolean {
  const candidates = new Set([source, `${source}*`]);
  // Next 16 spells a wildcard suffix `/:path*`; Caddy spells it `*`.
  if (source.endsWith("/:path*")) candidates.add(`${source.slice(0, -7)}*`);
  return [...candidates].some((candidate) => edgePaths.includes(candidate));
}

describe("REEA-1354/1499 edge Vary covers every crawl-shelf address", () => {
  const caddy = read("infra/Caddyfile");
  const smoke = read("scripts/smoke-check.mjs");

  it("re-asserts the shelf Vary on every declared shelf address", () => {
    const { Vary } = sharedWindowHeaders();
    // The `header` directive takes exactly one matcher token; every address
    // rides one named path matcher. A multi-token matcher list like
    // `header /results* /ar/results* … Vary` is silently parsed by Caddy 2.11
    // as a header replacement (verified with `caddy adapt`), so assert the
    // named form is the one that shipped.
    const matcher = /^\s*@crawlShelfVary\s+path\s+(.+)$/m.exec(caddy);
    expect(matcher, "Caddyfile has no @crawlShelfVary path matcher").not.toBeNull();
    const edgePaths = (matcher?.[1] ?? "").trim().split(/\s+/);
    for (const source of SHELF_SOURCES) {
      expect(edgePathCovers(edgePaths, source), `edge matcher misses ${source}`).toBe(true);
    }
    expect(caddy).toContain(`header @crawlShelfVary >Vary "${Vary}"`);
    // REEA-1547 — rc_locale/rc_theme change the bytes, so Cookie is in the key.
    expect(Vary.split(",").map((term) => term.trim())).toContain("Cookie");
  });

  it("collapses the renderer's duplicate Vary into ONE edge line", () => {
    // REEA-1547 — reverse_proxy APPENDS the upstream framework Vary line after
    // an immediate `header` set, so the served response carried two lines. The
    // `>` prefix sets the field with `defer`, which Caddy applies when the
    // response is written (after the proxy copies upstream), so the served
    // response carries exactly one complete line. Pinned by `caddy adapt` and a
    // local Caddy run; header_down is matcher-less and cannot do this per-path.
    const { Vary } = sharedWindowHeaders();
    expect(caddy).toMatch(/^\s*header @crawlShelfVary >Vary /m);
    expect(caddy).toContain(`header @crawlShelfVary >Vary "${Vary}"`);
    expect(caddy).not.toMatch(/^\s*header_down\s+[+-]?Vary\s/m);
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
    // REEA-1547 — the deploy gate must catch a served Vary that drops Cookie.
    expect(body).toMatch(/cookie/i);
  });
});
