/**
 * Headless Chromium for a storefront whose HTML answers plain clients with
 * Cloudflare's block page (Next Store).
 *
 * The plan's source order puts a browser last, so only ingesters that declare
 * `sourceKind: "headless"` use this module. Requests are serialized and spaced
 * by the ingester's declared politeness; robots.txt is read through the
 * worker's polite fetcher before the first page. The browser is launched once
 * per process and reused.
 */
import { accessSync, constants, existsSync, mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import type { PolitenessConfig } from "@/lib/retailers/types";

/**
 * The browser identity this tier presents. A source that solves a Cloudflare
 * challenge here and then rides the clearance cookie on plain fetches must send
 * the SAME user agent and client hints: the cookie is bound to them.
 */
export const BROWSER_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
export const BROWSER_HINTS = {
  "accept-language": "en-US,en;q=0.9",
  "sec-ch-ua": '"Chromium";v="131", "Not_A Brand";v="24", "Google Chrome";v="131"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"Windows"',
};
const BLOCK_MARKERS = /Just a moment|Attention Required|Sorry, you have been blocked|cf-error-details|Enable JavaScript and cookies/i;
const HEADLESS_TMPDIR_ENV = "REEMCO_HEADLESS_TMPDIR";
/** The ingest service mounts `/tmp` as a noexec tmpfs; the ingest volume and
 *  the app's own `/tmp` are executable. Prefer a scratch dir that can exec. */
const HEADLESS_TMP_CANDIDATES = ["/data/ingest/tmp"];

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

type BrowserLike = {
  newContext(options: Record<string, unknown>): Promise<ContextLike>;
  close(): Promise<void>;
  on?(event: string, handler: () => void): void;
};

type ContextLike = {
  newPage(): Promise<PageLike>;
  addInitScript(script: () => void): Promise<void>;
  cookies(): Promise<{ name: string; value: string; domain: string }[]>;
  close(): Promise<void>;
};

type PageLike = {
  goto(url: string, options: Record<string, unknown>): Promise<{ status(): number } | null>;
  title(): Promise<string>;
  content(): Promise<string>;
  url(): string;
  evaluate<T>(script: (arg: string) => Promise<T>, arg: string): Promise<T>;
  close(): Promise<void>;
};

let launch: Promise<{ browser: BrowserLike; context: ContextLike } | null> | null = null;
let lastStart = 0;
let queue: Promise<unknown> = Promise.resolve();
let lastLaunchError = "";
let resolvedTempDir = "";
/** Chromium is recycled after this many navigations, before it leaks or dies. */
let navigationsSinceRecycle = 0;
const MAX_NAVIGATIONS = 40;
/**
 * Which launch-arg set the browser is on. A navigation that kills the browser
 * is an arg-set verdict, not a transient: the app container's proven tier
 * climbs this ladder after a crash, so a storefront that trips the full-browser
 * shape gets the plain headless shell instead of failing the sweep.
 */
let argSetIndex = 0;
const MAX_ARG_SETS = 2;

function launchArgSets(base: string[]): string[][] {
  const noSingle = base.filter(
    (arg) => arg !== "--single-process" && arg !== "--no-zygote" && arg !== "--in-process-gpu",
  );
  const noSwiftshader = noSingle.filter(
    (arg) => !arg.startsWith("--use-gl") && !arg.startsWith("--use-angle") && arg !== "--ignore-gpu-blocklist",
  );
  const lean = [
    "--blink-settings=imagesEnabled=false",
    "--renderer-process-limit=1",
    "--js-flags=--max-old-space-size=192",
    "--window-size=1024,768",
  ];
  return [
    [...noSingle, "--disable-gpu", ...lean],
    [...noSwiftshader, "--disable-gpu", ...lean],
  ];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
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
 * `/data/ingest` is the ingest volume and is executable. `TMPDIR` is set
 * before any `tmpdir()` call so the package extracts into the chosen dir.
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

/** The last browser-launch failure, so a run records WHY headless is unavailable. */
export function headlessLastError(): string {
  return lastLaunchError;
}

/** Launch the shared browser with the box's Chromium package, once. */
async function getSharedBrowser(): Promise<{ browser: BrowserLike; context: ContextLike } | null> {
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
        // bundled shared libraries before launching (same repair the legacy
        // browser tier uses).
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
        // The app container's PROVEN arg ladder: drop the serverless
        // single-process/zygote pair and the in-process GPU, then start on the
        // full-browser shape a challenge can solve. A navigation that kills the
        // browser climbs to the plain headless shell. `--disable-dev-shm-usage`
        // is deliberately absent: the ingest service already has a 256 MiB
        // /dev/shm, and the flag moves Chromium's shared memory to /tmp.
        const args = launchArgSets(sparticuz.args)[argSetIndex];
        const browser = (await chromium.launch({
          executablePath,
          args,
          headless: true,
          env: process.env,
        })) as unknown as BrowserLike;
        browser.on?.("disconnected", () => {
          launch = null;
        });
        const context = await browser.newContext({
          userAgent: BROWSER_UA,
          locale: "en-KW",
          viewport: { width: 1366, height: 900 },
          extraHTTPHeaders: BROWSER_HINTS,
        });
        await context.addInitScript(() => {
          Object.defineProperty(navigator, "webdriver", { get: () => undefined });
        });
        return { browser, context };
      } catch (error) {
        lastLaunchError = error instanceof Error ? error.message : String(error);
        return null;
      }
    })();
  }
  return launch;
}

async function fetchWithBrowser(url: string, timeoutMs: number): Promise<HeadlessPage> {
  // Never recycle the browser out from under an image page: the image pool
  // shares this browser, and closing the context fails the photo mid-fetch.
  if (navigationsSinceRecycle >= MAX_NAVIGATIONS && imageActive === 0) {
    await closeHeadless();
    navigationsSinceRecycle = 0;
  }
  const shared = await getSharedBrowser();
  if (!shared) {
    throw new Error(
      `headless browser is unavailable: ${lastLaunchError || "Chromium launch failed (no error reported)"}`,
    );
  }
  const page = await shared.context.newPage();
  try {
    const response = await page.goto(url, { waitUntil: "domcontentloaded", timeout: timeoutMs });
    navigationsSinceRecycle += 1;
    // Cloudflare's JS challenge paints "Just a moment..." first; wait for the
    // real document title before reading the body. A WAF block ("Attention
    // Required") never changes, so the bounded wait ends on it.
    for (let tick = 0; tick < 20; tick += 1) {
      await sleep(1000);
      const title = await page.title().catch(() => "");
      if (title && !BLOCK_MARKERS.test(title)) break;
      if (!title && tick >= 2) break;
    }
    const html = await page.content();
    // The clearance cookies the challenge earned, scoped to this page's host
    // so a source can replay them on plain fetches of the same storefront.
    const host = new URL(page.url()).hostname;
    const cookie = (await shared.context.cookies())
      .filter((entry) => {
        const domain = entry.domain.replace(/^\./, "");
        return host === domain || host.endsWith(`.${domain}`);
      })
      .map((entry) => `${entry.name}=${entry.value}`)
      .join("; ");
    return {
      status: response?.status() ?? 0,
      html,
      finalUrl: page.url(),
      ...(cookie ? { cookie } : {}),
    };
  } finally {
    await page.close().catch(() => {});
  }
}

/**
 * Read one page through the shared browser. Calls are serialized and spaced by
 * the ingester's declared minimum gap, so a headless source cannot burst.
 */
export async function headlessHtml(url: string, politeness: PolitenessConfig): Promise<HeadlessPage> {
  const run = queue.then(async () => {
    const wait = politeness.minGapMs - (Date.now() - lastStart);
    if (wait > 0) await sleep(wait);
    lastStart = Date.now();
    let lastError: Error | null = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await fetchWithBrowser(url, 25_000);
      } catch (error) {
        lastError = error instanceof Error ? error : new Error(String(error));
        // A crashed browser is an arg-set verdict: climb the ladder before
        // relaunching, so one storefront's heavy page cannot fail the sweep.
        if (!/closed|disconnected|crash/i.test(lastError.message)) throw lastError;
        lastLaunchError = lastError.message;
        if (argSetIndex < MAX_ARG_SETS - 1) argSetIndex += 1;
        await closeHeadless();
        await sleep(1500);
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
 * Fetch one image through the browser and return its bytes. Some edges answer
 * a plain client with a Cloudflare challenge but load the same URL in a real
 * browser; this is the last resort when the cookie replay is refused. The
 * request runs in the page's own context, so it carries the browser's TLS
 * fingerprint and cookies.
 */
/** Photos are not page navigations: run them in their own small pool instead
 *  of waiting behind the ingester's serialized navigations. */
const IMAGE_POOL = 4;
let imageActive = 0;
const imageWaiters: Array<() => void> = [];

/** The image path's JS challenge takes a few seconds on the box; the earlier
 *  2.5 s wait broke out while the challenge shell was still showing, so every
 *  photo answered 403. An image document has no title once it is loaded. */
const IMAGE_CHALLENGE_WAIT_MS = 20_000;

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

/** Wait until the document is no longer the block/challenge shell. An image
 *  document has no title; the challenge shell keeps one until it is solved. */
async function waitForImageDocument(page: PageLike, budgetMs: number): Promise<void> {
  const deadline = Date.now() + budgetMs;
  while (Date.now() < deadline) {
    await sleep(500);
    const title = await page.title().catch(() => "");
    if (!title || !BLOCK_MARKERS.test(title)) return;
  }
}

/** Read the photo in the page's own context, so the request carries the
 *  browser's TLS fingerprint and the clearance cookie the challenge set. */
async function readImageDataUrl(
  page: PageLike,
  url: string,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  const dataUrl = await page.evaluate(async (src: string) => {
    const res = await fetch(src, { credentials: "include" });
    if (!res.ok) return "";
    const blob = await res.blob();
    return await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => resolve("");
      reader.readAsDataURL(blob);
    });
  }, url);
  if (!dataUrl.startsWith("data:")) return null;
  const comma = dataUrl.indexOf(",");
  const contentType = dataUrl.slice(5, comma).split(";")[0] || "application/octet-stream";
  return { bytes: Buffer.from(dataUrl.slice(comma + 1), "base64"), contentType };
}

export async function headlessImageBytes(
  url: string,
  _politeness: PolitenessConfig,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  await acquireImageSlot();
  try {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let page: PageLike | null = null;
      try {
        const shared = await getSharedBrowser();
        if (!shared) throw new Error(`headless browser is unavailable: ${lastLaunchError || "launch failed"}`);
        page = await shared.context.newPage();
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        // The image path may answer with Cloudflare's JS challenge first; give
        // the browser the time it needs to solve it, then ask for the bytes.
        await waitForImageDocument(page, IMAGE_CHALLENGE_WAIT_MS);
        const first = await readImageDataUrl(page, url);
        if (first) return first;
        // The challenge can clear just after the wait; one reload asks again
        // with the cookie it earned.
        await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
        await waitForImageDocument(page, IMAGE_CHALLENGE_WAIT_MS);
        return await readImageDataUrl(page, url);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        // A browser recycled by the page tier closes open image pages; retry
        // once on a fresh one instead of failing the photo.
        if (!/closed|disconnected|crash/i.test(message) || attempt === 1) throw error;
        await closeHeadless().catch(() => {});
      } finally {
        await page?.close().catch(() => {});
      }
    }
    return null;
  } finally {
    releaseImageSlot();
  }
}

/** Close the shared browser (worker shutdown / tests). */
export async function closeHeadless(): Promise<void> {
  const shared = await launch;
  launch = null;
  if (shared) {
    await shared.context.close().catch(() => {});
    await shared.browser.close().catch(() => {});
  }
}

/** True when the body is Cloudflare's block/challenge shell, not a page. */
export function isBlockedPage(html: string): boolean {
  return html === "" || BLOCK_MARKERS.test(html);
}
