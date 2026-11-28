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
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { resolveBuildStamp } from "@/lib/build-stamp";

/** Newest N transitions retained. The writer enforces it; the reader does too. */
export const DEPLOY_LEDGER_MAX_ENTRIES = 50;

/** Ledger file name inside the mounted volume. */
export const DEPLOY_LEDGER_FILE_NAME = "deploys.json";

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
    } | null;
  };
  /** Every distinct stamp in the ledger with its first-seen UTC time. */
  stamps: DeployStampFirstSeen[];
  /** Raw transitions, newest first (what a stability read needs). */
  deploys: DeployLedgerEntry[];
  methodology: {
    source_of_truth: string;
    retention: string;
    written_when: string;
    stability_read: string;
    caching: string;
  };
}

export function deployLedgerPath(env: Record<string, string | undefined> = process.env): string {
  const dir = (env[DEPLOY_LEDGER_DIR_ENV] || DEPLOY_LEDGER_DEFAULT_DIR).trim();
  return join(dir, DEPLOY_LEDGER_FILE_NAME);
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
  return {
    stamp: stamp.toLowerCase(),
    served_at: servedAt,
    slot: asString(row.slot),
    mode: asString(row.mode),
    event: asString(row.event),
    run_id: asString(row.run_id),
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
    servedStamp?: string;
    now?: number;
  } = {},
): DeployProvenance {
  const now = opts.now ?? Date.now();
  const generatedAt = new Date(now).toISOString();
  const ledger = readDeployLedger({ path: opts.path });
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
          }
        : null,
    },
    stamps: stampFirstSeen(ledger.entries),
    deploys: ledger.entries,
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
    },
  };
}
