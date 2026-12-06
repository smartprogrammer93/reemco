import { catalogDb } from "@/lib/catalog/db";
import { ago, count, stamp } from "@/lib/admin/format";
import { imageCoverage, loadIngestSnapshot, matchRate, percent } from "@/lib/admin/metrics";

/**
 * Plan §3.1 — `/admin/ingest`: per retailer, the last run, items, errors,
 * freshness, image coverage and match rate. Board-auth only (proxy.ts).
 *
 * Every column states its basis in the footnote below the table; nothing is
 * cached and nothing is written by this page.
 */
export const dynamic = "force-dynamic";

export default async function IngestPage() {
  let snapshot;
  try {
    snapshot = await loadIngestSnapshot(catalogDb());
  } catch (error) {
    return (
      <section>
        <h1 className="mb-2 text-xl font-semibold">Catalog ingest</h1>
        <p className="rounded border border-amber-400 bg-amber-50 p-3 text-sm">
          The catalog database could not be read:{" "}
          {error instanceof Error ? error.message : String(error)}
        </p>
      </section>
    );
  }

  const { totals, retailers } = snapshot;

  return (
    <section className="space-y-8">
      <div>
        <h1 className="text-xl font-semibold">Catalog ingest</h1>
        <p className="mt-1 text-xs text-neutral-600">
          Read from the catalog database at {stamp(snapshot.generatedAt)}. No retailer is fetched by
          this page.
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          ["Retailers", `${count(totals.enabledRetailers)} enabled / ${count(totals.retailers)}`],
          ["Products", `${count(totals.products)} · ${count(totals.productsInReview)} in review`],
          ["Offers", `${count(totals.offers)} · ${count(totals.freshOffers)} fresh`],
          ["Images", `${count(totals.storedImages)} stored / ${count(totals.imageRows)} URLs`],
          ["Price history rows", count(totals.priceHistoryRows)],
          ["Aliases", count(totals.aliases)],
        ].map(([label, value]) => (
          <div key={label} className="rounded border border-neutral-300 p-3">
            <div className="text-xs uppercase tracking-wide text-neutral-500">{label}</div>
            <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
          </div>
        ))}
      </div>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-neutral-400 text-left text-xs uppercase tracking-wide text-neutral-600">
              <th className="py-2 pr-3">Retailer</th>
              <th className="py-2 pr-3">Last run</th>
              <th className="py-2 pr-3">Items seen</th>
              <th className="py-2 pr-3">Offers written</th>
              <th className="py-2 pr-3">Errors</th>
              <th className="py-2 pr-3">Freshness</th>
              <th className="py-2 pr-3">Image coverage</th>
              <th className="py-2 pr-3">Match rate</th>
            </tr>
          </thead>
          <tbody>
            {retailers.map((retailer) => {
              const run = retailer.lastRun;
              const matched = matchRate(run);
              const coverage = imageCoverage(retailer);
              return (
                <tr key={retailer.slug} className="border-b border-neutral-200 align-top">
                  <td className="py-2 pr-3">
                    <div className="font-medium">{retailer.name}</div>
                    <div className="text-xs text-neutral-500">
                      {retailer.slug} · {retailer.enabled ? "enabled" : "disabled"}
                    </div>
                  </td>
                  <td className="py-2 pr-3">
                    {run ? (
                      <>
                        <div>
                          {run.kind} · <span className="font-medium">{run.status}</span>
                        </div>
                        <div className="text-xs text-neutral-500">
                          started {stamp(run.startedAt)}
                          {run.finishedAt ? ` · finished ${stamp(run.finishedAt)}` : " · running"}
                        </div>
                        <div className="text-xs text-neutral-500">
                          HTTP {count(run.httpRequests)} · 429 {count(run.http429)} · 5xx{" "}
                          {count(run.http5xx)}
                        </div>
                      </>
                    ) : (
                      <span className="text-neutral-500">no run yet</span>
                    )}
                  </td>
                  <td className="py-2 pr-3 tabular-nums">{run ? count(run.itemsSeen) : "—"}</td>
                  <td className="py-2 pr-3 tabular-nums">{run ? count(run.offersUpserted) : "—"}</td>
                  <td className="py-2 pr-3">
                    {run ? (
                      <>
                        <div className="tabular-nums">{count(run.errorCount)}</div>
                        {run.lastError ? (
                          <div className="max-w-[260px] truncate text-xs text-red-700" title={run.lastError}>
                            {run.lastError}
                          </div>
                        ) : null}
                      </>
                    ) : (
                      "—"
                    )}
                  </td>
                  <td className="py-2 pr-3">
                    <div>{ago(retailer.lastFetchedAt)}</div>
                    <div className="text-xs text-neutral-500 tabular-nums">
                      {count(retailer.freshOffers)} fresh / {count(retailer.offers)} offers
                    </div>
                  </td>
                  <td className="py-2 pr-3">
                    <div className="tabular-nums">{percent(coverage)}</div>
                    <div className="text-xs text-neutral-500 tabular-nums">
                      {count(retailer.productsWithImageUrl)} / {count(retailer.productsWithOffers)}{" "}
                      products · {count(retailer.storedImages)} stored
                    </div>
                  </td>
                  <td className="py-2 pr-3">
                    <div className="tabular-nums">{percent(matched)}</div>
                    <div className="text-xs text-neutral-500 tabular-nums">
                      {run ? `${count(run.productsMatched)} / ${count(run.itemsSeen)} items` : "—"}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="space-y-1 text-xs text-neutral-600">
        <p>
          <strong>Basis.</strong> Last run = the most recent row in <code>ingest_runs</code> for
          that retailer, whatever its status. Items seen and offers written are that run&apos;s own
          counters. Match rate = products matched ÷ items seen in that run; it is null when the run
          saw nothing.
        </p>
        <p>
          Freshness = newest <code>fetched_at</code> on the retailer&apos;s offers, and the count of
          offers fetched within {snapshot.freshWindowHours} h (the best-price cutoff).
        </p>
        <p>
          Image coverage = products with at least one image URL from that retailer ÷ products with an
          offer from that retailer. It measures what the ingester emitted, not what the image
          pipeline has stored; stored renditions are the separate count.
        </p>
      </div>
    </section>
  );
}
