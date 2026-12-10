/**
 * REEA-1891 — the variant-binding helper's choice matching is whole-token:
 * a capacity choice like "1 تيرابايت" folds to "1" and must not match the "1"
 * inside "17" on a model-level title.
 */
import { describe, expect, it } from "vitest";
import { variantUnconfirmedOf } from "@/lib/retailers/variants";

describe("variantUnconfirmedOf", () => {
  it("does not bind a multi-capacity record when a choice is a numeric prefix of the title", () => {
    expect(
      variantUnconfirmedOf({
        title: "Apple iPhone 17 Pro Max - Middle East version",
        attributes: { "Phone Capacity": "256 جيجابايت, 512 جيجابايت, 1 تيرابايت" },
      }),
    ).toBe(true);
  });

  it("binds a record whose title states one choice as a whole token", () => {
    expect(
      variantUnconfirmedOf({
        title: "Apple iPhone 17 Pro Max 256 GB",
        attributes: { "Phone Capacity": "256 جيجابايت, 512 جيجابايت, 1 تيرابايت" },
      }),
    ).toBe(false);
  });
});
