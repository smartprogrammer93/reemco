/**
 * P1.6 — the image worker (Recovery Plan §3.4): fetch each new image URL once,
 * validate it, store WebP renditions, and record provenance.
 *
 * The ingesters write `images` rows with the URL a source published; this job
 * is the only thing that downloads them. It runs in the ingest worker, never
 * in a shopper request, and it writes:
 *   /data/images/<sha>-160.webp, -320.webp, -640.webp
 * where <sha> is the content hash, so the same photo published by two stores
 * is stored once. Caddy serves those files at /img/<sha>-<w>.webp.
 *
 * Validation is deliberately strict — a stored rendition is what a shopper
 * sees, so a broken or huge or non-image upstream must fail loudly:
 *   * https only, public addresses only, redirects re-validated per hop;
 *   * an image/* content-type and a decodable payload;
 *   * a hard byte cap on the source and a bounded attempt count.
 * The original bytes are not kept: the three renditions are the only files
 * anything serves, and keeping 267k originals would cost tens of GB.
 *
 * `sharp` is imported here and nowhere else on the app side, so the standalone
 * app image never needs the native binary; the ingest image (which runs this)
 * installs it as a production dependency.
 */
import { createHash, randomUUID } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import type { Metadata } from "sharp";
import type { CatalogDb } from "@/lib/catalog/db";
import { BROWSER_HINTS, BROWSER_UA } from "@/lib/retailers/headless";
import { egressAgent, egressFetch, type Egress } from "@/lib/retailers/egress";
import { IMAGE_WIDTHS, renditionFileName } from "@/lib/images/paths";
import { assertPublicImageUrl, ImageUrlError, type AddressResolver } from "@/lib/images/url";

/** A source image above this is a broken upstream answer, not a product photo. */
export const IMAGE_MAX_SOURCE_BYTES = 12 * 1024 * 1024;
/**
 * Store placeholder images the catalog must never paint. Taw9eel publishes its
 * grey-"9" logo under a `/placeholder/` path, but the same bytes also arrive
 * from cached paths, so the content hash is the backstop: a row whose source
 * bytes hash to one of these is "no image", not a product photo.
 */
export const PLACEHOLDER_IMAGE_HASHES: ReadonlySet<string> = new Set([
  "bd5f01ce9763492d0f8ba1804f602c04", // small_image 220x Taw9eel_1.png
  "4246b592708dee2032b3957e091fec6c", // skin placeholder image.jpg
  "8e912568065f8206210471ab9a762d98", // image/thumbnail Taw9eel(.png/_2.png)
]);
/** Hop budget for a redirect chain; every hop is re-validated. */
export const IMAGE_MAX_REDIRECTS = 3;
/** One download's budget. A hanging CDN must not hold the queue. */
export const IMAGE_FETCH_TIMEOUT_MS = 20_000;
/** Attempts before a row is marked failed (transient CDN errors are retried). */
export const IMAGE_MAX_ATTEMPTS = 3;
/** The worker's lease on a row it is downloading. */
export const IMAGE_CLAIM_LEASE_MINUTES = 15;
/** Requests in flight against one image host; a burst makes Alpha Store 502. */
export const PER_HOST_IMAGE_CONCURRENCY = 2;
/** Minimum gap between two request starts to one image host (5/s). */
export const PER_HOST_IMAGE_MIN_GAP_MS = 200;
/** Per-row budget for one photo, including a challenged store's two browser
 *  navigations. Past it the row goes back to retry and the slot is freed. */
export const IMAGE_ROW_DEADLINE_MS = 90_000;
/** Refusals from one image host before its remaining rows are parked for the
 *  day: a host that said no five times will say no to the next thousand too. */
export const HOST_REFUSAL_LIMIT = 5;
const HOST_BLOCKED_REASON = "host-blocked";

/**
 * The identity retailer CDNs accept. The minimal `Mozilla/5.0 (compatible; …)`
 * pattern is answered 403 by Cloudflare from the box (the same finding that
 * made Home Centre lead with a browser identity), while the full Chrome string
 * the app image proxy already presents reads the same photo. This is the
 * identity of an `<img>` load, not a catalog crawl, so it stays a browser.
 */
const USER_AGENT = BROWSER_UA;

/** The headers a browser sends for an `<img>` load, so a bot-scored edge
 *  sees an image request rather than a bare API client. */
const IMAGE_REQUEST_HEADERS: Record<string, string> = {
  accept: "image/avif,image/webp,image/apng,image/*,*/*;q=0.8",
  ...BROWSER_HINTS,
  "sec-fetch-dest": "image",
  "sec-fetch-mode": "no-cors",
  "sec-fetch-site": "cross-site",
  "user-agent": USER_AGENT,
};

/** Where the ingest worker writes renditions. Compose mounts the images volume here. */
export function imageDir(): string {
  const configured = process.env.REEMCO_IMAGE_DIR?.trim();
  return configured && configured.length > 0
    ? configured
    : path.join(process.cwd(), ".data", "images");
}

export interface ImageFetchOptions {
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  resolve?: AddressResolver;
  timeoutMs?: number;
  maxBytes?: number;
  /** The page the image is loaded on, when the retailer edge checks it. */
  referer?: string;
  /** Solved Cloudflare clearance cookies, keyed by `${retailer}|${egress}|${host}`. */
  cookies?: Readonly<Record<string, string>>;
  /** The row's retailer, so the browser fetch uses that store's context. */
  retailer?: string;
  /** The store's declared egress; a blocked image host is fetched through it. */
  egress?: Egress;
  /** Last resort: fetch the bytes through a real browser. */
  browserFetch?: (
    url: string,
    retailer?: string,
    egress?: Egress,
  ) => Promise<{ bytes: Buffer; contentType: string } | null>;
  /**
   * The store's image host refuses plain clients, so the browser is the first
   * path rather than the fallback. The plain fetch is skipped, which saves a
   * 403 round trip or a stalled socket's whole timeout on every photo.
   */
  preferBrowser?: boolean;
}

export class ImageStoreError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(reason);
    this.name = "ImageStoreError";
    this.reason = reason;
  }
}

function contentLengthOf(response: Response): number | null {
  const raw = response.headers.get("content-length");
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

async function readCapped(response: Response, cap: number): Promise<Buffer> {
  const declared = contentLengthOf(response);
  if (declared !== null && declared > cap) {
    await response.body?.cancel().catch(() => {});
    throw new ImageStoreError("too-large");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new ImageStoreError("empty-body");
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel().catch(() => {});
      throw new ImageStoreError("too-large");
    }
    chunks.push(value);
  }
  if (total === 0) throw new ImageStoreError("empty-body");
  return Buffer.concat(chunks);
}

/**
 * Cookies a retailer's edge set for its image host, replayed as a browser
 * would. Cloudflare answers a datacenter egress with HTTP 403 on the image
 * path and sets `__cf_bm`; the box can fetch the same photo once that cookie
 * is presented. The jar is per process, per store and per egress: a cookie
 * earned through the Kuwait proxy is bound to that address, so replaying it
 * from the box's own IP (or for another store on a shared CDN host) would
 * hand the edge a cookie it did not issue.
 */
const imageCookieJar = new Map<string, Map<string, string>>();

/** The jar key: the store, the egress it used, and the image host. */
function imageJarKey(retailer: string | undefined, egress: Egress | undefined, host: string): string {
  return `${retailer ?? ""}|${egress ?? "direct"}|${host}`;
}

/** Clear the process-wide jar (tests; the worker keeps it for its lifetime). */
export function clearImageCookieJar(): void {
  imageCookieJar.clear();
}

function cookieHeaderFor(key: string): string | undefined {
  const jar = imageCookieJar.get(key);
  if (!jar || jar.size === 0) return undefined;
  return [...jar.entries()].map(([name, value]) => `${name}=${value}`).join("; ");
}

function rememberCookies(key: string, response: Response): void {
  let entries: string[] = [];
  try {
    entries = response.headers.getSetCookie?.() ?? [];
  } catch {
    entries = [];
  }
  if (entries.length === 0) {
    const single = response.headers.get("set-cookie");
    if (single) entries = [single];
  }
  if (entries.length === 0) return;
  const jar = imageCookieJar.get(key) ?? new Map<string, string>();
  for (const entry of entries) {
    const pair = entry.split(";")[0];
    const index = pair.indexOf("=");
    if (index <= 0) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();
    if (name) jar.set(name, value);
  }
  imageCookieJar.set(key, jar);
}

/**
 * Read a photo through the browser tier, validating that the bytes really are
 * an image. A null answer (the browser could not load it) or a non-image body
 * leaves the row to its retry budget.
 */
async function browserBytes(
  url: string,
  options: ImageFetchOptions,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!options.browserFetch) return null;
  const fetched = await options.browserFetch(url, options.retailer, options.egress).catch(() => null);
  if (!fetched) return null;
  const type = fetched.contentType.startsWith("image/")
    ? fetched.contentType
    : sniffImageType(fetched.bytes);
  return type ? { bytes: fetched.bytes, contentType: type } : null;
}

/**
 * Download one image. Redirects are followed by hand so every hop passes the
 * public-address guard; the body is capped while it streams, so a lying
 * content-length cannot blow the worker's memory. A 403 from an edge that
 * just set a cookie is retried once with that cookie.
 */
export async function fetchImageBytes(
  rawUrl: string,
  options: ImageFetchOptions = {},
): Promise<{ bytes: Buffer; contentType: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const resolve = options.resolve;
  const timeoutMs = options.timeoutMs ?? IMAGE_FETCH_TIMEOUT_MS;
  const maxBytes = options.maxBytes ?? IMAGE_MAX_SOURCE_BYTES;

  let url = await assertPublicImageUrl(rawUrl, resolve);
  // A store whose image host refuses every plain client declares browser-only:
  // skip the request that is already known to be refused and read the photo
  // the way that host does answer.
  if (options.preferBrowser && options.browserFetch) {
    const fetched = await browserBytes(url.toString(), options);
    if (fetched) return fetched;
    throw new ImageStoreError("http-403");
  }
  let cookieRetryUsed = false;
  let plainAcceptRetryUsed = false;
  for (let hop = 0; hop <= IMAGE_MAX_REDIRECTS; hop++) {
    const jarKey = imageJarKey(options.retailer, options.egress, url.hostname);
    const preset = options.cookies?.[jarKey];
    const jar = cookieHeaderFor(jarKey);
    const cookie = [preset, jar].filter(Boolean).join("; ") || undefined;
    const headers: Record<string, string> = cookie
      ? { ...IMAGE_REQUEST_HEADERS, cookie }
      : { ...IMAGE_REQUEST_HEADERS };
    // Cloudflare's image-resizing edge can refuse the AVIF/WebP negotiation
    // from a datacenter egress; the plain JPEG the origin serves is the retry.
    if (plainAcceptRetryUsed) headers.accept = "image/jpeg,image/*;q=0.8";
    if (options.referer) headers.referer = options.referer;
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        headers,
        redirect: "manual",
        cache: "no-store",
        signal: AbortSignal.timeout(Math.max(1, timeoutMs)),
      });
    } catch (error) {
      const reason = error instanceof Error && error.name === "TimeoutError" ? "timeout" : "network";
      // A source whose host refuses the box's egress at the connection level
      // (DNS, a TLS reset, a stalled socket) never answers a plain fetch. The
      // browser may still load the same URL, so ask it before failing the row.
      const fetched = await browserBytes(url.toString(), options);
      if (fetched) return fetched;
      throw new ImageStoreError(reason);
    }
    rememberCookies(jarKey, response);

    // A bot-scored edge sets its cookie on the refusal; present it once.
    if (response.status === 403 && !cookieRetryUsed && cookieHeaderFor(jarKey)) {
      await response.body?.cancel().catch(() => {});
      cookieRetryUsed = true;
      hop -= 1;
      continue;
    }
    if (response.status === 403 && !plainAcceptRetryUsed) {
      await response.body?.cancel().catch(() => {});
      plainAcceptRetryUsed = true;
      hop -= 1;
      continue;
    }
    if (response.status === 403 && options.browserFetch) {
      await response.body?.cancel().catch(() => {});
      const fetched = await browserBytes(url.toString(), options);
      if (fetched) return fetched;
      throw new ImageStoreError("http-403");
    }

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      await response.body?.cancel().catch(() => {});
      if (!location) throw new ImageStoreError("redirect-without-location");
      let next: URL;
      try {
        next = new URL(location, url);
      } catch {
        throw new ImageStoreError("bad-redirect");
      }
      url = await assertPublicImageUrl(next.toString(), resolve);
      continue;
    }
    if (response.status !== 200) {
      // Keep a short, sanitized snippet of the refusal next to the status so a
      // blocked retailer says why (Cloudflare's block page, a WAF rule, a
      // plain 404) instead of only a number.
      const body = await response.text().catch(() => "");
      const snippet = body.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 100);
      throw new ImageStoreError(snippet ? `http-${response.status}|${snippet}` : `http-${response.status}`);
    }
    const declared = (response.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    const bytes = await readCapped(response, maxBytes);
    // Some retailer CDNs answer a real photo with `application/octet-stream`
    // (AIVI's Magento media host does). The bytes, not the header, decide.
    const contentType = declared.startsWith("image/") ? declared : sniffImageType(bytes);
    if (!contentType) throw new ImageStoreError("not-an-image");
    return { bytes, contentType };
  }
  throw new ImageStoreError("too-many-redirects");
}

/** The image type the source bytes actually are, or "" when they are not one. */
export function sniffImageType(bytes: Buffer): string {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47 &&
    bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
  ) return "image/png";
  if (bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    return "image/webp";
  }
  const gif = bytes.length >= 6 ? bytes.toString("ascii", 0, 6) : "";
  if (gif === "GIF87a" || gif === "GIF89a") return "image/gif";
  if (bytes.length >= 12 && bytes.toString("ascii", 4, 8) === "ftyp") return "image/avif";
  return "";
}

export interface Renditions {
  /** Content hash naming the files (`/img/<sha>-<w>.webp`). */
  sha: string;
  /** width -> bytes of the stored WebP rendition. */
  renditions: Record<string, number>;
  width: number;
  height: number;
  /** Source content-type, kept as provenance. */
  contentType: string;
}

/**
 * Decode the source once, produce the three WebP renditions and write them
 * atomically (tmp + rename) into the image volume. Returns the content hash
 * that names the files and the byte weight of each width.
 */
export async function renderAndWrite(
  bytes: Buffer,
  contentType: string,
  dir = imageDir(),
): Promise<Renditions> {
  let metadata: Metadata;
  try {
    metadata = await sharp(bytes, { failOn: "error" }).metadata();
  } catch {
    throw new ImageStoreError("undecodable");
  }
  if (!metadata.width || !metadata.height) throw new ImageStoreError("no-dimensions");
  // A tiny spacer/tracking pixel is not a product photo.
  if (metadata.width < 32 || metadata.height < 32) throw new ImageStoreError("too-small");

  const sha = createHash("sha256").update(bytes).digest("hex").slice(0, 32);
  await mkdir(dir, { recursive: true });
  const renditions: Record<string, number> = {};
  const missing = IMAGE_WIDTHS.filter((width) => !existsSync(path.join(dir, renditionFileName(sha, width))));
  for (const width of IMAGE_WIDTHS) {
    const target = path.join(dir, renditionFileName(sha, width));
    // The same photo republished (or a second product using it) already has
    // its files; reuse them instead of paying the encode again.
    if (!missing.includes(width)) {
      renditions[String(width)] = statSync(target).size;
    }
  }

  if (missing.length > 0) {
    // One decode of the source, not one per width: the sweep is 48k photos on
    // a box that also serves and ingests, so decoding a 2000 px source three
    // times was the dominant cost. Render the largest rendition once, then
    // derive the smaller ones from it (a 320/160 thumbnail loses nothing at
    // that scale), and write every file atomically.
    const largest = Math.max(...missing);
    const master = await sharp(bytes, { failOn: "error" })
      .rotate()
      .resize({ width: largest, withoutEnlargement: true, fit: "inside" })
      .webp({ quality: 80, effort: 2 })
      .toBuffer();
    for (const width of missing) {
      const output =
        width === largest
          ? master
          : await sharp(master)
              .resize({ width, withoutEnlargement: true, fit: "inside" })
              .webp({ quality: 80, effort: 2 })
              .toBuffer();
      const target = path.join(dir, renditionFileName(sha, width));
      const tmp = `${target}.${randomUUID()}.tmp`;
      await writeFile(tmp, output);
      await rename(tmp, target);
      renditions[String(width)] = output.byteLength;
    }
  }
  return { sha, renditions, width: metadata.width, height: metadata.height, contentType };
}

/**
 * The URL the worker fetches for a stored row. A retailer that renamed its
 * image CDN keeps publishing the retired host; the adapter declares the move
 * (`RetailerSource.imageUrlAliases`) and the same path is fetched from the
 * current host. The `images.source_url` column keeps the published URL, so
 * the card's source lookup still matches what the ingester stored.
 */
export function imageFetchUrl(
  sourceUrl: string,
  aliases?: Readonly<Record<string, string>>,
): string {
  if (!aliases) return sourceUrl;
  try {
    const parsed = new URL(sourceUrl);
    const liveHost = aliases[parsed.hostname];
    if (!liveHost) return sourceUrl;
    parsed.hostname = liveHost;
    return parsed.toString();
  } catch {
    return sourceUrl;
  }
}

export interface PendingImageRow {
  id: string;
  product_id: string;
  retailer_id: string;
  /** The retailer's catalog slug, so the worker can apply its host aliases. */
  retailer_slug: string;
  source_url: string;
  position: number;
  attempts: number;
}

export interface ImageStoreOptions extends ImageFetchOptions {
  dir?: string;
  now?: () => Date;
  log?: (message: string, data?: Record<string, unknown>) => void;
  /** Per-retailer image-host moves, keyed by retailer slug. */
  imageUrlAliases?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  /** Per-retailer image-URL moves (host and path), keyed by retailer slug. */
  imageUrlRewrites?: Readonly<Record<string, (url: string) => string | null>>;
  /** Per-retailer page URLs to send as the image Referer, keyed by slug. */
  imageReferers?: Readonly<Record<string, string>>;
  /**
   * Per-retailer egress opt-in, keyed by slug. A store whose edge refuses the
   * box's own address (Boutiqaat, Ace Hardware, Home Centre) ingests through
   * the Kuwait proxy; its image host must be fetched the same way, or the
   * images answer the box's address with a 403/network error while the offers
   * ingest fine.
   */
  imageEgress?: Readonly<Record<string, Egress>>;
  /**
   * Per-retailer photo concurrency, keyed by slug. Defaults to the host-wide
   * politeness cap; a store whose photos are read through the browser pool
   * declares a higher number so its backlog drains in parallel with the other
   * hosts instead of behind them.
   */
  imageConcurrency?: Readonly<Record<string, number>>;
  /** Per-retailer fetch mode, keyed by slug: `"browser"` skips the plain fetch. */
  imageFetch?: Readonly<Record<string, "plain" | "browser">>;
  /** Called when a row settles, so a caller can react to a host's refusals. */
  onOutcome?: (row: PendingImageRow, outcome: "stored" | "retry" | "failed", reason: string) => void;
}

/** One proxy dispatcher per declared egress; the proxy pools its connections. */
const egressAgents = new Map<Egress, ReturnType<typeof egressAgent>>();

function egressAgentFor(egress: Egress | undefined): ReturnType<typeof egressAgent> {
  if (!egress) return null;
  const existing = egressAgents.get(egress);
  if (existing) return existing;
  const agent = egressAgent(egress);
  egressAgents.set(egress, agent);
  return agent;
}

/**
 * The URL the worker fetches for a stored row: the adapter's own move first
 * (a feed still publishing a retired cached-image path), then the declared
 * host aliases. The row keeps the published URL as provenance.
 */
export function imageFetchUrlFor(
  sourceUrl: string,
  slug: string,
  options: Pick<ImageStoreOptions, "imageUrlAliases" | "imageUrlRewrites">,
): string {
  const rewrite = options.imageUrlRewrites?.[slug];
  const rewritten = rewrite ? rewrite(sourceUrl) : sourceUrl;
  return imageFetchUrl(rewritten ?? sourceUrl, options.imageUrlAliases?.[slug]);
}

/**
 * Store one image row. Returns `stored` when the files and the row are
 * written, `retry` when a transient failure leaves the row pending, and
 * `failed` when the attempt budget is spent.
 */
export async function storeImageRow(
  db: CatalogDb,
  row: PendingImageRow,
  options: ImageStoreOptions = {},
): Promise<"stored" | "retry" | "failed"> {
  const log = options.log;
  const fetchUrl = imageFetchUrlFor(row.source_url, row.retailer_slug, options);
  try {
    const referer = options.imageReferers?.[row.retailer_slug];
    const egress = options.imageEgress?.[row.retailer_slug];
    const agent = egressAgentFor(egress);
    const fetchOptions: ImageFetchOptions = {
      ...options,
      retailer: row.retailer_slug,
      ...(options.imageFetch?.[row.retailer_slug] === "browser" ? { preferBrowser: true } : {}),
      ...(egress ? { egress } : {}),
      ...(agent
        ? { fetchImpl: (url: string, init?: RequestInit) => egressFetch(url, init, agent) as Promise<Response> }
        : {}),
      ...(referer ? { referer } : {}),
    };
    const { bytes, contentType } = await fetchImageBytes(fetchUrl, fetchOptions);
    const rendered = await renderAndWrite(bytes, contentType, options.dir ?? imageDir());
    // A store's placeholder is a valid image, so the byte and content-type
    // checks accept it. The content hash is what says "this is not a photo":
    // leave the row failed so the product resolves to another store's photo or
    // the category illustration instead of painting the logo.
    if (PLACEHOLDER_IMAGE_HASHES.has(rendered.sha)) {
      await db.query(
        `update images
            set status = 'failed', last_error = 'placeholder', claimed_at = null,
                sha = $2, content_type = $3, width = $4, height = $5,
                renditions = $6::jsonb, fetched_at = $7
          where id = $1`,
        [
          row.id,
          rendered.sha,
          contentType,
          rendered.width,
          rendered.height,
          JSON.stringify(rendered.renditions),
          (options.now?.() ?? new Date()).toISOString(),
        ],
      );
      log?.("image-placeholder", { image: row.id, retailer: row.retailer_slug, url: row.source_url });
      options.onOutcome?.(row, "failed", "placeholder");
      return "failed";
    }
    const renditions = rendered.renditions;
    const total = Object.values(renditions).reduce((sum, value) => sum + value, 0);
    await db.query(
      `update images
          set status = 'stored', stored_path = $2, sha = $2, content_type = $3,
              width = $4, height = $5, renditions = $6::jsonb, bytes = $7,
              fetched_at = $8, claimed_at = null, last_error = null
        where id = $1`,
      [
        row.id,
        rendered.sha,
        contentType,
        rendered.width,
        rendered.height,
        JSON.stringify(renditions),
        total,
        (options.now?.() ?? new Date()).toISOString(),
      ],
    );
    options.onOutcome?.(row, "stored", "");
    return "stored";
  } catch (error) {
    const reason =
      error instanceof ImageStoreError || error instanceof ImageUrlError
        ? error.reason
        : error instanceof Error
          ? error.message.slice(0, 200)
          : "unknown";
    const exhausted = row.attempts >= IMAGE_MAX_ATTEMPTS;
    await db.query(
      `update images
          set status = $2, claimed_at = null, last_error = $3
        where id = $1`,
      [row.id, exhausted ? "failed" : "pending", reason],
    );
    log?.(exhausted ? "image-failed" : "image-retry", {
      image: row.id,
      retailer: row.retailer_slug,
      url: row.source_url,
      ...(fetchUrl !== row.source_url ? { fetchUrl } : {}),
      attempts: row.attempts,
      reason,
    });
    const outcome = exhausted ? "failed" : "retry";
    options.onOutcome?.(row, outcome, reason);
    return outcome;
  }
}

/**
 * Re-queue failures that a source can recover from. A retailer CDN that
 * answers 502/429/timeout for a few minutes must not leave its products
 * imageless forever. A 403 is a block, not a transient fault: it goes to the
 * daily backfill instead of being asked again every hour. Structural failures
 * (a 404, a non-image body, a spacer pixel, a non-public URL) are left failed
 * so the queue cannot churn on them. `host-blocked` is the batch-level park
 * after a host refused a handful of rows; it says the host refused THIS batch,
 * not that it will refuse tomorrow, so it comes back on the hourly retry too.
 *
 * Bounded and rate-limited: at most `max` rows per call, and a row is retried
 * at most once per `minAgeMinutes`, tracked in `requeued_at`.
 */
export async function requeueTransientImageFailures(
  db: CatalogDb,
  options: { max?: number; minAgeMinutes?: number } = {},
): Promise<number> {
  const max = options.max ?? 2000;
  const minAgeMinutes = options.minAgeMinutes ?? 60;
  const { rows } = await db.query<{ id: string }>(
    `update images
        set status = 'pending', attempts = 0, claimed_at = null, requeued_at = now()
      where id in (
        select id from images
         where status = 'failed'
           and (requeued_at is null or requeued_at < now() - ($2 || ' minutes')::interval)
           and last_error ~ '^(http-(408|425|429|5[0-9][0-9])([|][^|]*)?|timeout|network|empty-body|host-blocked|dns-failed|dns-empty)$'
         order by requeued_at asc nulls first
         limit $1
         for update skip locked
      )
      returning id`,
    [max, String(minAgeMinutes)],
  );
  return rows.length;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Failures that will not change by asking again: the URL is gone, the body is
 * not an image, or the bytes cannot become a rendition. Retrying them forever
 * only churns the queue (and a blocked host's budget).
 */
const PERMANENT_IMAGE_FAILURE = String.raw`^(http-(404|410)([|][^|]*)?|not-an-image|too-small|undecodable|no-dimensions|not-a-public-https-url|bad-redirect|redirect-without-location|too-many-redirects|placeholder)$`;

/**
 * Re-queue failed rows that have not been retried in `minAgeMinutes`, whatever
 * their last error except the permanent ones above. A row that failed once on a
 * spacer pixel or a CDN that has since recovered would keep its product
 * imageless forever without this. The backfill is bounded per call, and
 * `requeued_at` means a row that keeps failing is retried about once a day
 * instead of on every worker tick.
 */
export async function requeueStaleImageFailures(
  db: CatalogDb,
  options: { max?: number; minAgeMinutes?: number } = {},
): Promise<number> {
  const max = options.max ?? 5000;
  const minAgeMinutes = options.minAgeMinutes ?? 24 * 60;
  const { rows } = await db.query<{ id: string }>(
    `update images
        set status = 'pending', attempts = 0, claimed_at = null, requeued_at = now()
      where id in (
        select id from images
         where status = 'failed'
           and (requeued_at is null or requeued_at < now() - ($2 || ' minutes')::interval)
           and (last_error is null or last_error !~ $3)
         order by requeued_at asc nulls first
         limit $1
         for update skip locked
      )
      returning id`,
    [max, String(minAgeMinutes), PERMANENT_IMAGE_FAILURE],
  );
  return rows.length;
}

/**
 * Re-queue the rows a retailer's image-host move made unreachable. A source
 * that renamed its CDN left its earlier rows failed on a host that no longer
 * resolves; those failures say nothing about the product photo. Once, at
 * worker start, every failed row whose published URL still names a retired
 * host goes back to pending, and `storeImageRow` fetches it from the live
 * host. Rows already stored or pending are untouched, so a restart does not
 * restart the work.
 */
export async function requeueImagesForAliasedHosts(
  db: CatalogDb,
  aliases: Readonly<Record<string, Readonly<Record<string, string>>>>,
): Promise<number> {
  let total = 0;
  for (const [slug, hosts] of Object.entries(aliases)) {
    const retired = Object.keys(hosts);
    if (retired.length === 0) continue;
    const pattern = `//(${retired.map(escapeRegex).join("|")})/`;
    const { rows } = await db.query<{ count: number }>(
      `with updated as (
         update images i
            set status = 'pending', attempts = 0, claimed_at = null,
                last_error = null, requeued_at = now()
           from retailers r
          where i.retailer_id = r.id
            and r.slug = $1
            and i.status = 'failed'
            and i.source_url ~ $2
          returning i.id
       )
       select count(*)::int as count from updated`,
      [slug, pattern],
    );
    total += rows[0]?.count ?? 0;
  }
  return total;
}

/**
 * This process is the only image worker, so any claim it finds at startup was
 * left by a predecessor a deploy killed mid-fetch. Those rows stay unclaimable
 * for the whole 15-minute lease, and a box that redeploys every few minutes
 * would never drain an image at all: each restart inherits the previous
 * worker's locks. Release them once at startup — fetching a row twice is
 * idempotent, leaving it unclaimed is a missing photo.
 */
export async function releaseOrphanedImageClaims(db: CatalogDb): Promise<number> {
  const { rows } = await db.query<{ id: string }>(
    `update images
        set claimed_at = null
      where status = 'pending' and claimed_at is not null
      returning id`,
  );
  return rows.length;
}

export interface ImageBatchOptions extends ImageStoreOptions {
  batchSize?: number;
  concurrency?: number;
  signal?: AbortSignal;
  /**
   * Per-row deadline. A photo fetch that never settles (a store proxy accepts
   * the connection and never answers) would otherwise hold its host slot and
   * the whole batch forever. At the deadline the row is marked retry and the
   * slot is freed; the abandoned fetch may still write `stored` if it lands.
   */
  rowTimeoutMs?: number;
}

export interface ImageBatchResult {
  claimed: number;
  stored: number;
  retry: number;
  failed: number;
  /** Rows parked because their host refused the batch (retried next day). */
  blocked: number;
  bytes: number;
  pending: number;
}

/**
 * Claim up to `batchSize` pending rows for this worker. The card image
 * (position 0, the retailer's main photo) is claimed before gallery extras: a
 * product whose main photo is still pending is an imageless card, while
 * positions 1+ only add gallery shots. Within a retailer, a row that has not
 * spent an attempt goes first, so a failing edge retries behind fresh work.
 *
 * Card images are drawn round-robin across retailers. A batch drawn from one
 * retailer's backlog saturates that host's two slots and leaves the other
 * workers idle, so several hosts' card photos drain in parallel; the per-host
 * pacing in `processPendingImages` still keeps every CDN polite. Gallery rows
 * fill whatever the card images did not claim.
 *
 * The card rows are drawn from products that have NO stored photo yet first.
 * The card metric counts a product once, and a second offer of a product that
 * already has a photo costs a download without moving it; on the live queue
 * about three in five stored photos were landing on an already-covered
 * product. When every uncovered product is drained, the rest of the batch
 * falls back to the ordinary order so gallery extras keep filling in.
 *
 * Every position of an uncovered product is eligible, card image first: when a
 * product's main photo is dead (a 404, a spacer pixel) its gallery shot is the
 * one that puts a real photo on the card.
 */
export async function claimPendingImages(
  db: CatalogDb,
  batchSize: number,
  weights?: Readonly<Record<string, number>>,
): Promise<PendingImageRow[]> {
  const perRetailer = Math.max(2, Math.ceil(batchSize / 6));
  // An uncovered product is the only thing that moves the card metric, so a
  // store holding that backlog is not paced to a sixth of the batch: a store
  // whose card photos are failing (a CDN that 502s) would otherwise need one
  // batch per few dozen rows while the rest of the batch fills with gallery
  // extras that change nothing.
  const perRetailerUncovered = Math.max(perRetailer, Math.ceil(batchSize / 2));
  // A store that declared its photo concurrency has that many slots it can
  // keep busy, and a store with a huge backlog should fill them instead of
  // taking the same flat share as a store with a handful of rows. The claim
  // gives each store up to eight times its declared slots and orders the batch
  // by that weight, so Boutiqaat's 36k backlog is not paced to a handful of
  // photos per batch while its browser slots sit idle.
  const weightMap = JSON.stringify(weights ?? {});
  const { rows: uncovered } = await db.query<{ id: string }>(
    `with quota as (
       select r.id as retailer_id,
              greatest($3, coalesce((($4::jsonb) ->> r.slug)::int, 0) * 8) as weight,
              coalesce((($4::jsonb) ->> r.slug)::int, 1) as share
         from retailers r
     ),
     ranked as (
       select i.id, i.created_at, q.weight, q.share,
              row_number() over (
                partition by i.retailer_id
                order by i.position asc, i.attempts asc, i.created_at asc
              ) as rn
         from images i
         join quota q on q.retailer_id = i.retailer_id
        where i.status = 'pending'
          and (i.claimed_at is null or i.claimed_at < now() - ($2 || ' minutes')::interval)
          and not exists (
                select 1 from images s
                 where s.product_id = i.product_id and s.status = 'stored'
              )
     )
     select id from ranked
      where rn <= weight
      order by rn::float / share asc, created_at asc
      limit $1`,
    [batchSize, String(IMAGE_CLAIM_LEASE_MINUTES), perRetailerUncovered, weightMap],
  );
  const ids = uncovered.map((row) => row.id);
  if (ids.length < batchSize) {
    const { rows: cardRows } = await db.query<{ id: string }>(
      `select id from (
         select id, created_at,
                row_number() over (
                  partition by retailer_id
                  order by attempts asc, created_at asc
                ) as rn
           from images
          where status = 'pending'
            and position = 0
            and not (id = any($4::uuid[]))
            and (claimed_at is null or claimed_at < now() - ($2 || ' minutes')::interval)
       ) ranked
       where rn <= $3
       order by rn asc, created_at asc
       limit $1`,
      [batchSize - ids.length, String(IMAGE_CLAIM_LEASE_MINUTES), perRetailer, ids],
    );
    ids.push(...cardRows.map((row) => row.id));
  }
  if (ids.length < batchSize) {
    const { rows: extras } = await db.query<{ id: string }>(
      `select id from images
        where status = 'pending'
          and position > 0
          and not (id = any($2::uuid[]))
          and (claimed_at is null or claimed_at < now() - ($3 || ' minutes')::interval)
        order by attempts asc, created_at asc
        limit $1`,
      [batchSize - ids.length, ids, String(IMAGE_CLAIM_LEASE_MINUTES)],
    );
    ids.push(...extras.map((row) => row.id));
  }
  if (ids.length === 0) return [];
  const { rows } = await db.query<PendingImageRow>(
    `update images i
        set claimed_at = now(), attempts = i.attempts + 1
       from retailers r
      where r.id = i.retailer_id
        and i.id = any($1::uuid[])
      returning i.id, i.product_id, i.retailer_id, r.slug as retailer_slug,
                i.source_url, i.position, i.attempts`,
    [ids],
  );
  return rows;
}

/**
 * Park rows a blocked host did not get to. They leave the pending queue (so the
 * next batch does not claim them again) and the daily backfill retries them.
 */
async function failImageRows(db: CatalogDb, ids: string[], reason: string): Promise<number> {
  if (ids.length === 0) return 0;
  const { rows } = await db.query<{ id: string }>(
    `update images
        set status = 'failed', claimed_at = null, last_error = $2
      where id = any($1::uuid[]) and status <> 'stored'
      returning id`,
    [ids, reason],
  );
  return rows.length;
}

/**
 * One image job: claim a bounded batch and store it with a small pool. The
 * pool is per-host-friendly (a CDN is a static file server, not an API), so a
 * burst of cards cannot fan out into a burst of upstream requests.
 */
export async function processPendingImages(
  db: CatalogDb,
  options: ImageBatchOptions = {},
): Promise<ImageBatchResult> {
  const batchSize = options.batchSize ?? 200;
  const concurrency = Math.max(1, Math.min(options.concurrency ?? 6, batchSize));
  const rows = await claimPendingImages(db, batchSize, options.imageConcurrency);
  const result: ImageBatchResult = {
    claimed: rows.length,
    stored: 0,
    retry: 0,
    failed: 0,
    blocked: 0,
    bytes: 0,
    pending: 0,
  };

  // A retailer's CDN is a static file server, not an API: Alpha Store answers
  // 502 when four of its photos are in flight at once and 200 when they are
  // serial. Cap each host separately so a batch dominated by one retailer
  // cannot become a burst against it, while other hosts still run in parallel.
  // A store that declares `imageConcurrency` raises its own cap; the default
  // keeps every other host at the polite two.
  const hostInFlight = new Map<string, number>();
  const hostWaiters = new Map<string, Array<() => void>>();
  const hostOf = (row: PendingImageRow): string => {
    const url = imageFetchUrlFor(row.source_url, row.retailer_slug, options);
    try {
      return new URL(url).hostname;
    } catch {
      return "";
    }
  };
  const hostLimit = (row: PendingImageRow): number => {
    const declared = options.imageConcurrency?.[row.retailer_slug];
    return Number.isFinite(declared) && (declared as number) > 0
      ? Math.min(Math.floor(declared as number), batchSize)
      : PER_HOST_IMAGE_CONCURRENCY;
  };
  const acquireHost = async (host: string, limit: number): Promise<void> => {
    if (!host) return;
    for (;;) {
      const active = hostInFlight.get(host) ?? 0;
      if (active < limit) {
        hostInFlight.set(host, active + 1);
        return;
      }
      await new Promise<void>((resolve) => {
        const queue = hostWaiters.get(host) ?? [];
        queue.push(resolve);
        hostWaiters.set(host, queue);
      });
    }
  };
  const releaseHost = (host: string): void => {
    if (!host) return;
    hostInFlight.set(host, Math.max(0, (hostInFlight.get(host) ?? 1) - 1));
    const next = hostWaiters.get(host)?.shift();
    next?.();
  };
  // IKEA's edge answers 403 when the box asks for its photos faster than a
  // shopper would. A per-host start gap keeps the whole catalog sweep polite.
  const hostNextStart = new Map<string, number>();
  const paceHost = async (host: string): Promise<void> => {
    if (!host) return;
    const now = Date.now();
    const next = hostNextStart.get(host) ?? 0;
    if (next > now) await new Promise((resolve) => setTimeout(resolve, next - now));
    hostNextStart.set(host, Date.now() + PER_HOST_IMAGE_MIN_GAP_MS);
  };

  // A host that refuses (403/429) is not asked for its whole batch: after a
  // handful of refusals its remaining claimed rows are parked as failed, so
  // the next batch does not immediately re-claim them and the daily backfill
  // retries them once instead of the worker hammering the edge every tick.
  const hostRefusals = new Map<string, number>();
  const hostBlocked = new Set<string>();
  const claimedByHost = new Map<string, string[]>();
  for (const row of rows) {
    const host = hostOf(row);
    if (!host) continue;
    const ids = claimedByHost.get(host) ?? [];
    ids.push(row.id);
    claimedByHost.set(host, ids);
  }

  let cursor = 0;
  // A deploy restart must not wait out a row's 90 s fetch budget: the abort
  // races the in-flight row, hands it back to the queue and frees the slot.
  // The abandoned fetch may still land and write `stored`, which is harmless.
  const aborted = new Promise<"abort">((resolve) => {
    const signal = options.signal;
    if (!signal) return;
    if (signal.aborted) resolve("abort");
    else signal.addEventListener("abort", () => resolve("abort"), { once: true });
  });
  const worker = async (): Promise<void> => {
    for (;;) {
      if (options.signal?.aborted) return;
      const index = cursor++;
      const row = rows[index];
      if (!row) return;
      const host = hostOf(row);
      if (host && hostBlocked.has(host)) {
        await failImageRows(db, [row.id], HOST_BLOCKED_REASON);
        continue;
      }
      await acquireHost(host, hostLimit(row));
      await paceHost(host);
      const rowTimeoutMs = options.rowTimeoutMs ?? IMAGE_ROW_DEADLINE_MS;
      let reason = "";
      try {
        const settled = storeImageRow(db, row, {
          ...options,
          onOutcome: (_row, outcome, why) => {
            options.onOutcome?.(_row, outcome, why);
            reason = why;
          },
        });
        const outcome = await Promise.race([
          settled,
          new Promise<"retry">((resolve) => setTimeout(() => resolve("retry"), rowTimeoutMs)),
          aborted,
        ]);
        if (outcome === "abort") {
          // Hand the row back so the next process claims it; this slot exits.
          await db.query(
            `update images
                set status = 'pending', claimed_at = null, last_error = 'stopped'
              where id = $1 and status = 'pending'`,
            [row.id],
          );
          result.retry += 1;
          options.log?.("image-row-aborted", { image: row.id, retailer: row.retailer_slug });
          return;
        }
        if (outcome === "retry" && reason === "") {
          // The photo fetch never settled inside the row's budget. Hand the row
          // back so the queue does not hold it as claimed, and free this slot
          // now; the abandoned fetch may still land and write `stored`.
          await db.query(
            `update images
                set status = 'pending', claimed_at = null, last_error = 'timeout'
              where id = $1 and status = 'pending'`,
            [row.id],
          );
          options.log?.("image-row-timeout", {
            image: row.id,
            retailer: row.retailer_slug,
            url: row.source_url,
            ms: rowTimeoutMs,
          });
        }
        if (outcome === "stored") {
          result.stored += 1;
        } else if (outcome === "retry") {
          result.retry += 1;
        } else {
          result.failed += 1;
        }
        if (outcome !== "stored" && /^http-(403|429)/.test(reason)) {
          // A browser-only store's refusal is one attempt failing, not the
          // host refusing the box: its photos answer the browser on another
          // try, and parking its whole batch on five refusals kept a 36k
          // backlog out of the queue for a day. The per-host concurrency and
          // pacing already keep that store polite.
          if (options.imageFetch?.[row.retailer_slug] === "browser") continue;
          const refusals = (hostRefusals.get(host) ?? 0) + 1;
          hostRefusals.set(host, refusals);
          if (refusals === HOST_REFUSAL_LIMIT) {
            hostBlocked.add(host);
            options.log?.("image-host-blocked", { host, refusals });
          }
        }
      } finally {
        releaseHost(host);
      }
    }
  };
  await Promise.all(Array.from({ length: concurrency }, () => worker()));

  // Park every claimed row of a host that refused, including the ones already
  // sent back to `pending`; otherwise the next batch claims them again.
  for (const host of hostBlocked) {
    const parked = await failImageRows(db, claimedByHost.get(host) ?? [], HOST_BLOCKED_REASON);
    result.blocked += parked;
  }

  const { rows: counts } = await db.query<{ pending: number }>(
    "select count(*)::int as pending from images where status = 'pending'",
  );
  result.pending = counts[0]?.pending ?? 0;
  if (result.stored > 0) {
    const { rows: weight } = await db.query<{ bytes: number }>(
      "select coalesce(sum(bytes), 0)::double precision as bytes from images where status = 'stored'",
    );
    result.bytes = weight[0]?.bytes ?? 0;
  }
  return result;
}
