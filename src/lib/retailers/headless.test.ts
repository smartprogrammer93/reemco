import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProxyAgent } from "undici";
import { describe, expect, it } from "vitest";
import {
  BROWSER_HINTS,
  BROWSER_UA,
  browserIdentity,
  isBlockedPage,
  kwEgressProxy,
  usesKwEgress,
  waitForDomSelector,
  writeFontsConf,
} from "@/lib/retailers/headless";
import { KW_EGRESS_ENV, egressAgent, egressFetch } from "@/lib/retailers/egress";
import { createPoliteFetcher } from "@/lib/retailers/polite-fetch";
import { registeredSources, sourceFor } from "@/lib/retailers/registry";
import { resolvePoliteness } from "@/lib/retailers/politeness";

/** The Cloudflare managed-challenge shell the box received on every Home Centre attempt. */
const CHALLENGE_FIXTURE = `<!DOCTYPE html><html lang="en-US"><head><title>Just a moment...</title>
<meta http-equiv="Content-Type" content="text/html; charset=UTF-8"><meta name="robots" content="noindex,nofollow">
</head><body><div class="main-wrapper"><h1>www.homecentre.com</h1>
<p>Performing security verification</p><p>This website uses a security service to protect against malicious bots.</p>
</div></body></html>`;

/** The real category sitemap the browser returned through the Kuwait egress. */
const SITEMAP_FIXTURE = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://www.homecentre.com/kw/en/c/kids-beddingandwindows-bedding-comforters</loc></url>
  <url><loc>https://www.homecentre.com/kw/en/c/kids-beddingandwindows-bedding-filledcushionsandcovers</loc></url>
</urlset>`;

/** The real product page the browser returned (trimmed to its schema.org record). */
const PRODUCT_FIXTURE = `<!DOCTYPE html><html lang="en" dir="ltr"><head>
<title>Shop Alex Construction Trucks Cotton Printed 4-Piece Single Comforter Online | Homecentre Kuwait</title>
<script type="application/ld+json">{"@type":"Product","name":"Alex Construction Trucks Comforter","offers":{"price":"17.900","priceCurrency":"KWD"}}</script>
</head><body><div id="details-price">KWD 17.90</div></body></html>`;

describe("browser identity", () => {
  it("matches the Chromium that is actually running", () => {
    const identity = browserIdentity("149.0.7827.0");
    expect(identity.userAgent).toContain("Chrome/149.0.7827.0");
    expect(identity.userAgent).not.toContain("HeadlessChrome");
    expect(identity.hints["sec-ch-ua"]).toContain('v="149"');
    const brands = identity.metadata.brands as { brand: string; version: string }[];
    expect(brands.map((brand) => brand.brand)).toContain("Google Chrome");
    expect(brands.filter((brand) => brand.brand !== "Not)A;Brand").every((brand) => brand.version === "149")).toBe(true);
    expect(identity.metadata.platform).toBe("Windows");
  });

  it("does not lie about the major version when the build moves", () => {
    const identity = browserIdentity("156.0.8078.129");
    expect(identity.userAgent).toContain("Chrome/156.0.8078.129");
    expect(identity.hints["sec-ch-ua"]).toContain('v="156"');
  });

  it("keeps the exported constants consistent with the pinned build", () => {
    expect(BROWSER_UA).toContain("Chrome/149");
    expect(BROWSER_HINTS["sec-ch-ua"]).toContain('v="149"');
    expect(BROWSER_HINTS["sec-ch-ua-platform"]).toBe('"Windows"');
  });
});

describe("fonts.conf repair", () => {
  it("replaces the package's Lambda-only paths with the real ones", () => {
    const dir = mkdtempSync(join(tmpdir(), "reemco-fonts-"));
    try {
      writeFontsConf(dir);
      const body = readFileSync(join(dir, "fonts.conf"), "utf8");
      expect(body).toContain('include ignore_missing="yes">/etc/fonts/fonts.conf');
      expect(body).toContain(`<dir>${join(dir, "fonts")}</dir>`);
      expect(body).not.toContain("/var/task");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("block-page fixtures", () => {
  it("recognises the Cloudflare challenge shell", () => {
    expect(isBlockedPage(CHALLENGE_FIXTURE)).toBe(true);
    expect(isBlockedPage("")).toBe(true);
  });

  it("does not mistake the real sitemap or product page for a block", () => {
    expect(isBlockedPage(SITEMAP_FIXTURE)).toBe(false);
    expect(isBlockedPage(PRODUCT_FIXTURE)).toBe(false);
  });
});

describe("listing readiness selector", () => {
  type ListingPage = Parameters<typeof waitForDomSelector>[0];

  it("answers as soon as the listing marker is in the DOM", async () => {
    const answers = [false, false, true];
    const fake = {
      evaluate: async () => answers.shift() ?? true,
    } as unknown as ListingPage;
    await expect(waitForDomSelector(fake, '[data-qa="card"]', 5_000)).resolves.toBe(true);
    expect(answers.length).toBe(0);
  });

  it("gives up after the budget and reports that the marker never appeared", async () => {
    const fake = {
      evaluate: async () => false,
    } as unknown as ListingPage;
    await expect(waitForDomSelector(fake, '[data-qa="card"]', 30)).resolves.toBe(false);
  });
});

describe("Kuwait egress opt-in", () => {
  const env: Record<string, string | undefined> = { [KW_EGRESS_ENV]: "http://10.9.0.1:3128" };

  it("gives the proxy only to a source that opted in", () => {
    expect(egressAgent(undefined, env)).toBeNull();
    expect(egressAgent("kw", env)).toBeInstanceOf(ProxyAgent);
    expect(usesKwEgress({ egress: "kw" })).toBe(true);
    expect(usesKwEgress({})).toBe(false);
  });

  it("names the failure when the proxy address is missing", () => {
    expect(() => kwEgressProxy({})).toThrow(/kw egress unreachable: REEMCO_KW_EGRESS_PROXY is not set/);
    expect(() => egressAgent("kw", {})).toThrow(/kw egress unreachable/);
    expect(() => createPoliteFetcher({ politeness: resolvePoliteness(), egress: "kw" })).toThrow(
      /kw egress unreachable/,
    );
  });

  it("keeps a caller abort as an abort, not a dead tunnel", async () => {
    const agent = new ProxyAgent("http://127.0.0.1:9");
    try {
      const controller = new AbortController();
      controller.abort();
      await expect(
        egressFetch("https://example.test/x", { signal: controller.signal }, agent),
      ).rejects.toMatchObject({ name: "AbortError" });
    } finally {
      await agent.close();
    }
  });

  it("never hands the proxy to a store that did not opt in", async () => {
    const seen: string[] = [];
    const fetcher = createPoliteFetcher({
      politeness: resolvePoliteness({ requestsPerMinute: 60, minGapMs: 0 }),
      fetchImpl: async (url) => {
        seen.push(url);
        return new Response("ok", { status: 200, headers: { "content-type": "text/plain" } });
      },
    });
    await fetcher.fetch("https://example.test/page");
    expect(seen).toContain("https://example.test/page");
  });

  it("lists exactly the stores the egress map marks as blocked from the box", () => {
    const optedIn = registeredSources()
      .filter((source) => source.egress === "kw")
      .map((source) => source.slug)
      .sort();
    expect(optedIn).toEqual([
      "ace-hardware",
      "almutawa",
      "boutiqaat",
      "home-centre",
      "next-store",
      "noon-kw",
      "sephora-kw",
      "zain-kw",
    ]);
    // Alpha Store's 2026-12-10 403 was its CDN's crawler-user-agent rule, not
    // the box's address: with the browser UA the Store API answers 200 direct,
    // so the lane needs no proxy. Its photos stay direct.
    expect(sourceFor("alpha-store")?.egress).toBeUndefined();
    expect(sourceFor("alpha-store")?.imageEgress).toBe("direct");
  });
});
