#!/usr/bin/env node
/**
 * matcher-restart-guard — refuse a merge that restarts a running full pass.
 *
 * A full matcher pass takes 13-27 h and restarts from zero when
 * `MATCHER_VERSION` (src/lib/match/version.ts) changes. A full
 * re-classification restarts from zero when `ENRICHMENT_VERSION`
 * (src/lib/enrich/taxonomy.ts) changes. A comment-level hold does not stop a
 * merge: on 2026-12-12 a small matcher commit discarded v20 at 38% (~17 h of
 * work). So the required `gate` job runs this script and goes red instead.
 *
 * What it refuses:
 *   - a diff that changes the VALUE of MATCHER_VERSION while
 *     `matcher.report.status == "running"` AND the pass is past 10% of the
 *     offers or started more than 2 h ago;
 *   - a diff that changes the VALUE of ENRICHMENT_VERSION while the
 *     re-classification still has work in flight: at least 10% of active
 *     products re-decided (that work would be discarded) and at least 10% still
 *     pending (the pass is not about to finish).
 * A comment-only edit, a whitespace change or a PR that does not touch either
 * file passes. Unreachable stats FAIL OPEN with a warning: an outage must never
 * block every merge.
 *
 * Bypass: the pull request carries the `matcher-restart-approved` label. The PR
 * description should link the CEO's approval comment on REEA-1769 (a missing
 * link is a warning, not a refusal).
 *
 * Usage (from the `gate` job, after a full-history checkout):
 *   node scripts/ci/matcher-restart-guard.mjs \
 *     --base origin/main \
 *     --stats-url "$SITE_ADDRESS/api/catalog/stats" \
 *     --labels "$PR_LABELS" --pr-body "$PR_BODY"
 *
 * Offline (tests):
 *   node scripts/ci/matcher-restart-guard.mjs \
 *     --diff-file scripts/ci/fixtures/diff-bump.diff \
 *     --stats-file scripts/ci/fixtures/stats-running-38pct.json --now <ISO>
 *
 * Exit 0 = pass, exit 1 = the bump is refused.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import process from "node:process";
import { pathToFileURL } from "node:url";

export const APPROVAL_LABEL = "matcher-restart-approved";
export const APPROVAL_ISSUE = "REEA-1769";
export const PROGRESS_LIMIT_PCT = 10;
export const AGE_LIMIT_HOURS = 2;
export const ENRICH_LIMIT_PCT = 10;
export const STATS_TIMEOUT_MS = 10_000;

/** The constants that restart a full catalog pass, and the file each lives in. */
export const VERSION_FILES = [
  { key: "matcher", file: "src/lib/match/version.ts", constant: "MATCHER_VERSION" },
  { key: "enrich", file: "src/lib/enrich/taxonomy.ts", constant: "ENRICHMENT_VERSION" },
];

const GIT_DIFF_MAX_BYTES = 20 * 1024 * 1024;

function stripDiffPrefix(target) {
  return String(target).replace(/^[ab]\//, "");
}

/**
 * Read the old and new values of the guarded constants out of a unified diff.
 * Only `+`/`-` lines inside the constant's own file count, and only a line that
 * assigns a number to the constant, so a comment edit or a whitespace change
 * cannot trip the guard.
 *
 * Returns `{ matcher?: { from, to }, enrich?: { from, to } }` for the constants
 * whose value actually changed.
 */
export function parseVersionBumps(diffText) {
  const seen = new Map(
    VERSION_FILES.map((spec) => [spec.key, { from: null, to: null }]),
  );
  let currentFile = null;
  for (const raw of String(diffText ?? "").split("\n")) {
    if (raw.startsWith("+++ ")) {
      const target = raw.slice(4).trim();
      currentFile = target === "/dev/null" ? null : stripDiffPrefix(target);
      continue;
    }
    if (raw.startsWith("--- ")) continue;
    const sign = raw[0];
    if (sign !== "+" && sign !== "-") continue;
    for (const spec of VERSION_FILES) {
      if (currentFile !== spec.file) continue;
      const match = new RegExp(`\\b${spec.constant}\\b\\s*=\\s*(\\d+)`).exec(raw);
      if (!match) continue;
      const entry = seen.get(spec.key);
      if (sign === "-") entry.from = Number(match[1]);
      else entry.to = Number(match[1]);
    }
  }
  const bumps = {};
  for (const spec of VERSION_FILES) {
    const entry = seen.get(spec.key);
    if (entry.to !== null && entry.from !== entry.to) {
      bumps[spec.key] = { from: entry.from, to: entry.to };
    }
  }
  return bumps;
}

/** The running matcher pass, as published by `/api/catalog/stats`. */
export function matcherProgress(stats, now = Date.now()) {
  const report = stats?.matcher?.report;
  if (!report || report.status !== "running") return { running: false };
  const offers = Number(
    report.before?.offers ?? stats?.catalog?.offers ?? stats?.totals?.offers ?? 0,
  );
  const items = Number(report.items ?? 0);
  const pct = offers > 0 ? (items / offers) * 100 : 0;
  const startedAt = report.started_at ?? null;
  const startedMs = Date.parse(startedAt ?? "");
  const hours = Number.isFinite(startedMs)
    ? Math.max(0, (now - startedMs) / 3_600_000)
    : null;
  return {
    running: true,
    version: report.version ?? stats?.matcher?.version ?? null,
    items,
    offers,
    pct,
    hours,
    startedAt,
  };
}

/** The running re-classification, when the stats endpoint publishes it. */
export function enrichmentProgress(stats) {
  const enrichment = stats?.enrichment;
  if (!enrichment) return { published: false };
  const total = Number(enrichment.total ?? 0);
  const pending = Number(enrichment.pending ?? 0);
  if (!(total > 0)) return { published: true, running: false };
  return {
    published: true,
    running: pending > 0,
    version: enrichment.version ?? null,
    pending,
    total,
    remainingPct: (pending / total) * 100,
    spentPct: ((total - pending) / total) * 100,
  };
}

function pct(value) {
  return `${value.toFixed(1)}%`;
}

function count(value) {
  return Number(value).toLocaleString("en-US");
}

function hours(value) {
  return `${value.toFixed(1)} h`;
}

function bumpLabel(key, bump) {
  const spec = VERSION_FILES.find((entry) => entry.key === key);
  return `${spec.constant} ${bump.from ?? "(new)"} → ${bump.to}`;
}

const HOW_TO_PROCEED = [
  "How to proceed:",
  "  1. wait for the pass to finish and land the bump after it, or",
  `  2. get the CEO's approval to restart it on ${APPROVAL_ISSUE}, link that approval comment in this pull request's description, and add the \`${APPROVAL_LABEL}\` label (adding the label re-runs this check).`,
];

/**
 * Decide one pull request. Pure: takes the diff, the stats payload and the PR
 * metadata, and returns `{ ok, lines }` where each line is
 * `{ level: "info" | "notice" | "warning" | "error", text }`.
 */
export function evaluate({
  diffText = "",
  stats = null,
  statsError = null,
  labels = "",
  prBody = "",
  now = Date.now(),
} = {}) {
  const bumps = parseVersionBumps(diffText);
  const keys = Object.keys(bumps);
  if (keys.length === 0) {
    return {
      ok: true,
      lines: [
        {
          level: "info",
          text: "no MATCHER_VERSION / ENRICHMENT_VERSION value change in this diff — guard skipped",
        },
      ],
    };
  }
  const versions = keys.map((key) => bumpLabel(key, bumps[key])).join(", ");
  const labelList = String(labels ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (labelList.includes(APPROVAL_LABEL)) {
    const lines = [
      {
        level: "notice",
        text: `${versions}: \`${APPROVAL_LABEL}\` label present — the restart is approved`,
      },
    ];
    if (!String(prBody ?? "").includes(APPROVAL_ISSUE)) {
      lines.push({
        level: "warning",
        text: `the pull request description does not link the CEO's approval comment on ${APPROVAL_ISSUE}`,
      });
    }
    return { ok: true, lines };
  }
  if (!stats) {
    return {
      ok: true,
      lines: [
        {
          level: "warning",
          text: `could not read /api/catalog/stats (${statsError ?? "no payload"}) — failing open so an outage never blocks merges: ${versions} allowed`,
        },
      ],
    };
  }

  const lines = [];
  const refused = [];

  if (bumps.matcher) {
    const progress = matcherProgress(stats, now);
    if (
      progress.running &&
      (progress.pct > PROGRESS_LIMIT_PCT ||
        (progress.hours !== null && progress.hours > AGE_LIMIT_HOURS))
    ) {
      const started = progress.startedAt ? ` (started ${progress.startedAt})` : "";
      const age =
        progress.hours === null ? "an unknown time" : hours(progress.hours);
      refused.push(
        `${bumpLabel("matcher", bumps.matcher)} refused: the full matcher pass (v${progress.version ?? "?"}) is running at ${pct(progress.pct)} (${count(progress.items)} of ${count(progress.offers)} offers) and started ${age} ago${started}. Merging restarts it from zero and discards that work.`,
      );
    } else if (progress.running) {
      lines.push({
        level: "info",
        text: `matcher pass running at ${pct(progress.pct)} for ${progress.hours === null ? "an unknown time" : hours(progress.hours)} — under the ${PROGRESS_LIMIT_PCT}% / ${AGE_LIMIT_HOURS} h bar, a restart is cheap`,
      });
    }
  }

  if (bumps.enrich) {
    const progress = enrichmentProgress(stats);
    if (!progress.published) {
      lines.push({
        level: "warning",
        text: "the stats payload does not publish `enrichment` yet — the ENRICHMENT_VERSION check is skipped until this change is deployed",
      });
    } else if (
      progress.running &&
      progress.spentPct > ENRICH_LIMIT_PCT &&
      progress.remainingPct > ENRICH_LIMIT_PCT
    ) {
      refused.push(
        `${bumpLabel("enrich", bumps.enrich)} refused: the re-classification pass is running — ${count(progress.pending)} of ${count(progress.total)} active products (${pct(progress.remainingPct)}) are still at an older rules version, and ${pct(progress.spentPct)} of the catalog has already been re-decided. Merging restarts it from zero and discards that work.`,
      );
    } else if (progress.running) {
      lines.push({
        level: "info",
        text: `re-classification in flight with ${pct(progress.remainingPct)} remaining — under the ${ENRICH_LIMIT_PCT}% bar, a restart is cheap`,
      });
    }
  }

  if (refused.length === 0) {
    lines.push({ level: "notice", text: `${versions}: allowed` });
    return { ok: true, lines };
  }
  for (const message of refused) {
    lines.push({ level: "error", text: message });
  }
  for (const line of HOW_TO_PROCEED) {
    lines.push({ level: "info", text: line });
  }
  return { ok: false, lines };
}

function parseArgs(argv) {
  const args = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith("--")) continue;
    const key = token.slice(2);
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) {
      args[key] = "true";
      continue;
    }
    args[key] = value;
    index += 1;
  }
  return args;
}

function printLines(lines) {
  const onActions = process.env.GITHUB_ACTIONS === "true";
  for (const line of lines) {
    if (!onActions || line.level === "info") {
      const stream = line.level === "error" ? process.stderr : process.stdout;
      stream.write(`${line.text}\n`);
      continue;
    }
    const prefix =
      line.level === "warning"
        ? "::warning::"
        : line.level === "notice"
          ? "::notice::"
          : "::error::";
    process.stdout.write(`${prefix}${line.text.replace(/\n/g, "%0A")}\n`);
  }
}

async function readStats(args) {
  if (args["stats-file"]) {
    return JSON.parse(readFileSync(args["stats-file"], "utf8"));
  }
  if (!args["stats-url"]) {
    throw new Error("no --stats-url or --stats-file given");
  }
  const response = await fetch(args["stats-url"], {
    signal: AbortSignal.timeout(STATS_TIMEOUT_MS),
    headers: { accept: "application/json" },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} from ${args["stats-url"]}`);
  }
  return await response.json();
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  let diffText = "";
  if (args["diff-file"]) {
    diffText = readFileSync(args["diff-file"], "utf8");
  } else {
    const base = args.base ?? "origin/main";
    try {
      diffText = execFileSync(
        "git",
        ["diff", `${base}...HEAD`, "--", ...VERSION_FILES.map((spec) => spec.file)],
        { encoding: "utf8", maxBuffer: GIT_DIFF_MAX_BYTES },
      );
    } catch (error) {
      printLines([
        {
          level: "warning",
          text: `could not compute \`git diff ${base}...HEAD\` (${String(error.message ?? error)}) — failing open`,
        },
      ]);
      process.exit(0);
    }
  }

  let stats = null;
  let statsError = null;
  try {
    stats = await readStats(args);
  } catch (error) {
    statsError = String(error?.message ?? error);
  }

  const now = args.now ? Date.parse(args.now) : Date.now();
  const result = evaluate({
    diffText,
    stats,
    statsError,
    labels: args.labels ?? "",
    prBody: args["pr-body"] ?? "",
    now: Number.isFinite(now) ? now : Date.now(),
  });
  printLines(result.lines);
  process.exit(result.ok ? 0 : 1);
}

// Run the CLI only when this file is executed, not when a test imports the
// pure functions above.
const invokedDirectly =
  Boolean(process.argv[1]) &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  main().catch((error) => {
    // Never let a bug in the guard block every merge: an unexpected error is a
    // warning, not a refusal.
    printLines([
      {
        level: "warning",
        text: `matcher-restart-guard crashed (${String(error?.message ?? error)}) — failing open`,
      },
    ]);
    process.exit(0);
  });
}
