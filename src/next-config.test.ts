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
// page render, and React re-emits the style resource per render root). Measured
// on the served head a62b750: 541,269 B document of which 104,361 B × 3 was
// that one stylesheet. Turning the flag off delivers one cacheable
// `<link rel="stylesheet">` and zero RSC copies (209,852 B document on the
// identical tree). Pin the flag so a future config rewrite cannot silently
// re-introduce the triplication — the defect is invisible to a build or a
// screenshot, only to the served document.
describe("REEA-1290 one stylesheet copy per document", () => {
  it("delivers the route CSS as one external link, not an inline resource", () => {
    expect(nextConfig.experimental?.inlineCss).toBe(false);
  });
});
