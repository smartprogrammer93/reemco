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
import { join } from "node:path";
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
  /** Served stamp recorded when the pass opened (the head the pass measures). */
  stamp: string | null;
  owner: string | null;
  started_at: string | null;
  ended_at: string | null;
  note: string | null;
}

export interface QaWindowState {
  status: DeployLedgerStatus;
  path: string;
  /** "open" only when a pass is in flight; "closed" otherwise (or no file). */
  state: "open" | "closed";
  /** The in-flight pass, or null when none is open. */
  current: QaPassWindow | null;
  /** The most recently closed pass (a verdict can be checked against it). */
  last_closed: QaPassWindow | null;
  updated_at: string | null;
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
export function readQaWindow(opts: { path?: string } = {}): QaWindowState {
  const path = opts.path ?? qaWindowPath();
  const empty: QaWindowState = {
    path,
    status: "missing",
    state: "closed",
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
    const stamp = asString(row.stamp);
    return {
      state,
      ticket: asString(row.ticket),
      stamp: stamp && STAMP_RE.test(stamp) ? stamp.toLowerCase() : null,
      owner: asString(row.owner),
      started_at:
        startedAt && ISO_RE.test(startedAt) && !Number.isNaN(Date.parse(startedAt))
          ? startedAt
          : null,
      ended_at:
        endedAt && ISO_RE.test(endedAt) && !Number.isNaN(Date.parse(endedAt)) ? endedAt : null,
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

  return {
    path,
    status: "ok",
    state: open ? "open" : "closed",
    current: open,
    last_closed: lastClosed,
    updated_at: updatedAt && !Number.isNaN(Date.parse(updatedAt)) ? updatedAt : null,
  };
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
    servedStamp?: string;
    now?: number;
  } = {},
): DeployProvenance {
  const now = opts.now ?? Date.now();
  const generatedAt = new Date(now).toISOString();
  const ledger = readDeployLedger({ path: opts.path });
  const qaWindow = readQaWindow({ path: opts.qaWindowPath });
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
        "REEA-1336 deploy cadence: at most one production deploy per QA pass window. QA announces start/end on the verify ticket; deploy.sh refuses to switch the served head while qa_window.state is \"open\" (exit 3, nothing touched) and qa-window.sh open/close records the window. A rollback bypasses the guard (the safety valve is never blocked) and an unavoidable mid-pass deploy requires an explicit --force-cadence reason; either way the ledger row carries previous_stamp -> stamp + served_at, so the verdict can be scoped. Success condition: qa-window.sh check --from <pass start> --to <pass end> prints STABLE, i.e. no ledger entry inside the pass.",
    },
  };
}
