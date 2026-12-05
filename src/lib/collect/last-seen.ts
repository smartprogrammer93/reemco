/**
 * REEA-510 — labeled last-seen snapshots for silent retailer columns.
 *
 * Four retailers (Sultan Center, Quadra Stores, PC Kuwait, Lulu Hypermarket)
 * go silent-zero for stretches: their live hop times out or answers an empty
 * shelf, and the shopper reads the blank column as a broken site. After the
 * LIVE pass of a run has settled, every merchant that ANSWERED leaves a
 * bounded snapshot of its offers per retailer+query behind in the shared KV
 * store (the REEA-92 binding; disk-cache degradation like store.ts when no KV
 * is configured). When a later run's live pass for the SAME retailer+query
 * stays silent, its rows come back from that snapshot with a visible
 * collection-time label — a genuine empty filled with honestly-aged offers,
 * never a replacement for the live-at-query-time path:
 *
 *  - live answers always win: snapshot rows are only consulted for merchants
 *    whose LIVE pass kept zero offers (fillSilentFromLastSeen),
 *  - a fresh live answer overwrites the snapshot on that same run's converge
 *    tail (rememberRound), so the fallback replaces itself automatically,
 *  - snapshots older than 24 h are dropped on read even if the store kept
 *    them, so a served label is always "collected within the last day",
 *  - snapshots are bounded (MAX_SNAPSHOT_OFFERS rows per retailer+query) and
 *    introduce no new persistent identifiers — the key is the same merchant
 *    name + normalized query string the whole app already uses as identity
 *    (data minimization).
 *
 * Everything is best-effort: KV hiccups and disk errors degrade to plain
 * live-path behavior (the REEA-92 contract), never to a failed request.
 *
 * Server-only module (node:fs through the same paths store.ts uses); never
 * import it from client code.
 */
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { CountryCode } from "@/lib/country";
import { COLLECT_CACHE_DIR } from "@/lib/collect/store";
import { getSharedKv } from "@/lib/collect/kv";
import { listingIdentity, type ListingIdentity } from "@/lib/collect/canonical-product";
import { SEEN_WINDOW_MS, type SeenRow } from "@/lib/seen-range";
import type { SearchHit } from "@/lib/collect/live-search";

/** A snapshot stays servable for one day; past it the read drops the entry. */
export const LAST_SEEN_MAX_AGE_MS = 24 * 60 * 60 * 1000;
/** Rows kept per retailer+query — bounded, the adapter's own best-first order. */
export const MAX_SNAPSHOT_OFFERS = 10;
/** REEA-540 — day slots kept per merchant+query: exactly the Bet A window. */
export const MAX_SEEN_DAYS = 14;
/** Bounded disk layer: oldest-first eviction, same ceiling as the memo. */
const MAX_SNAPSHOT_ENTRIES = 250;
/**
 * REEA-540 — storage retention for the whole entry. The REEA-510 fill stays
 * a ≤24 h promise (checked on READ, untouched above); the RETENTION only
 * decides how long the stored entry survives, so the bounded per-day history
 * the confidence line reads can span its 14-day window between quiet spells.
 */
const SEEN_RETENTION_MS = SEEN_WINDOW_MS + LAST_SEEN_MAX_AGE_MS;
const KV_TTL_S = Math.ceil(SEEN_RETENTION_MS / 1000);

/** One merchant-day observation slot (REEA-540 Bet A roll-up source). */
interface SeenDay {
  /** ISO stamp of the round that recorded it ("latest per day wins"). */
  observedAt: string;
  /**
   * Offer figures of that day's round, kept in their scraped native form.
   * REEA-1167 — each row also carries the merge identity the listing was
   * grouped under, so the confidence roll-up can scope an observation to a
   * product card instead of folding every row the merchant returned for the
   * query. Entries written before this field existed simply have no identity
   * (the roll-up then falls back to merchant-level attribution).
   */
  offers: {
    price: number;
    currency: string;
    country: CountryCode;
    identity?: ListingIdentity;
  }[];
}

interface LastSeenEntry {
  /** ISO stamp of the LIVE round that produced this snapshot (age basis). */
  collectedAt: string;
  hits: SearchHit[];
  /**
   * REEA-540 — bounded per-day history for the confidence-line roll-up: at
   * most MAX_SEEN_DAYS slots, one per calendar day, the latest round of that
   * day wins. Entries written before this field existed simply carry their
   * single `hits` round (derived on read below). No new collection rides on
   * it — same rounds, same rows as the snapshot above.
   */
  days?: SeenDay[];
}

type LastSeenTable = Record<string, LastSeenEntry>;

/**
 * Snapshot identity: merchant + NORMALIZED QUERY STRING — the same folded
 * identity the response memo uses (REEA-291 AC5). Case and surrounding
 * whitespace fold together; nothing viewer-side joins the key.
 */
export function lastSeenKey(merchant: string, query: string): string {
  return `seen:${merchant}:${query.trim().toLowerCase()}`;
}

/* ---------- disk degradation (no KV binding — mirrors store.ts) ---------- */

function diskFile(dir = COLLECT_CACHE_DIR): string {
  return join(dir, "last-seen.json");
}

/**
 * REEA-1722 — process memo for the degraded disk table.
 *
 * Every per-merchant read above falls through to this table when the shared
 * store answers nothing (a COLD query has no `seen:*` key at all, so every
 * silent lane in a cold fan-out lands here), and the table is one whole-file
 * JSON parse: 973 KB / 227 entries on a served box, ~7 ms each. A 20-query
 * crawler burst therefore parsed it ~250 times — ~1.7 s of synchronous
 * event-loop blocking, which is exactly the chunk the REEA-1703 static probe
 * measures (QA's `/__commit.txt` p75 0.571 s against the 0.5 s budget).
 *
 * The memo is validated by the file's own mtime+size, so any write (this
 * process or another worker) is seen on the next read; `writeTable` clears it
 * explicitly for same-tick writes. Semantics are unchanged — the same table
 * bytes answer every lookup — only the repeated parse is removed. The KV path
 * is untouched: a shared-store hit never reaches this layer.
 */
let diskTableMemo: { file: string; stamp: string; table: LastSeenTable } | null = null;

function readTable(dir?: string): LastSeenTable {
  const file = diskFile(dir);
  try {
    const stat = statSync(file);
    const stamp = `${stat.mtimeMs}:${stat.size}`;
    if (diskTableMemo && diskTableMemo.file === file && diskTableMemo.stamp === stamp) {
      return diskTableMemo.table;
    }
    const table = JSON.parse(readFileSync(file, "utf8")) as LastSeenTable;
    diskTableMemo = { file, stamp, table };
    return table;
  } catch {
    diskTableMemo = null;
    return {};
  }
}

function writeTable(table: LastSeenTable, dir?: string): void {
  const file = diskFile(dir);
  mkdirSync(join(file, ".."), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(tmp, JSON.stringify(table));
  renameSync(tmp, file);
  // REEA-1722 — a same-millisecond rename may not move mtime+size; the writer
  // knows the table it just wrote, so drop the memo instead of guessing.
  diskTableMemo = null;
}

/**
 * Drop entries whose LAST WRITE aged past the storage retention (the REEA-510
 * ≤24 h servability itself is checked on READ in fillSilentFromLastSeen),
 * then evict oldest-first past the bounded ceiling. REEA-540: the retention
 * spans the day-history window, so a merchant+query keeps its observations
 * while it is queried at least once per retention period.
 */
function pruneTable(table: LastSeenTable, now: number): LastSeenTable {
  const fresh: LastSeenTable = {};
  for (const [key, entry] of Object.entries(table)) {
    const t = Date.parse(entry?.collectedAt ?? "");
    if (!Number.isNaN(t) && now - t <= SEEN_RETENTION_MS) fresh[key] = entry;
  }
  const keys = Object.keys(fresh);
  if (keys.length <= MAX_SNAPSHOT_ENTRIES) return fresh;
  keys
    .sort((a, b) => Date.parse(fresh[a].collectedAt) - Date.parse(fresh[b].collectedAt))
    .slice(0, keys.length - MAX_SNAPSHOT_ENTRIES)
    .forEach((k) => delete fresh[k]);
  return fresh;
}

function asEntry(value: unknown): LastSeenEntry | null {
  if (!value || typeof value !== "object") return null;
  const entry = value as LastSeenEntry;
  if (typeof entry.collectedAt !== "string" || !Array.isArray(entry.hits)) return null;
  return entry;
}

/* ---------- public surface ---------- */

/**
 * Publish this round's live answers as last-seen snapshots (called once from
 * the converged tail of a staged run, behind the finalized response). Only
 * merchants that answered with at least one offer write; a silent pass simply
 * leaves the previous snapshot in place. Rows missing a hop stamp get this
 * round's completion time so every snapshot row can render its collection
 * clock honestly. Best-effort: never rejects.
 */
export async function rememberRound(
  query: string,
  settled: ReadonlyArray<{ merchant: string; hits: SearchHit[] }>,
  now: number = Date.now(),
  dir?: string,
): Promise<void> {
  try {
    const iso = new Date(now).toISOString();
    const answered = settled.filter((s) => s.hits.length > 0);
    if (answered.length === 0) return;
    const kv = getSharedKv();
    if (kv) {
      await Promise.all(
        answered.map(async (s) => {
          const key = lastSeenKey(s.merchant, query);
          // Read-modify-write so the day history accumulates across rounds
          // (REEA-540). kv.get is already best-effort (null on miss/hiccup).
          const raw = await kv.get(key);
          const prev = raw ? asEntry(JSON.parse(raw)) : null;
          const entry: LastSeenEntry = { collectedAt: iso, hits: boundedHits(s.hits, iso), days: mergeDays(prev, daySlot(s.hits, iso)) };
          await kv.set(key, JSON.stringify(entry), KV_TTL_S);
        }),
      );
      return;
    }
    const table = pruneTable(readTable(dir), now);
    for (const s of answered) {
      const key = lastSeenKey(s.merchant, query);
      const entry: LastSeenEntry = { collectedAt: iso, hits: boundedHits(s.hits, iso), days: mergeDays(table[key], daySlot(s.hits, iso)) };
      table[key] = entry;
    }
    writeTable(table, dir);
  } catch {
    /* best-effort — the live path is unaffected by a snapshot hiccup */
  }
}

/** Calendar day of a round stamp (UTC date part of the ISO string). */
function dayOf(iso: string): string {
  return iso.slice(0, 10);
}

function daySlot(hits: SearchHit[], iso: string): SeenDay[] {
  return [
    {
      observedAt: iso,
      offers: boundedHits(hits, iso).map((h) => ({
        price: h.price,
        currency: h.currency,
        country: h.country,
        // REEA-1167 — same identity the grouping pass merges on, computed from
        // this listing's own title/url. No new collection, no new KV key. A
        // title-less hit never reaches a card (buildGroups skips it), so it
        // stays identity-less and is bounded by the legacy plausibility band.
        identity: h.title.trim() ? listingIdentity(h.title, h.url) : undefined,
      })),
    },
  ];
}

/** REEA-1167 — validate a stored identity (older entries have none; a corrupt
 *  one degrades to "unknown", never to a failed read).
 *
 *  REEA-1665 — the store outlives deploys, so an entry written before the
 *  REEA-1642 model-number/capacity slots existed has no key for them. Rebuild
 *  the tuple with those slots normalized to "" (unknown) instead of handing
 *  `undefined` to the merge predicate, which then threw out of the
 *  seen-recently fold and rejected the whole results snapshot. */
function asIdentity(value: unknown): ListingIdentity | undefined {
  if (!value || typeof value !== "object") return undefined;
  const candidate = value as Partial<ListingIdentity>;
  const fields = candidate.fields as unknown;
  if (!fields || typeof fields !== "object") return undefined;
  const f = fields as Record<string, unknown>;
  for (const key of ["brand", "modelLine", "platform", "storage", "color", "grade"]) {
    if (typeof f[key] !== "string") return undefined;
  }
  const text = (key: string): string => (typeof f[key] === "string" ? (f[key] as string) : "");
  return {
    fields: {
      brand: f.brand as string,
      modelLine: f.modelLine as string,
      platform: f.platform as string,
      storage: f.storage as string,
      color: f.color as string,
      grade: f.grade as string,
      modelNumber: text("modelNumber"),
      capacity: text("capacity"),
    },
    accessory: candidate.accessory === true,
  };
}

/** Pre-REEA-540 entries carry only the single `hits` round — derive its slot. */
function legacySlots(entry: LastSeenEntry | null | undefined): SeenDay[] {
  if (!entry || entry.days?.length) return entry?.days ?? [];
  const t = Date.parse(entry.collectedAt);
  if (Number.isNaN(t)) return entry.days ?? [];
  return [
    {
      observedAt: entry.collectedAt,
      offers: entry.hits.map((h) => ({ price: h.price, currency: h.currency, country: h.country })),
    },
  ];
}

/**
 * Merge one round into the bounded day history: one slot per calendar day,
 * the latest round of that day wins (AC3's dedup rule, applied at write time
 * as well as on read), and only the MAX_SEEN_DAYS most recent days are kept.
 */
function mergeDays(prev: LastSeenEntry | null | undefined, today: SeenDay[]): SeenDay[] {
  const byDay = new Map<string, SeenDay>();
  for (const slot of legacySlots(prev)) {
    const day = dayOf(slot.observedAt);
    if (!byDay.has(day)) byDay.set(day, slot);
  }
  for (const slot of today) byDay.set(dayOf(slot.observedAt), slot);
  return [...byDay.values()].sort((a, b) => Date.parse(a.observedAt) - Date.parse(b.observedAt)).slice(-MAX_SEEN_DAYS);
}

function boundedHits(hits: SearchHit[], iso: string): SearchHit[] {
  return hits.slice(0, MAX_SNAPSHOT_OFFERS).map((h) => (h.collectedAt ? h : { ...h, collectedAt: iso }));
}

/**
 * Fill the merchants whose LIVE pass stayed silent: their last-seen rows,
 * marked so they render below the live offers with their snapshot clock. With
 * live hits present nothing is read at all (AC: fallback never competes with
 * live answers). Entries older than 24 h are dropped here even when the store
 * kept them; rows keep their ORIGINAL hop stamps, so the label shows the true
 * collection time, never a re-stamped "now". Never throws.
 */
export async function fillSilentFromLastSeen(
  query: string,
  country: CountryCode | null,
  settled: ReadonlyArray<{ merchant: string; hits: SearchHit[] }>,
  now: number = Date.now(),
  dir?: string,
  opts: { includeAnswered?: boolean } = {},
): Promise<SearchHit[]> {
  // REEA-1238 — the default stays silent-only (a live answer keeps its
  // fallback out). The finalized-at-budget document opts into the supplement:
  // it reads EVERY merchant's last-seen rows so a product the retailer's
  // current search page omitted can still join the merge. The cohort pass
  // dedupes one (retailer, listing) survivor with the freshest fetch winning,
  // so a live offer always beats its own snapshot twin; only the listings the
  // live run did not return are added.
  const missing = opts.includeAnswered
    ? settled
    : settled.filter((s) => s.hits.length === 0);
  if (missing.length === 0) return [];
  const rows: SearchHit[] = [];
  try {
    const kv = getSharedKv();
    await Promise.all(
      missing.map(async (s) => {
        const key = lastSeenKey(s.merchant, query);
        let entry: LastSeenEntry | null = null;
        if (kv) {
          const raw = await kv.get(key);
          entry = raw ? asEntry(JSON.parse(raw)) : null;
        }
        if (!entry) entry = asEntry(readTable(dir)[key]);
        if (!entry) return;
        const t = Date.parse(entry.collectedAt);
        if (Number.isNaN(t) || now - t > LAST_SEEN_MAX_AGE_MS) return;
        for (const h of entry.hits) {
          if (country && h.country !== country) continue;
          rows.push({ ...h, collectedAt: h.collectedAt ?? entry.collectedAt, fromSnapshot: true });
        }
      }),
    );
  } catch {
    /* best-effort — a snapshot miss just leaves the column as-is */
  }
  return rows;
}

/**
 * REEA-540 Bet A — read the CURRENT QUERY's stored observations for the
 * roll-up: every merchant-day slot inside the rolling window, flattened to
 * per-offer rows. Reads exactly the keys the snapshots above already write
 * (`seen:<merchant>:<query>`), from KV first and the degraded disk layer as
 * the fallback — no new collection, no second hop anywhere. Slots whose day
 * is outside the window are dropped; rows of the selected country only when
 * a selection is active (same rule as fillSilentFromLastSeen). Best-effort:
 * KV hiccups degrade to whatever layer answers, never to a failed request.
 */
export async function readSeenObservations(
  query: string,
  merchants: ReadonlyArray<string>,
  opts: { country?: CountryCode | null; now?: number; dir?: string } = {},
): Promise<SeenRow[]> {
  const now = opts.now ?? Date.now();
  const country = opts.country ?? null;
  const rows: SeenRow[] = [];
  try {
    const kv = getSharedKv();
    await Promise.all(
      merchants.map(async (merchant) => {
        const key = lastSeenKey(merchant, query);
        let entry: LastSeenEntry | null = null;
        if (kv) {
          const raw = await kv.get(key);
          entry = raw ? asEntry(JSON.parse(raw)) : null;
        }
        if (!entry) entry = asEntry(opts.dir === undefined ? readTable()[key] : readTable(opts.dir)[key]);
        if (!entry) return;
        for (const slot of legacySlots(entry)) {
          const t = Date.parse(slot.observedAt);
          if (Number.isNaN(t) || now - t > SEEN_WINDOW_MS || t > now) continue;
          const day = dayOf(slot.observedAt);
          for (const o of slot.offers) {
            if (country && o.country !== country) continue;
            const identity = asIdentity(o.identity);
            rows.push({
              merchant,
              day,
              observedAt: slot.observedAt,
              price: o.price,
              currency: o.currency,
              country: o.country,
              ...(identity ? { identity } : {}),
            });
          }
        }
      }),
    );
  } catch {
    /* best-effort — a thin observation set just means a thinner confidence line */
  }
  return rows;
}

/**
 * REEA-1269 — one merchant's stored LIVE round for a query, as written by
 * `rememberRound`: the hits and the round's own collection stamp.
 *
 * The sitemap reads this instead of dispatching new fan-outs: these rows are
 * the retailer answers the deployment already collected, each carrying the
 * moment it was observed. A `days` slot's offer identities ride along so the
 * fold can also name SKUs whose latest round has rolled out of `hits`.
 */
export interface SeenSnapshot {
  query: string;
  merchant: string;
  /** ISO stamp of the LIVE round that wrote this snapshot (age basis). */
  collectedAt: string;
  hits: SearchHit[];
  days: SeenDay[];
}

/**
 * REEA-1269 — batch-read the latest stored rounds for a set of queries across
 * every lane, in ONE shared-store round trip per chunk (MGET), so the sitemap
 * can fold the collected catalogue without one GET per key.
 *
 * Best-effort by the same contract as the rest of this module: no binding
 * degrades to the disk layer, a hiccup degrades to whatever answered, and the
 * caller sees a shorter list rather than an error. Entries older than
 * `maxAgeMs` are dropped on read (the store's own retention is longer), so a
 * listed product always carries a recent live observation.
 */
export async function readLatestSeenSnapshots(
  queries: ReadonlyArray<string>,
  merchants: ReadonlyArray<string>,
  opts: { now?: number; maxAgeMs?: number; dir?: string } = {},
): Promise<SeenSnapshot[]> {
  const now = opts.now ?? Date.now();
  const maxAgeMs = opts.maxAgeMs ?? LAST_SEEN_MAX_AGE_MS;
  const out: SeenSnapshot[] = [];
  const pairs: { query: string; merchant: string; key: string }[] = [];
  for (const query of queries) {
    for (const merchant of merchants) pairs.push({ query, merchant, key: lastSeenKey(merchant, query) });
  }
  try {
    const kv = getSharedKv();
    const keys = pairs.map((p) => p.key);
    let values: (string | null)[] | null = null;
    if (kv?.mget) {
      values = await kv.mget(keys);
    } else if (kv) {
      // Older/partial fakes expose only get/set: same answer, more round trips.
      values = await Promise.all(keys.map((key) => kv.get(key).catch(() => null)));
    }
    // The disk layer is the fallback when no shared binding is configured (and
    // a per-key miss still falls through to it, same posture as the reads
    // above). Only paid for when some key did not answer.
    const needsDisk = values === null || values.some((value) => value === null);
    const table = needsDisk ? readTable(opts.dir) : null;
    for (let i = 0; i < pairs.length; i++) {
      const pair = pairs[i];
      let entry: LastSeenEntry | null = null;
      const raw = values ? values[i] : null;
      if (raw) {
        try {
          entry = asEntry(JSON.parse(raw));
        } catch {
          entry = null;
        }
      }
      if (!entry && table) entry = asEntry(table[pair.key]);
      if (!entry) continue;
      const t = Date.parse(entry.collectedAt);
      if (Number.isNaN(t) || now - t > maxAgeMs || t > now) continue;
      out.push({
        query: pair.query,
        merchant: pair.merchant,
        collectedAt: entry.collectedAt,
        hits: entry.hits.filter((hit) => hit && typeof hit.title === "string" && hit.title.trim() !== ""),
        days: legacySlots(entry),
      });
    }
  } catch {
    /* best-effort — the caller lists whatever the store answered */
  }
  return out;
}

/**
 * REEA-1269 — the query strings present in the degraded disk layer, i.e. the
 * same set `rememberRound` writes when no shared binding is configured. The
 * sitemap's inventory fold reads this alongside the `seen:*` keyspace so a
 * no-KV deployment (local runs, a cold box) still discovers the queries it
 * collected instead of only the curated seeds.
 */
export function diskCollectedQueries(dir?: string): string[] {
  try {
    const table = dir === undefined ? readTable() : readTable(dir);
    const out: string[] = [];
    for (const key of Object.keys(table)) {
      const rest = key.slice("seen:".length);
      const sep = rest.indexOf(":");
      if (sep < 0) continue;
      const query = rest.slice(sep + 1).trim();
      if (query) out.push(query);
    }
    return out;
  } catch {
    return [];
  }
}

/** Test/admin helper: clear the degraded disk layer. */
export function resetLastSeenForTests(dir?: string): void {
  try {
    rmSync(diskFile(dir), { force: true });
  } catch {
    /* nothing to clean */
  }
}
