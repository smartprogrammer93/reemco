import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * REEA-1896 — the offline service worker's cache must rotate with the build.
 * Its version used to be the literal "v1", so the design and brand art stayed
 * in the old cache forever and updated art never reached a returning visitor.
 */
const sw = readFileSync(join(process.cwd(), "public", "sw.js"), "utf8");
const dockerfile = readFileSync(join(process.cwd(), "infra", "Dockerfile"), "utf8");

describe("service worker cache versioning", () => {
  it("names its caches by the deployed build sha, not a literal version", () => {
    expect(sw).toContain('const VERSION = "__REEMCO_BUILD_SHA__"');
    expect(sw).toContain("rc-shell-${VERSION}");
    expect(sw).not.toContain('const VERSION = "v1"');
  });

  it("deletes every older rc- cache on activate", () => {
    expect(sw).toContain('key.startsWith("rc-")');
    expect(sw).toContain("!current.has(key)");
    expect(sw).toContain("caches.delete");
    // The current caches survive the cleanup.
    expect(sw).toContain("const current = new Set([SHELL, PAGES, LAST])");
  });

  it("is stamped with the deployed commit by the image build", () => {
    expect(dockerfile).toContain("node scripts/stamp-sw.mjs");
    const before = dockerfile.indexOf("node scripts/stamp-sw.mjs");
    expect(before).toBeGreaterThan(-1);
    expect(before).toBeLessThan(dockerfile.indexOf("npm run build"));
  });

  it("replaces the placeholder with the commit and is idempotent", () => {
    const dir = mkdtempSync(join(tmpdir(), "stamp-sw-"));
    try {
      mkdirSync(join(dir, "public"), { recursive: true });
      writeFileSync(join(dir, "public", "sw.js"), sw);
      const sha = "0123456789abcdef0123456789abcdef01234567";
      const run = (commit: string) =>
        execFileSync(process.execPath, [join(process.cwd(), "scripts", "stamp-sw.mjs")], {
          cwd: dir,
          env: { ...process.env, REEMCO_COMMIT: commit, VERCEL_GIT_COMMIT_SHA: "" },
          encoding: "utf8",
        });
      expect(run(sha)).toContain(sha);
      const stamped = readFileSync(join(dir, "public", "sw.js"), "utf8");
      expect(stamped).toContain(`const VERSION = "${sha}"`);
      expect(stamped).not.toContain("__REEMCO_BUILD_SHA__");
      // A second run leaves the already-stamped file alone.
      expect(run(sha)).toContain("already stamped");
      expect(readFileSync(join(dir, "public", "sw.js"), "utf8")).toBe(stamped);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps the offline fallback and never caches live prices", () => {
    expect(sw).toContain("LAST_RESULTS_KEY");
    expect(sw).toContain('url.pathname.startsWith("/api/")');
    expect(sw).toContain("/offline");
  });

  it("never swaps a live worker and holds its own cache writes open", () => {
    // A deploy that activates a new worker while a page streams through the old
    // one cancels the body (Firefox: React #412 "Connection closed").
    expect(sw).not.toContain("self.skipWaiting()");
    expect(sw).not.toContain("self.clients.claim()");
    // cache.put reads the whole body; it must run under waitUntil so the worker
    // stays alive for it, without delaying the page that is being served.
    expect(sw).toContain("event.waitUntil(keepPage(");
    expect(sw).toContain("event.respondWith(pageFromNetwork(request, url, event))");
  });
});
