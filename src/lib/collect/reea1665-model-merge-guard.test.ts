/**
 * REEA-1665 — the REEA-1642 model-number merge must survive an identity tuple
 * restored from a store written before the model-number/capacity slots
 * existed.
 *
 * The live box reproduced this exactly: the last-seen store outlives deploys,
 * `asIdentity` accepted the legacy tuple (it only validated the six pre-1642
 * keys), `attachSeenRanges` folded it through `sameListingIdentity`, and
 * `modelNumbersAgree(undefined, "wh1000xm5")` threw `Cannot read properties of
 * undefined (reading 'length')`. The throw rejected the whole results snapshot:
 * `/results?q=sony` served zero cards (settled: false), and `/api/health`
 * answered 503 (cards=0) while the follow-up feed was serving live cards.
 *
 * These pins are the smallest checks that would have caught it: the merge
 * predicates never throw on a partial tuple, a missing slot behaves like the
 * empty field the partial-match rule already covers, the persisted boundary
 * normalizes legacy entries, and the seen-recently fold that actually threw
 * now returns a range.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  canonicalFields,
  compatibleFields,
  listingIdentity,
  mergeCompatible,
  modelIdentityConflict,
  type CanonicalFields,
} from "@/lib/collect/canonical-product";
import { readSeenObservations } from "@/lib/collect/last-seen";
import { seenRangeForCard, type SeenRow } from "@/lib/seen-range";

const TITLE = "Sony Wireless Noise Cancelling Headphones WH1000XM5 Black";
const FULL = canonicalFields(TITLE);

/** The tuple a pre-REEA-1642 build persisted: no modelNumber/capacity keys. */
function legacyFields(): CanonicalFields {
  const legacy = { ...FULL } as Partial<CanonicalFields>;
  delete legacy.modelNumber;
  delete legacy.capacity;
  return legacy as CanonicalFields;
}

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const MERCHANTS = new Set(["Xcite", "Jarir", "Eureka"]);

function seenRow(merchant: string, day: string, price: number, identity: ReturnType<typeof listingIdentity>): SeenRow {
  return {
    merchant,
    day,
    observedAt: `${day}T09:00:00.000Z`,
    price,
    currency: "KWD",
    country: "KW",
    identity,
  };
}

describe("REEA-1665 — partial identity tuples never throw", () => {
  it("compatibleFields tolerates an undefined model number (legacy store row)", () => {
    const legacy = legacyFields();
    expect(() => compatibleFields(FULL, legacy)).not.toThrow();
    // A missing slot is unknown, not a disagreement: the partial-match rule
    // still folds the two spellings through their model line.
    expect(compatibleFields(FULL, legacy)).toBe(true);
  });

  it("modelIdentityConflict cannot report a missing model number as a conflict", () => {
    const legacy = legacyFields();
    expect(() => modelIdentityConflict(FULL, legacy)).not.toThrow();
    expect(modelIdentityConflict(FULL, legacy)).toBe(false);
  });

  it("mergeCompatible tolerates undefined model number and capacity", () => {
    const legacy = legacyFields();
    expect(() => mergeCompatible(FULL, legacy)).not.toThrow();
    expect(mergeCompatible(FULL, legacy)).toBe(true);
  });

  it("a missing capacity never blocks a merge, but two stated capacities still split", () => {
    const big = canonicalFields("Samsung Refrigerator SBS 650L RS80F64GDTKW");
    const small = canonicalFields("Samsung Refrigerator SBS 550L RS80F64GDTKW");
    const bigNoCapacity = { ...big, capacity: undefined as unknown as string };
    expect(() => compatibleFields(bigNoCapacity, small)).not.toThrow();
    expect(compatibleFields(bigNoCapacity, small)).toBe(true);
    expect(compatibleFields(big, small)).toBe(false);
  });

  it("two different model numbers still stay apart", () => {
    const other = canonicalFields("Sony Wireless Noise Cancelling Headphones WH1000XM6 Pink");
    expect(compatibleFields(FULL, other)).toBe(false);
    expect(modelIdentityConflict(FULL, other)).toBe(true);
  });
});

describe("REEA-1665 — the seen-recently fold that threw now serves a range", () => {
  it("legacy rows (no modelNumber/capacity) do not reject the fold", () => {
    const legacyIdentity = { fields: legacyFields(), accessory: false };
    const rows: SeenRow[] = [
      seenRow("Xcite", "2026-12-02", 129, legacyIdentity),
      seenRow("Jarir", "2026-12-03", 139, legacyIdentity),
      seenRow("Eureka", "2026-12-04", 149, legacyIdentity),
    ];
    const range = seenRangeForCard(rows, MERCHANTS, {
      nowMs: NOW,
      identity: listingIdentity(TITLE),
      market: "KW",
    });
    expect(range).toEqual({
      min: { price: 129, currency: "KWD" },
      max: { price: 149, currency: "KWD" },
    });
  });
});

describe("REEA-1665 — the persisted boundary normalizes pre-1642 entries", () => {
  it("readSeenObservations fills absent slots with '' instead of undefined", async () => {
    const dir = mkdtempSync(join(tmpdir(), "reea1665-"));
    const observedAt = new Date(NOW - 60_000).toISOString();
    const table = {
      "seen:Xcite:sony": {
        collectedAt: observedAt,
        hits: [],
        days: [
          {
            observedAt,
            offers: [
              {
                price: 129,
                currency: "KWD",
                country: "KW",
                // The exact pre-1642 shape: no modelNumber / capacity keys.
                identity: { fields: legacyFields(), accessory: false },
              },
            ],
          },
        ],
      },
    };
    writeFileSync(join(dir, "last-seen.json"), JSON.stringify(table));
    try {
      const rows = await readSeenObservations("sony", ["Xcite"], { dir, now: NOW });
      expect(rows).toHaveLength(1);
      expect(rows[0].identity?.fields.modelNumber).toBe("");
      expect(rows[0].identity?.fields.capacity).toBe("");
      // The normalized identity is usable by the merge predicate.
      expect(() =>
        mergeCompatible(listingIdentity(TITLE).fields, rows[0].identity!.fields),
      ).not.toThrow();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
