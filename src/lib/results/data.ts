/**
 * The ONE data-access entry point for the results screen.
 *
 * Today it returns the live per-retailer collection the rest of the app
 * already runs (the same `LiveSearchStages` shape, so the page's metrics tail
 * and the structured-data fold keep working). When the catalog search API
 * lands (REEA-1787), this function is the only file that changes: it returns
 * a single resolved stage from the catalog and the view builder
 * (`lib/results/view.ts`) renders it unchanged.
 */
import {
  collectLiveResultsStagedAdmitted,
  type LiveSearchStages,
} from "@/lib/collect/live-search";

export type ResultsSource = LiveSearchStages;

export type ResultsSourceOptions = {
  refresh?: boolean;
  locale?: "en" | "ar";
  retiredLanes?: string[];
  readmittedLanes?: string[];
  collapseStages?: boolean;
  deadlineMs?: number;
};

/** The results page's data source. One call, one swap point. */
export async function getResultsSource(
  query: string,
  opts: ResultsSourceOptions = {},
): Promise<ResultsSource> {
  return collectLiveResultsStagedAdmitted(query, opts);
}
