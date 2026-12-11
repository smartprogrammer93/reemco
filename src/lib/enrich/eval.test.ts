import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { departmentOf } from "@/lib/departments";
import { CATALOG_CATEGORY_SLUGS } from "./taxonomy";
import { decideProduct, offerPathVote } from "./eval";

interface JudgedRow {
  id: string;
  title: string;
  department: string;
  category: string;
}

const judged: JudgedRow[] = readFileSync(new URL("./judged.jsonl", import.meta.url), "utf8")
  .split("\n")
  .filter((line) => line.trim())
  .map((line) => JSON.parse(line));

describe("judged corpus", () => {
  it("is a set of unique, well-formed judgements against the tree", () => {
    expect(judged.length).toBeGreaterThan(100);
    expect(new Set(judged.map((row) => row.id)).size).toBe(judged.length);
    for (const row of judged) {
      expect(row.title.length, row.id).toBeGreaterThan(0);
      expect(CATALOG_CATEGORY_SLUGS, `${row.id} ${row.category}`).toContain(row.category);
      expect(departmentOf(row.category), `${row.id} ${row.category}`).toBe(row.department);
    }
  });

  it("keeps the powder homonyms: a bare powder rule must not take detergent or a colour", () => {
    // The corpus rows behind these two cases are the reason a bare `powder`
    // class fails: laundry powder is household, "Powder Pink" is a colour.
    const detergent = decideProduct({ title: "OMO Active Automatic Laundry Detergent Powder 5 kg" });
    expect(detergent.department).toBe("groceries");
    expect(detergent.category).toBe("household");

    const laptop = decideProduct({
      title: 'HP Victus 15-fa2086ne 144 Hz IPS 15.6" FHD Gaming Laptop, Core 7-240H, 16 GB DDR5 RAM, 512 GB NVMe SSD, NVIDIA RTX5050 8 GB VGA, DOS, 1 Year Warranty - Powder Pink',
      brandField: "HP",
    });
    expect(laptop.department).toBe("electronics");
    expect(laptop.category).toBe("laptops");
  });
});

describe("decideProduct", () => {
  it("names the store path as the deciding signal when a leaf decides", () => {
    const decision = decideProduct({
      title: 'SVS Subwoofer Pro 12" 550W (SB2000) - Black',
      sourcePairs: [{ retailer: "xcite", path: "subwoofers" }],
    });
    expect(decision.source).toBe("retailer_path");
    expect(decision.rule).toBe("path:xcite:subwoofers");
    expect(decision.department).toBe("electronics");
    expect(decision.category).toBe("electronics-accessories");
  });

  it("falls back to the newest store path when there are no offers at all", () => {
    const decision = decideProduct({
      title: "Some Unmapped Item 1 pc",
      sourcePairs: null,
      latestPath: "makeup",
      latestRetailer: "boutiqaat",
    });
    expect(decision.path).toBe("makeup");
    expect(decision.retailer).toBe("boutiqaat");
  });

  it("leaves a product with no signal in the honest Other bucket", () => {
    const decision = decideProduct({ title: "Zzz Qqq 1 pc" });
    expect(decision.category).toBeNull();
    expect(decision.department).toBe("other");
    expect(decision.rule).toBe("other");
  });
});

describe("offerPathVote", () => {
  it("returns nothing for a product with no offers", () => {
    expect(offerPathVote(null)).toEqual({ retailer: null, path: null });
    expect(offerPathVote([])).toEqual({ retailer: null, path: null });
  });

  it("is deterministic for the same offers", () => {
    const pairs = [
      { retailer: "lulu", path: "laundry" },
      { retailer: "taw9eel", path: "cleaning-household" },
    ];
    expect(offerPathVote(pairs)).toEqual(offerPathVote(pairs));
  });

  it("lets a specific leaf outweigh a bucket", () => {
    // A specific leaf (weight 3) beats a bucket and a store default.
    const vote = offerPathVote([
      { retailer: "xcite", path: "gaming-mobiles-accessories" },
      { retailer: "lulu", path: "electronics" },
      { retailer: "blink", path: "electronics" },
    ]);
    expect(vote.path).toBe("gaming-mobiles-accessories");
  });
});
