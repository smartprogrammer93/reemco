import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";

// REEA-1084 (F7a) — info disclosure: Next sends `X-Powered-By: Next.js` on every
// response by default. It does not leak a version and has no exploit path, but
// it hands an attacker the framework for free, which is exactly the kind of
// cheap fingerprinting this hardening pass removes. The fix is one config key;
// the regression risk is that a future config rewrite drops it silently (the
// header is invisible in the UI and no browser test would notice), so pin the
// resolved config value AND the two wire-level gates that assert it.
//
// On 682f3db (the pre-fix deployed tag) `poweredByHeader` is absent, i.e.
// `undefined` — this suite fails there, which is the regression test.
describe("REEA-1084 X-Powered-By suppression", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const read = (rel: string) => readFileSync(path.join(repoRoot, rel), "utf8");

  it("disables the framework banner in next.config.ts", () => {
    expect(nextConfig.poweredByHeader).toBe(false);
  });

  it("gates the served header on the host with verify.sh", () => {
    const verify = read("infra/scripts/verify.sh");
    // Blocking, not advisory: `fail` exits non-zero and deploy.sh treats a
    // failed verify as a failed deploy (auto-rollback).
    expect(verify).toContain(
      'printf \'%s\\n\' "$HEADERS" | grep -iq "^x-powered-by:" && fail "X-Powered-By leaked"',
    );
    // The assertion must sit inside step 2 (security headers), not in a block
    // that is skipped when docker is unavailable.
    const step2 = verify.indexOf("# 2. Security headers.");
    const step3 = verify.indexOf("# 3. Health through the proxy");
    expect(step2).toBeGreaterThan(-1);
    expect(step3).toBeGreaterThan(step2);
    const block = verify.slice(step2, step3);
    expect(block).toContain("x-powered-by");
  });

  it("gates the public surface in the self-hosted deploy workflow", () => {
    const workflow = read(".github/workflows/deploy-selfhosted.yml");
    const start = workflow.indexOf("name: Verify public surface");
    const end = workflow.indexOf("name: Funnel smoke check", start);
    expect(start).toBeGreaterThan(-1);
    const step = start === -1 ? "" : workflow.slice(start, end);
    expect(step).toContain("x-powered-by");
    expect(step).toContain("exit 1");
  });
});

// REEA-1290 — `experimental.inlineCss` (REEA-1275) made Next ship the same
// ~104 KB route stylesheet three times per results document: the hoisted
// `<style>` plus two RSC text chunks (the dynamic route streams a shell and a
// page render, and React re-emits the `precedence` style resource in each
// render root). Measured on the served head a62b750: 541,269 B document, of
// which 104,361 B × 3 was that one stylesheet. Delivering it as an external
// <link> deduped it to one copy but this box pays a ~1 s TTFB floor per
// request, so first-card p75 moved from 1819 ms to 2302 ms (544e97f) — the
// request costs more than the copies save.
//
// The fix keeps `inlineCss` for the next/font CSS but renders the app
// stylesheet once as a plain <style> (no `precedence`, so not a resource) via
// src/lib/served-stylesheet.ts. That is one document copy instead of three and
// no render-blocking request. The build graph keeps the compiled chunk through
// src/app/not-found.tsx, because the layout no longer imports it (a layout
// import would put the resource back). Pin all three halves: dropping any one
// silently restores the triplication or ships an unstyled document, and
// neither is visible to a build or a screenshot.
describe("REEA-1290 one stylesheet copy per document", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const read = (rel: string) => readFileSync(path.join(repoRoot, rel), "utf8");

  it("keeps inlineCss for the font CSS and renders the app sheet once", () => {
    expect(nextConfig.experimental?.inlineCss).toBe(true);
    const layout = read("src/app/layout.tsx");
    // A layout import re-creates the `precedence` resource Next duplicates per
    // render root; the plain style element is the single document copy.
    expect(layout).not.toContain('import "./globals.css"');
    expect(layout).toContain("servedStylesheetCss()");
  });

  it("keeps the compiled stylesheet in the build graph via the 404 page", () => {
    expect(read("src/app/not-found.tsx")).toContain('import "./globals.css"');
  });
});
