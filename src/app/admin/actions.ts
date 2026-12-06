"use server";

/**
 * Server actions for `/admin/match`: approve or reject a join, detach an
 * outlier offer, and edit aliases. The proxy already gates every `/admin`
 * request behind the board credential, so these run only for an authenticated
 * operator. Every action records a decision so the item is not asked twice.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { catalogDb } from "@/lib/catalog/db";
import {
  addAlias,
  deleteAlias,
  detachOffer,
  newBrandSubject,
  recordDecision,
  setProductStatus,
  updateAlias,
} from "@/lib/admin/review";

const PAGE = "/admin/match";

function field(formData: FormData, name: string): string {
  const value = formData.get(name);
  return typeof value === "string" ? value.trim() : "";
}

function back(params: string): never {
  revalidatePath(PAGE);
  redirect(`${PAGE}?${params}`);
}

function fail(message: string): never {
  back(`error=${encodeURIComponent(message)}`);
}

/** Approve a flagged product join: it becomes a live product. */
export async function approveJoin(formData: FormData): Promise<void> {
  const productId = field(formData, "productId");
  if (!productId) fail("Missing product");
  const db = catalogDb();
  await setProductStatus(db, productId, "active");
  await recordDecision(db, { kind: "low_confidence", subject: productId, decision: "approved" });
  back("done=join-approved");
}

/** Reject a flagged product join: it is archived, never shown to shoppers. */
export async function rejectJoin(formData: FormData): Promise<void> {
  const productId = field(formData, "productId");
  if (!productId) fail("Missing product");
  const db = catalogDb();
  await setProductStatus(db, productId, "archived");
  await recordDecision(db, { kind: "low_confidence", subject: productId, decision: "rejected" });
  back("done=join-rejected");
}

/** The outlier price is genuine: keep the offer on the product. */
export async function approveOutlier(formData: FormData): Promise<void> {
  const offerId = field(formData, "offerId");
  if (!offerId) fail("Missing offer");
  await recordDecision(catalogDb(), {
    kind: "price_outlier",
    subject: offerId,
    decision: "approved",
  });
  back("done=price-approved");
}

/** The outlier is a wrong join: detach the offer into its own product. */
export async function rejectOutlier(formData: FormData): Promise<void> {
  const offerId = field(formData, "offerId");
  if (!offerId) fail("Missing offer");
  const db = catalogDb();
  await detachOffer(db, offerId);
  await recordDecision(db, { kind: "price_outlier", subject: offerId, decision: "rejected" });
  back("done=offer-detached");
}

/** A newly seen brand looks right: stop asking about it. */
export async function dismissNewBrand(formData: FormData): Promise<void> {
  const brand = field(formData, "brand");
  if (!brand) fail("Missing brand");
  await recordDecision(catalogDb(), {
    kind: "new_brand",
    subject: newBrandSubject(brand),
    decision: "approved",
  });
  back("done=brand-confirmed");
}

/** Edit an existing alias in place. */
export async function saveAlias(formData: FormData): Promise<void> {
  const id = field(formData, "id");
  const alias = field(formData, "alias");
  const productSlug = field(formData, "productSlug");
  if (!id || !alias || !productSlug) fail("Alias, product slug and id are required");
  try {
    await updateAlias(catalogDb(), { id, alias, productSlug });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  back("done=alias-saved");
}

export async function removeAlias(formData: FormData): Promise<void> {
  const id = field(formData, "id");
  if (!id) fail("Missing alias id");
  await deleteAlias(catalogDb(), id);
  back("done=alias-deleted");
}

/** Add a manual alias (a title/model/brand spelling that maps to a product). */
export async function createAlias(formData: FormData): Promise<void> {
  const alias = field(formData, "alias");
  const productSlug = field(formData, "productSlug");
  const kind = field(formData, "kind") || "title";
  if (!alias || !productSlug) fail("Alias and product slug are required");
  const allowed = ["title", "brand", "model", "llm"] as const;
  const safeKind = (allowed as readonly string[]).includes(kind)
    ? (kind as (typeof allowed)[number])
    : "title";
  try {
    await addAlias(catalogDb(), { kind: safeKind, alias, productSlug });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  back("done=alias-added");
}
