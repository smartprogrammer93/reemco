/**
 * REEA-1291 — deploy provenance ledger (read side).
 *
 * The defect this fixes: `/api/health` names WHICH build is live but not WHEN
 * it went live, so a QA verdict measured on stamp X could silently stop
 * describing the served head after a later deploy (REEA-1272 PASSed on
 * 7c42e831, then REEA-1280 served a62b750). A reader had to re-read
 * /__commit.txt before and after every measurement and still could not prove
 * the head was stable in between.
 *
 * This module reads the append-only ledger the DEPLOY PATH writes — never a
 * per-query or per-user store. One transition is appended by
 * infra/scripts/deploy-ledger.sh at the exact moment infra/scripts/deploy.sh
 * switches Caddy's upstream to the new slot (and on a revert back), plus an
 * `observed` entry from the 10-minute uptime probe when it sees a head the
 * ledger does not know (a manual image swap / restore). The route is a pure
 * read of that file: no writes on a request, no rate-limit INCR.
 *
 * Storage: one JSON document in the durable `ledger` docker volume mounted
 * read-only into the app at /data/ledger/deploys.json (compose.prod.yml).
 * Retention: the newest 50 transitions; the writer truncates on append, this
 * reader truncates defensively too. The volume is in the backup path set, so
 * provenance survives a restore drill.
 *
 * Shape on disk (written by deploy-ledger.sh):
 *   { version: 1, updated_at, retention_max_entries,
 *     entries: [{ stamp, served_at, slot, mode, event, run_id }] }   // newest first
 *
 * `served_at` is when THAT serving window began. A stamp can appear more than
 * once (deploy → revert → redeploy); each window is a separate transition, so
 * "was the head stable from X to Y?" is answered by looking for any entry in
 * (X, Y] rather than by trusting a single first-seen timestamp. `stamps` also
 * exposes the earliest served_at per distinct stamp, which is literally "when
 * this stamp first went live".
 *
 * Server-only module (node:fs); never import from client code.
 *
 * REEA-1336 — the same read now also publishes `qa_window`: the QA pass window
 * that `infra/scripts/qa-window.sh` writes host-side into the same ledger
 * volume. `deploy.sh` refuses to move the served head while that window is
 * open, so a verdict measured on one stamp cannot be invalidated by a deploy
 * landing mid-pass. Each transition also carries `previous_stamp`, making one
 * ledger row the complete outgoing -> incoming pair the cadence rule asks for.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { resolveBuildStamp } from "@/lib/build-stamp";

/** Newest N transitions retained. The writer enforces it; the reader does too. */
export const DEPLOY_LEDGER_MAX_ENTRIES = 50;

/** Ledger file name inside the mounted volume. */
export const DEPLOY_LEDGER_FILE_NAME = "deploys.json";

/**
 * REEA-1336 — the QA pass window file. Written host-side by
 * infra/scripts/qa-window.sh in the same ledger volume (read-only in the app),
 * so /api/deploys can publish "a pass is in flight, the head is frozen"
 * without a write on the request path.
 */
export const QA_WINDOW_FILE_NAME = "qa-window.json";

/**
 * REEA-1626 — the release-candidate freeze file. Written host-side by
 * `infra/scripts/qa-window.sh freeze-open/freeze-hold/freeze-close` in the same
 * ledger volume (read-only in the app). A commissioned Public-Readiness Gate
 * score pins one served stamp; /api/deploys publishes the hold and its refused
 * pickups so a release decision can cite a stamp that has not moved.
 */
export const RELEASE_FREEZE_FILE_NAME = "release-freeze.json";

/**
 * REEA-1392 — the last deploy attempt file. Written host-side by
 * `deploy-ledger.sh record-attempt` from the workflow's failure path, so a
 * failed deploy gate is visible from `/api/deploys` instead of only in CI logs.
 */
export const LAST_ATTEMPT_FILE_NAME = "last-attempt.json";

/**
 * REEA-1690 — the gate-read pin file. Written host-side by
 * `infra/scripts/qa-window.sh pin-open/pin-hold/pin-close` in the same ledger
 * volume (read-only in the app). A report/QA gate read pinned to one stamp is a
 * hold state: the head must not move while the read is pinned. On 2026-12-04 it
 * did — twice — so /api/deploys now publishes the pin beside the other holds.
 */
export const GATE_READ_PIN_FILE_NAME = "gate-read-pin.json";

/**
 * REEA-1690 — the serve-flip probe file. Written host-side by
 * `infra/scripts/serve-probe.sh` in the same ledger volume (read-only in the
 * app) for every flip: a 10-request shopper-surface probe in the 60 s before
 * and after the switch. /api/deploys publishes the last probe result so a gate
 * read can see whether the flip produced non-200 shopper responses.
 */
export const SERVE_PROBE_FILE_NAME = "serve-probe.json";

/**
 * REEA-1690 — the serve-event cap (AC-3): at most two head flips in a trailing
 * hour unless a rollback is required. Mirrors deploy.sh's serve_rate_guard.
 */
export const SERVE_EVENTS_PER_HOUR_MAX = 2;

/** REEA-1690 — the trailing window the serve-event count is measured over. */
export const SERVE_CHURN_WINDOW_MINUTES = 60;

/**
 * REEA-1392 — the legacy-window ceiling. Windows opened before this change have
 * no `expires_at`; without a fallback they could freeze the head forever. An
 * open window with no lease that started more than this many minutes ago is
 * treated as expired.
 */
export const QA_WINDOW_LEGACY_TTL_MINUTES = 60;

/**
 * REEA-1626 — a freeze always records `expires_at`; this ceiling covers a
 * legacy row without one so a freeze can never hold the head forever. Matches
 * qa-window.sh's default (12 h).
 */
export const RELEASE_FREEZE_LEGACY_TTL_MINUTES = 720;

/** Container mount point of the durable ledger volume (compose.prod.yml). */
export const DEPLOY_LEDGER_DEFAULT_DIR = "/data/ledger";

/** Env override so a local run / test can point at its own directory. */
export const DEPLOY_LEDGER_DIR_ENV = "REEMCO_DEPLOY_LEDGER_DIR";

const STAMP_RE = /^[0-9a-f]{7,40}$/i;
const ISO_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

export type DeployLedgerStatus = "ok" | "missing" | "unreadable";

/** One served-head transition as written by the deploy path. */
export interface DeployLedgerEntry {
  /** The served artifact stamp (40-char commit sha; short forms tolerated). */
  stamp: string;
  /** UTC ISO timestamp at which this stamp began being served. */
  served_at: string;
  /** Blue/green slot that served it (`app` | `app_green`). */
  slot: string | null;
  /** `deploy` | `rollback` | `reconcile` | `observed`. */
  mode: string | null;
  /** `served` | `reverted` | `reconciled` | `observed`. */
  event: string | null;
  /** GitHub Actions run id when the deploy came from CI, else `manual`. */
  run_id: string | null;
  /**
   * REEA-1336 — the stamp that was served immediately before this transition
   * (the outgoing side). null for a first deploy, for a pre-REEAA-1336 row, or
   * when the writer could not name it. One row is therefore the complete
   * transition the cadence rule requires, and a QA reader can quote both
   * stamps of an unavoidable mid-pass deploy.
   */
  previous_stamp: string | null;
}

export interface DeployLedgerState {
  status: DeployLedgerStatus;
  /** Absolute path the reader looked at (safe to publish: no secrets). */
  path: string;
  updated_at: string | null;
  retention_max_entries: number;
  /** Validated transitions, newest first, capped at the retention. */
  entries: DeployLedgerEntry[];
}

export interface DeployStampFirstSeen {
  stamp: string;
  /** Earliest served_at recorded for this stamp — when it first went live. */
  first_seen_at: string;
  /** Most recent serving window start for this stamp (a revert/redeploy). */
  last_served_at: string;
  /** How many serving windows this stamp has had. */
  windows: number;
}

export interface DeployProvenance {
  generated_at: string;
  ledger: {
    status: DeployLedgerStatus;
    path: string;
    updated_at: string | null;
    retention_max_entries: number;
    entries_count: number;
    source_of_truth: string;
  };
  current: {
    /** The build answering this request (same value /api/health publishes). */
    stamp: string;
    /** Start of the current serving window, or null when the ledger has no
     *  matching head (missing ledger, drift, or a head never recorded). */
    served_since: string | null;
    served_for_seconds: number | null;
    /** True when the ledger's newest transition is this same stamp. */
    agrees_with_ledger: boolean;
    /** The newest transition the ledger holds, regardless of agreement. */
    ledger_head: {
      stamp: string;
      served_at: string;
      slot: string | null;
      mode: string | null;
      event: string | null;
      run_id: string | null;
      previous_stamp: string | null;
    } | null;
  };
  /** Every distinct stamp in the ledger with its first-seen UTC time. */
  stamps: DeployStampFirstSeen[];
  /** Raw transitions, newest first (what a stability read needs). */
  deploys: DeployLedgerEntry[];
  /**
   * REEA-1336 — the QA pass window, as published by the deploy cadence rule.
   * `state: "open"` means a verification pass is in flight and the deploy path
   * refuses to move the served head; a pass verdict must quote one stamp.
   */
  qa_window: QaWindowState;
  /**
   * REEA-1626 — the release-candidate freeze: one named served stamp pinned
   * while a Public-Readiness Gate score is commissioned, plus the refused
   * pickups recorded while it was open. A live freeze defers the deploy gate;
   * an expired one is STALE and does not.
   */
  release_freeze: ReleaseFreezeState;
  /**
   * REEA-1690 — the gate-read pin: one served stamp held while a report/QA gate
   * read is pinned to it, plus the refused pickups recorded while it was open.
   * A live pin defers the deploy gate; an expired one is STALE and does not.
   */
  gate_read_pin: GateReadPinState;
  /**
   * REEA-1690 — serve churn (AC-3): head flips in the trailing hour against the
   * cap, and the last 10-request shopper-surface probe result for the flip.
   */
  serve_churn: ServeChurn;
  /**
   * REEA-1392 — the last deploy attempt, success or failure. This is the
   * sibling defect: a failed gate (page-weight, smoke, verify) used to be
   * visible only in CI logs, so nobody knew why the served head had not moved.
   */
  last_attempt: DeployAttempt | null;
  /** True when the last recorded attempt did not succeed. */
  deploy_blocked: boolean;
  /** The gate + measured-vs-budget reason when `deploy_blocked`; else null. */
  deploy_blocked_reason: string | null;
  /**
   * REEA-1392 — the machine-readable deploy decision. The CI cadence job and
   * `deploy.sh` both act on the same rules; this is the app-side answer so a
   * stale window cannot silently defer and a half-batch cannot silently ship.
   */
  deploy_gate: DeployGate;
  /**
   * REEA-1392/REEA-1410 — the announced batch the next deploy is shipping.
   * Readiness is commit containment, not ticket status: each entry names the
   * commits and carries the CI containment verdict.
   */
  batch: QaBatchTicket[];
  /**
   * REEA-1410 — true only when the gate refuses because a named batch commit is
   * missing from origin/main (or its containment was never verified). Ticket
   * status is a close-out diagnostic and never sets this flag.
   */
  batch_incomplete: boolean;
  methodology: {
    source_of_truth: string;
    retention: string;
    written_when: string;
    stability_read: string;
    caching: string;
    cadence: string;
  };
}

/** One QA pass window as written by infra/scripts/qa-window.sh. */
export interface QaPassWindow {
  state: "open" | "closed";
  ticket: string | null;
  /**
   * REEA-1392 — the owning ticket's state as recorded by the window writer.
   * `done`/`cancelled` makes an open window STALE: it no longer holds the head.
   */
  ticket_state: string | null;
  /** Served stamp recorded when the pass opened (the head the pass measures). */
  stamp: string | null;
  owner: string | null;
  started_at: string | null;
  /** REEA-1392 — the lease deadline. Past it the window is STALE. */
  expires_at: string | null;
  ttl_minutes: number | null;
  ended_at: string | null;
  /** `manual` | `ticket_terminal` | `expired` | null for legacy rows. */
  closed_reason: string | null;
  note: string | null;
}

/**
 * REEA-1392/REEA-1410 — one ticket in the announced deploy batch.
 *
 * `state` is a close-out signal only. Readiness is the commit graph: the gate
 * refuses when any named commit is not an ancestor of origin/main. The app runs
 * in a container without a git checkout, so `contained`/`head`/`missing_commits`
 * are the verdict written into this document by the CI cadence job
 * (`qa-window.sh containment`, computed with
 * `git merge-base --is-ancestor <commit> origin/main`). The gate reads that
 * verdict and never infers readiness from `state`.
 */
export interface QaBatchTicket {
  ticket: string;
  /** Close-out diagnostic (`done`/`cancelled`/…); never a gate input. */
  state: string;
  /** Named commits this batch ships; empty when the batch names none. */
  commits: string[];
  /** CI verdict: true = every named commit is contained in origin/main. */
  contained: boolean | null;
  /** origin/main sha the containment verdict was computed against. */
  head: string | null;
  /** Named commits the verdict found missing (empty when `contained`). */
  missing_commits: string[];
}

export interface QaWindowState {
  status: DeployLedgerStatus;
  path: string;
  /** "open" only when a pass is in flight; "closed" otherwise (or no file). */
  state: "open" | "closed";
  /**
   * REEA-1392 — true when the window is open but no longer live: its ticket is
   * `done`/`cancelled`, or its lease expired. An orphaned window must NOT defer
   * a deploy; the app publishes it so the stale state is visible from the
   * ledger instead of inferred.
   */
  orphaned: boolean;
  /** `ticket_terminal` | `expired` | null. */
  orphaned_reason: "ticket_terminal" | "expired" | null;
  /** The in-flight pass, or null when none is open. */
  current: QaPassWindow | null;
  /** The most recently closed pass (a verdict can be checked against it). */
  last_closed: QaPassWindow | null;
  updated_at: string | null;
}

/**
 * REEA-1626 — one refused/deferred pickup recorded while a release freeze was
 * open. This is the ledger evidence the ticket requires: the hold must be
 * visible as a row, not only as prose.
 */
export interface ReleaseFreezeHold {
  incoming: string | null;
  run_id: string | null;
  reason: string | null;
  at: string | null;
}

/**
 * REEA-1626 — the served-head attestation a freeze pins: `/__commit.txt`,
 * `/api/health` build, and `/api/deploys.current` (stamp + served_since +
 * agrees_with_ledger). Freeze-open records it; freeze-close re-reads it and
 * refuses to release if the served head is no longer the frozen stamp.
 */
export interface ReleaseFreezeAttestation {
  attested_at: string | null;
  commit_txt: string | null;
  health_build: string | null;
  health_ok: boolean | null;
  deploys_stamp: string | null;
  served_since: string | null;
  agrees_with_ledger: boolean | null;
}

/** REEA-1626 — one release-candidate freeze (open or archived). */
export interface ReleaseFreezeRecord {
  state: "open" | "closed";
  /** The named frozen stamp. One freeze pins one stamp. */
  stamp: string | null;
  /** The gate-score ticket the freeze was opened for (e.g. REEA-1630). */
  ticket: string | null;
  owner: string | null;
  opened_at: string | null;
  /** Lease deadline; an expired freeze is STALE and does not defer. */
  expires_at: string | null;
  ttl_minutes: number | null;
  note: string | null;
  attestation: ReleaseFreezeAttestation | null;
  holds: ReleaseFreezeHold[];
  closed_at: string | null;
  closed_reason: string | null;
  /** Report revision published against the frozen stamp (the release condition). */
  report_revision: string | null;
  /** CEO release decision recorded (the other half of the release condition). */
  decision: string | null;
  close_attestation: ReleaseFreezeAttestation | null;
  forced: boolean;
}

export interface ReleaseFreezeState {
  status: DeployLedgerStatus;
  path: string;
  state: "open" | "closed";
  /** True when an open freeze's lease has expired; it must not defer a deploy. */
  stale: boolean;
  stale_reason: "expired" | null;
  current: ReleaseFreezeRecord | null;
  /** The most recently released/expired freeze. */
  last_closed: ReleaseFreezeRecord | null;
  updated_at: string | null;
}

/**
 * REEA-1690 — one refused/deferred pickup recorded while a gate-read pin was
 * open. The hold must be ledger evidence, not prose.
 */
export interface GateReadPinHold {
  incoming: string | null;
  run_id: string | null;
  reason: string | null;
  at: string | null;
}

/** REEA-1690 — one gate-read pin (open or archived). */
export interface GateReadPinRecord {
  state: "open" | "closed";
  /** The one stamp the read is pinned to. */
  stamp: string | null;
  /** The ticket whose gate read is pinned (e.g. REEA-1675). */
  ticket: string | null;
  owner: string | null;
  opened_at: string | null;
  /** Lease deadline; an expired pin is STALE and does not defer. */
  expires_at: string | null;
  ttl_minutes: number | null;
  note: string | null;
  attestation: ReleaseFreezeAttestation | null;
  holds: GateReadPinHold[];
  closed_at: string | null;
  closed_reason: string | null;
  close_attestation: ReleaseFreezeAttestation | null;
  forced: boolean;
  /** True when the served head moved while the pin was open (AC-1 breach). */
  violated: boolean;
}

export interface GateReadPinState {
  status: DeployLedgerStatus;
  path: string;
  state: "open" | "closed";
  /** True when an open pin's lease has expired; it must not defer a deploy. */
  stale: boolean;
  stale_reason: "expired" | null;
  current: GateReadPinRecord | null;
  /** The most recently released/expired pin (with its violated flag). */
  last_closed: GateReadPinRecord | null;
  updated_at: string | null;
}

/** REEA-1690 — one shopper-surface request the probe made. */
export interface ServeProbeRequest {
  path: string | null;
  code: number | null;
}

/** REEA-1690 — one serve-flip probe result (written by serve-probe.sh). */
export interface ServeProbeRecord {
  /** `pre` (incoming slot before the flip) or `post` (public surface after). */
  phase: "pre" | "post" | null;
  /** The incoming stamp the flip was probing. */
  stamp: string | null;
  ran_at: string | null;
  base: string | null;
  requests: number | null;
  window_seconds: number | null;
  /** Non-200 shopper-surface responses observed (0 = pass). */
  non_200: number | null;
  /** The acceptance threshold: always 0 (AC-2). */
  threshold: number | null;
  /** True only when every request answered 200. */
  pass: boolean | null;
  results: ServeProbeRequest[];
}

export interface ServeProbeState {
  status: DeployLedgerStatus;
  path: string;
  /** The most recent probe, or null when none has run. */
  last_probe: ServeProbeRecord | null;
  updated_at: string | null;
}

/**
 * REEA-1690 — the published churn read (AC-3): how many head flips happened in
 * the trailing hour, against the cap, plus the last serve-flip probe result.
 */
export interface ServeChurn {
  window_minutes: number;
  /** Head-moving ledger rows (`served`/`reverted`) inside the trailing window. */
  serve_events: number;
  cap: number;
  /** True when `serve_events >= cap`: a further deploy is a third flip. */
  cap_exceeded: boolean;
  /** The newest head-flip timestamp inside the window, or null. */
  last_serve_at: string | null;
  last_probe: ServeProbeRecord | null;
  probe_status: DeployLedgerStatus;
}

/** REEA-1392 — the recorded last deploy attempt (written by the CI failure path). */
export interface DeployAttempt {
  run_id: string;
  head_sha: string | null;
  outcome: "success" | "failed" | "cancelled" | "deferred";
  failed_step: string | null;
  gate: string | null;
  measured: number | null;
  budget: number | null;
  detail: string | null;
  recorded_at: string;
}

export interface DeployAttemptState {
  status: DeployLedgerStatus;
  path: string;
  last_attempt: DeployAttempt | null;
  updated_at: string | null;
}

/**
 * REEA-1392/REEA-1410 — the deploy decision derived from window + batch state.
 * Readiness is commit containment: ticket state is reported as a close-out
 * diagnostic (`open_batch_tickets`) but never decides `action`.
 */
export interface DeployGate {
  /** `deploy` = proceed; `defer` = hold for a live pass; `fail` = refuse loudly. */
  action: "deploy" | "defer" | "fail";
  /** True when the deploy may proceed (including an orphaned window). */
  deploy: boolean;
  defer: boolean;
  /** Human-readable reason; never empty when `defer` or `fail`. */
  reason: string | null;
  /** True when an open window was found stale and is being ignored. */
  stale_window: boolean;
  /**
   * REEA-1410 — true only when a named batch commit is missing from
   * origin/main (or its containment was never verified). A non-terminal ticket
   * does not set this flag.
   */
  batch_incomplete: boolean;
  /** REEA-1410 — named commits not contained in the checked head. */
  missing_commits: string[];
  /** REEA-1410 — origin/main sha the containment verdict was computed against. */
  containment_head: string | null;
  /** Tickets with named commits but no containment verdict (cannot prove readiness). */
  unverified_tickets: string[];
  /** REEA-1410 — close-out diagnostic only: batch tickets still non-terminal. */
  open_batch_tickets: string[];
}

export function deployLedgerPath(env: Record<string, string | undefined> = process.env): string {
  const dir = (env[DEPLOY_LEDGER_DIR_ENV] || DEPLOY_LEDGER_DEFAULT_DIR).trim();
  return join(dir, DEPLOY_LEDGER_FILE_NAME);
}

/** Path of the QA pass window document (same directory as the deploy ledger). */
export function qaWindowPath(env: Record<string, string | undefined> = process.env): string {
  const dir = (env[DEPLOY_LEDGER_DIR_ENV] || DEPLOY_LEDGER_DEFAULT_DIR).trim();
  return join(dir, QA_WINDOW_FILE_NAME);
}

/** REEA-1392 — path of the last deploy attempt document. */
export function lastAttemptPath(env: Record<string, string | undefined> = process.env): string {
  const dir = (env[DEPLOY_LEDGER_DIR_ENV] || DEPLOY_LEDGER_DEFAULT_DIR).trim();
  return join(dir, LAST_ATTEMPT_FILE_NAME);
}

/** REEA-1626 — path of the release-candidate freeze document. */
export function releaseFreezePath(env: Record<string, string | undefined> = process.env): string {
  const dir = (env[DEPLOY_LEDGER_DIR_ENV] || DEPLOY_LEDGER_DEFAULT_DIR).trim();
  return join(dir, RELEASE_FREEZE_FILE_NAME);
}

/** REEA-1690 — path of the gate-read pin document. */
export function gateReadPinPath(env: Record<string, string | undefined> = process.env): string {
  const dir = (env[DEPLOY_LEDGER_DIR_ENV] || DEPLOY_LEDGER_DEFAULT_DIR).trim();
  return join(dir, GATE_READ_PIN_FILE_NAME);
}

/** REEA-1690 — path of the serve-flip probe document. */
export function serveProbePath(env: Record<string, string | undefined> = process.env): string {
  const dir = (env[DEPLOY_LEDGER_DIR_ENV] || DEPLOY_LEDGER_DEFAULT_DIR).trim();
  return join(dir, SERVE_PROBE_FILE_NAME);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
 * Validate one stored row. Anything malformed is dropped, never guessed at:
 * a bad timestamp must not be allowed to answer a stability question.
 */
function parseEntry(raw: unknown): DeployLedgerEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const stamp = asString(row.stamp);
  const servedAt = asString(row.served_at);
  if (!stamp || !STAMP_RE.test(stamp)) return null;
  if (!servedAt || !ISO_RE.test(servedAt) || Number.isNaN(Date.parse(servedAt))) return null;
  // The outgoing stamp is auxiliary: an invalid value becomes null rather than
  // dropping the whole transition (the served head is still attested).
  const previous = asString(row.previous_stamp);
  return {
    stamp: stamp.toLowerCase(),
    served_at: servedAt,
    slot: asString(row.slot),
    mode: asString(row.mode),
    event: asString(row.event),
    run_id: asString(row.run_id),
    previous_stamp: previous && STAMP_RE.test(previous) ? previous.toLowerCase() : null,
  };
}

/** Newest-first order; ties keep the writer's order (newest prepended). */
function sortNewestFirst(entries: DeployLedgerEntry[]): DeployLedgerEntry[] {
  return entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => {
      const delta = Date.parse(b.entry.served_at) - Date.parse(a.entry.served_at);
      return delta !== 0 ? delta : a.index - b.index;
    })
    .map(({ entry }) => entry);
}

/**
 * Read and validate the ledger. Never throws: a missing or unparseable file is
 * reported as a status, so the route can say "no provenance" instead of a 500.
 */
export function readDeployLedger(opts: { path?: string } = {}): DeployLedgerState {
  const path = opts.path ?? deployLedgerPath();
  const empty = {
    path,
    updated_at: null,
    retention_max_entries: DEPLOY_LEDGER_MAX_ENTRIES,
    entries: [] as DeployLedgerEntry[],
  };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return { ...empty, status: "missing" };
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ...empty, status: "unreadable" };
  }
  if (!doc || typeof doc !== "object") return { ...empty, status: "unreadable" };
  const record = doc as Record<string, unknown>;
  if (!Array.isArray(record.entries)) return { ...empty, status: "unreadable" };

  const parsed = record.entries.map(parseEntry).filter((e): e is DeployLedgerEntry => e !== null);
  const entries = sortNewestFirst(parsed).slice(0, DEPLOY_LEDGER_MAX_ENTRIES);
  const updatedAt = asString(record.updated_at);
  return {
    status: "ok",
    path,
    updated_at: updatedAt && !Number.isNaN(Date.parse(updatedAt)) ? updatedAt : null,
    retention_max_entries: DEPLOY_LEDGER_MAX_ENTRIES,
    entries,
  };
}

/**
 * REEA-1336 — read the QA pass window document written by
 * infra/scripts/qa-window.sh. Never throws: a missing or unparseable file is
 * reported as a status and treated as "closed", because the app's job here is
 * to publish the window, not to enforce it (deploy.sh enforces it host-side).
 */
export function readQaWindow(opts: { path?: string; now?: number } = {}): QaWindowState {
  const path = opts.path ?? qaWindowPath();
  const now = opts.now ?? Date.now();
  const empty: QaWindowState = {
    path,
    status: "missing",
    state: "closed",
    orphaned: false,
    orphaned_reason: null,
    current: null,
    last_closed: null,
    updated_at: null,
  };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return empty;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ...empty, status: "unreadable" };
  }
  if (!doc || typeof doc !== "object") return { ...empty, status: "unreadable" };
  const record = doc as Record<string, unknown>;

  const parseWindow = (raw: unknown): QaPassWindow | null => {
    if (!raw || typeof raw !== "object") return null;
    const row = raw as Record<string, unknown>;
    const state = asString(row.state);
    if (state !== "open" && state !== "closed") return null;
    const startedAt = asString(row.started_at);
    const endedAt = asString(row.ended_at);
    const expiresAt = asString(row.expires_at);
    const stamp = asString(row.stamp);
    const ttl = row.ttl_minutes;
    return {
      state,
      ticket: asString(row.ticket),
      ticket_state: asString(row.ticket_state),
      stamp: stamp && STAMP_RE.test(stamp) ? stamp.toLowerCase() : null,
      owner: asString(row.owner),
      started_at:
        startedAt && ISO_RE.test(startedAt) && !Number.isNaN(Date.parse(startedAt))
          ? startedAt
          : null,
      expires_at:
        expiresAt && ISO_RE.test(expiresAt) && !Number.isNaN(Date.parse(expiresAt))
          ? expiresAt
          : null,
      ttl_minutes:
        typeof ttl === "number" && Number.isFinite(ttl) && ttl > 0 ? ttl : null,
      ended_at:
        endedAt && ISO_RE.test(endedAt) && !Number.isNaN(Date.parse(endedAt)) ? endedAt : null,
      closed_reason: asString(row.closed_reason),
      note: asString(row.note),
    };
  };

  const current = parseWindow(record.current);
  const open = current !== null && current.state === "open" ? current : null;
  const closedHistory = Array.isArray(record.windows)
    ? record.windows
        .map(parseWindow)
        .filter((w): w is QaPassWindow => w !== null && w.state === "closed")
    : [];
  const lastClosed =
    closedHistory[0] ??
    (current !== null && current.state === "closed" ? current : null);
  const updatedAt = asString(record.updated_at);

  // REEA-1392 — an open window is only LIVE while its ticket can still move and
  // its lease has not run out. Anything else is orphaned and must not defer.
  let orphanedReason: "ticket_terminal" | "expired" | null = null;
  if (open) {
    if (open.ticket_state === "done" || open.ticket_state === "cancelled") {
      orphanedReason = "ticket_terminal";
    } else if (open.expires_at !== null && Date.parse(open.expires_at) <= now) {
      orphanedReason = "expired";
    } else if (open.expires_at === null && open.started_at !== null) {
      // Pre-REEA-1392 window: no lease. Apply the documented ceiling so an old
      // window cannot freeze the head indefinitely.
      if (Date.parse(open.started_at) + QA_WINDOW_LEGACY_TTL_MINUTES * 60_000 <= now) {
        orphanedReason = "expired";
      }
    }
  }

  return {
    path,
    status: "ok",
    state: open ? "open" : "closed",
    orphaned: orphanedReason !== null,
    orphaned_reason: orphanedReason,
    current: open,
    last_closed: lastClosed,
    updated_at: updatedAt && !Number.isNaN(Date.parse(updatedAt)) ? updatedAt : null,
  };
}

/**
 * REEA-1392/REEA-1410 — read the announced deploy batch. It lives in the QA
 * window document (`batch`), because the window writer is the single host-side
 * writer in the ledger volume. A malformed row is dropped, never guessed at.
 *
 * Each entry carries the named commits and the CI containment verdict
 * (`contained`, `head`, `missing_commits`). A missing verdict stays `null` so
 * the gate can say "not verified" instead of inventing readiness.
 */
export function readQaBatch(path: string): QaBatchTicket[] {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return [];
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return [];
  }
  if (!doc || typeof doc !== "object") return [];
  const raw = (doc as Record<string, unknown>).batch;
  if (!Array.isArray(raw)) return [];
  const out: QaBatchTicket[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const ticket = asString(row.ticket);
    if (!ticket) continue;
    const commits = Array.isArray(row.commits)
      ? row.commits
          .map((c) => asString(c))
          .filter((c): c is string => c !== null && STAMP_RE.test(c))
          .map((c) => c.toLowerCase())
      : [];
    const missing = Array.isArray(row.missing_commits)
      ? row.missing_commits
          .map((c) => asString(c))
          .filter((c): c is string => c !== null && STAMP_RE.test(c))
          .map((c) => c.toLowerCase())
      : [];
    const head = asString(row.head);
    out.push({
      ticket,
      state: asString(row.state) ?? "in_progress",
      commits,
      contained: typeof row.contained === "boolean" ? row.contained : null,
      head: head && STAMP_RE.test(head) ? head.toLowerCase() : null,
      missing_commits: missing,
    });
  }
  return out;
}

/**
 * REEA-1392 — read the last deploy attempt written by the workflow failure
 * path. Never throws: a missing/unparseable file is a status, so the route can
 * say "no attempt recorded" instead of a 500.
 */
export function readLastAttempt(opts: { path?: string } = {}): DeployAttemptState {
  const path = opts.path ?? lastAttemptPath();
  const empty: DeployAttemptState = {
    path,
    status: "missing",
    last_attempt: null,
    updated_at: null,
  };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return empty;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ...empty, status: "unreadable" };
  }
  if (!doc || typeof doc !== "object") return { ...empty, status: "unreadable" };
  const record = doc as Record<string, unknown>;
  const raw = record.last_attempt;
  if (!raw || typeof raw !== "object") return { ...empty, status: "unreadable" };
  const row = raw as Record<string, unknown>;
  const runId = asString(row.run_id);
  const outcome = asString(row.outcome);
  const recordedAt = asString(row.recorded_at);
  if (!runId || !recordedAt) return { ...empty, status: "unreadable" };
  if (outcome !== "success" && outcome !== "failed" && outcome !== "cancelled" && outcome !== "deferred") {
    return { ...empty, status: "unreadable" };
  }
  const headSha = asString(row.head_sha);
  const measured = typeof row.measured === "number" && Number.isFinite(row.measured) ? row.measured : null;
  const budget = typeof row.budget === "number" && Number.isFinite(row.budget) ? row.budget : null;
  return {
    status: "ok",
    path,
    updated_at: recordedAt,
    last_attempt: {
      run_id: runId,
      head_sha: headSha && STAMP_RE.test(headSha) ? headSha.toLowerCase() : null,
      outcome,
      failed_step: asString(row.failed_step),
      gate: asString(row.gate),
      measured,
      budget,
      detail: asString(row.detail),
      recorded_at: recordedAt,
    },
  };
}

function parseFreezeAttestation(raw: unknown): ReleaseFreezeAttestation | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const at = asString(row.attested_at);
  const commit = asString(row.commit_txt);
  const deploysStamp = asString(row.deploys_stamp);
  return {
    attested_at: at && ISO_RE.test(at) ? at : null,
    commit_txt: commit && STAMP_RE.test(commit) ? commit.toLowerCase() : null,
    health_build: asString(row.health_build),
    health_ok: typeof row.health_ok === "boolean" ? row.health_ok : null,
    deploys_stamp: deploysStamp && STAMP_RE.test(deploysStamp) ? deploysStamp.toLowerCase() : null,
    served_since: asString(row.served_since),
    agrees_with_ledger: typeof row.agrees_with_ledger === "boolean" ? row.agrees_with_ledger : null,
  };
}

function parseFreezeHold(raw: unknown): ReleaseFreezeHold | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const at = asString(row.at);
  if (!at || !ISO_RE.test(at)) return null;
  const incoming = asString(row.incoming);
  return {
    incoming: incoming && STAMP_RE.test(incoming) ? incoming.toLowerCase() : null,
    run_id: asString(row.run_id),
    reason: asString(row.reason),
    at,
  };
}

/**
 * Validate one stored freeze. A row with no stamp or no opened_at is not a
 * freeze and is dropped rather than trusted (an unnamed hold would make the
 * gate unable to name what it is holding).
 */
function parseFreezeRecord(raw: unknown): ReleaseFreezeRecord | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const stampRaw = asString(row.stamp);
  const openedRaw = asString(row.opened_at);
  if (!stampRaw || !STAMP_RE.test(stampRaw)) return null;
  if (!openedRaw || !ISO_RE.test(openedRaw) || Number.isNaN(Date.parse(openedRaw))) return null;
  const expiresRaw = asString(row.expires_at);
  const closedRaw = asString(row.closed_at);
  const ttl = typeof row.ttl_minutes === "number" && Number.isFinite(row.ttl_minutes)
    ? row.ttl_minutes
    : null;
  const holdsRaw = Array.isArray(row.holds) ? row.holds : [];
  const holds = holdsRaw
    .map(parseFreezeHold)
    .filter((h): h is ReleaseFreezeHold => h !== null);
  return {
    state: asString(row.state) === "open" ? "open" : "closed",
    stamp: stampRaw.toLowerCase(),
    ticket: asString(row.ticket),
    owner: asString(row.owner),
    opened_at: openedRaw,
    expires_at: expiresRaw && ISO_RE.test(expiresRaw) ? expiresRaw : null,
    ttl_minutes: ttl,
    note: asString(row.note),
    attestation: parseFreezeAttestation(row.attestation),
    holds,
    closed_at: closedRaw && ISO_RE.test(closedRaw) ? closedRaw : null,
    closed_reason: asString(row.closed_reason),
    report_revision: asString(row.report_revision),
    decision: asString(row.decision),
    close_attestation: parseFreezeAttestation(row.close_attestation),
    forced: row.forced === true,
  };
}

/**
 * REEA-1626 — read the release-candidate freeze document written by
 * `infra/scripts/qa-window.sh freeze-*`. Never throws: a missing or unparseable
 * file is reported as a status and treated as "closed", because the app's job
 * is to publish the hold, not to enforce it (deploy.sh enforces it host-side).
 */
export function readReleaseFreeze(opts: { path?: string; now?: number } = {}): ReleaseFreezeState {
  const path = opts.path ?? releaseFreezePath();
  const now = opts.now ?? Date.now();
  const empty: ReleaseFreezeState = {
    path,
    status: "missing",
    state: "closed",
    stale: false,
    stale_reason: null,
    current: null,
    last_closed: null,
    updated_at: null,
  };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return empty;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ...empty, status: "unreadable" };
  }
  if (!doc || typeof doc !== "object") return { ...empty, status: "unreadable" };
  const record = doc as Record<string, unknown>;
  if (!Array.isArray(record.freezes)) return { ...empty, status: "unreadable" };

  const currentRecord = parseFreezeRecord(record.current);
  const updatedAt = asString(record.updated_at);
  const updated = updatedAt && !Number.isNaN(Date.parse(updatedAt)) ? updatedAt : null;
  const archived = record.freezes
    .map(parseFreezeRecord)
    .filter((r): r is ReleaseFreezeRecord => r !== null);

  const state: "open" | "closed" = currentRecord?.state === "open" ? "open" : "closed";
  let stale = false;
  let staleReason: "expired" | null = null;
  if (state === "open" && currentRecord) {
    const expiresAt = currentRecord.expires_at;
    const openedAt = currentRecord.opened_at;
    const legacyDeadline =
      openedAt === null
        ? null
        : Date.parse(openedAt) + RELEASE_FREEZE_LEGACY_TTL_MINUTES * 60_000;
    const deadline = expiresAt !== null ? Date.parse(expiresAt) : legacyDeadline;
    if (deadline !== null && Number.isFinite(deadline) && deadline <= now) {
      stale = true;
      staleReason = "expired";
    }
  }

  const lastClosed =
    currentRecord && currentRecord.state === "closed" && currentRecord.closed_at !== null
      ? currentRecord
      : (archived[0] ?? null);

  return {
    status: "ok",
    path,
    state,
    stale,
    stale_reason: staleReason,
    current: state === "open" ? currentRecord : null,
    last_closed: lastClosed,
    updated_at: updated,
  };
}

/**
 * REEA-1690 — read the gate-read pin document written by
 * `infra/scripts/qa-window.sh pin-*`. Never throws: a missing/unparseable file
 * is reported as a status and treated as "closed", because the app publishes
 * the hold; deploy.sh enforces it host-side.
 */
export function readGateReadPin(opts: { path?: string; now?: number } = {}): GateReadPinState {
  const path = opts.path ?? gateReadPinPath();
  const now = opts.now ?? Date.now();
  const empty: GateReadPinState = {
    path,
    status: "missing",
    state: "closed",
    stale: false,
    stale_reason: null,
    current: null,
    last_closed: null,
    updated_at: null,
  };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return empty;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ...empty, status: "unreadable" };
  }
  if (!doc || typeof doc !== "object") return { ...empty, status: "unreadable" };
  const record = doc as Record<string, unknown>;
  if (!Array.isArray(record.pins)) return { ...empty, status: "unreadable" };

  const parsePin = (raw: unknown): GateReadPinRecord | null => {
    if (!raw || typeof raw !== "object") return null;
    const row = raw as Record<string, unknown>;
    const stampRaw = asString(row.stamp);
    const openedRaw = asString(row.opened_at);
    if (!stampRaw || !STAMP_RE.test(stampRaw)) return null;
    if (!openedRaw || !ISO_RE.test(openedRaw) || Number.isNaN(Date.parse(openedRaw))) return null;
    const expiresRaw = asString(row.expires_at);
    const closedRaw = asString(row.closed_at);
    const ttl = typeof row.ttl_minutes === "number" && Number.isFinite(row.ttl_minutes)
      ? row.ttl_minutes
      : null;
    const holdsRaw = Array.isArray(row.holds) ? row.holds : [];
    const holds: GateReadPinHold[] = [];
    for (const item of holdsRaw) {
      if (!item || typeof item !== "object") continue;
      const h = item as Record<string, unknown>;
      const at = asString(h.at);
      if (!at || !ISO_RE.test(at)) continue;
      const incoming = asString(h.incoming);
      holds.push({
        incoming: incoming && STAMP_RE.test(incoming) ? incoming.toLowerCase() : null,
        run_id: asString(h.run_id),
        reason: asString(h.reason),
        at,
      });
    }
    return {
      state: asString(row.state) === "open" ? "open" : "closed",
      stamp: stampRaw.toLowerCase(),
      ticket: asString(row.ticket),
      owner: asString(row.owner),
      opened_at: openedRaw,
      expires_at: expiresRaw && ISO_RE.test(expiresRaw) ? expiresRaw : null,
      ttl_minutes: ttl,
      note: asString(row.note),
      attestation: parseFreezeAttestation(row.attestation),
      holds,
      closed_at: closedRaw && ISO_RE.test(closedRaw) ? closedRaw : null,
      closed_reason: asString(row.closed_reason),
      close_attestation: parseFreezeAttestation(row.close_attestation),
      forced: row.forced === true,
      violated: row.violated === true,
    };
  };

  const currentRecord = parsePin(record.current);
  const updatedAt = asString(record.updated_at);
  const updated = updatedAt && !Number.isNaN(Date.parse(updatedAt)) ? updatedAt : null;
  const archived = record.pins
    .map(parsePin)
    .filter((r): r is GateReadPinRecord => r !== null);

  const state: "open" | "closed" = currentRecord?.state === "open" ? "open" : "closed";
  let stale = false;
  let staleReason: "expired" | null = null;
  if (state === "open" && currentRecord) {
    const expiresAt = currentRecord.expires_at;
    const openedAt = currentRecord.opened_at;
    // A legacy pin without a lease uses qa-window.sh's default (2 h) so it can
    // never hold the head forever.
    const deadline =
      expiresAt !== null
        ? Date.parse(expiresAt)
        : openedAt === null
          ? null
          : Date.parse(openedAt) + 120 * 60_000;
    if (deadline !== null && Number.isFinite(deadline) && deadline <= now) {
      stale = true;
      staleReason = "expired";
    }
  }

  const lastClosed =
    currentRecord && currentRecord.state === "closed" && currentRecord.closed_at !== null
      ? currentRecord
      : (archived[0] ?? null);

  return {
    status: "ok",
    path,
    state,
    stale,
    stale_reason: staleReason,
    current: state === "open" ? currentRecord : null,
    last_closed: lastClosed,
    updated_at: updated,
  };
}

/**
 * REEA-1690 — read the serve-flip probe document written by
 * `infra/scripts/serve-probe.sh`. Never throws: a missing/unparseable file is a
 * status, so /api/deploys can say "no probe yet" instead of a 500.
 */
export function readServeProbe(opts: { path?: string } = {}): ServeProbeState {
  const path = opts.path ?? serveProbePath();
  const empty: ServeProbeState = {
    path,
    status: "missing",
    last_probe: null,
    updated_at: null,
  };
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    return empty;
  }
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    return { ...empty, status: "unreadable" };
  }
  if (!doc || typeof doc !== "object") return { ...empty, status: "unreadable" };
  const record = doc as Record<string, unknown>;
  const raw = record.last;
  if (!raw || typeof raw !== "object") return { ...empty, status: "unreadable" };
  const row = raw as Record<string, unknown>;
  const ranAt = asString(row.ran_at);
  const stampRaw = asString(row.stamp);
  const phase = asString(row.phase);
  if (!ranAt || !ISO_RE.test(ranAt)) return { ...empty, status: "unreadable" };
  if (!stampRaw || !STAMP_RE.test(stampRaw)) return { ...empty, status: "unreadable" };
  const intOrNull = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : null;
  const resultsRaw = Array.isArray(row.results) ? row.results : [];
  const results: ServeProbeRequest[] = resultsRaw.map((item) => {
    if (!item || typeof item !== "object") return { path: null, code: null };
    const r = item as Record<string, unknown>;
    return { path: asString(r.path), code: intOrNull(r.code) };
  });
  return {
    status: "ok",
    path,
    updated_at: asString(record.updated_at),
    last_probe: {
      phase: phase === "pre" || phase === "post" ? phase : null,
      stamp: stampRaw.toLowerCase(),
      ran_at: ranAt,
      base: asString(row.base),
      requests: intOrNull(row.requests),
      window_seconds: intOrNull(row.window_seconds),
      non_200: intOrNull(row.non_200),
      threshold: intOrNull(row.threshold),
      pass: typeof row.pass === "boolean" ? row.pass : null,
      results,
    },
  };
}

/**
 * REEA-1690 — build the published churn read (AC-3). Head flips are the ledger
 * rows with `event: served|reverted` (a `reconciled`/`observed` row does not move
 * the head), counted inside the trailing window. The probe is the newest
 * serve-flip probe. Pure function of the two documents; no writes.
 */
export function buildServeChurn(
  entries: DeployLedgerEntry[],
  probe: ServeProbeState,
  now: number,
): ServeChurn {
  const since = now - SERVE_CHURN_WINDOW_MINUTES * 60_000;
  const flips = entries
    .filter((e) => (e.event === "served" || e.event === "reverted") && Date.parse(e.served_at) > since)
    .sort((a, b) => Date.parse(b.served_at) - Date.parse(a.served_at));
  return {
    window_minutes: SERVE_CHURN_WINDOW_MINUTES,
    serve_events: flips.length,
    cap: SERVE_EVENTS_PER_HOUR_MAX,
    cap_exceeded: flips.length >= SERVE_EVENTS_PER_HOUR_MAX,
    last_serve_at: flips[0]?.served_at ?? null,
    last_probe: probe.last_probe,
    probe_status: probe.status,
  };
}

/**
 * REEA-1392/REEA-1410 — build the deploy decision from the window and batch
 * state. The rules are deliberately explicit so the CI cadence job and
 * deploy.sh cannot drift from the published ledger:
 *   - readiness is COMMIT CONTAINMENT: a named batch commit that is not an
 *     ancestor of origin/main refuses loudly. Ticket state is a close-out
 *     diagnostic and never decides the gate (the 29 Nov stall was the old
 *     `state !== "done"` test refusing a batch whose commits were all served);
 *   - a named commit with no CI containment verdict is "not verified", which
 *     also refuses: the gate may not infer readiness from anything else;
 *   - an orphaned window is ignored (deploy proceeds);
 *   - a LIVE window defers;
 *   - REEA-1626 — a LIVE release-candidate freeze defers first and names the
 *     frozen stamp; an expired freeze is ignored;
 *   - REEA-1690 — a LIVE gate-read pin defers and names the pinned stamp (a
 *     read pinned to a moving head is worthless), and a third head flip in the
 *     trailing hour defers (AC-3); an expired pin and a rollback never do.
 *
 * The app container has no git checkout. `contained`/`head`/`missing_commits`
 * on each entry are the verdict the CI cadence job writes host-side with
 * `git merge-base --is-ancestor <commit> origin/main`; this function evaluates
 * that recorded graph evidence, it does not shell out.
 */
export function buildDeployGate(
  qaWindow: QaWindowState,
  batch: QaBatchTicket[],
  releaseFreeze?: ReleaseFreezeState | null,
  gateReadPin?: GateReadPinState | null,
  serveChurn?: ServeChurn | null,
): DeployGate {
  const openBatch = batch
    .filter((t) => t.state !== "done" && t.state !== "cancelled")
    .map((t) => t.ticket);

  const missing: string[] = [];
  const unverified: string[] = [];
  let containmentHead: string | null = null;
  for (const entry of batch) {
    if (entry.commits.length === 0) continue; // no named commit, nothing to gate
    if (entry.head) containmentHead = containmentHead ?? entry.head;
    if (entry.contained === false) {
      // Name the exact commits the verdict found missing; a legacy verdict
      // without a missing list falls back to the ticket's named commits.
      const named = entry.missing_commits.length > 0 ? entry.missing_commits : entry.commits;
      for (const sha of named) if (!missing.includes(sha)) missing.push(sha);
    } else if (entry.contained !== true) {
      unverified.push(entry.ticket);
    }
  }

  const batchIncomplete = missing.length > 0 || unverified.length > 0;
  const closeOut =
    openBatch.length > 0 ? `; open tickets (close-out only): ${openBatch.join(", ")}` : "";
  if (batchIncomplete) {
    const reason =
      missing.length > 0
        ? `batch commits missing from origin/main (head ${containmentHead ?? "unknown"}): ${missing.join(", ")}${closeOut}`
        : `batch commit containment unverified against origin/main (head ${containmentHead ?? "unknown"}): ${unverified.join(", ")} — run the CI containment step`;
    return {
      action: "fail",
      deploy: false,
      defer: false,
      reason,
      stale_window: qaWindow.orphaned,
      batch_incomplete: true,
      missing_commits: missing,
      containment_head: containmentHead,
      unverified_tickets: unverified,
      open_batch_tickets: openBatch,
    };
  }
  // REEA-1626 — a live freeze is the stricter hold and defers before the pass
  // window. It names the pinned stamp so a reader can see the head the score
  // must be measured on; an expired freeze is stale and does not defer.
  if (releaseFreeze && releaseFreeze.state === "open" && !releaseFreeze.stale) {
    const frozen = releaseFreeze.current;
    return {
      action: "defer",
      deploy: false,
      defer: true,
      reason: `release-candidate freeze on ${frozen?.ticket ?? "unknown"} pinned to ${(frozen?.stamp ?? "unrecorded").slice(0, 12)} (opened ${frozen?.opened_at ?? "unknown"}, lease until ${frozen?.expires_at ?? "unknown"})`,
      stale_window: qaWindow.orphaned,
      batch_incomplete: false,
      missing_commits: [],
      containment_head: containmentHead,
      unverified_tickets: [],
      open_batch_tickets: openBatch,
    };
  }
  // REEA-1690 — a report/QA gate read pinned to one stamp is a hold: the head
  // must not move while the read is pinned. An expired pin is stale.
  if (gateReadPin && gateReadPin.state === "open" && !gateReadPin.stale) {
    const pinned = gateReadPin.current;
    return {
      action: "defer",
      deploy: false,
      defer: true,
      reason: `gate-read pin on ${pinned?.ticket ?? "unknown"} pinned to ${(pinned?.stamp ?? "unrecorded").slice(0, 12)} (opened ${pinned?.opened_at ?? "unknown"}, lease until ${pinned?.expires_at ?? "unknown"})`,
      stale_window: qaWindow.orphaned,
      batch_incomplete: false,
      missing_commits: [],
      containment_head: containmentHead,
      unverified_tickets: [],
      open_batch_tickets: openBatch,
    };
  }
  // REEA-1690 AC-3 — a third head flip in the trailing hour is churn; defer it.
  // A rollback is the safety valve and never waits (deploy.sh enforces the same
  // rule host-side, where it can also see the mode).
  if (serveChurn && serveChurn.cap_exceeded) {
    return {
      action: "defer",
      deploy: false,
      defer: true,
      reason: `${serveChurn.serve_events} serve event(s) in the trailing ${serveChurn.window_minutes} min (cap ${serveChurn.cap}) — a further flip is deferred; last flip ${serveChurn.last_serve_at ?? "unknown"}`,
      stale_window: qaWindow.orphaned,
      batch_incomplete: false,
      missing_commits: [],
      containment_head: containmentHead,
      unverified_tickets: [],
      open_batch_tickets: openBatch,
    };
  }
  if (qaWindow.state === "open" && !qaWindow.orphaned) {
    const ticket = qaWindow.current?.ticket ?? "unknown";
    return {
      action: "defer",
      deploy: false,
      defer: true,
      reason: `live QA pass window on ${ticket} (lease until ${qaWindow.current?.expires_at ?? "unknown"})`,
      stale_window: false,
      batch_incomplete: false,
      missing_commits: [],
      containment_head: containmentHead,
      unverified_tickets: [],
      open_batch_tickets: openBatch,
    };
  }
  return {
    action: "deploy",
    deploy: true,
    defer: false,
    reason: qaWindow.orphaned
      ? `qa_window STALE (ticket=${qaWindow.current?.ticket ?? "unknown"} ${qaWindow.orphaned_reason ?? "stale"}) — window ignored, deploy proceeds`
      : null,
    stale_window: qaWindow.orphaned,
    batch_incomplete: false,
    missing_commits: [],
    containment_head: containmentHead,
    unverified_tickets: [],
    open_batch_tickets: openBatch,
  };
}

/**
 * REEA-1392 — the loud failure reason for a blocked deploy. It must name the
 * gate AND the measured-vs-budget numbers, because "the reason exists only in
 * CI logs" is the bug being fixed.
 *
 * REEA-1551 — the measured/budget fields are recorded whenever the page-weight
 * result file exists, even on a non-page-weight failure (AC-3). Comparing bytes
 * then is only meaningful when the page-weight gate is the one that failed;
 * otherwise a host-verify failure would read "over by -412620 B" and re-create
 * the wrong-gate triage the ticket is fixing. The numbers stay in the payload,
 * the reason names the real gate and its detail.
 */
export function deployBlockedReason(attempt: DeployAttempt | null): string | null {
  if (!attempt || attempt.outcome === "success") return null;
  const gate = attempt.gate ?? attempt.failed_step ?? "deploy gate";
  const isPageWeightGate = /page-weight/i.test(gate);
  if (isPageWeightGate && attempt.measured !== null && attempt.budget !== null) {
    const over = attempt.measured - attempt.budget;
    return `${gate}: measured ${attempt.measured} B vs budget ${attempt.budget} B (over by ${over} B)`;
  }
  if (attempt.detail) return `${gate}: ${attempt.detail}`;
  return `${gate}: ${attempt.outcome}${attempt.failed_step && attempt.failed_step !== gate ? ` at ${attempt.failed_step}` : ""}`;
}


/** Distinct stamps with their first-seen / last-served timestamps. */
export function stampFirstSeen(entries: DeployLedgerEntry[]): DeployStampFirstSeen[] {
  const byStamp = new Map<string, DeployLedgerEntry[]>();
  for (const entry of entries) {
    const list = byStamp.get(entry.stamp);
    if (list) list.push(entry);
    else byStamp.set(entry.stamp, [entry]);
  }
  return [...byStamp.entries()]
    .map(([stamp, rows]) => {
      const times = rows.map((r) => r.served_at).sort();
      return {
        stamp,
        first_seen_at: times[0],
        last_served_at: times[times.length - 1],
        windows: rows.length,
      };
    })
    .sort((a, b) => Date.parse(b.last_served_at) - Date.parse(a.last_served_at));
}

/**
 * Does a 12-char build stamp belong to this ledger stamp? Both sides may be
 * truncated, so a prefix match in either direction is the artifact identity
 * rule /__commit.txt and /api/health already share.
 */
export function stampMatches(servedStamp: string, ledgerStamp: string): boolean {
  const served = servedStamp.trim().toLowerCase();
  const ledger = ledgerStamp.trim().toLowerCase();
  if (!served || !ledger) return false;
  return ledger.startsWith(served) || served.startsWith(ledger);
}

/**
 * Build the /api/deploys payload. `servedStamp` / `now` / `path` are injectable
 * so the pins run on a fixture ledger, not the live box.
 */
export function buildDeployProvenance(
  opts: {
    path?: string;
    qaWindowPath?: string;
    attemptPath?: string;
    freezePath?: string;
    pinPath?: string;
    probePath?: string;
    servedStamp?: string;
    now?: number;
  } = {},
): DeployProvenance {
  const now = opts.now ?? Date.now();
  const generatedAt = new Date(now).toISOString();
  const ledger = readDeployLedger({ path: opts.path });
  const qaWindow = readQaWindow({ path: opts.qaWindowPath, now });
  const batch = readQaBatch(opts.qaWindowPath ?? qaWindowPath());
  const attempt = readLastAttempt({ path: opts.attemptPath });
  const ledgerDir = opts.qaWindowPath ? dirname(opts.qaWindowPath) : null;
  const freezePath =
    opts.freezePath ??
    (ledgerDir ? join(ledgerDir, RELEASE_FREEZE_FILE_NAME) : releaseFreezePath());
  const releaseFreeze = readReleaseFreeze({ path: freezePath, now });
  // REEA-1690 — the gate-read pin and the serve-flip probe are siblings of the
  // freeze in the same ledger volume; both are pure reads.
  const pinPath =
    opts.pinPath ?? (ledgerDir ? join(ledgerDir, GATE_READ_PIN_FILE_NAME) : gateReadPinPath());
  const gateReadPin = readGateReadPin({ path: pinPath, now });
  const probePath =
    opts.probePath ?? (ledgerDir ? join(ledgerDir, SERVE_PROBE_FILE_NAME) : serveProbePath());
  const probe = readServeProbe({ path: probePath });
  const serveChurn = buildServeChurn(ledger.entries, probe, now);
  const deployGate = buildDeployGate(qaWindow, batch, releaseFreeze, gateReadPin, serveChurn);
  const blockedReason = deployBlockedReason(attempt.last_attempt);
  const servedStamp = (opts.servedStamp ?? resolveBuildStamp()).trim().toLowerCase();
  const head = ledger.entries[0] ?? null;
  const agrees = head !== null && stampMatches(servedStamp, head.stamp);
  const servedSince = agrees ? head.served_at : null;
  const servedForSeconds =
    servedSince === null ? null : Math.max(0, Math.floor((now - Date.parse(servedSince)) / 1000));

  return {
    generated_at: generatedAt,
    ledger: {
      status: ledger.status,
      path: ledger.path,
      updated_at: ledger.updated_at,
      retention_max_entries: ledger.retention_max_entries,
      entries_count: ledger.entries.length,
      source_of_truth:
        "infra/scripts/deploy.sh -> infra/scripts/deploy-ledger.sh, appended at the Caddy upstream switch (and on a revert); CI run id recorded when present",
    },
    current: {
      stamp: servedStamp,
      served_since: servedSince,
      served_for_seconds: servedForSeconds,
      agrees_with_ledger: agrees,
      ledger_head: head
        ? {
            stamp: head.stamp,
            served_at: head.served_at,
            slot: head.slot,
            mode: head.mode,
            event: head.event,
            run_id: head.run_id,
            previous_stamp: head.previous_stamp,
          }
        : null,
    },
    stamps: stampFirstSeen(ledger.entries),
    deploys: ledger.entries,
    qa_window: qaWindow,
    release_freeze: releaseFreeze,
    gate_read_pin: gateReadPin,
    serve_churn: serveChurn,
    last_attempt: attempt.last_attempt,
    deploy_blocked: blockedReason !== null,
    deploy_blocked_reason: blockedReason,
    deploy_gate: deployGate,
    batch,
    batch_incomplete: deployGate.batch_incomplete,
    methodology: {
      source_of_truth:
        "The ledger is written ONLY by the deploy path: deploy-ledger.sh appends one transition when deploy.sh switches Caddy's upstream to the new slot, when a failed post-switch verify switches back, and when the 10-minute uptime probe observes a head the ledger does not know. No request writes to it.",
      retention:
        `Newest ${DEPLOY_LEDGER_MAX_ENTRIES} transitions are kept (writer truncates on append, reader truncates defensively). The file is in the durable ledger volume and in the backup path set, so a restore drill carries provenance with it.`,
      written_when:
        "served_at is the UTC instant the upstream switch to that stamp completed — the first moment the stamp was the served head. A stamp served twice (deploy, revert, redeploy) has one entry per serving window, so a revert is visible instead of hidden behind an older first-seen time.",
      stability_read:
        "To answer \"was the head stable from X to Y?\": read `current.served_since`; if it is at or before X, and no entry in `deploys` has served_at inside (X, Y], the head did not move during the window. Any entry inside (X, Y] names the stamp that was served instead.",
      caching:
        "cache-control: no-store. A provenance read exists to catch a transition at the instant it happens, so neither a browser nor the edge may replay an older ledger. The read itself is one local file read — no per-query or per-user storage, no rate-limit increment.",
      cadence:
        "REEA-1336/REEA-1392/REEA-1410 deploy cadence: at most one production deploy per LIVE QA pass window. A window is a lease (ticket state + expires_at); an open window whose ticket is done/cancelled or whose lease expired is STALE (`qa_window.orphaned: true`) and does NOT defer — deploy.sh closes it and proceeds, logging `qa_window STALE (ticket=<id> terminal)`. Only a live window defers (exit 3, nothing touched). A rollback bypasses the guard (the safety valve is never blocked) and an unavoidable mid-pass deploy requires an explicit --force-cadence reason; either way the ledger row carries previous_stamp -> stamp + served_at. `deploy_gate.action` is the machine-readable decision (`deploy`/`defer`/`fail`). Readiness is commit containment, not ticket status: a named batch commit that is not an ancestor of origin/main fails the gate and `missing_commits` names it; a non-terminal batch ticket is reported in `open_batch_tickets` as a close-out diagnostic only. The containment verdict is computed by the CI cadence job (`git merge-base --is-ancestor <commit> origin/main`) and written to the batch document via `qa-window.sh containment`; the app container has no git checkout. Success condition: qa-window.sh check --from <pass start> --to <pass end> prints STABLE. REEA-1626 release-candidate freeze: a commissioned Public-Readiness Gate score pins one served stamp (`release_freeze`, written by qa-window.sh freeze-open with a /__commit.txt + /api/health + /api/deploys attestation) until the report revision is published against that stamp and the CEO release decision is recorded; `freeze-close` re-attests the same stamp and refuses to release if the head moved. A live freeze defers the gate and every refused pickup is recorded in `release_freeze.current.holds` — the hold is ledger evidence, not prose. A freeze is a lease too: an expired freeze is STALE and does not defer. REEA-1690 serve-window hygiene: a report/QA gate READ pinned to one stamp is a third hold (`gate_read_pin`, written by qa-window.sh pin-open with the same attestation; `pin-close` re-attests and records `violated: true` if the head moved). A live pin defers the gate and refused pickups are recorded in `gate_read_pin.current.holds`; an expired pin is STALE. `serve_churn` publishes the AC-3 read: head flips (`served`/`reverted`) in the trailing 60 min against a cap of 2, and the last serve-flip probe (`serve_churn.last_probe`: a 10-request shopper-surface probe in the 60 s before and after each flip, written by serve-probe.sh). A third flip in the hour defers the gate; a non-200 pre-flip probe blocks the flip and a non-200 post-flip probe forces an immediate rollback (deploy.sh). A rollback is never rate-limited.",
    },
  };
}
