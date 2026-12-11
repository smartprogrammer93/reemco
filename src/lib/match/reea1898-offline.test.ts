/**
 * REEA-1898 — the model-number recall, measured over the production catalog
 * snapshot before it is deployed. The snapshot is mounted in every agent
 * container; CI does not have it, so the suite skips there.
 *
 * It applies the same decision the repair pass applies (block on brand + a
 * long model code, then the full join gate) and asserts the invariants that
 * make the merges safe: one colour, one storage, one capacity, one pack, no
 * shared store, no GTIN conflict. It prints the count and a sample for the
 * ticket's eyeball check.
 */
import { createReadStream, existsSync } from "node:fs";
import { createGunzip } from "node:zlib";
import readline from "node:readline";
import { describe, expect, it } from "vitest";
import { matchAttributes, sameSkuForCatalog } from "./attributes";
import { joinBlock } from "./join-guard";
import { identityConflictBlocks } from "./resolve";
import { specificModelCode, twinAxesCompatible, twinTitleScore } from "./merge-twins";
import { deviceCategoryOf } from "@/lib/collect/category-guard";
import { isConsumableTitle } from "@/lib/collect/canonical-product";
import { titleProductClasses } from "@/lib/scope-gate";
import type { MatchIdentity, MatchIdentityKind } from "./identity";

const SNAP = process.env.REEMCO_SNAPSHOT ?? "/opt/paperclip/snapshots/latest";
const hasSnapshot = existsSync(`${SNAP}/products.jsonl.gz`);
const suite = hasSnapshot ? describe : describe.skip;

interface ProductRow {
  id: string;
  title_en: string;
  brand: string | null;
  brand_norm: string | null;
  model_number: string | null;
  colour: string | null;
  capacity: string | null;
  storage: string | null;
  pack_size: string | null;
  family_key: string | null;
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

const AXIS_KEYS = [
  "capacity", "storage", "model", "screen", "pack", "job", "count", "vendor", "stage",
  "connectivity", "edition", "shade", "form", "connector", "network", "os", "cpu",
  "generation", "denomination",
];

function axesOf(raw: Record<string, string | boolean> | null): Record<string, string[]> {
  const set: Record<string, string[]> = {};
  for (const key of AXIS_KEYS) {
    const value = String(raw?.[key] ?? "");
    if (value !== "") set[key] = [value];
  }
  set.bundle = [String(raw?.bundle ?? "false")];
  set.set = [String(raw?.set ?? "false")];
  return set;
}

suite("REEA-1898 model-number recall over the production snapshot", () => {
  it("merges same-variant rows on one long model code and never crosses an axis", async () => {
    const products = (await rows<ProductRow>("products.jsonl.gz")).filter(
      (p) =>
        // products.jsonl carries a status column; only active rows are candidates.
        (p as unknown as { status?: string }).status === "active" &&
        ((p.family_key ?? "") !== "" || specificModelCode(p.model_number) !== "") &&
        specificModelCode(p.model_number) !== "" &&
        (p.brand_norm ?? "").trim() !== "",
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
      const axes = axesByProduct.get(id) ?? {};
      const next = axesOf(offer.axes);
      for (const key of Object.keys(next)) axes[key] = [...new Set([...(axes[key] ?? []), ...next[key]])];
      axesByProduct.set(id, axes);
    }
    const identities = new Map<string, { kind: string; normalized: string }[]>();
    for (const identity of await rows<IdentityRow>("product_identities.jsonl.gz")) {
      if (!byId.has(identity.product_id) || identity.retailer_id !== null) continue;
      const list = identities.get(identity.product_id) ?? [];
      list.push({ kind: identity.kind, normalized: identity.normalized });
      identities.set(identity.product_id, list);
    }

    // Only a row that holds an offer is a candidate (the repair pass joins
    // products with offers, never an empty row).
    const pool = products.filter((product) => (retailers.get(product.id)?.size ?? 0) > 0);
    // The pass seeds the axis evidence with the row's own columns, so a row
    // that already absorbed one colourway cannot absorb a second one.
    for (const product of pool) {
      const axes = axesByProduct.get(product.id) ?? {};
      for (const [key, value] of [
        ["colour", product.colour],
        ["capacity", product.capacity],
        ["storage", product.storage],
        ["pack", product.pack_size],
      ] as const) {
        if ((value ?? "") === "") continue;
        axes[key] = [...new Set([...(axes[key] ?? []), value as string])];
      }
      const attrs = matchAttributes(product.title_en, product.brand ?? undefined);
      for (const [key, value] of [
        ["colour", attrs.axes.colour],
        ["capacity", attrs.axes.capacity],
        ["storage", attrs.axes.storage],
        ["pack", attrs.axes.packSize],
      ] as const) {
        if (value === "") continue;
        axes[key] = [...new Set([...(axes[key] ?? []), value])];
      }
      axesByProduct.set(product.id, axes);
    }
    const groups = new Map<string, ProductRow[]>();
    for (const product of pool) {
      const key = `${(product.brand_norm ?? "").trim()}|${specificModelCode(product.model_number)}`;
      const list = groups.get(key) ?? [];
      list.push(product);
      groups.set(key, list);
    }

    const CODE_SKIP: ReadonlySet<string> = new Set(["model", "family"]);
    const merged: {
      owner: ProductRow;
      orphan: ProductRow;
      stores: number;
      axesA: ReturnType<typeof matchAttributes>["axes"];
      axesB: ReturnType<typeof matchAttributes>["axes"];
    }[] = [];
    const mergedIds = new Set<string>();
    const refused: Record<string, number> = {};
    for (const list of groups.values()) {
      if (list.length < 2 || list.length > 200) continue;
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
          if (!twinAxesCompatible(axesByProduct.get(list[i].id) ?? {}, axesByProduct.get(list[j].id) ?? {}, CODE_SKIP)) {
            refused.axis = (refused.axis ?? 0) + 1;
            continue;
          }
          const deviceA = deviceCategoryOf(list[i].title_en);
          const deviceB = deviceCategoryOf(list[j].title_en);
          if ((deviceA === null) !== (deviceB === null) || (deviceA !== null && deviceB !== null && deviceA !== deviceB)) {
            refused["device-class"] = (refused["device-class"] ?? 0) + 1;
            continue;
          }
          const aConsumable = deviceA === null && isConsumableTitle(list[i].title_en);
          const bConsumable = deviceB === null && isConsumableTitle(list[j].title_en);
          if (aConsumable !== bConsumable) {
            refused["class"] = (refused["class"] ?? 0) + 1;
            continue;
          }
          const classesA = titleProductClasses(list[i].title_en);
          const classesB = titleProductClasses(list[j].title_en);
          if (classesA.size > 0 && classesB.size > 0 && ![...classesA].some((id) => classesB.has(id))) {
            refused["product-class"] = (refused["product-class"] ?? 0) + 1;
            continue;
          }
          if (twinTitleScore(list[i].title_en, list[j].title_en, specificModelCode(list[i].model_number)) < 2) {
            refused.title = (refused.title ?? 0) + 1;
            continue;
          }
          const attrsA = matchAttributes(list[i].title_en, list[i].brand ?? undefined);
          const attrsB = matchAttributes(list[j].title_en, list[j].brand ?? undefined);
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
          if (joinBlock({ title: list[i].title_en }, { title: list[j].title_en }) !== null) {
            refused.join_block = (refused.join_block ?? 0) + 1;
            continue;
          }
          if (!sameSkuForCatalog(attrsA, attrsB)) {
            refused.same_sku = (refused.same_sku ?? 0) + 1;
            continue;
          }
          merged.push({
            owner: list[i],
            orphan: list[j],
            stores: new Set([...a, ...b]).size,
            axesA: attrsA.axes,
            axesB: attrsB.axes,
          });
          // Carry the orphan's evidence onto the owner, as the pass does, so
          // a third row is checked against the whole card.
          const ownerAxes = axesByProduct.get(list[i].id) ?? {};
          const orphanAxes = axesByProduct.get(list[j].id) ?? {};
          for (const key of Object.keys(orphanAxes)) {
            ownerAxes[key] = [...new Set([...(ownerAxes[key] ?? []), ...(orphanAxes[key] ?? [])])];
          }
          axesByProduct.set(list[i].id, ownerAxes);
          axesByProduct.delete(list[j].id);
          mergedIds.add(list[j].id);
        }
      }
    }

    const multiStore = merged.filter((pair) => pair.stores >= 2).length;
    console.log(
      `REEA-1898 probe: ${groups.size} code groups, ${merged.length} merges ` +
        `(${multiStore} make a 2+-store card); refused ${JSON.stringify(refused)}`,
    );
    for (const pair of merged.slice(0, 200)) {
      console.log(
        `  [${pair.stores}] ${specificModelCode(pair.owner.model_number)} | ${pair.owner.title_en.slice(0, 66)}  <=  ${pair.orphan.title_en.slice(0, 66)}`,
      );
    }

    // Invariants: the gate must never have crossed a sellable axis.
    const bothDiffer = (a: string, b: string): boolean => a !== "" && b !== "" && a !== b;
    for (const pair of merged) {
      expect(bothDiffer(pair.axesA.colour, pair.axesB.colour)).toBe(false);
      expect(bothDiffer(pair.axesA.storage, pair.axesB.storage)).toBe(false);
      expect(bothDiffer(pair.axesA.capacity, pair.axesB.capacity)).toBe(false);
      expect(bothDiffer(pair.axesA.packSize, pair.axesB.packSize)).toBe(false);
      expect(specificModelCode(pair.owner.model_number)).toBe(specificModelCode(pair.orphan.model_number));
      const a = retailers.get(pair.owner.id) ?? new Set<string>();
      const b = retailers.get(pair.orphan.id) ?? new Set<string>();
      expect([...a].some((retailer) => b.has(retailer))).toBe(false);
    }
    expect(merged.length).toBeGreaterThan(0);
  }, 120_000);
});
