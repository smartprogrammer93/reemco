/**
 * REEA-1092 — the freshness-chip matcher shared by the blocking deploy gate.
 *
 * The funnel probe (/api/health) and step 4 of scripts/smoke-check.mjs assert
 * that a live results page renders an honest last-verified chip. REEA-1069
 * AC10 changed the chip copy: a sub-minute age now reads "Updated just now"
 * (AR "حُدِّث الآن") and one minute reads "Updated 1 minute ago". Because a
 * live query stamps offers at 0 minutes, the old "N minutes ago" matcher
 * matched nothing, so /api/health answered 503 on the Shelf build and the
 * deploy rolled back (run 45125867791: "results has 10 cards but no
 * freshness chip"). The probe is the gate, not the UI — the copy is correct,
 * so the matcher accepts both the new and the legacy spellings.
 *
 * REEA-1897 — the catalog shelf's coverage line reads "updated 6 min ago", so
 * the matcher also accepts the abbreviated "min"/"mins" unit.
 *
 * The coverage line is rendered by `localizedUpdatedFor`, whose hour/day copy is
 * "updated 1 hr ago" / "updated 2 days ago". The old matcher only accepted the
 * single-letter "h"/"d" forms, so any catalog whose newest offer was more than
 * an hour old answered the deploy gate 503 ("results has N cards but no
 * freshness chip") even though the page carried an honest chip. An offer under
 * 48 h is still valid under the data policy, so the matcher accepts the real
 * long units ("hr"/"hrs"/"hour"/"hours"/"day"/"days") beside the legacy short
 * ones.
 */
export const FRESH_CHIP_RE =
  "(?:Verified|updated)[ ]*(?:<!--[ ]-->)?[ ]*(?:just now|\\d+[ ]*(?:minutes?|mins?|hours?|hrs?|days?|[hd]) ago|minutes? ago)";

export const FRESH_CHIP_ALT_RE =
  "may be outdated|(?:updated|Verification) date unknown";
