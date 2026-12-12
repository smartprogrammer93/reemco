/**
 * The shared browser tier for storefronts that answer plain clients with a
 * bot-protection challenge.
 *
 * The plan's source order puts a browser last, so only ingesters that declare
 * `sourceKind: "headless"` (or that opt into a clearance cookie) use this
 * module. It is one module for every source: a single Chromium per process,
 * one persistent context per store, and a per-store proxy only when the source
 * opts into the Kuwait egress (`egress: "kw"`). A source that does not opt in
 * never sees the proxy.
 *
 * Hardening, in order of what the edges actually check:
 *   - a user agent and `Sec-CH-UA` client hints that match the Chromium that is
 *     really running, set through CDP so `navigator.userAgentData` agrees;
 *   - automation signals hidden consistently (webdriver, languages, plugins,
 *     chrome), not just `navigator.webdriver`;
 *   - a persistent per-store context, so cookies and clearance survive between
 *     sweeps instead of being earned again on every run;
 *   - headed mode under Xvfb when `REEMCO_HEADLESS_HEADED=1`, for edges that
 *     flag headless;
 *   - a challenge shell is re-navigated once with the clearance cookie the
 *     browser earned, instead of reading the shell as the page.
 *
 * The container must carry fontconfig and fonts: without them Skia aborts with
 * `SkFontMgr_FontConfigInterface.cpp: Not implemented` (SIGTRAP) and the
 * browser dies at `page.content`. `infra/Dockerfile` installs them; this module
 * also rewrites the Chromium package's Lambda-only fonts.conf so fontconfig
 * sees the extracted fonts and the image's system fonts.
 */
import { accessSync, constants, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawn, type ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { KW_EGRESS_ENV, kwEgressProxy } from "@/lib/retailers/egress";
import type { PolitenessConfig } from "@/lib/retailers/types";

export { KW_EGRESS_ENV, kwEgressProxy };

/** The Chromium build the image pins (`@sparticuz/chromium`). */
const PINNED_CHROMIUM_MAJOR = "149";
/**
 * The browser identity this tier presents. It is derived from the Chromium that
 * actually runs (see `browserIdentity`), and these constants name the pinned
 * build so a source that replays the clearance cookie on plain fetches sends the
 * SAME user agent and client hints the cookie is bound to.
 */
export const BROWSER_UA = `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${PINNED_CHROMIUM_MAJOR}.0.0.0 Safari/537.36`;
export const BROWSER_HINTS: Record<string, string> = {
  "accept-language": "en-US,en;q=0.9",
  "sec-ch-ua": `"Chromium";v="${PINNED_CHROMIUM_MAJOR}", "Not)A;Brand";v="24", "Google Chrome";v="${PINNED_CHROMIUM_MAJOR}"`,
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
};
const BLOCK_MARKERS =
  /Just a moment|Attention Required|Sorry, you have been blocked|cf-error-details|Enable JavaScript and cookies/i;
const HEADLESS_TMPDIR_ENV = "REEMCO_HEADLESS_TMPDIR";
const HEADLESS_STATE_ENV = "REEMCO_HEADLESS_STATE_DIR";
const HEADLESS_HEADED_ENV = "REEMCO_HEADLESS_HEADED";
/** The ingest service mounts `/tmp` as a noexec tmpfs; the ingest volume is executable. */
const HEADLESS_TMP_CANDIDATES = ["/data/ingest/tmp"];
const DEFAULT_STATE_DIR = "/data/ingest/headless";
const MAX_NAVIGATIONS = 40;
const NAVIGATION_TIMEOUT_MS = 20_000;
/** A heavy PLP through a 2 MB/s egress needs longer than a DOMContentLoaded deadline. */
const SETTLE_BUDGET_MS = 45_000;
/** A challenge shell is not the page; give up on it quickly and re-navigate. */
const SHELL_GIVE_UP_MS = 8_000;

export interface HeadlessPage {
  status: number;
  html: string;
  finalUrl: string;
  /**
   * The cookies the page earned (e.g. Cloudflare's `cf_clearance`), as a
   * `Cookie` request header. A source whose edge challenges plain clients can
   * solve the challenge once here and then ride the same cookie on the cheap
   * plain fetches instead of paying a browser navigation per page.
   */
  cookie?: string;
}

export interface HeadlessOptions {
  /** The store's slug, so its cookies and clearance persist between sweeps. */
  store?: string;
  /** The store opts into the Kuwait egress; the browser gets a proxied context. */
  egress?: "kw";
  /**
   * A schema.org type to wait for before the document is read. A Next.js page
   * streams its JSON-LD near the end of a multi-MB body, so a settle that only
   * checks the document length reads a partial DOM with no record. Bounded by
   * the same settle budget; a page that never carries one is still returned.
   */
  waitForJsonLdType?: string;
  /**
   * A selector that marks the source's own content, e.g. a listing card. The
   * document is read only once it is in the DOM. `settle` returns as soon as
   * the body is past 8 KB and is not a challenge shell, which for a store that
   * streams a 1.2 MB listing hands back the head with no cards in it. Bounded
   * by the settle budget; a page that never carries one is still returned, so
   * the source decides what an empty read means.
   */
  waitForSelector?: string;
  /**
   * The store's own page origin, when the caller has one. A photo fetched from
   * a blank page carries `Origin: null`, which a bot-scored CDN may stall or
   * challenge; the same fetch from a page on the store's own origin is the
   * request its own gallery makes, and it answers with CORS.
   */
  baseUrl?: string;
  /**
   * The worker's abort signal (shutdown, or a stalled-sweep watchdog). A
   * navigation that hangs is closed and the call rejects, so a browser-tier
   * lane ends with the sweep instead of holding a worker slot past its budget.
   */
  signal?: AbortSignal;
}

type BrowserLike = {
  version(): string;
  newContext(options: Record<string, unknown>): Promise<ContextLike>;
  close(): Promise<void>;
  on?(event: string, handler: () => void): void;
};

type ContextLike = {
  newPage(): Promise<PageLike>;
  addInitScript(script: () => void): Promise<void>;
  cookies(): Promise<{ name: string; value: string; domain: string }[]>;
  clearCookies?(): Promise<void>;
  storageState(options: { path: string }): Promise<unknown>;
  newCDPSession(page: PageLike): Promise<CdpSession>;
  close(): Promise<void>;
};

type CdpSession = { send(method: string, params?: Record<string, unknown>): Promise<unknown> };

type PageResponse = {
  status(): number;
  headers(): Record<string, string>;
  body(): Promise<Buffer>;
  url?(): string;
};

type PageLike = {
  goto(url: string, options: Record<string, unknown>): Promise<PageResponse | null>;
  title(): Promise<string>;
  content(): Promise<string>;
  url(): string;
  on?(event: string, handler: (response: PageResponse) => void): void;
  waitForResponse?(predicate: (response: PageResponse) => boolean): Promise<PageResponse>;
  evaluate<T>(script: (arg?: string) => T | Promise<T>, arg?: string): Promise<T>;
  close(): Promise<void>;
};

export interface BrowserIdentity {
  userAgent: string;
  hints: Record<string, string>;
  metadata: Record<string, unknown>;
}

interface StoreBrowser {
  browser: BrowserLike;
  context: ContextLike;
  statePath: string | null;
  /** True when this context was created from a persisted cookie jar. */
  usedState: boolean;
  identity: BrowserIdentity;
}

let launch: Promise<{ browser: BrowserLike } | null> | null = null;
let lastStart = 0;
let queue: Promise<unknown> = Promise.resolve();
let lastLaunchError = "";
let resolvedTempDir = "";
let navigationsSinceRecycle = 0;
let argSetIndex = 0;
const MAX_ARG_SETS = 2;
const contexts = new Map<string, Promise<StoreBrowser | null>>();
let xvfb: ChildProcess | null = null;
const XVFB_DISPLAY = ":99";
const XVFB_SOCKET_TIMEOUT_MS = 5_000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** A navigation stopped by the worker's abort signal, not a store failure. */
function abortError(message = "headless request aborted"): Error {
  const error = new Error(message);
  error.name = "AbortError";
  return error;
}

/** The politeness gap, abortable so a stop does not wait out the spacing. */
async function sleepWithSignal(ms: number, signal?: AbortSignal): Promise<void> {
  if (!signal) return sleep(ms);
  if (signal.aborted) throw abortError();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

/** True only for a source that opted into the Kuwait egress. */
export function usesKwEgress(source: { egress?: "kw" }): boolean {
  return source.egress === "kw";
}

/** The identity the running Chromium should present, derived from its version. */
export function browserIdentity(version: string): BrowserIdentity {
  const major = version.split(".")[0] || PINNED_CHROMIUM_MAJOR;
  const brands = [
    { brand: "Google Chrome", version: major },
    { brand: "Chromium", version: major },
    { brand: "Not)A;Brand", version: "24" },
  ];
  const fullVersion = version.includes(".") ? version : `${major}.0.0.0`;
  return {
    userAgent: `Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${fullVersion} Safari/537.36`,
    hints: {
      "accept-language": "en-US,en;q=0.9",
      "sec-ch-ua": `"Google Chrome";v="${major}", "Chromium";v="${major}", "Not)A;Brand";v="24"`,
      "sec-ch-ua-mobile": "?0",
      "sec-ch-ua-platform": '"Windows"',
    },
    metadata: {
      brands,
      fullVersionList: [
        { brand: "Google Chrome", version: fullVersion },
        { brand: "Chromium", version: fullVersion },
        { brand: "Not)A;Brand", version: "24.0.0.0" },
      ],
      fullVersion,
      platform: "Windows",
      platformVersion: "10.0.0",
      architecture: "x86",
      model: "",
      mobile: false,
      bitness: "64",
      wow64: false,
    },
  };
}

function isWritableDir(path: string): boolean {
  try {
    mkdirSync(path, { recursive: true });
    accessSync(path, constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Pick a writable, executable scratch dir for the extracted Chromium binary.
 * The ingest service runs read-only with `/tmp` as a noexec tmpfs, so
 * `@sparticuz/chromium`'s default `/tmp/chromium` cannot be executed there;
 * `/data/ingest` is the ingest volume and is executable.
 */
function prepareTempDir(): string {
  if (resolvedTempDir) return resolvedTempDir;
  const configured = process.env[HEADLESS_TMPDIR_ENV]?.trim();
  const candidates = [configured, ...HEADLESS_TMP_CANDIDATES].filter(
    (value): value is string => typeof value === "string" && value.length > 0,
  );
  for (const candidate of candidates) {
    if (!isWritableDir(candidate)) continue;
    resolvedTempDir = candidate;
    process.env.TMPDIR = candidate;
    return candidate;
  }
  resolvedTempDir = tmpdir();
  return resolvedTempDir;
}

/**
 * Rewrite the package's Lambda-only fonts.conf. It lists `/var/task/fonts` and
 * `/tmp/fonts`, which do not exist on our ingest volume, so fontconfig resolves
 * zero fonts and Skia aborts on the first fallback lookup.
 */
export function writeFontsConf(fontsDir: string): string {
  const body = [
    '<?xml version="1.0"?>',
    '<!DOCTYPE fontconfig SYSTEM "fonts.dtd">',
    "<fontconfig>",
    '  <include ignore_missing="yes">/etc/fonts/fonts.conf</include>',
    `  <dir>${join(fontsDir, "fonts")}</dir>`,
    `  <cachedir>${join(fontsDir, "..", "fonts-cache")}</cachedir>`,
    "</fontconfig>",
    "",
  ].join("\n");
  writeFileSync(join(fontsDir, "fonts.conf"), body);
  return body;
}

/** The X11 socket a DISPLAY value names, or null when it is not a local `:N`. */
function displaySocket(display: string): string | null {
  const match = /^:(\d+)/.exec(display);
  return match ? `/tmp/.X11-unix/X${match[1]}` : null;
}

function displayReady(display: string): boolean {
  const socket = displaySocket(display);
  if (!socket || !existsSync(socket)) return false;
  // A socket file survives a killed Xvfb. Xvfb's lock file carries the server
  // PID; a dead PID means the socket is stale and must not be reused.
  const match = /^:(\d+)/.exec(display);
  const lock = match ? `/tmp/.X${match[1]}-lock` : null;
  if (!lock || !existsSync(lock)) return true;
  try {
    const pid = Number(readFileSync(lock, "utf8").trim());
    if (pid > 0) {
      process.kill(pid, 0);
      return true;
    }
  } catch {
    return false;
  }
  return true;
}

/** A blocking sleep: ensureDisplay runs before the async launch and must not return early. */
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Start Xvfb when headed mode is requested and the container has no display.
 *
 * The X server lives for the whole process lifetime (see closeHeadless), so a
 * browser recycle never leaves a dead DISPLAY behind. A DISPLAY that points at
 * no socket — left by an older build or by a crashed Xvfb — is discarded and a
 * fresh server is started, and the launch waits for the socket before it runs.
 */
function ensureDisplay(): void {
  if (process.env[HEADLESS_HEADED_ENV] !== "1") return;
  const current = process.env.DISPLAY;
  if (current && displayReady(current)) return;
  const display = XVFB_DISPLAY;
  // A previous worker process can leave its (unref'd) Xvfb serving :99. Reuse
  // that server instead of spawning one that exits with "already active".
  if (displayReady(display)) {
    process.env.DISPLAY = display;
    return;
  }
  if (current) delete process.env.DISPLAY;
  const child = spawn("Xvfb", [display, "-screen", "0", "1366x900x24"], { stdio: "ignore" });
  xvfb = child;
  child.on("exit", () => {
    if (xvfb !== child) return;
    xvfb = null;
    // Only forget DISPLAY when the socket really went away; another server may
    // still be serving it (the "already active" case above).
    if (process.env.DISPLAY === display && !displayReady(display)) delete process.env.DISPLAY;
  });
  child.unref();
  process.env.DISPLAY = display;
  const deadline = Date.now() + XVFB_SOCKET_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (displayReady(display)) return;
    if (child.exitCode !== null && !displayReady(display)) break;
    sleepSync(50);
  }
  delete process.env.DISPLAY;
  const socket = displaySocket(display) ?? display;
  throw new Error(`Xvfb did not create ${socket} within ${XVFB_SOCKET_TIMEOUT_MS} ms`);
}

/** The last browser-launch failure, so a run records WHY headless is unavailable. */
export function headlessLastError(): string {
  return lastLaunchError;
}

function launchArgSets(base: string[]): string[][] {
  const noSingle = base.filter(
    (arg) => arg !== "--single-process" && arg !== "--no-zygote" && arg !== "--in-process-gpu",
  );
  const noSwiftshader = noSingle.filter(
    (arg) => !arg.startsWith("--use-gl") && !arg.startsWith("--use-angle") && arg !== "--ignore-gpu-blocklist",
  );
  const lean = ["--renderer-process-limit=1", "--js-flags=--max-old-space-size=512", "--window-size=1366,900"];
  return [
    [...noSingle, "--disable-gpu", ...lean],
    [...noSwiftshader, "--disable-gpu", ...lean],
  ];
}

/** Launch the shared browser once. */
async function getBrowser(): Promise<BrowserLike | null> {
  if (!launch) {
    launch = (async () => {
      try {
        const tempDir = prepareTempDir();
        const { chromium } = await import("playwright-core");
        const sparticuzMod = (await import("@sparticuz/chromium")) as unknown as {
          default: { executablePath(): Promise<string>; args: string[] };
          inflate(filePath: string): Promise<string>;
          setupLambdaEnvironment(baseLibPath: string): void;
        };
        const sparticuz = sparticuzMod.default;
        // The self-hosted image is Debian, not AL2023: extract the package's
        // bundled shared libraries before launching.
        const libDir = join(tempDir, "al2023", "lib");
        if (!existsSync(libDir)) {
          const candidates = [
            join(process.cwd(), "node_modules", "@sparticuz", "chromium", "bin", "al2023.tar.br"),
            join(process.cwd(), "..", "node_modules", "@sparticuz", "chromium", "bin", "al2023.tar.br"),
          ];
          try {
            const entry = createRequire(import.meta.url).resolve("@sparticuz/chromium");
            if (entry.startsWith("/")) candidates.push(join(dirname(entry), "..", "bin", "al2023.tar.br"));
          } catch {
            // Bundler-resolved path; the cwd candidates still apply.
          }
          const archive = candidates.find((candidate) => existsSync(candidate));
          if (archive) await sparticuzMod.inflate(archive);
        }
        if (existsSync(libDir)) sparticuzMod.setupLambdaEnvironment(libDir);
        const executablePath = await sparticuz.executablePath();
        const fontsDir = join(tempDir, "fonts");
        if (existsSync(fontsDir)) {
          writeFontsConf(fontsDir);
          process.env.FONTCONFIG_PATH = fontsDir;
        }
        ensureDisplay();
        const browser = (await chromium.launch({
          executablePath,
          args: launchArgSets(sparticuz.args)[argSetIndex],
          headless: process.env[HEADLESS_HEADED_ENV] !== "1",
          env: process.env,
        })) as unknown as BrowserLike;
        browser.on?.("disconnected", () => {
          launch = null;
        });
        return { browser };
      } catch (error) {
        lastLaunchError = error instanceof Error ? error.message : String(error);
        return null;
      }
    })();
  }
  const shared = await launch;
  return shared?.browser ?? null;
}

/** Hide the automation signals an edge fingerprints, consistently across frames. */
function hardenContext(context: ContextLike): Promise<void> {
  return context.addInitScript(() => {
    Object.defineProperty(navigator, "webdriver", { get: () => undefined });
    Object.defineProperty(navigator, "languages", { get: () => ["en-US", "en"] });
    Object.defineProperty(navigator, "plugins", { get: () => [1, 2, 3, 4, 5] });
    const w = window as unknown as { chrome?: { runtime?: unknown } };
    if (!w.chrome) w.chrome = { runtime: {} };
  });
}

/** One persistent context per store (and per egress), created on first use. */
async function contextFor(store: string, egress?: "kw"): Promise<StoreBrowser | null> {
  const key = `${store}:${egress ?? "direct"}`;
  let pending = contexts.get(key);
  if (!pending) {
    pending = (async () => {
      const browser = await getBrowser();
      if (!browser) return null;
      const identity = browserIdentity(browser.version());
      const stateDir = process.env[HEADLESS_STATE_ENV]?.trim() || DEFAULT_STATE_DIR;
      const statePath = isWritableDir(stateDir) ? join(stateDir, `${store}.json`) : null;
      const options: Record<string, unknown> = {
        userAgent: identity.userAgent,
        locale: "en-KW",
        viewport: { width: 1366, height: 900 },
      };
      const usedState = Boolean(statePath && existsSync(statePath));
      if (usedState && statePath) options.storageState = statePath;
      if (egress === "kw") options.proxy = { server: kwEgressProxy() };
      const context = await browser.newContext(options);
      await hardenContext(context);
      return { browser, context, statePath, usedState, identity };
    })();
    contexts.set(key, pending);
  }
  return pending;
}

/**
 * Make `navigator.userAgentData` agree with the UA string on THIS page.
 * Playwright's `userAgent` option alone leaves the binary's real brand
 * (Chromium/HeadlessChrome) in the JS API, which is exactly what a challenge
 * checks — and the CDP override is per page, so it must be applied to every
 * page, not to a throwaway one at context creation.
 */
async function applyIdentity(context: ContextLike, page: PageLike, identity: BrowserIdentity): Promise<void> {
  const cdp = await context.newCDPSession(page);
  await cdp.send("Emulation.setUserAgentOverride", {
    userAgent: identity.userAgent,
    acceptLanguage: "en-US,en",
    platform: "Win32",
    userAgentMetadata: identity.metadata,
  });
}

async function persist(context: ContextLike, statePath: string | null): Promise<void> {
  if (!statePath) return;
  await context.storageState({ path: statePath }).catch(() => {});
}

/** True while the document is still the edge's challenge shell. */
function isShell(title: string, length: number): boolean {
  return length < 4000 || BLOCK_MARKERS.test(title);
}

/** Read the settled document: raw XML for XML responses, HTML otherwise. */
async function readDocument(page: PageLike): Promise<string> {
  const contentType = await page.evaluate(() => document.contentType).catch(() => "text/html");
  if (/xml/i.test(String(contentType))) {
    return page.evaluate(() => new XMLSerializer().serializeToString(document));
  }
  return page.content();
}

/**
 * Wait for a settled document. A real page counts as settled as soon as its
 * title and body are the store's, even while `readyState` is still
 * "interactive": a PLP keeps long-polling analytics alive and never reports
 * "complete", so waiting for it burned the whole budget on a page that had
 * already painted. A challenge shell gives up after `shellGiveUpMs` instead of
 * costing the full budget.
 */
async function settle(page: PageLike, shellGiveUpMs = SETTLE_BUDGET_MS): Promise<void> {
  const started = Date.now();
  const deadline = started + SETTLE_BUDGET_MS;
  while (Date.now() < deadline) {
    await sleep(750);
    const state = await page
      .evaluate(() => ({
        title: document.title,
        length: document.documentElement ? document.documentElement.outerHTML.length : 0,
        ready: document.readyState,
      }))
      .catch(() => null);
    if (!state) continue; // a navigation is in flight
    const shell = isShell(state.title, state.length);
    if (!shell && state.length > 8_000) return;
    if (shell && Date.now() - started > shellGiveUpMs) return;
    if (state.ready === "complete" && !shell) return;
  }
}

/**
 * Wait for a schema.org record the page streams near the end of its body.
 * A Next.js page can be multi-MB and its JSON-LD arrives late in the stream;
 * a settle that only checks the document length reads a partial DOM. A block
 * or challenge shell (under 4 KB) carries no record, so it is not waited on.
 */
async function waitForJsonLd(page: PageLike, type: string): Promise<void> {
  const deadline = Date.now() + SETTLE_BUDGET_MS;
  while (Date.now() < deadline) {
    const state = await page
      .evaluate((wanted) => {
        const pattern = new RegExp(`"@type"\\s*:\\s*"${wanted}"`);
        const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
        return {
          length: document.documentElement ? document.documentElement.outerHTML.length : 0,
          found: scripts.some((script) => pattern.test(script.textContent ?? "")),
        };
      }, type)
      .catch(() => null);
    if (state?.found) return;
    if (state && state.length < 4_000) return;
    await sleep(750);
  }
}

/**
 * Wait until the source's own listing marker is in the DOM, and answer whether
 * it appeared. `settle` gives up once the body is past 8 KB and is not a
 * challenge shell; noon streams the product grid 29% into a 1.2 MB listing, so
 * that read is the page head with no cards. A source that knows its card
 * selector waits here instead of reading the first paint.
 */
export async function waitForDomSelector(
  page: PageLike,
  selector: string,
  budgetMs = SETTLE_BUDGET_MS,
): Promise<boolean> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const found = await page
      .evaluate((wanted) => document.querySelector(String(wanted)) !== null, selector)
      .catch(() => false);
    if (found) return true;
    if (Date.now() >= deadline) return false;
    await sleep(250);
  }
}

/** Close and forget one store's context, leaving other stores' pages alone. */
async function resetStoreContext(store: string, egress?: "kw"): Promise<void> {
  const key = `${store}:${egress ?? "direct"}`;
  const pending = contexts.get(key);
  if (!pending) return;
  contexts.delete(key);
  const shared = await pending.catch(() => null);
  if (!shared) return;
  await persist(shared.context, shared.statePath);
  await shared.context.close().catch(() => {});
}

async function fetchWithBrowser(url: string, options: HeadlessOptions): Promise<HeadlessPage> {
  if (options.signal?.aborted) throw abortError();
  // Never recycle the browser out from under an image page: the image pool
  // shares this browser, and closing the context fails the photo mid-fetch.
  // Image navigations count toward `navigationsSinceRecycle` too, so the next
  // page-tier navigation after an image drain is the safe recycle point.
  if (navigationsSinceRecycle >= MAX_NAVIGATIONS && imageActive === 0) {
    await closeHeadless();
    navigationsSinceRecycle = 0;
  }
  const store = options.store ?? new URL(url).hostname;
  const shared = await contextFor(store, options.egress);
  if (!shared) {
    throw new Error(`headless browser is unavailable: ${lastLaunchError || "Chromium launch failed"}`);
  }
  const page = await shared.context.newPage();
  // An abort closes the page, so every await on it rejects instead of holding
  // the worker slot until the navigation timeout.
  const onAbort = () => {
    void page.close().catch(() => {});
  };
  options.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    await applyIdentity(shared.context, page, shared.identity);
    const response = await page.goto(url, { waitUntil: "commit", timeout: NAVIGATION_TIMEOUT_MS });
    navigationsSinceRecycle += 1;
    // A challenge shell is recognised quickly (SHELL_GIVE_UP_MS); a real page
    // returns as soon as it has painted.
    await settle(page, SHELL_GIVE_UP_MS);
    if (options.waitForJsonLdType) await waitForJsonLd(page, options.waitForJsonLdType);
    if (options.waitForSelector) await waitForDomSelector(page, options.waitForSelector);
    let html = await readDocument(page);
    // A challenge shell is re-navigated once with the clearance cookie the
    // browser just earned, instead of being read as the page.
    const title = await page.title().catch(() => "");
    if (isShell(title, html.length)) {
      await page.goto(url, { waitUntil: "commit", timeout: NAVIGATION_TIMEOUT_MS }).catch(() => null);
      await settle(page, SHELL_GIVE_UP_MS * 2);
      if (options.waitForJsonLdType) await waitForJsonLd(page, options.waitForJsonLdType);
      if (options.waitForSelector) await waitForDomSelector(page, options.waitForSelector);
      html = await readDocument(page);
    }
    // A persisted clearance cookie can be worse than none: an edge that issued
    // it to a different address (a store read on the box before it opted
    // into the Kuwait proxy) answers the reused cookie
    // with a block page instead of a challenge. Drop the jar and ask once more
    // clean, then persist whatever the edge issues now.
    const settledTitle = await page.title().catch(() => "");
    if (shared.usedState && isShell(settledTitle, html.length) && shared.context.clearCookies) {
      await shared.context.clearCookies().catch(() => {});
      await page.goto(url, { waitUntil: "commit", timeout: NAVIGATION_TIMEOUT_MS }).catch(() => null);
      await settle(page, SHELL_GIVE_UP_MS * 2);
      if (options.waitForJsonLdType) await waitForJsonLd(page, options.waitForJsonLdType);
      if (options.waitForSelector) await waitForDomSelector(page, options.waitForSelector);
      html = await readDocument(page);
    }
    const finalUrl = page.url();
    const host = new URL(finalUrl).hostname;
    const cookie = (await shared.context.cookies())
      .filter((entry) => {
        const domain = entry.domain.replace(/^\./, "");
        return host === domain || host.endsWith(`.${domain}`);
      })
      .map((entry) => `${entry.name}=${entry.value}`)
      .join("; ");
    await persist(shared.context, shared.statePath);
    return {
      status: response?.status() ?? 0,
      html,
      finalUrl,
      ...(cookie ? { cookie } : {}),
    };
  } finally {
    options.signal?.removeEventListener("abort", onAbort);
    await page.close().catch(() => {});
  }
}

/**
 * Read one page through the store's browser context. Calls are serialized and
 * spaced by the ingester's declared minimum gap, so a headless source cannot
 * burst; a crash climbs the launch-arg ladder before it fails the sweep.
 */
export async function headlessHtml(
  url: string,
  politeness: PolitenessConfig,
  options: HeadlessOptions = {},
): Promise<HeadlessPage> {
  const run = queue.then(async () => {
    if (options.signal?.aborted) throw abortError();
    const wait = politeness.minGapMs - (Date.now() - lastStart);
    if (wait > 0) await sleepWithSignal(wait, options.signal);
    if (options.signal?.aborted) throw abortError();
    lastStart = Date.now();
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await fetchWithBrowser(url, options);
      } catch (error) {
        // A stop is not a browser crash: do not climb the launch-arg ladder.
        if (options.signal?.aborted) throw abortError();
        lastError = error instanceof Error ? error : new Error(String(error));
        if (!/closed|disconnected|crash|Target page/i.test(lastError.message)) throw lastError;
        lastLaunchError = lastError.message;
        if (argSetIndex < MAX_ARG_SETS - 1) argSetIndex += 1;
        await closeHeadless();
        await sleepWithSignal(1500, options.signal);
      }
    }
    throw lastError ?? new Error(`headless browser closed on every attempt for ${url}`);
  });
  queue = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/**
 * Fetch one image through the browser and return its bytes. Some edges answer a
 * plain client with a challenge but load the same URL in a real browser; this is
 * the last resort when the cookie replay is refused. Photos are not page
 * navigations: they run in their own pool instead of waiting behind the
 * ingester's serialized navigations. The pool is the box's measured
 * ceiling: 40 concurrent pages made every photo slower, 28 is where the
 * browser and the Kuwait egress deliver the most throughput.
 */
const IMAGE_POOL = 28;
let imageActive = 0;
const imageWaiters: Array<() => void> = [];

async function acquireImageSlot(): Promise<void> {
  if (imageActive < IMAGE_POOL) {
    imageActive += 1;
    return;
  }
  await new Promise<void>((resolve) => imageWaiters.push(resolve));
}

function releaseImageSlot(): void {
  const next = imageWaiters.shift();
  if (next) {
    next();
    return;
  }
  imageActive = Math.max(0, imageActive - 1);
}

/** The image path's JS challenge takes a few seconds on the box; the earlier
 *  2.5 s wait broke out while the challenge shell was still showing, so every
 *  photo answered 403. An image document has no title once it is loaded. */
const IMAGE_CHALLENGE_WAIT_MS = 10_000;

/** Budget for the no-navigation browser fetch. A photo answered in ~0.2 s; a
 *  fetch stalled on the store's proxy hands the slot back to the navigation
 *  path instead of holding it indefinitely. */
const IMAGE_QUICK_FETCH_MS = 2_500;

/** Budget for the `<img>` load on the store's own page. A slow store egress
 *  answers in a few seconds; the 2.5 s fetch budget is too tight for it, and
 *  missing it costs the 30 s navigation, so this one is deliberately longer. */
const IMAGE_ELEMENT_LOAD_MS = 8_000;

/** Budget for the in-page fetch itself. The page's own `fetch` has no timeout,
 *  so a store proxy that accepts the connection and never answers would hold
 *  the image slot forever; the abort ends it and the navigation path takes
 *  over. */
const IMAGE_IN_PAGE_FETCH_MS = 8_000;

/** Bound a browser protocol call: a wedged page cannot hold an image slot. */
function withDeadline<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms)),
  ]);
}

/** Wait until the document is no longer the block/challenge shell. An image
 *  document has no title; the challenge shell keeps one until it is solved.
 *  The title is checked before the first pause: a direct image document is
 *  already loaded when the navigation resolves, so most photos need no wait. */
async function waitForImageDocument(page: PageLike, budgetMs: number): Promise<void> {
  const deadline = Date.now() + budgetMs;
  for (;;) {
    const title = await withDeadline(page.title().catch(() => ""), 3_000, "");
    if (!title || !BLOCK_MARKERS.test(title)) return;
    if (Date.now() >= deadline) return;
    await sleep(250);
  }
}

/** Read the photo in the page's own context, so the request carries the
 *  browser's TLS fingerprint and the clearance cookie the challenge set. */
async function readImageDataUrl(
  page: PageLike,
  url: string,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  // The in-page fetch carries its own abort (the same budget as the outer
  // race), so a stalled proxy connection cannot keep the evaluate pending.
  const dataUrl = await withDeadline(
    page.evaluate(async (src?: string) => {
      try {
        const res = await fetch(String(src), {
          credentials: "include",
          signal: AbortSignal.timeout(8000),
        });
        if (!res.ok) return "";
        const blob = await res.blob();
        return await new Promise<string>((resolve) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => resolve("");
          reader.readAsDataURL(blob);
        });
      } catch {
        // An aborted fetch falls through to the navigation path.
        return "";
      }
    }, url),
    IMAGE_IN_PAGE_FETCH_MS + 2_000,
    "",
  );
  if (!dataUrl.startsWith("data:")) return null;
  const comma = dataUrl.indexOf(",");
  const contentType = dataUrl.slice(5, comma).split(";")[0] || "application/octet-stream";
  return { bytes: Buffer.from(dataUrl.slice(comma + 1), "base64"), contentType };
}

/** Load the photo as an `<img>` on the store's own page and take the browser's
 *  response. A subresource image load is exactly what the storefront's own
 *  gallery does, so an edge that refuses a cross-origin `fetch` (a CSP with no
 *  `connect-src`, or CORS) still answers it; the request carries the browser's
 *  TLS fingerprint, the page's cookies and `Sec-Fetch-Dest: image`. */
async function readImageElement(
  page: PageLike,
  url: string,
  budgetMs: number,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!page.waitForResponse) return null;
  const answered = page
    .waitForResponse((response) => {
      const type = (response.headers()["content-type"] ?? "").split(";")[0].trim().toLowerCase();
      const same = typeof response.url !== "function" || response.url() === url;
      return same && type.startsWith("image/");
    })
    .catch(() => null);
  await withDeadline(
    page
      .evaluate((src) => {
        const img = document.createElement("img");
        img.src = String(src);
        img.style.display = "none";
        document.body?.appendChild(img);
      }, url)
      .catch(() => undefined),
    budgetMs,
    undefined,
  );
  const response = await Promise.race([
    answered,
    new Promise<null>((resolve) => setTimeout(() => resolve(null), budgetMs)),
  ]);
  if (!response) return null;
  const type = (response.headers()["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (!type.startsWith("image/")) return null;
  const bytes = await withDeadline(response.body().catch(() => Buffer.alloc(0)), 10_000, Buffer.alloc(0));
  return bytes.length > 0 ? { bytes, contentType: type } : null;
}

/** The bytes the browser already downloaded for the navigation. A direct
 *  image document can have an opaque origin, so its in-page `fetch` is refused
 *  even though the browser holds the photo; the navigation response still has
 *  it. */
async function readNavigationImage(
  response: PageResponse | null,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!response || response.status() !== 200) return null;
  const declared = (response.headers()["content-type"] ?? "").split(";")[0].trim().toLowerCase();
  if (!declared.startsWith("image/")) return null;
  const bytes = await withDeadline(response.body(), 10_000, Buffer.alloc(0));
  if (bytes.length === 0) return null;
  return { bytes, contentType: declared };
}

/** Take the photo from the navigation the browser already made. A direct
 *  image document can have an opaque origin, so its in-page `fetch` is refused
 *  even though the browser holds the photo; when the navigation answered with
 *  image bytes there is nothing to re-request. */
async function readImageFromPage(
  page: PageLike,
  response: PageResponse | null,
  url: string,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  const viaNavigation = await readNavigationImage(response);
  if (viaNavigation) return viaNavigation;
  try {
    return await readImageDataUrl(page, url);
  } catch {
    // The page is still a challenge shell; the caller reloads it.
    return null;
  }
}

export async function headlessImageBytes(
  url: string,
  _politeness: PolitenessConfig,
  options: HeadlessOptions = {},
): Promise<{ bytes: Buffer; contentType: string } | null> {
  const store = options.store ?? new URL(url).hostname;
  // Recycle only when no image page is in flight; this path is not serialized
  // behind the page queue, so it is a safe place to do it between drains.
  if (navigationsSinceRecycle >= MAX_NAVIGATIONS && imageActive === 0) {
    await closeHeadless().catch(() => {});
    navigationsSinceRecycle = 0;
  }
  await acquireImageSlot();
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let page: PageLike | null = null;
      try {
        const shared = await contextFor(store, options.egress);
        if (!shared) throw new Error(`headless browser is unavailable: ${lastLaunchError || "launch failed"}`);
        page = await shared.context.newPage();
        await applyIdentity(shared.context, page, shared.identity);
        // The store's CDN answers a browser `fetch` with CORS, so the bytes can
        // be read without navigating to the photo — and that navigation is what
        // costs a challenge solve (~25 s) for every image. Give the page the
        // store's own origin first (robots.txt is small and never challenged),
        // because a fetch from a blank page presents `Origin: null` and a
        // bot-scored CDN stalls it. Both steps are bounded: a stalled fetch
        // must not hold an image slot, so past the budget the navigation below
        // takes over, and a refused fetch also falls through to it.
        if (options.baseUrl) {
          const origin = new URL(options.baseUrl);
          await page
            .goto(`${origin.origin}/robots.txt`, { waitUntil: "commit", timeout: 6_000 })
            .catch(() => null);
        }
        // A subresource `<img>` load is the request the storefront's own
        // gallery makes, and an edge that refuses a cross-origin `fetch` still
        // answers it. Try that first; the `fetch` below stays for edges that
        // only expose the bytes to script.
        const element = await readImageElement(page, url, IMAGE_ELEMENT_LOAD_MS);
        if (element) return element;
        const quick = await Promise.race([
          readImageDataUrl(page, url).catch(() => null),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), IMAGE_QUICK_FETCH_MS)),
        ]);
        if (quick && quick.contentType.startsWith("image/")) return quick;
        // The challenge shell answers with no `connect-src` for an in-page
        // fetch, and once it clears the browser reloads the photo itself. Take
        // that response instead of navigating to the photo a second time: the
        // reload is the 30 s this path paid per challenged image.
        const captured: Array<Promise<{ bytes: Buffer; contentType: string } | null>> = [];
        page.on?.("response", (answer) => {
          const type = (answer.headers()["content-type"] ?? "").split(";")[0].trim().toLowerCase();
          if (!type.startsWith("image/")) return;
          captured.push(
            answer
              .body()
              .then((bytes) => (bytes.length > 0 ? { bytes, contentType: type } : null))
              .catch(() => null),
          );
        });
        const capturedImage = async (): Promise<{ bytes: Buffer; contentType: string } | null> => {
          if (captured.length === 0) return null;
          const answers = await withDeadline(Promise.all(captured), 5_000, []);
          return answers.filter((answer): answer is { bytes: Buffer; contentType: string } => answer !== null).pop() ?? null;
        };
        const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        navigationsSinceRecycle += 1;
        // The image path may answer Cloudflare's JS challenge first; give the
        // browser the time it needs to solve it, then ask for the bytes.
        await waitForImageDocument(page, IMAGE_CHALLENGE_WAIT_MS);
        const first = await readImageFromPage(page, response, url);
        if (first) return first;
        // The browser reloads the cleared page a moment after the challenge;
        // give that reload a short window before paying for one of our own.
        let reloaded = await capturedImage();
        for (let wait = 0; wait < 6 && !reloaded; wait += 1) {
          await sleep(250);
          reloaded = await capturedImage();
        }
        if (reloaded) return reloaded;
        // The challenge can clear just after the wait; one reload asks again
        // with the cookie it earned.
        const retry = await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        navigationsSinceRecycle += 1;
        await waitForImageDocument(page, IMAGE_CHALLENGE_WAIT_MS);
        return await readImageFromPage(page, retry, url);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // A browser recycled by the page tier closes open image pages; retry
        // once. If the browser itself is gone, relaunch it. Otherwise only this
        // store's context is stale: reset it, never tear down another store's
        // page that is still in flight.
        if (!/closed|disconnected|crash/i.test(message) || attempt === 1) throw error;
        if (launch === null) await closeHeadless().catch(() => {});
        else await resetStoreContext(store, options.egress);
      } finally {
        await page?.close().catch(() => {});
      }
    }
    return null;
  } finally {
    releaseImageSlot();
  }
}

/** Close every browser context and the shared browser (worker shutdown / tests). */
export async function closeHeadless(): Promise<void> {
  for (const pending of contexts.values()) {
    const shared = await pending.catch(() => null);
    if (!shared) continue;
    await persist(shared.context, shared.statePath);
    await shared.context.close().catch(() => {});
  }
  contexts.clear();
  const shared = await launch;
  launch = null;
  if (shared) await shared.browser.close().catch(() => {});
  // Keep Xvfb for the process lifetime. Killing it here while DISPLAY stayed
  // set made every headed launch after the first recycle fail with "Missing X
  // server". It is unref'd, so process exit reaps it.
}

/** True when the body is the edge's block/challenge shell, not a page. */
export function isBlockedPage(html: string): boolean {
  return html === "" || BLOCK_MARKERS.test(html);
}
