/**
 * Per-store egress opt-in.
 *
 * The Kuwait proxy carries ONLY the lanes that need it. A source opts in with
 * `egress: "kw"`; every other store, the image worker, the database and the
 * app keep using the box's own address. Nothing here sets `HTTPS_PROXY`,
 * `HTTP_PROXY` or `ALL_PROXY` on the process — the proxy is a per-request
 * dispatcher (and a dedicated browser context), so one store's opt-in cannot
 * move another store's traffic.
 *
 * If the proxy address is missing or the tunnel is down, the lane fails with a
 * clear "kw egress unreachable" error. It never falls back to the box IP,
 * because a silent fallback would re-introduce the block the opt-in exists to
 * avoid.
 */
import { ProxyAgent, fetch as undiciFetch } from "undici";

export const KW_EGRESS_ENV = "REEMCO_KW_EGRESS_PROXY";

export type Egress = "kw";

/** The Kuwait egress address, or a clear failure. */
export function kwEgressProxy(env: Record<string, string | undefined> = process.env): string {
  const value = env[KW_EGRESS_ENV]?.trim();
  if (!value) throw new Error(`kw egress unreachable: ${KW_EGRESS_ENV} is not set`);
  return value;
}

/**
 * The proxy dispatcher for a source's declared egress, or null when the source
 * did not opt in. This is the only place a store gets the Kuwait proxy.
 */
export function egressAgent(egress: Egress | undefined, env: Record<string, string | undefined> = process.env): ProxyAgent | null {
  if (egress !== "kw") return null;
  return new ProxyAgent(kwEgressProxy(env));
}

/** Fetch through the store's own egress; a dead tunnel is a named failure. */
export async function egressFetch(
  url: string,
  init: RequestInit | undefined,
  agent: ProxyAgent,
): Promise<Response> {
  try {
    return (await undiciFetch(url, { ...init, dispatcher: agent } as Parameters<typeof undiciFetch>[1])) as unknown as Response;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`kw egress unreachable: ${message}`);
  }
}

/** Close a dispatcher's pooled connections (worker shutdown / tests). */
export async function closeEgressAgent(agent: ProxyAgent | null): Promise<void> {
  await agent?.close().catch(() => {});
}
