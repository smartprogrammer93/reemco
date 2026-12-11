/**
 * The snapshot shape every shopper surface reads.
 *
 * The catalog search returns this shape and the results/PDP/structured-data
 * code consumes it, so the type lives here rather than in the retired
 * live-scrape modules. Runtime helpers still live in `lib/collect` while the
 * remaining infrastructure there is wound down; the type imports are erased at
 * build time, so no shopper bundle carries the live-scrape stack.
 */
export type {
  LiveSearchResult,
  CoveragePart,
  ResponderSummary,
} from "@/lib/collect/coverage";
export type { LiveSearchStages, AdapterTelemetry } from "@/lib/collect/live-search";
export { COVERAGE_ORDER } from "@/lib/collect/coverage";
export { summarizeResponders } from "@/lib/collect/coverage";
