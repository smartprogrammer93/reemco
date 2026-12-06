import Link from "next/link";
import { catalogDb } from "@/lib/catalog/db";
import { ago, count, kwd, stamp } from "@/lib/admin/format";
import { loadReviewQueue, listAliases } from "@/lib/admin/review";
import {
  approveJoin,
  approveOutlier,
  createAlias,
  dismissNewBrand,
  rejectJoin,
  rejectOutlier,
  removeAlias,
  saveAlias,
} from "@/app/admin/actions";

/**
 * Plan §3.3 item 6 — `/admin/match`: the review queue for joins the matcher is
 * not sure about (flagged products), price outliers past the §3.3.4 guard and
 * newly seen brands, plus the alias table. Board-auth only (proxy.ts).
 *
 * The queue is derived from catalog state on read; a decision is recorded once
 * in `match_review_decisions` so an item never comes back.
 */
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<{ error?: string; done?: string }> };

const DONE_LABEL: Record<string, string> = {
  "join-approved": "Join approved — the product is live.",
  "join-rejected": "Join rejected — the product is archived.",
  "price-approved": "Price confirmed — the outlier stays on the product.",
  "offer-detached": "Offer detached into its own product, pending review.",
  "brand-confirmed": "Brand confirmed.",
  "alias-saved": "Alias saved.",
  "alias-deleted": "Alias deleted.",
  "alias-added": "Alias added.",
};

function ActionButton({ label, tone }: { label: string; tone: "primary" | "muted" }) {
  return (
    <button
      type="submit"
      className={
        tone === "primary"
          ? "rounded border border-green-700 bg-green-700 px-2 py-1 text-xs text-white"
          : "rounded border border-neutral-400 bg-white px-2 py-1 text-xs text-neutral-800"
      }
    >
      {label}
    </button>
  );
}

export default async function MatchPage({ searchParams }: Props) {
  const params = await searchParams;
  const done = typeof params.done === "string" ? DONE_LABEL[params.done] : undefined;
  const error = typeof params.error === "string" ? params.error : undefined;

  let queue;
  let aliases;
  try {
    const db = catalogDb();
    queue = await loadReviewQueue(db);
    aliases = await listAliases(db);
  } catch (cause) {
    return (
      <section>
        <h1 className="mb-2 text-xl font-semibold">Match review</h1>
        <p className="rounded border border-amber-400 bg-amber-50 p-3 text-sm">
          The catalog database could not be read:{" "}
          {cause instanceof Error ? cause.message : String(cause)}
        </p>
      </section>
    );
  }

  return (
    <section className="space-y-10">
      <div>
        <h1 className="text-xl font-semibold">Match review</h1>
        <p className="mt-1 text-xs text-neutral-600">
          Derived from the catalog database at {stamp(new Date().toISOString())}. Approving or
          rejecting a join writes the product status; every decision is recorded once.
        </p>
      </div>

      {done ? (
        <p className="rounded border border-green-600 bg-green-50 p-3 text-sm">{done}</p>
      ) : null}
      {error ? (
        <p className="rounded border border-red-600 bg-red-50 p-3 text-sm">{error}</p>
      ) : null}

      <div>
        <h2 className="text-lg font-semibold">Low-confidence joins ({queue.lowConfidence.length})</h2>
        <p className="mb-2 text-xs text-neutral-600">
          Products the matcher left in review status. Basis:{" "}
          <code>products.status = &apos;review&apos;</code> with no recorded decision.
        </p>
        {queue.lowConfidence.length === 0 ? (
          <p className="text-sm text-neutral-500">Nothing waiting.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-400 text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-3">Product</th>
                  <th className="py-2 pr-3">Stores / offers</th>
                  <th className="py-2 pr-3">Price range</th>
                  <th className="py-2 pr-3">Identities</th>
                  <th className="py-2 pr-3">Created</th>
                  <th className="py-2 pr-3">Decision</th>
                </tr>
              </thead>
              <tbody>
                {queue.lowConfidence.map((item) => (
                  <tr key={item.productId} className="border-b border-neutral-200 align-top">
                    <td className="py-2 pr-3">
                      <Link className="font-medium underline" href={`/product/${item.slug}`}>
                        {item.title}
                      </Link>
                      <div className="text-xs text-neutral-500">
                        {item.slug}
                        {item.brand ? ` · ${item.brand}` : ""}
                      </div>
                    </td>
                    <td className="py-2 pr-3 tabular-nums">
                      {count(item.retailerCount)} stores · {count(item.offerCount)} offers
                    </td>
                    <td className="py-2 pr-3 tabular-nums">
                      {kwd(item.minPriceKwd)} – {kwd(item.maxPriceKwd)}
                    </td>
                    <td className="py-2 pr-3 tabular-nums">{count(item.identityCount)}</td>
                    <td className="py-2 pr-3">{stamp(item.createdAt)}</td>
                    <td className="py-2 pr-3">
                      <div className="flex gap-2">
                        <form action={approveJoin}>
                          <input type="hidden" name="productId" value={item.productId} />
                          <ActionButton label="Approve join" tone="primary" />
                        </form>
                        <form action={rejectJoin}>
                          <input type="hidden" name="productId" value={item.productId} />
                          <ActionButton label="Reject join" tone="muted" />
                        </form>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <h2 className="text-lg font-semibold">Price outliers ({queue.outliers.length})</h2>
        <p className="mb-2 text-xs text-neutral-600">
          In-stock offers fetched within 48 h priced below 40% of their product&apos;s median across
          at least two live offers (the §3.3.4 price-sanity guard). A wrong join is detached, never
          shown as the best price.
        </p>
        {queue.outliers.length === 0 ? (
          <p className="text-sm text-neutral-500">Nothing waiting.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-400 text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-3">Product</th>
                  <th className="py-2 pr-3">Retailer</th>
                  <th className="py-2 pr-3">Price vs median</th>
                  <th className="py-2 pr-3">Fetched</th>
                  <th className="py-2 pr-3">Source</th>
                  <th className="py-2 pr-3">Decision</th>
                </tr>
              </thead>
              <tbody>
                {queue.outliers.map((item) => (
                  <tr key={item.offerId} className="border-b border-neutral-200 align-top">
                    <td className="py-2 pr-3">
                      <Link className="font-medium underline" href={`/product/${item.productSlug}`}>
                        {item.productTitle}
                      </Link>
                      <div className="text-xs text-neutral-500">
                        {count(item.productOfferCount)} live offers on this product
                      </div>
                    </td>
                    <td className="py-2 pr-3">{item.retailer}</td>
                    <td className="py-2 pr-3 tabular-nums">
                      {kwd(item.priceKwd)} vs {kwd(item.medianKwd)} median ({(item.ratio * 100).toFixed(1)}%)
                    </td>
                    <td className="py-2 pr-3">{ago(item.fetchedAt)}</td>
                    <td className="py-2 pr-3">
                      <a
                        className="text-xs underline"
                        href={item.sourceUrl}
                        target="_blank"
                        rel="noreferrer noopener"
                      >
                        open listing
                      </a>
                    </td>
                    <td className="py-2 pr-3">
                      <div className="flex gap-2">
                        <form action={approveOutlier}>
                          <input type="hidden" name="offerId" value={item.offerId} />
                          <ActionButton label="Price is right" tone="primary" />
                        </form>
                        <form action={rejectOutlier}>
                          <input type="hidden" name="offerId" value={item.offerId} />
                          <ActionButton label="Detach offer" tone="muted" />
                        </form>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <h2 className="text-lg font-semibold">Newly seen brands ({queue.newBrands.length})</h2>
        <p className="mb-2 text-xs text-neutral-600">
          Brands whose first product appeared in the last 14 days. Confirm the brand mapping once;
          the item then stays out of the queue.
        </p>
        {queue.newBrands.length === 0 ? (
          <p className="text-sm text-neutral-500">Nothing waiting.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-400 text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-3">Brand</th>
                  <th className="py-2 pr-3">First seen</th>
                  <th className="py-2 pr-3">Products</th>
                  <th className="py-2 pr-3">Stores</th>
                  <th className="py-2 pr-3">Decision</th>
                </tr>
              </thead>
              <tbody>
                {queue.newBrands.map((item) => (
                  <tr key={item.brand} className="border-b border-neutral-200 align-top">
                    <td className="py-2 pr-3 font-medium">{item.brand}</td>
                    <td className="py-2 pr-3">{stamp(item.firstSeen)}</td>
                    <td className="py-2 pr-3 tabular-nums">{count(item.products)}</td>
                    <td className="py-2 pr-3 tabular-nums">{count(item.retailers)}</td>
                    <td className="py-2 pr-3">
                      <form action={dismissNewBrand}>
                        <input type="hidden" name="brand" value={item.brand} />
                        <ActionButton label="Looks right" tone="primary" />
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div>
        <h2 className="text-lg font-semibold">Aliases ({aliases.length})</h2>
        <p className="mb-2 text-xs text-neutral-600">
          Spellings the matcher has cached (title, brand, model or LLM decision). Normalized form is
          trimmed, upper-cased and whitespace-collapsed.
        </p>
        {aliases.length === 0 ? (
          <p className="mb-3 text-sm text-neutral-500">No aliases cached yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[880px] border-collapse text-sm">
              <thead>
                <tr className="border-b border-neutral-400 text-left text-xs uppercase tracking-wide text-neutral-600">
                  <th className="py-2 pr-3">Alias</th>
                  <th className="py-2 pr-3">Product</th>
                  <th className="py-2 pr-3">Kind</th>
                  <th className="py-2 pr-3">Decided by</th>
                  <th className="py-2 pr-3">Edit</th>
                </tr>
              </thead>
              <tbody>
                {aliases.map((alias) => (
                  <tr key={alias.id} className="border-b border-neutral-200 align-top">
                    <td className="py-2 pr-3">
                      <div className="font-medium">{alias.alias}</div>
                      <div className="text-xs text-neutral-500">{alias.normalized}</div>
                    </td>
                    <td className="py-2 pr-3">
                      <Link className="underline" href={`/product/${alias.productSlug}`}>
                        {alias.productTitle}
                      </Link>
                      <div className="text-xs text-neutral-500">{alias.productSlug}</div>
                    </td>
                    <td className="py-2 pr-3">{alias.kind}</td>
                    <td className="py-2 pr-3">
                      {alias.decidedBy}
                      {alias.confidence ? ` · ${alias.confidence}` : ""}
                    </td>
                    <td className="py-2 pr-3">
                      <form action={saveAlias} className="flex flex-wrap items-center gap-2">
                        <input type="hidden" name="id" value={alias.id} />
                        <input
                          name="alias"
                          defaultValue={alias.alias}
                          aria-label="Alias text"
                          className="w-40 rounded border border-neutral-400 px-1 py-0.5 text-xs"
                        />
                        <input
                          name="productSlug"
                          defaultValue={alias.productSlug}
                          aria-label="Product slug"
                          className="w-48 rounded border border-neutral-400 px-1 py-0.5 text-xs"
                        />
                        <ActionButton label="Save" tone="primary" />
                      </form>
                      <form action={removeAlias} className="mt-1">
                        <input type="hidden" name="id" value={alias.id} />
                        <ActionButton label="Delete" tone="muted" />
                      </form>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <form action={createAlias} className="mt-4 flex flex-wrap items-end gap-2 rounded border border-neutral-300 p-3">
          <label className="text-xs">
            <span className="block text-neutral-600">Alias</span>
            <input
              name="alias"
              required
              className="w-56 rounded border border-neutral-400 px-1 py-0.5 text-sm"
            />
          </label>
          <label className="text-xs">
            <span className="block text-neutral-600">Product slug</span>
            <input
              name="productSlug"
              required
              className="w-64 rounded border border-neutral-400 px-1 py-0.5 text-sm"
            />
          </label>
          <label className="text-xs">
            <span className="block text-neutral-600">Kind</span>
            <select name="kind" className="rounded border border-neutral-400 px-1 py-1 text-sm">
              <option value="title">title</option>
              <option value="brand">brand</option>
              <option value="model">model</option>
              <option value="llm">llm</option>
            </select>
          </label>
          <ActionButton label="Add alias" tone="primary" />
        </form>
      </div>
    </section>
  );
}
