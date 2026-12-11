/**
 * Offline evaluation of the classification rules.
 *
 * `decideProduct` is the one per-product decision path: the production
 * backfill calls it for every pending row, and `scripts/enrich-eval.mjs` calls
 * it over the catalog snapshot. Keeping it here means the offline numbers and
 * the backfill cannot drift: the script imports this module rather than
 * copying the signal order.
 *
 * The snapshot has no database, so the caller supplies the store paths it
 * read (`sourcePairs`, plus the newest path/retailer the backfill's SQL would
 * fall back to). `offerPathVote` is the backfill's weighted vote, moved out of
 * `backfill.ts` so both paths use it.
 */
import { departmentOf } from "@/lib/departments";
import { STRONG_CLASSES } from "./classes";
import { enrichItem } from "./rules";
import { storeDecision } from "./source-map";

export interface OfferPath {
  retailer: string;
  path: string;
}

/**
 * The store offer whose path wins the product's department: a weighted vote
 * over every offer (a specific leaf weighs 3, a bucket 1, a store default 0.5),
 * the title's strong class breaking a tie. Deterministic by retailer and path,
 * so two runs on the same offers cannot flip the department.
 */
export function offerPathVote(
  pairs: readonly OfferPath[] | null | undefined,
): { retailer: string | null; path: string | null } {
  if (!pairs || pairs.length === 0) return { retailer: null, path: null };
  const weights = new Map<
    string,
    { department: string; weight: number; retailer: string; path: string }
  >();
  for (const pair of pairs) {
    const decision = storeDecision(pair.retailer, pair.path);
    if (!decision) continue;
    const weight = decision.broad ? 1 : decision.fromDefault ? 0.5 : 3;
    const key = `${decision.department}|${pair.retailer}|${pair.path}`;
    const current = weights.get(key);
    weights.set(key, {
      department: decision.department,
      weight: (current?.weight ?? 0) + weight,
      retailer: pair.retailer,
      path: pair.path,
    });
  }
  const ranked = [...weights.values()].sort((a, b) => {
    if (b.weight !== a.weight) return b.weight - a.weight;
    if (a.retailer !== b.retailer) return a.retailer.localeCompare(b.retailer);
    return a.path.localeCompare(b.path);
  });
  return { retailer: ranked[0]?.retailer ?? null, path: ranked[0]?.path ?? null };
}

/** One product's classification decision, in the shape a review needs. */
export interface EvalDecision {
  /** The department the category belongs to ("other" when undecided). */
  department: string;
  /** The decided category slug, or null for the honest Other bucket. */
  category: string | null;
  /** How the category was decided (`category_source`). */
  source: string;
  /**
   * The deciding signal, for naming a move: `path:<retailer>:<path>` when the
   * store's tree decided, `strong:<slug>` when a strong title class did,
   * `title:<category>` for any other title rule, `other` otherwise.
   */
  rule: string;
  accessory: boolean;
  displayTitle: string;
  brand: string | null;
  brandSource: string;
  /** The store path the decision used, when there was one. */
  retailer: string | null;
  path: string | null;
}

/** The strong title class that matched, if any (the shared vocabulary). */
function strongClassOf(title: string): string | null {
  for (const rule of STRONG_CLASSES) {
    if (rule.pattern.test(title) && !(rule.exclude?.test(title) ?? false)) return rule.slug;
  }
  return null;
}

/**
 * Decide one product exactly as the backfill does. `latestPath`/`latestRetailer`
 * are what the backfill's SQL would fall back to when the vote names no path;
 * the snapshot caller supplies them from the newest offer.
 */
export function decideProduct(input: {
  title: string;
  brandField?: string | null;
  gtin?: string | null;
  sourcePairs?: readonly OfferPath[] | null;
  latestPath?: string | null;
  latestRetailer?: string | null;
}): EvalDecision {
  const chosen = offerPathVote(input.sourcePairs);
  const retailer = chosen.retailer ?? input.latestRetailer ?? null;
  const path = chosen.path ?? input.latestPath ?? null;
  const enrichment = enrichItem({
    title: input.title,
    brandField: input.brandField,
    gtin: input.gtin,
    retailerSlug: retailer,
    retailerName: retailer,
    sourceCategory: path,
  });
  const category = enrichment.category === "other" ? null : enrichment.category;
  const strong = enrichment.categorySource === "title_rule" ? strongClassOf(input.title) : null;
  const rule =
    enrichment.categorySource === "retailer_path" && path
      ? `path:${retailer ?? ""}:${path}`
      : strong
        ? `strong:${strong}`
        : enrichment.categorySource === "title_rule"
          ? `title:${category ?? "other"}`
          : "other";
  return {
    department: departmentOf(category),
    category,
    source: enrichment.categorySource,
    rule,
    accessory: enrichment.accessory,
    displayTitle: enrichment.displayTitle,
    brand: enrichment.brand,
    brandSource: enrichment.brandSource,
    retailer,
    path,
  };
}
