/**
 * REEA-1516 — the results completion clock, in its own leaf module.
 *
 * The stream-close budget and the behind-the-response landing headroom used to
 * live inside `lib/collect/live-search.ts`, which drags every retailer adapter
 * into any module that imports them. `lib/metrics.ts` (the weekly read's
 * recording-cap basis) needs the numbers but not the adapters, so the constants
 * live here and `live-search.ts` re-exports them unchanged for its existing
 * callers. One definition, no drift: the cap the metrics payload publishes and
 * the clock the serve path actually closes on are the same arithmetic.
 */

/**
 * REEA-398 — per-query completion budget for the streamed results page.
 * The page finalizes on this clock: whatever has answered lands in the
 * served document together with its coverage line, and the HTML stream
 * closes instead of staying open until the slowest adapter lands (measured
 * 17-21s on the deployed edge before this budget). Late hops keep running
 * behind the finalized response and fold into the page in place via the
 * follow-up feed (/api/results-followup) — no reload, no bundled snapshot.
 * ~4.5s sits inside the old REEA-398 brief window. REEA-693 item 1 tightens
 * the first-paint guarantee to first offer card <= 3s P95: the finalize clock
 * is what caps the worst case (every stage also resolves on this timer), so
 * the window moves to ~2.8s — inside the 3s bar with room for the streamed
 * swap to land. REEA-756 tightens the full-list bar to < 2.5 s p75 on a
 * throttled Fast-3G client: the document closes earlier (~1.8 s + flush) so
 * the LAST staged boundary — the one that completes the offer list — is still
 * on the wire, not still being produced, inside the 2.5 s line; the first
 * paced round on the served head graded the close tick's tail right ON the
 * line (full-list p75 2507 ms), so the clock moves one more notch with the
 * same arithmetic. Late hops are NOT cut short: the landing window behind the
 * closed document rides STAGE_TAIL_HEADROOM_MS below and stays unchanged
 * (~8 s from the run start) — only the document-close clock moves earlier,
 * exactly as in the REEA-693 item-1 step.
 * REEA-1516 AC-2 — the crawl-shelf cold p90 on `/results` measured 3.153 /
 * 3.320 s on the served head with this clock at 1.8 s. The stream close is the
 * dominant tail term (the shell flushes in ~0.9 s and the finalize clock then
 * adds its whole value), so the clock moves one more notch to 1.5 s; the
 * landing window (deadline + STAGE_TAIL_HEADROOM_MS) still sits inside the
 * documented ~8 s ceiling and every late hop still lands behind the closed
 * document for the follow-up feed. Coverage stays honest: a lane that has not
 * answered by the close is named in the coverage line, not invented.
 */
export const RESULTS_COMPLETION_BUDGET_MS = 1_500;

/**
 * REEA-466 — headroom the staged hop chain gets BEHIND the completion budget:
 * the finalize clock closes the document, the same run's late hops plus one
 * bounded converge round (deepen / widened retry) land inside this headroom,
 * and the write-through / follow-up feed that ride them settle right behind
 * the closed document. Measured before this: the staged default rode the
 * 16 s blocking ceiling instead, so `after()` kept the stream open ~19-25 s
 * after the visible content flushed (QA REEA-467 finding 1). The blocking
 * callers still thread their own LIVE_SEARCH_BUDGET_MS signal.
 * REEA-645 item 1 — raised 400 -> 3500. With the old value the behind-the-
 * response tail ceiling (deadline + headroom ≈ 4.9 s) sat almost exactly on
 * the finalize clock, so the lanes the REEA-607 cycle-1 table caught as
 * standing budget notes (PC Kuwait, BinSina on every query; Nahdi / Next
 * Store / Sultan Center intermittently) died in the tail too and the follow-
 * up feed had nothing left to fold in. The handshake-chain lanes measure
 * ~5–6 s end-to-end behind the deploy edge (REA-416 tier note; REEA-526 /
 * REEA-550 cold-handshake notes), so the tail now rides ~8 s from the run
 * start — still a hard ceiling far under the blocking path, aligned with the
 * follow-up feed's own bounded wait (FOLLOW_UP_WAIT_MS = 8000). First paint
 * is untouched: the finalize clock and the after() race keep their values;
 * the headroom only widens how long late hops may LAND behind the closed
 * document.
 * REEA-693 item 1 — raised 3500 -> 5200 as the finalize clock moved 4500 ->
 * 2800: the landing window measured from the RUN START (deadline + headroom)
 * stays ~8 s either way, so the handshake-chain lanes keep the same room to
 * land behind the closed document and the follow-up feed (FOLLOW_UP_WAIT_MS
 * = 8000) still covers the tail — only the document closes earlier.
 * REEA-756 — raised 5200 -> 6200 as the finalize clock moved 2800 -> 1800
 * (two notches: 2800 -> 2000, then the paced round on the served head showed
 * the close-tick tail sitting right on the 2.5 s line): the same lockstep
 * holds — deadline + headroom stays ~8 s from the run start, the handshake-
 * chain lanes keep their landing room behind the closed document, and only
 * the document-close clock moves earlier with it.
 */
export const STAGE_TAIL_HEADROOM_MS = 6_200;

/**
 * REEA-1703 / REEA-1746 — the crawler document's completion clock.
 *
 * A crawler reads the finished document, so the shelf must actually be on it:
 * the shopper stream's 1.5 s budget closed the document before the slower
 * retailer lanes could answer under a 20-concurrent burst (measured cold 5/20
 * documents with a grid). A crawler gets a longer settle window than a shopper
 * stream, still bounded so the whole serve stays inside the ~5 s signal with
 * the short admission wait and the after() tail (see the results page).
 *
 * REEA-1746 — the number lives here, beside the other two serve clocks, so the
 * page path, the crawler lane budget (lib/collect/crawler-lane-budget.ts) and
 * any reader cite ONE definition instead of three copies that can drift.
 */
export const CRAWLER_COMPLETION_BUDGET_MS = 2_500;
