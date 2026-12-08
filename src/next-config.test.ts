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

// REEA-1395 — the app stylesheet must leave the HTML document. REEA-1290 kept
// `inlineCss: true` and hand-copied the emitted chunk into a `<style>`, which
// meant every served document carried the ~137 KB sheet body; on the streamed
// results route it appeared three times and the deterministic fixture measured
// 670,290 B against a 640,000 B budget. REEA-1395 externalises the sheet:
// `inlineCss: false` emits a content-hashed `/_next/static/chunks/<hash>.css`
// `<link>` that the box serves `immutable`. Pin the delivery shape and the
// import wiring, because a layout import would emit globals BEFORE surfaces.css
// and flip three surfaces/globals selectors (`.rc-variant.is-selected` color,
// `.rc-pulse` background/border, `.rc-variant-input` geometry) that the
// pre-1395 document resolved with globals last. Neither regression is visible
// to a build or a screenshot.
describe("REEA-1395 external stylesheet delivery", () => {
  const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const read = (rel: string) => readFileSync(path.join(repoRoot, rel), "utf8");
  // Match an actual `import "…css"` statement, not a prose mention in a
  // comment; position pins the emitted <link> order.
  const importAt = (src: string, file: string) => {
    const match = new RegExp(`^import\\s+["'][^"']*${file.replace(/\./g, "\\.")}["']`, "m").exec(src);
    return match ? match.index : -1;
  };

  it("disables inlineCss so the sheet is a <link>, not a <style> body", () => {
    expect(nextConfig.experimental?.inlineCss).toBe(false);
  });

  it("does not import globals.css in the root layout (cascade order)", () => {
    const layout = read("src/app/layout.tsx");
    expect(importAt(layout, "globals.css")).toBe(-1);
    expect(layout).not.toContain("servedStylesheetCss()");
  });

  it("every paintable route entry imports the app sheet", () => {
    const entries = [
      "src/app/page.tsx",
      "src/app/results/page.tsx",
      "src/app/results/loading.tsx",
      "src/app/search/page.tsx",
      "src/app/product/[productId]/page.tsx",
      "src/app/product/loading.tsx",
      "src/app/product/error.tsx",
      "src/app/c/[slug]/page.tsx",
      "src/app/about/page.tsx",
      "src/app/privacy/page.tsx",
      "src/app/contact/page.tsx",
      "src/app/error.tsx",
      "src/app/not-found.tsx",
    ];
    for (const entry of entries) {
      expect(importAt(read(entry), "globals.css"), `${entry} must import globals.css`).toBeGreaterThan(-1);
    }
  });

  it("imports globals.css AFTER surfaces.css on surface routes", () => {
    // The emitted link order follows the import order; globals must stay last so
    // the cascade matches the pre-1395 document (surfaces < globals).
    const surfaceRoutes = [
      // The rebuilt home and category pages ship globals.css only
      // (REEA-1796, REEA-1799), and the catalog PDP matches no surfaces.css
      // rule (CSS coverage of the served page: 69 B of 51 KB), so it ships
      // globals.css alone too; those assertions live in
      // reea1286-css-split.test.ts.
      "src/app/product/loading.tsx",
      "src/app/about/page.tsx",
      "src/app/privacy/page.tsx",
      "src/app/contact/page.tsx",
    ];
    for (const route of surfaceRoutes) {
      const src = read(route);
      const surfacesAt = importAt(src, "surfaces.css");
      const globalsAt = importAt(src, "globals.css");
      expect(surfacesAt, `${route} must import surfaces.css`).toBeGreaterThan(-1);
      expect(globalsAt, `${route} must import globals.css`).toBeGreaterThan(surfacesAt);
    }
  });

  it("keeps the compiled stylesheet in the build graph via the 404 page", () => {
    expect(importAt(read("src/app/not-found.tsx"), "globals.css")).toBeGreaterThan(-1);
  });
});
