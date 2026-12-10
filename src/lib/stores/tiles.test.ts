import { describe, expect, it } from "vitest";
import manifest from "../../../public/stores/manifest.json";
import { retailerNameAr } from "./tiles";

describe("store Arabic names", () => {
  it("pins Taw9eel to its published Arabic name, not the transliteration", () => {
    // "تسعيل" means "coughing"; the store writes توصيل (9 is ص).
    expect(retailerNameAr({ slug: "taw9eel", name: "Taw9eel" })).toBe("توصيل");
    expect(retailerNameAr({ name: "Taw9eel Kuwait" })).toBe("توصيل");
  });

  it("has no coughing store in the shipped manifest", () => {
    const names = manifest.retailers.map((r) => r.nameAr);
    expect(names).not.toContain("تسعيل");
    expect(names.filter((n) => !n)).toEqual([]);
  });
});
