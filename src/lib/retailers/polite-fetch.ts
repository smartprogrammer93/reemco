/**
 * The one polite HTTP client every ingester uses.
 *
 * Enforces the retailer's declared politeness: concurrency, requests/minute,
 * minimum gap, robots.txt (disallow rules and crawl-delay), an honest
 * User-Agent, and exponential backoff with Retry-After on 429/5xx.
 *
 * Ingesters never call the global `fetch` directly, so there is exactly one
 * place where a retailer's rate limit lives.
 */
import { egressAgent, egressFetch } from "@/lib/retailers/egress";
import type { IngestContext, IngestCursor, PolitenessConfig } from "@/lib/retailers/types";

export interface PoliteFetchStats {
  requests: number;
  retries: number;
  http429: number;
  http403: number;
  http5xx: number;
  robotsBlocked: number;
}

/**
 * A 200 HTML response can still be the retailer's bot-protection shell. These
 * are the markers Cloudflare/Akamai use; a page that carries one is treated as
 * a 403 and the run stops instead of parsing an empty document.
 */
const BOT_BLOCK_MARKERS =
  /Just a moment|Attention Required|Sorry, you have been blocked|cf-error-details|Enable JavaScript and cookies|Checking your browser/i;

/** True when an HTML body is a block/challenge shell, not the page. */
export function isBotBlockPage(html: string): boolean {
  return html.trim() === "" || BOT_BLOCK_MARKERS.test(html);
}

function isHtmlResponse(response: Response): boolean {
  const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
  return contentType.includes("text/html") || contentType.includes("application/xhtml");
}

export interface PoliteFetchError extends Error {
  status?: number;
  url: string;
  attempts: number;
}

export interface RobotsRules {
  allow: string[];
  disallow: string[];
  crawlDelayMs?: number;
}

/** A request that has not answered in this window is a stalled socket, not a
 *  slow retailer: without a bound, one hung connection wedges the worker tick
 *  (the scheduler drains jobs in one process, so every later retailer waits). */
export const DEFAULT_REQUEST_TIMEOUT_MS = 30_000;
/** robots.txt is a small text file; a slow one must not delay the sweep. */
const ROBOTS_TIMEOUT_MS = 10_000;

export interface PoliteFetchOptions {
  politeness: PolitenessConfig;
  /** Injected for tests; defaults to global fetch. */
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  /** Injected for tests; defaults to a real timer. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Injected for tests; defaults to Date.now. */
  now?: () => number;
  /** Injected for tests; defaults to Math.random (backoff jitter). */
  random?: () => number;
  /**
   * The store's declared egress. `"kw"` routes THIS store's requests through
   * the Kuwait proxy with a per-request dispatcher; every other store keeps
   * the box's own address. No process-wide proxy env var is used.
   */
  egress?: "kw";
}

export interface PoliteFetcher {
  fetch(url: string, init?: RequestInit): Promise<Response>;
  stats: PoliteFetchStats;
  robotsFor(origin: string): Promise<RobotsRules | null>;
}

function abortError(): Error {
  const error = new Error("aborted");
  error.name = "AbortError";
  return error;
}

async function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) throw abortError();
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** Parse a robots.txt body for our agent (or `*`). Longest match wins; allow beats disallow on a tie. */
export function parseRobots(body: string, userAgentToken = "reemcobot"): RobotsRules {
  const groups: { agents: string[]; allow: string[]; disallow: string[]; crawlDelayMs?: number }[] = [];
  let current: (typeof groups)[number] | null = null;
  let expectingAgents = false;

  for (const rawLine of body.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, "").trim();
    if (!line) continue;
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();

    if (field === "user-agent") {
      if (!current || !expectingAgents) {
        current = { agents: [], allow: [], disallow: [] };
        groups.push(current);
        expectingAgents = true;
      }
      current.agents.push(value.toLowerCase());
      continue;
    }
    if (!current) continue;
    expectingAgents = false;
    if (field === "allow") current.allow.push(value);
    else if (field === "disallow") {
      if (value) current.disallow.push(value);
    } else if (field === "crawl-delay") {
      const seconds = Number(value);
      if (Number.isFinite(seconds) && seconds >= 0) current.crawlDelayMs = seconds * 1000;
    }
  }

  const matching = groups.filter((group) =>
    group.agents.some((agent) => agent === "*" || agent.includes(userAgentToken)),
  );
  const rules: RobotsRules = { allow: [], disallow: [] };
  for (const group of matching) {
    rules.allow.push(...group.allow);
    rules.disallow.push(...group.disallow);
    if (group.crawlDelayMs != null) {
      rules.crawlDelayMs = Math.max(rules.crawlDelayMs ?? 0, group.crawlDelayMs);
    }
  }
  return rules;
}

/** Does a robots rule path match this URL path? `*` is a suffix wildcard; everything else is a prefix. */
function matchesRule(rule: string, path: string): boolean {
  const normalized = rule.replace(/\$$/, "");
  if (normalized.includes("*")) {
    const [head, tail] = normalized.split("*");
    return path.startsWith(head) && path.endsWith(tail);
  }
  return path.startsWith(normalized);
}

export function robotsAllows(rules: RobotsRules | null, path: string): boolean {
  if (!rules) return true;
  let best: { allow: boolean; length: number } | null = null;
  for (const rule of rules.disallow) {
    if (!matchesRule(rule, path)) continue;
    if (!best || rule.length > best.length) best = { allow: false, length: rule.length };
  }
  for (const rule of rules.allow) {
    if (!matchesRule(rule, path)) continue;
    if (!best || rule.length >= best.length) best = { allow: true, length: rule.length };
  }
  return best?.allow ?? true;
}

function retryAfterMs(response: Response, nowMs: number): number | null {
  const header = response.headers.get("retry-after");
  if (!header) return null;
  const seconds = Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(header);
  if (Number.isFinite(date)) return Math.max(0, date - nowMs);
  return null;
}

/**
 * Build a polite fetcher for one retailer. The same instance must be reused for
 * a whole ingest run so the rate budget and robots cache are shared.
 */
export function createPoliteFetcher(options: PoliteFetchOptions): PoliteFetcher {
  const config = options.politeness;
  // Only a source that declared `egress: "kw"` gets the proxy dispatcher; a
  // missing proxy address throws here, so the lane records a named failure
  // instead of quietly using the box's own IP.
  const agent = egressAgent(options.egress);
  const fetchImpl = options.fetchImpl ?? (agent ? (url, init) => egressFetch(url, init, agent) : (url, init) => fetch(url, init));
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? (() => Date.now());
  const random = options.random ?? Math.random;

  const stats: PoliteFetchStats = {
    requests: 0,
    retries: 0,
    http429: 0,
    http403: 0,
    http5xx: 0,
    robotsBlocked: 0,
  };
  const robotsCache = new Map<string, Promise<RobotsRules | null>>();
  const starts: number[] = [];
  let active = 0;
  let lastStartAt: number | null = null;
  const waiters: Array<() => void> = [];

  async function acquire(signal?: AbortSignal): Promise<void> {
    if (active >= config.concurrency) {
      await new Promise<void>((resolve) => waiters.push(resolve));
    }
    active += 1;
    try {
      // Token bucket over a trailing minute plus the minimum gap. A waiter that
      // wakes with the slot already taken (a concurrent request started first)
      // sleeps again; it never proceeds past the declared budget. The only exit
      // that skips a wait is a clock that did not move at all (a test double or
      // a suspended timer), where recomputing the same wait would spin forever.
      for (;;) {
        if (signal?.aborted) throw abortError();
        const t = now();
        while (starts.length > 0 && t - starts[0] >= 60_000) starts.shift();
        let waitMs = 0;
        if (starts.length >= config.requestsPerMinute) {
          waitMs = Math.max(waitMs, 60_000 - (t - starts[0]) + 5);
        }
        if (lastStartAt != null && t - lastStartAt < config.minGapMs) {
          waitMs = Math.max(waitMs, config.minGapMs - (t - lastStartAt));
        }
        if (waitMs <= 0) break;
        const before = t;
        await sleep(waitMs, signal);
        if (now() === before) break;
      }
      lastStartAt = now();
      starts.push(lastStartAt);
    } catch (error) {
      active -= 1;
      waiters.shift()?.();
      throw error;
    }
  }

  function release(): void {
    active -= 1;
    waiters.shift()?.();
  }

  async function robotsFor(origin: string): Promise<RobotsRules | null> {
    if (!config.respectRobotsTxt) return null;
    let pending = robotsCache.get(origin);
    if (!pending) {
      pending = (async () => {
        // robots.txt is a request to the same host, so it goes through the same
        // bucket: without this, every fresh sweep fired robots.txt and the
        // first catalog page back-to-back, which tripped the Shopify stores'
        // limiter and turned page 1 into a 429 on the whole run.
        await acquire();
        try {
          const response = await fetchImpl(`${origin}/robots.txt`, {
            headers: { "user-agent": config.userAgent },
            signal: AbortSignal.timeout(ROBOTS_TIMEOUT_MS),
          });
          // A missing or broken robots.txt means "no rules", the standard reading.
          if (!response.ok) return null;
          return parseRobots(await response.text());
        } finally {
          release();
        }
      })().catch(() => null);
      robotsCache.set(origin, pending);
    }
    return pending;
  }

  async function fetchPolite(url: string, init?: RequestInit): Promise<Response> {
    const parsed = new URL(url);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" || method === "HEAD") {
      const rules = await robotsFor(parsed.origin);
      if (!robotsAllows(rules, parsed.pathname + parsed.search)) {
        stats.robotsBlocked += 1;
        const error = new Error(`robots.txt disallows ${parsed.pathname}`) as PoliteFetchError;
        error.url = url;
        error.attempts = 0;
        throw error;
      }
      if (rules?.crawlDelayMs && rules.crawlDelayMs > config.minGapMs) {
        // Respect the site's crawl-delay by pausing before the request.
        await sleep(rules.crawlDelayMs - config.minGapMs, init?.signal ?? undefined);
      }
    }

    const headers: Record<string, string> = {
      "user-agent": config.userAgent,
      accept: "application/json, text/html;q=0.9, */*;q=0.8",
      ...(init?.headers as Record<string, string> | undefined),
    };

    for (let attempt = 1; attempt <= config.maxAttempts; attempt += 1) {
      await acquire(init?.signal ?? undefined);
      // The caller's signal (when it supplies one) wins, but a shutdown signal
      // must never remove the per-request bound: combine both, so an abort ends
      // the request immediately and a hung connection still times out.
      const signal = init?.signal
        ? AbortSignal.any([init.signal, AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS)])
        : AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS);
      try {
        stats.requests += 1;
        const response = await fetchImpl(url, { ...init, headers, signal });
        if (response.status === 429) {
          stats.http429 += 1;
          stats.retries += 1;
          if (attempt === config.maxAttempts) throw politeError(url, response.status, attempt);
          await sleep(backoffMs(attempt, retryAfterMs(response, now())), init?.signal ?? undefined);
          continue;
        }
        if (response.status >= 500) {
          stats.http5xx += 1;
          stats.retries += 1;
          if (attempt === config.maxAttempts) throw politeError(url, response.status, attempt);
          await sleep(backoffMs(attempt, null), init?.signal ?? undefined);
          continue;
        }
        // 403 is the retailer's answer, not a transient fault: return it and
        // let the ingester stop the run. No retry, no UA or IP trickery.
        if (response.status === 403) {
          stats.http403 += 1;
          return response;
        }
        // A 200 HTML page that is actually a bot-protection shell is the same
        // stop signal. JSON endpoints are not read here.
        if (response.ok && isHtmlResponse(response)) {
          const body = await response.clone().text();
          if (isBotBlockPage(body)) {
            stats.http403 += 1;
            throw politeError(url, 403, attempt);
          }
        }
        return response;
      } catch (error) {
        if ((error as Error).name === "AbortError") throw error;
        if (isPoliteFetchError(error)) throw error;
        // Network failure: retry with backoff, then fail. The cause (DNS, TLS,
        // refused, timeout) is carried into the run error so a lane that dies
        // before it can start is diagnosable from the catalog, not only from
        // the worker's container log.
        stats.retries += 1;
        if (attempt === config.maxAttempts) throw politeError(url, undefined, attempt, error);
        await sleep(backoffMs(attempt, null), init?.signal ?? undefined);
      } finally {
        release();
      }
    }
    throw politeError(url, undefined, config.maxAttempts);
  }

  function backoffMs(attempt: number, retryAfter: number | null): number {
    const exponential = Math.min(config.backoffMaxMs, config.backoffBaseMs * 2 ** (attempt - 1));
    const jitter = Math.floor(random() * Math.min(1000, config.backoffBaseMs));
    const target = retryAfter ?? exponential + jitter;
    return Math.min(config.backoffMaxMs, target);
  }

  return { fetch: fetchPolite, stats, robotsFor };
}

function politeError(
  url: string,
  status: number | undefined,
  attempts: number,
  cause?: unknown,
): PoliteFetchError {
  // undici wraps the real fault one or two levels down ("fetch failed" is only
  // the outer TypeError); walk the chain so the run names the socket error.
  const detail = causeDetail(cause);
  const error = new Error(
    `fetch failed after ${attempts} attempt(s): ${url}${status ? ` (HTTP ${status})` : ""}${detail ? ` — ${detail}` : ""}`,
  ) as PoliteFetchError;
  error.url = url;
  error.attempts = attempts;
  if (status != null) error.status = status;
  return error;
}

function causeDetail(cause: unknown): string {
  const seen = new Set<unknown>();
  let current: unknown = cause;
  let detail = "";
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const value = current as { code?: string; message?: string; cause?: unknown };
    const text = [value.code, value.message]
      .filter((part): part is string => typeof part === "string" && part.length > 0)
      .join(" — ");
    if (text) detail = text;
    current = value.cause;
  }
  return detail;
}

function isPoliteFetchError(error: unknown): error is PoliteFetchError {
  return error instanceof Error && typeof (error as PoliteFetchError).url === "string";
}

/** Build the context an ingester receives: polite fetch, clock, logger, abort. */
export function createIngestContext(
  fetcher: PoliteFetcher,
  options: {
    log?: (message: string, data?: Record<string, unknown>) => void;
    signal?: AbortSignal;
    now?: () => Date;
    /** External ids already stored inside the sweep window, so a resumed sweep skips them. */
    recentExternalIds?: ReadonlySet<string>;
    /** A listing position saved by an interrupted attempt of the same job. */
    cursor?: IngestCursor;
    /** Persist the next listing position on the job row. */
    saveCursor?: (cursor: IngestCursor) => Promise<void>;
  } = {},
): IngestContext {
  const recent = options.recentExternalIds;
  const signal = options.signal;
  return {
    // A shutdown signal aborts the request in flight, so a deploy restart ends
    // the sweep in seconds instead of after the current page's retry budget.
    fetch: (url, init) =>
      signal && !init?.signal ? fetcher.fetch(url, { ...init, signal }) : fetcher.fetch(url, init),
    now: options.now ?? (() => new Date()),
    log: options.log ?? (() => {}),
    signal: options.signal,
    ...(options.cursor ? { cursor: options.cursor } : {}),
    ...(options.saveCursor ? { saveCursor: options.saveCursor } : {}),
    ...(recent
      ? {
          hasRecentOffer: (externalId: string) => recent.has(externalId),
          recentExternalIds: recent,
        }
      : {}),
  };
}
