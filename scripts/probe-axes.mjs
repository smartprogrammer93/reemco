/**
 * Local matcher probe — prints the tuple the matcher derives for a title and
 * the join decision for a pair. No database, no network.
 *
 *   node --experimental-strip-types --import ./scripts/ts-alias.mjs scripts/probe-axes.mjs
 */
import { matchAttributes, sameSkuForCatalog, isVariantOf } from "../src/lib/match/attributes.ts";
import { variantAxesConflict, colourDiffers } from "../src/lib/match/variant.ts";
import { joinBlock } from "../src/lib/match/join-guard.ts";

const TITLES = [
  "Honor 600 5G 8GB RAM 256GB",
  "Honor X6b 4G 6GB 128GB",
  "Honor X9c 5G 8GB 256GB",
  "Honor X5c Plus",
  "Honor 400 Lite 5G",
  "Honor Choice Earbuds X5 Pro",
  "Honor Watch 5 Ultra",
  "Pre-Owned Apple iPhone 17 Pro Max - 256 GB / Silver / Dual E-Sim",
  "Apple iPhone 17 Pro Max 256GB Silver",
  "Samsung Galaxy S26+ 512 GB 12 GB RAM Violet",
  "Samsung Galaxy S26+ 512GB 12GB RAM Violet 5G",
  "Huawei Watch GT 6 Pro 46mm Black Fluoroelastomer Strap",
  "Huawei Watch GT 6 Pro 46mm Brown Leather Strap",
  'IKEA Lindbåden slatted bed base 90x200',
  'IKEA Lindbåden slatted bed base 140x200',
  "Sony PlayStation 5 (PS5) Slim - Disc Console",
  "PlayStation 5 Slim Disc Console",
  "Apple MacBook Air 15 M5 16GB 512GB Midnight",
  "Apple MacBook Air 15 M5 16GB 512GB Starlight",
  "Apple iPhone 17 Pro 6.3\" 256GB - Cosmic Orange",
  "Apple iPhone 17 Pro 6.3\" 256GB Cosmic Orange",
  "Dyson V15 Detect Absolute",
  "Ninja Dual Zone Air Fryer AF400",
  "Samsung Washer 8kg WA80F18B9BGK",
  "Samsung Washer 18kg WA80F18B9BGK",
];

const PAIRS = [
  ["Honor 600 5G 8GB RAM 256GB", "Honor X6b 4G 6GB 128GB"],
  ["Honor 600 5G 8GB RAM 256GB", "Honor Watch 5 Ultra"],
  ["Pre-Owned Apple iPhone 17 Pro Max - 256 GB / Silver / Dual E-Sim", "Apple iPhone 17 Pro Max 256GB Silver"],
  ["Samsung Galaxy S26+ 512 GB 12 GB RAM Violet", "Samsung Galaxy S26+ 512GB 12GB RAM Violet 5G"],
  ["Huawei Watch GT 6 Pro 46mm Black Fluoroelastomer Strap", "Huawei Watch GT 6 Pro 46mm Brown Leather Strap"],
  ["IKEA Lindbåden slatted bed base 90x200", "IKEA Lindbåden slatted bed base 140x200"],
  ["Sony PlayStation 5 (PS5) Slim - Disc Console", "PlayStation 5 Slim Disc Console"],
  ["Apple MacBook Air 15 M5 16GB 512GB Midnight", "Apple MacBook Air 15 M5 16GB 512GB Starlight"],
  ["Apple iPhone 17 Pro 6.3\" 256GB - Cosmic Orange", "Apple iPhone 17 Pro 6.3\" 256GB Cosmic Orange"],
  ["Samsung Washer 8kg WA80F18B9BGK", "Samsung Washer 18kg WA80F18B9BGK"],
];

for (const title of TITLES) {
  const a = matchAttributes(title);
  console.log(
    JSON.stringify({
      title,
      brand: a.axes.brand,
      modelLine: a.axes.modelLine,
      modelNumber: a.axes.modelNumber,
      capacity: a.axes.capacity,
      storage: a.axes.storage,
      screen: a.axes.screenSize,
      pack: a.axes.packSize,
      colour: a.axes.colour,
      grade: a.fields.grade,
      bundle: a.axes.bundle,
      familyKey: a.familyKey,
      variantKey: a.variantKey,
    }),
  );
}

console.log("\n--- pairs (same_sku / variant / conflict / colour / joinBlock) ---");
for (const [x, y] of PAIRS) {
  const a = matchAttributes(x);
  const b = matchAttributes(y);
  console.log(
    JSON.stringify({
      x,
      y,
      same_sku: sameSkuForCatalog(a, b),
      variant_of: isVariantOf(a, b),
      axes_conflict: variantAxesConflict(a.axes, b.axes),
      colour_differs: colourDiffers(a.axes, b.axes),
      join_block: joinBlock({ title: x }, { title: y }),
      same_family: a.familyKey === b.familyKey,
    }),
  );
}
