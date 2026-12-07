import { catalogDb } from "@/lib/catalog/db";
import { ago, count, stamp } from "@/lib/admin/format";
import { imageCoverage, loadIngestSnapshot, matchRate, percent } from "@/lib/admin/metrics";
import { loadEnrichmentReport } from "@/lib/admin/enrichment";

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
  const enrichment = await loadEnrichmentReport(catalogDb()).catch(() => null);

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
          ["Products", `${count(totals.products)} · ${count(totals.pendingReviews)} pending review`],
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
        <table className="w-full min-w-[880px] border-collapse text-sm">
          <thead>
            <tr className="border-b border-neutral-400 text-left text-xs uppercase tracking-wide text-neutral-600">
              <th className="py-2 pr-3">Retailer</th>
              <th className="py-2 pr-3">Daily health</th>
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
                    <div className="tabular-nums">
                      last run: <span className="font-medium">{run ? run.status : "none"}</span>
                    </div>
                    <div className="text-xs text-neutral-500 tabular-nums">
                      {count(retailer.offers)} offers · 24 h 429 {count(retailer.http429_24h)} · 403{" "}
                      {count(retailer.http403_24h)}
                    </div>
                    {retailer.http403_24h > 0 ? (
                      <div className="text-xs font-medium text-amber-700">
                        403 stop — last good offers kept until stale
                      </div>
                    ) : null}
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
                          HTTP {count(run.httpRequests)} · 429 {count(run.http429)} · 403{" "}
                          {count(run.http403)} · 5xx {count(run.http5xx)}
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
                      {count(retailer.offersWithImage)} / {count(retailer.offers)} offers ·{" "}
                      {count(retailer.storedImages)} stored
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

      {enrichment ? (
        <div className="space-y-3">
          <div>
            <h2 className="text-lg font-semibold">Catalog enrichment</h2>
            <p className="mt-1 text-xs text-neutral-600">
              Population: products with a fresh in-stock offer from an enabled Kuwait retailer
              ({count(enrichment.products)} products, {enrichment.windowHours} h window).
              Non-Other coverage {percent(enrichment.coverage)} ({count(enrichment.categorised)} /{" "}
              {count(enrichment.products)}), Other {count(enrichment.other)}. Rules revision{" "}
              {count(enrichment.enrichedVersion)} decided, {count(enrichment.pendingVersion)} pending.
              Model {enrichment.llmConfigured ? "configured" : "not configured"} ·{" "}
              {count(enrichment.cachedModelDecisions)} cached decisions.
            </p>
          </div>
          <div className="flex flex-wrap gap-2 text-xs">
            {enrichment.byCategory.map((category) => (
              <span key={category.slug} className="rounded border border-neutral-300 px-2 py-1">
                {category.nameEn}: <span className="tabular-nums">{count(category.count)}</span>
              </span>
            ))}
            {enrichment.bySource.map((source) => (
              <span key={source.source} className="rounded border border-neutral-300 px-2 py-1">
                {source.source}: <span className="tabular-nums">{count(source.count)}</span>
              </span>
            ))}
            <span className="rounded border border-neutral-300 px-2 py-1">
              accessory: <span className="tabular-nums">{count(enrichment.accessoryProducts)}</span>
            </span>
          </div>
          {enrichment.unmappedTop.length > 0 ? (
            <p className="text-xs text-neutral-600">
              <strong>Still in Other — retailer source paths.</strong>{" "}
              {enrichment.unmappedTop
                .slice(0, 12)
                .map((entry) => `${entry.path} (${entry.count})`)
                .join(", ")}
            </p>
          ) : null}
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-400 text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-3">Retailer</th>
                  <th className="py-2 pr-3">Products</th>
                  <th className="py-2 pr-3">Categorised</th>
                  <th className="py-2 pr-3">Other</th>
                  <th className="py-2 pr-3">Unmapped source paths</th>
                </tr>
              </thead>
              <tbody>
                {enrichment.retailers.map((retailer) => (
                  <tr key={retailer.slug} className="border-b border-neutral-200 align-top">
                    <td className="py-2 pr-3 font-medium">{retailer.name}</td>
                    <td className="py-2 pr-3 tabular-nums">{count(retailer.products)}</td>
                    <td className="py-2 pr-3 tabular-nums">{count(retailer.categorised)}</td>
                    <td className="py-2 pr-3 tabular-nums">{count(retailer.other)}</td>
                    <td className="py-2 pr-3 text-xs text-neutral-600">
                      {retailer.unmappedPaths.length === 0
                        ? "—"
                        : retailer.unmappedPaths
                            .map((entry) => `${entry.path} (${entry.count})`)
                            .join(", ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      <div className="space-y-1 text-xs text-neutral-600">
        <p>
          <strong>Basis.</strong> Daily health = the most recent run&apos;s status, the retailer&apos;s
          current offer count, and the HTTP 429 / 403 totals across its runs in the trailing 24 h.
          Last run = the most recent row in <code>ingest_runs</code> for that retailer, whatever its
          status. Items seen and offers written are that run&apos;s own counters. Match rate =
          products matched ÷ items seen in that run; it is null when the run saw nothing.
        </p>
        <p>
          Freshness = newest <code>fetched_at</code> on the retailer&apos;s offers, and the count of
          offers fetched within {snapshot.freshWindowHours} h (the best-price cutoff).
        </p>
        <p>
          Image coverage = offers whose product carries at least one image URL from that retailer ÷
          offers from that retailer. It measures what the ingester emitted, not what the image
          pipeline has stored; stored renditions are the separate count.
        </p>
      </div>
    </section>
  );
}
