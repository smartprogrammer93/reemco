"use server";

/**
 * Server actions for `/admin/match`: accept or reject a pending review item,
 * and edit aliases. The proxy already gates every `/admin` request behind the
 * board credential, so these run only for an authenticated operator.
 */
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { catalogDb } from "@/lib/catalog/db";
import { addAlias, decideReview, deleteAlias, updateAlias } from "@/lib/admin/review";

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

/** Accept a pending review item (a conflict is merged; a join is confirmed). */
export async function acceptReview(formData: FormData): Promise<void> {
  const id = field(formData, "id");
  if (!id) fail("Missing review item");
  try {
    await decideReview(catalogDb(), { id, decision: "accepted" });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  back("done=accepted");
}

/** Reject a pending review item (a join is split back off; a conflict stays apart). */
export async function rejectReview(formData: FormData): Promise<void> {
  const id = field(formData, "id");
  if (!id) fail("Missing review item");
  try {
    await decideReview(catalogDb(), { id, decision: "rejected" });
  } catch (error) {
    fail(error instanceof Error ? error.message : String(error));
  }
  back("done=rejected");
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
