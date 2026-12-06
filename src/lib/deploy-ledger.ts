/**
 * Deploy provenance ledger (read side).
 *
 * GET /api/deploys answers when the served stamp went live. That is a real QA
 * need (a verdict measured on stamp X silently stops describing the head after
 * a later deploy) and it is not retired process: the deploy path writes one row
 * at the Caddy upstream switch, the route is a pure local-file read, and no
 * request writes to it. The hold logic that used to live beside it (QA windows,
 * release freezes, gate-read pins, serve-rate caps, deploy-attempt records) is
 * gone: a push always moves the head, serialised only by the GitHub concurrency
 * group.
 *
 * Storage: one JSON document in the durable `ledger` docker volume mounted
 * read-only into the app at /data/ledger/deploys.json. Retention: the newest 50
 * transitions; the writer truncates on append, this reader truncates
 * defensively too.
 *
 * Shape on disk (written by deploy-ledger.sh):
 *   { version: 1, updated_at, retention_max_entries,
 *     entries: [{ stamp, served_at, slot, mode, event, run_id, previous_stamp }] }
 *
 * `served_at` is when THAT serving window began. A stamp can appear more than
 * once (deploy → revert → redeploy); each window is a separate transition, so
 * "was the head stable from X to Y?" is answered by looking for any entry in
 * (X, Y] rather than by trusting a single first-seen timestamp.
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

/** Default mount path of the ledger volume inside the app container. */
export const DEPLOY_LEDGER_DEFAULT_DIR = "/data/ledger";

/** Env override used by tests and local runs. */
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
  /** The stamp served immediately before this transition (outgoing side). */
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
    stamp: string;
    served_since: string | null;
    served_for_seconds: number | null;
    agrees_with_ledger: boolean;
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
  stamps: DeployStampFirstSeen[];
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
  const dir = env[DEPLOY_LEDGER_DIR_ENV] || DEPLOY_LEDGER_DEFAULT_DIR;
  return join(dir, DEPLOY_LEDGER_FILE_NAME);
}

function asString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

function parseEntry(raw: unknown): DeployLedgerEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  const stamp = asString(row.stamp);
  const servedAt = asString(row.served_at);
  if (!stamp || !STAMP_RE.test(stamp) || !servedAt || !ISO_RE.test(servedAt)) return null;
  return {
    stamp: stamp.toLowerCase(),
    served_at: servedAt,
    slot: asString(row.slot),
    mode: asString(row.mode),
    event: asString(row.event),
    run_id: asString(row.run_id),
    previous_stamp: asString(row.previous_stamp),
  };
}

function sortNewestFirst(entries: DeployLedgerEntry[]): DeployLedgerEntry[] {
  return [...entries].sort((a, b) => (a.served_at < b.served_at ? 1 : a.served_at > b.served_at ? -1 : 0));
}

export function readDeployLedger(opts: { path?: string } = {}): DeployLedgerState {
  const path = opts.path ?? deployLedgerPath();
  const base: DeployLedgerState = {
    status: "missing",
    path,
    updated_at: null,
    retention_max_entries: DEPLOY_LEDGER_MAX_ENTRIES,
    entries: [],
  };
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch {
    return base;
  }
  let doc: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return { ...base, status: "unreadable" };
    doc = parsed as Record<string, unknown>;
  } catch {
    return { ...base, status: "unreadable" };
  }
  const rows = Array.isArray(doc.entries) ? doc.entries : [];
  const entries = sortNewestFirst(rows.map(parseEntry).filter((e): e is DeployLedgerEntry => e !== null));
  const retentionRaw = Number(doc.retention_max_entries);
  const retention = Number.isFinite(retentionRaw) && retentionRaw > 0 ? retentionRaw : DEPLOY_LEDGER_MAX_ENTRIES;
  return {
    status: "ok",
    path,
    updated_at: asString(doc.updated_at),
    retention_max_entries: retention,
    entries: entries.slice(0, retention),
  };
}

export function stampFirstSeen(entries: DeployLedgerEntry[]): DeployStampFirstSeen[] {
  const byStamp = new Map<string, DeployLedgerEntry[]>();
  for (const entry of entries) {
    const list = byStamp.get(entry.stamp) ?? [];
    list.push(entry);
    byStamp.set(entry.stamp, list);
  }
  return [...byStamp.entries()]
    .map(([stamp, list]) => {
      const sorted = [...list].sort((a, b) => (a.served_at < b.served_at ? -1 : a.served_at > b.served_at ? 1 : 0));
      return {
        stamp,
        first_seen_at: sorted[0].served_at,
        last_served_at: sorted[sorted.length - 1].served_at,
        windows: sorted.length,
      };
    })
    .sort((a, b) => (a.first_seen_at < b.first_seen_at ? 1 : a.first_seen_at > b.first_seen_at ? -1 : 0));
}

export function stampMatches(servedStamp: string, ledgerStamp: string): boolean {
  const served = servedStamp.trim().toLowerCase();
  const ledger = ledgerStamp.trim().toLowerCase();
  if (!served || !ledger) return false;
  return served === ledger || served.startsWith(ledger) || ledger.startsWith(served);
}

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
            previous_stamp: head.previous_stamp,
          }
        : null,
    },
    stamps: stampFirstSeen(ledger.entries),
    deploys: ledger.entries,
    methodology: {
      source_of_truth:
        "The ledger is written ONLY by the deploy path: deploy-ledger.sh appends one transition when deploy.sh switches Caddy's upstream to the new slot, when a failed post-switch verify switches back, and when the uptime probe observes a head the ledger does not know. No request writes to it.",
      retention: `Newest ${DEPLOY_LEDGER_MAX_ENTRIES} transitions are kept (writer truncates on append, reader truncates defensively). The file is in the durable ledger volume and in the backup path set, so a restore drill carries provenance with it.`,
      written_when:
        "served_at is the UTC instant the upstream switch to that stamp completed — the first moment the stamp was the served head. A stamp served twice (deploy, revert, redeploy) has one entry per serving window.",
      stability_read:
        "To answer \"was the head stable from X to Y?\": read `current.served_since`; if it is at or before X, and no entry in `deploys` has served_at inside (X, Y], the head did not move during the window.",
      caching:
        "cache-control: no-store. The read itself is one local file read — no per-query or per-user storage, no rate-limit increment.",
    },
  };
}
