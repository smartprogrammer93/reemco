/**
 * REEA-1898 — the fragrance recall, measured over the production snapshot
 * before it is deployed. CI has no snapshot, so the suite skips there.
 *
 * It applies the same decision the repair pass applies: block on house + line,
 * then require the same concentration, volume, tester and gift-set state. It
 * prints the count and a sample for the ticket's eyeball check and asserts the
 * concentration/volume invariants.
 */
import { createReadStream, existsSync } from "node:fs";
import { createGunzip } from "node:zlib";
import readline from "node:readline";
import { describe, expect, it } from "vitest";
import { perfumeBlockKey, perfumeOf, samePerfume } from "./perfume";
import { matchAttributes } from "./attributes";
import { joinBlock } from "./join-guard";
import { identityConflictBlocks } from "./resolve";
import { twinAxesCompatible } from "./merge-twins";
import type { MatchIdentity, MatchIdentityKind } from "./identity";

const SNAP = process.env.REEMCO_SNAPSHOT ?? "/opt/paperclip/snapshots/latest";
const hasSnapshot = existsSync(`${SNAP}/products.jsonl.gz`);
const suite = hasSnapshot ? describe : describe.skip;

interface ProductRow {
  id: string;
  title_en: string;
  status?: string;
  colour: string | null;
  capacity: string | null;
  pack_size: string | null;
  axes: Record<string, string | boolean> | null;
}
interface OfferRow {
  product_id: string | null;
  retailer_id: string;
  axes: Record<string, string | boolean> | null;
}
interface IdentityRow {
  product_id: string;
  kind: string;
  normalized: string;
  retailer_id: string | null;
}

async function rows<T>(file: string): Promise<T[]> {
  const out: T[] = [];
  for await (const line of readline.createInterface({
    input: createReadStream(`${SNAP}/${file}`).pipe(createGunzip()),
  })) {
    out.push(JSON.parse(line) as T);
  }
  return out;
}

suite("REEA-1898 fragrance recall over the production snapshot", () => {
  it("merges one fragrance and never crosses concentration, volume, tester or gift set", async () => {
    const products = (await rows<ProductRow>("products.jsonl.gz")).filter(
      (p) => p.status === "active" && perfumeOf(p.title_en) !== null,
    );
    const byId = new Map(products.map((p) => [p.id, p]));
    const offers = (await rows<OfferRow>("offers.jsonl.gz")).filter(
      (o) => o.product_id !== null && byId.has(o.product_id),
    );
    const retailers = new Map<string, Set<string>>();
    const axesByProduct = new Map<string, Record<string, string[]>>();
    for (const offer of offers) {
      const id = offer.product_id as string;
      const set = retailers.get(id) ?? new Set<string>();
      set.add(offer.retailer_id);
      retailers.set(id, set);
      const capacity = String(offer.axes?.capacity ?? "");
      if (capacity !== "") {
        const axes = axesByProduct.get(id) ?? {};
        axes.capacity = [...new Set([...(axes.capacity ?? []), capacity])];
        axesByProduct.set(id, axes);
      }
    }
    for (const product of products) {
      if ((retailers.get(product.id)?.size ?? 0) === 0) continue;
      const axes = axesByProduct.get(product.id) ?? {};
      const attrs = matchAttributes(product.title_en);
      for (const [key, value] of [
        ["capacity", product.capacity],
        ["capacity", attrs.axes.capacity],
        ["pack", product.pack_size],
        ["pack", attrs.axes.packSize],
      ] as const) {
        if ((value ?? "") === "") continue;
        axes[key] = [...new Set([...(axes[key] ?? []), value as string])];
      }
      axesByProduct.set(product.id, axes);
    }
    const identities = new Map<string, { kind: string; normalized: string }[]>();
    for (const identity of await rows<IdentityRow>("product_identities.jsonl.gz")) {
      if (!byId.has(identity.product_id) || identity.retailer_id !== null) continue;
      const list = identities.get(identity.product_id) ?? [];
      list.push({ kind: identity.kind, normalized: identity.normalized });
      identities.set(identity.product_id, list);
    }

    const groups = new Map<string, ProductRow[]>();
    for (const product of products) {
      if ((retailers.get(product.id)?.size ?? 0) === 0) continue;
      const identity = perfumeOf(product.title_en);
      if (!identity) continue;
      const key = perfumeBlockKey(identity);
      const list = groups.get(key) ?? [];
      list.push(product);
      groups.set(key, list);
    }

    const SKIP: ReadonlySet<string> = new Set(["model", "family", "storage", "screen", "colour"]);
    const merged: { owner: ProductRow; orphan: ProductRow; stores: number }[] = [];
    const mergedIds = new Set<string>();
    const refused: Record<string, number> = {};
    for (const list of groups.values()) {
      if (list.length < 2 || list.length > 400) continue;
      list.sort((a, b) => (retailers.get(b.id)?.size ?? 0) - (retailers.get(a.id)?.size ?? 0));
      for (let i = 0; i < list.length; i += 1) {
        if (mergedIds.has(list[i].id)) continue;
        for (let j = i + 1; j < list.length; j += 1) {
          if (mergedIds.has(list[j].id)) continue;
          const a = retailers.get(list[i].id) ?? new Set<string>();
          const b = retailers.get(list[j].id) ?? new Set<string>();
          if ([...a].some((retailer) => b.has(retailer))) {
            refused.shared_store = (refused.shared_store ?? 0) + 1;
            continue;
          }
          if (!twinAxesCompatible(axesByProduct.get(list[i].id) ?? {}, axesByProduct.get(list[j].id) ?? {}, SKIP)) {
            refused.axis = (refused.axis ?? 0) + 1;
            continue;
          }
          const perfumeA = perfumeOf(list[i].title_en);
          const perfumeB = perfumeOf(list[j].title_en);
          if (!perfumeA || !perfumeB || !samePerfume(perfumeA, perfumeB)) {
            refused.perfume = (refused.perfume ?? 0) + 1;
            continue;
          }
          const attrsA = matchAttributes(list[i].title_en);
          const attrsB = matchAttributes(list[j].title_en);
          const asIdentities = (id: string): MatchIdentity[] =>
            (identities.get(id) ?? []).map((row) => ({
              kind: row.kind as MatchIdentityKind,
              value: row.normalized,
              normalized: row.normalized,
              scope: "global",
            }));
          if (identityConflictBlocks(asIdentities(list[i].id), identities.get(list[j].id) ?? [], attrsA, attrsB)) {
            refused.identity = (refused.identity ?? 0) + 1;
            continue;
          }
          const block = joinBlock({ title: list[i].title_en }, { title: list[j].title_en });
          if (block !== null && block !== "model-family") {
            refused.join_block = (refused.join_block ?? 0) + 1;
            continue;
          }
          merged.push({ owner: list[i], orphan: list[j], stores: new Set([...a, ...b]).size });
          mergedIds.add(list[j].id);
          const ownerAxes = axesByProduct.get(list[i].id) ?? {};
          const orphanAxes = axesByProduct.get(list[j].id) ?? {};
          for (const key of Object.keys(orphanAxes)) {
            ownerAxes[key] = [...new Set([...(ownerAxes[key] ?? []), ...(orphanAxes[key] ?? [])])];
          }
          axesByProduct.set(list[i].id, ownerAxes);
          axesByProduct.delete(list[j].id);
        }
      }
    }

    console.log(
      `REEA-1898 fragrance probe: ${groups.size} house+line groups, ${merged.length} merges ` +
        `(${merged.filter((m) => m.stores >= 2).length} make a 2+-store card); refused ${JSON.stringify(refused)}`,
    );
    for (const pair of merged.slice(0, 60)) {
      console.log(
        `  [${pair.stores}] ${perfumeOf(pair.owner.title_en)?.brand} | ${pair.owner.title_en.slice(0, 64)}  <=  ${pair.orphan.title_en.slice(0, 64)}`,
      );
    }
    for (const pair of merged) {
      const a = perfumeOf(pair.owner.title_en)!;
      const b = perfumeOf(pair.orphan.title_en)!;
      expect(a.concentration).toBe(b.concentration);
      expect(a.tester).toBe(b.tester);
      expect(a.giftSet).toBe(b.giftSet);
      if (a.volumeMl !== null && b.volumeMl !== null) expect(a.volumeMl).toBe(b.volumeMl);
    }
    expect(merged.length).toBeGreaterThan(0);
  }, 120_000);
});
