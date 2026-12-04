/**
 * REEA-1703 — cooperative yielding for the /results collection hot path.
 *
 * The production box is ONE Node process. A burst of concurrent /results
 * walks used to drain a long chain of promise continuations back-to-back:
 * every retailer answer resumed a parse, then a per-retailer staged merge, so
 * the microtask queue kept the loop busy for seconds. `/__commit.txt` is a
 * static file, but it still needs a turn of the event loop — measured
 * 18–22 s under a GPTBot burst (REEA-1697 evidence).
 *
 * Yielding between the heavy synchronous chunks lets the I/O and timer phases
 * run, so the proxy's health check answers promptly while the collection
 * continues. This does not move work off the request path or change any
 * collected data; it bounds how long one continuation can monopolize the
 * loop.
 *
 * `setImmediate` is deliberately the yield primitive: it runs in the check
 * phase, after I/O callbacks have had their turn, and it is not clamped like
 * nested `setTimeout(0)` timers. Server-only module (Node global).
 */
export function yieldToEventLoop(): Promise<void> {
  return new Promise<void>((resolve) => setImmediate(resolve));
}
