import { existsSync } from "node:fs";
import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeHeadless, headlessHtml } from "@/lib/retailers/headless";
import { resolvePoliteness } from "@/lib/retailers/politeness";

/**
 * REEA-1876 — headed mode must survive a browser recycle.
 *
 * The old closeHeadless killed Xvfb but left DISPLAY=":99" set, so the next
 * launch skipped ensureDisplay and Chromium died with "Missing X server" until
 * the worker restarted. This drives the real module through three
 * launch/recycle cycles against a local page (no retailer traffic), and
 * asserts the X socket is still there after each close.
 */
const HEADED_ENV = "REEMCO_HEADLESS_HEADED";
const XVFB_BIN = "/usr/bin/Xvfb";
const DISPLAY = ":99";
const SOCKET = "/tmp/.X11-unix/X99";

describe.skipIf(!existsSync(XVFB_BIN))("headed browser recycles", () => {
  let url = "";
  let server: ReturnType<typeof createServer> | null = null;

  beforeAll(async () => {
    process.env[HEADED_ENV] = "1";
    server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "text/html" });
      response.end(
        `<!doctype html><html><head><title>recycle test</title></head><body><h1>ok</h1><p>${"x".repeat(9000)}</p></body></html>`,
      );
    });
    await new Promise<void>((resolve) => server?.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    url = `http://127.0.0.1:${(address as { port: number }).port}/`;
  });

  afterAll(async () => {
    await closeHeadless().catch(() => {});
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    delete process.env[HEADED_ENV];
    delete process.env.DISPLAY;
  });

  it("launches again after each of three recycles", async () => {
    const politeness = resolvePoliteness({ requestsPerMinute: 600, minGapMs: 0 });
    for (let cycle = 1; cycle <= 3; cycle += 1) {
      const page = await headlessHtml(url, politeness, { store: `recycle-${cycle}` });
      expect(page.status).toBe(200);
      expect(page.html).toContain("recycle test");
      expect(process.env.DISPLAY).toBe(DISPLAY);
      expect(existsSync(SOCKET)).toBe(true);
      await closeHeadless();
      expect(existsSync(SOCKET)).toBe(true);
      expect(process.env.DISPLAY).toBe(DISPLAY);
    }
  }, 180_000);
});
