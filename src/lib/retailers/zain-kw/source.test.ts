import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { zainShopLinks } from "@/lib/retailers/zain-kw/source";

function fixture(name: string): string {
  return readFileSync(join(process.cwd(), "src/lib/retailers/zain-kw/fixtures", name), "utf8");
}

describe("Zain Kuwait listing", () => {
  it("reads the category grid's product links and drops the shop's own pages", () => {
    const urls = zainShopLinks(fixture("category-smartphones.html"));
    expect(urls).toContain("https://www.kw.zain.com/en/shop/iphone-17");
    expect(urls).toContain("https://www.kw.zain.com/en/shop/iphone-17-pro");
    expect(urls).toContain("https://www.kw.zain.com/en/shop/iphone-17-pro-max");
    expect(urls).toContain("https://www.kw.zain.com/en/shop/x9e-pro");
    expect(urls).toContain("https://www.kw.zain.com/en/shop/pura-90s-pro");
    expect(urls).not.toContain("https://www.kw.zain.com/en/shop/smartphones");
    expect(urls).not.toContain("https://www.kw.zain.com/en/shop/devices");
    expect(urls).not.toContain("https://www.kw.zain.com/en/shop/contactus");
    expect(urls.filter((url) => url.endsWith("/iphone-17"))).toHaveLength(1);
  });
});
