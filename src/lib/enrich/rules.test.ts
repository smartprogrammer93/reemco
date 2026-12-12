import { describe, expect, it } from "vitest";
import { DEPARTMENTS, departmentOf } from "@/lib/departments";
import {
  categoryFromTitle,
  enrichItem,
  isAccessoryForCategory,
  isSellerBrand,
  resolveProductBrand,
  shopperTitle,
  sourcePathIsAccessory,
} from "@/lib/enrich/rules";
import { categoryFromBrand, enrichItem as enrich } from "@/lib/enrich/rules";
import { categoryFromSourcePath, departmentFromSourcePath, sourcePathOf } from "@/lib/enrich/source-map";
import { CATALOG_CATEGORY_SLUGS } from "@/lib/enrich/taxonomy";

const TREE_SLUGS = new Set<string>([
  ...DEPARTMENTS.filter((department) => department.tile).map((department) => department.slug),
  ...DEPARTMENTS.flatMap((department) => department.categories.map((category) => category.slug)),
]);

describe("enrichment taxonomy", () => {
  it("is every category in the department tree, roots and children", () => {
    expect([...CATALOG_CATEGORY_SLUGS].sort()).toEqual([...TREE_SLUGS].sort());
  });
});

describe("retailer tree mapping", () => {
  it("maps the Shopify washer path to washing machines", () => {
    expect(categoryFromSourcePath("blink", "appliances-home-washing-machine")).toBe(
      "washing-machines",
    );
    expect(categoryFromSourcePath("wibi", "Appliances > Home > Washing Machine")).toBe(
      "washing-machines",
    );
  });

  it("maps a retailer's own leaf vocabulary", () => {
    expect(categoryFromSourcePath("blink", "gaming-mobile")).toBe("phones");
    expect(categoryFromSourcePath("quadra", "vga-cards")).toBe("gaming");
    expect(categoryFromSourcePath("eureka", "tablets")).toBe("tablets");
    expect(categoryFromSourcePath("best", "home-cinema")).toBe("tv");
    expect(categoryFromSourcePath("lulu", "smartphones")).toBe("phones");
    expect(categoryFromSourcePath("ikea-kw", "two-seat-sofas")).toBe("furniture");
  });

  it("keeps a Jarir book out of the appliance aisles", () => {
    expect(categoryFromSourcePath("jarir-kw", "books")).toBe("stationery-books");
    expect(categoryFromSourcePath("jarir-kw", "freezer")).toBe("refrigerators");
  });

  it("leaves a bare root undecided for the title rules", () => {
    expect(categoryFromSourcePath("taw9eel", "electronics")).toBeNull();
    expect(categoryFromSourcePath("blink", null)).toBeNull();
  });
});

describe("source path extraction", () => {
  it("reads the breadcrumb an ingester kept in attributes", () => {
    expect(sourcePathOf({ categorySlug: null, attributes: { category: "Smartphones" } })).toBe(
      "Smartphones",
    );
    expect(
      sourcePathOf({
        categorySlug: null,
        attributes: { category: "Home Theater System > TVs, Home Theaters & Projectors > Home Cinema" },
      }),
    ).toContain("Home Cinema");
    expect(sourcePathOf({ categorySlug: "appliances-home-washing-machine", attributes: {} })).toBe(
      "appliances-home-washing-machine",
    );
  });

  it("maps a supermarket aisle leaf and keeps a broad root undecided", () => {
    expect(categoryFromSourcePath("lulu", "cooking-ingredients")).toBe("pantry");
    expect(categoryFromSourcePath("lulu", "fruits-vegetables")).toBe("fresh");
    expect(categoryFromSourcePath("lulu", "serveware")).toBe("kitchen-dining");
    expect(categoryFromSourcePath("lulu", "mens-grooming")).toBe("beauty");
    expect(categoryFromSourcePath("lulu", "electronics")).toBeNull();
    expect(categoryFromSourcePath("xcite", "home-theater-system-tvs-home-theaters-projectors-home-cinema")).toBe(
      "tv",
    );
    expect(categoryFromSourcePath("best", "pc-components")).toBe("gaming");
    expect(categoryFromSourcePath("best", "telecom")).toBe("phones");
  });

  it("places the companion-aisle and household families", () => {
    expect(categoryFromSourcePath("blink", "accessories-other-accessories")).toBe(null);
    expect(categoryFromSourcePath("blink", "gadgets-new")).toBe(null);
    expect(categoryFromSourcePath("wibi", "accessories-power-bank")).toBe("phones");
    expect(categoryFromSourcePath("best", "pc-components")).toBe("gaming");
    expect(categoryFromSourcePath("xcite", "digital-gift-cards")).toBe("gift-cards");
    expect(categoryFromSourcePath("jarir-kw", "english-books")).toBe("stationery-books");
  });

  it("maps a fashion tree to Fashion", () => {
    expect(departmentFromSourcePath("next-store", "clothing")).toBe("fashion");
    expect(categoryFromSourcePath("next-store", "pumps")).toBe("shoes");
    expect(categoryFromSourcePath("next-store", "mules")).toBe("shoes");
    expect(categoryFromSourcePath("next-store", "tops-tshirts")).toBe("fashion-women");
    expect(categoryFromSourcePath("next-store", "wallets")).toBe("bags");
  });

  it("lets a title name a specific class over a broad aisle bucket", () => {
    const washer = enrich({
      title: "Samsung 8 kg Washing Machine",
      brandField: "Samsung",
      retailerSlug: "taw9eel",
      sourceCategory: "grocery",
    });
    expect(washer.category).toBe("washing-machines");
    const airFryer = enrich({
      title: "Xiaomi Air Fryer 6.5L",
      brandField: "Xiaomi",
      retailerSlug: "taw9eel",
      sourceCategory: "grocery",
    });
    expect(airFryer.category).toBe("air-fryers");
    const earbuds = enrich({
      title: "Promate LUSH-PRO Earbuds",
      brandField: "Promate",
      retailerSlug: "blink",
      sourceCategory: "phones",
    });
    expect(earbuds.category).toBe("headphones");
    const watch = enrich({
      title: "Cmf by Nothing Watch Pro 2 Smart Watch",
      brandField: "Nothing",
      retailerSlug: "blink",
      sourceCategory: "phones",
    });
    expect(watch.category).toBe("watches");
  });

  it("splits smart watches from analogue and fashion watches", () => {
    const smart: [string, string | null, string | null][] = [
      ["Samsung Galaxy Watch 7", "boutiqaat", "smart-watches"],
      ["Apple Watch Ultra 2 GPS + Cellular 49 mm", "xcite", "watches"],
      ["Huawei Band 9", null, null],
      ["Amazfit Bip 5", null, null],
      ["Cmf by Nothing Watch Pro 2 Smart Watch", "blink", "phones"],
      ["Porodo TrackFit Smart Fitness Band - Bluetooth / 110mAh / Silver", null, null],
      ["Apple Renewed - Series 9 GPS 45mm Aluminium Case With Sport Band Starlight", "noon-kw", "apple"],
      ["ساعة ذكية", null, null],
      // A known smartwatch brand/model that omits the word "smart".
      ["HONOR CHOICE WATCH 2 PRO WHITE", "best", "telecom"],
      ["Honor Choice Watch 2 Pro, 1.97\", 14-Day Battery", null, null],
      ["Honor Watch 6, 1.46-inch AMOLED, Brown - WATCH6-BN", "best", "telecom"],
      ["Xiaomi Watch 2 - 1.43\" AMOLED / 32GB Storage / Bluetooth 5.2", null, null],
      ["Xiaomi Redmi Watch 6 Active - Sunset Orange", null, null],
      ["Samsung Watch 7 40mm Bluetooth Cream", null, null],
      ["OnePlus Watch 3 - 1.50\" AMOLED / Bluetooth 5.2", null, null],
      ["G-tab Watch GT8, 36mm, Stainless-Steel Body", "xcite", "other-smart-watches"],
      ["SIA Ultra Watch S - Gold", "zayoom", "smart-watches-new"],
      ["Withings ScanWatch 2 - 42mm", null, null],
      // The store leaf says smart even when the title does not.
      ["Watch 6 - Golden Colour", "xcite", "smart-watches"],
    ];
    for (const [title, retailer, path] of smart) {
      const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory: path, brandField: null, gtin: null });
      expect([title, result.category]).toEqual([title, "watches"]);
    }

    // A strap, band or case for a watch is an accessory: it belongs on the
    // fashion watch shelf, never in Electronics.
    const straps: [string, string | null, string | null, string][] = [
      ["Saw Puzzle Silicone Ultra Apple Watch Strap 42/44/45/49mm - White", "boutiqaat", "watch-accessories", "watches-jewellery"],
      ["Uniq Fluo Magnetic Smart Watch Strap with Removable Connector For Garmin Watch 26mm Lug - Pale Orange", null, null, "watches-jewellery"],
      ["Apple 49mm Alpine Loop - Black Titanium Finish", null, null, "watches-jewellery"],
      ["Huawei Nylon and Fluoroelastomer Composite Strap for Huawei GT6 / GT6 Pro - 46mm / Khaki", null, null, "watches-jewellery"],
      ["Gamax Adjustable Headmount Strap for Meta Quest 3", null, null, "other"],
      ["SAMSUNG STAND COVER WITH STRAP FOR GALAXY S25 FE LIGHT BLUE", null, null, "phones"],
      ["Rock Pow Samsung Galaxy Tab A9 Case 8.7 Inch 2023 SM-X110/X115/X117 for Kids | Heavy Duty Shockproof Case with Rotating Stand Hand Strap for Galaxy Tab A9 Tablet 2023", null, null, "tablets"],
      ["Abdomen Elastic Fitness Bands", null, null, "sports"],
      ["Wireless Magnetic Watch Charger By Moxom", "taw9eel", "icity-electronics", "watches-jewellery"],
      ["Strengthening 3 bands Hip Up machine Deep Thrust Trainer Gym Equipment Muscle Pelvic Fitness Buttock", null, null, "sports"],
    ];
    for (const [title, retailer, path, expected] of straps) {
      const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory: path, brandField: null, gtin: null });
      expect([title, result.category]).toEqual([title, expected]);
    }

    const fashion: [string, string | null, string | null][] = [
      ["Casio MQ-24UC Unisex Watch, Resin Strap, 39 mm", null, null],
      ["Watch - Silver Colour", "boutiqaat", "fashion-watches"],
      ["Timex Marlin Mechanical", "xcite", "men-s-watches"],
      ["Casio G-shock Youth Digital For Men & Women Watch, 45mm", "xcite", "watches"],
      ["Kenneth Cole Skyscrapper Watch - Black", "boutiqaat", "fashion-watches"],
      ["Anne Klein Round Case Analog Watch - Rose Gold", "aivi", "watches"],
    ];
    for (const [title, retailer, path] of fashion) {
      const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory: path, brandField: null, gtin: null });
      expect([title, result.category]).toEqual([title, "watches-jewellery"]);
    }
  });

  it("routes smart-home locks and doorbells to Electronics", () => {
    const cases: [string, string | null, string | null, string][] = [
      ["Eufy Smart Lock FingerPrint and Wi-Fi, Black", "best", "it", "electronics-accessories"],
      ["Eufy C33 Smart Lever Lock – Black", "best", "it", "electronics-accessories"],
      ["Ezviz DL05 Fingerprint Door Lock– Metallic Grey", "xcite", "smart-locks-entry-devices", "electronics-accessories"],
      ["Philips Easy Key DDL801 Smart Door Lock", "xcite", "smart-locks-entry-devices", "electronics-accessories"],
      ["Eufy 3-in-1 Security Video Smart Lock, Fingerprint & Wi-Fi, 2K HD", null, null, "electronics-accessories"],
      // The beauty stores' "home security"/"smart lock" aisles are buckets.
      ["Smart Lever Lock C33 - Black", "boutiqaat", "home-security", "electronics-accessories"],
      ["Eufy Smart Lock FingerPrint & Wi-Fi, T8520111 -Black", "chicbom", "smart-lock", "electronics-accessories"],
      // The camera aisle decides cameras; a doorbell in "home security" is an
      // entry device.
      ["Video Doorbell C30 - Black", "boutiqaat", "security-cameras", "cameras"],
      ["Video Doorbell SE - White", "boutiqaat", "home-security", "electronics-accessories"],
      ["Ring Video Doorbell Pro 2", null, null, "electronics-accessories"],
      ["Eufy Security Wireless 1080p Video Doorbell", "xcite", "phones-accessories", "electronics-accessories"],
      // A security camera stays a camera.
      ["TP-Link Tapo C610 Security Camera", null, null, "cameras"],
      ["Security P1 Pro Indoor Camera 3K - Moon White", "boutiqaat", "security-cameras", "cameras"],
    ];
    for (const [title, retailer, path, expected] of cases) {
      const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory: path, brandField: null, gtin: null });
      expect([title, result.category]).toEqual([title, expected]);
    }

    // A bag with a fingerprint lock is still a bag; a digital safe is not a lock.
    expect(
      enrich({ title: "Porodo Cross Body Sling Bag With Fingerprint Lock", retailerSlug: "wibi", sourceCategory: "accessories-bag" }).category,
    ).toBe("bags");
    expect(
      enrich({ title: "Metacel Safe Digital and Fingerprint Lock 53kg", retailerSlug: null, sourceCategory: null }).category,
    ).toBe("home");
  });

  it("keeps the v57 homonyms out of the wrong shelf", () => {
    const cases: [string, string | null, string | null, string][] = [
      ["Logitech M185 Wireless Mouse", "jarir-kw", "office-supplies", "electronics-accessories"],
      ["Logitech USB Optical Mouse", "taw9eel", "storage-accessories", "electronics-accessories"],
      ["Funbo Water Color Cake 12s FOWCC12", "lulu", "stationery", "stationery-books"],
      ["Class Washable Water Color 16 Colors", null, null, "stationery-books"],
      ["Disguise Luigi Costume", "xcite", "costumes-dress-up", "toys-games"],
      ["Feeric Santa Claus Costume for Men, Traditional, 3 Piece", "home-centre", "costumes", "toys-games"],
      ["Rubies Frozen 2 Elsa Costume", "boutiqaat", "costumes-dress-up", "toys-games"],
      ["Faber-Castell Textliner 1546 Highlighter Chisel Tip", "jarir-kw", "office-supplies", "stationery-books"],
      // A title that says gaming stays gaming; the plain mouse/keyboard above
      // is the accessory.
      ["Corsair K68 RGB Mechanical Gaming Keyboard (CHERRY MX Red Switch) - Black", "blink", "gaming-keyboard", "gaming"],
      ["Razer Basilisk V3 35K Fully Customizable Ergonomic Wired RGB Gaming Mouse - Black", "blink", "gaming-mouse", "gaming"],
      ["Glorious GMP 2 Edgeless Cloth Gaming Mouse Pad 3XL - Black", null, null, "gaming"],
    ];
    for (const [title, retailer, path, expected] of cases) {
      const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory: path, brandField: null, gtin: null });
      expect([title, result.category]).toEqual([title, expected]);
    }
  });

  it("keeps a specific retailer tree over a title", () => {
    const result = enrich({
      title: "Samsung 8 kg Washing Machine",
      brandField: "Samsung",
      retailerSlug: "blink",
      sourceCategory: "appliances-home-washing-machine",
    });
    expect(result.category).toBe("washing-machines");
    expect(result.categorySource).toBe("title_rule");
  });

  it("applies a supermarket tree default only for a supermarket", () => {
    expect(categoryFromSourcePath("lulu", "some-aisle-no-rule-knows")).toBe("grocery");
    expect(categoryFromSourcePath("sultan-center", "some-aisle-no-rule-knows")).toBe("grocery");
    expect(categoryFromSourcePath("blink", "some-aisle-no-rule-knows")).toBe("electronics-accessories");
  });
});

describe("brand aisle fallback", () => {
  it("places a fast-moving brand when the title names no class", () => {
    expect(categoryFromBrand("Persil")).toBe("home");
    expect(categoryFromBrand("Nivea")).toBe("beauty");
    expect(categoryFromBrand("Almarai")).toBe("grocery");
    expect(categoryFromBrand("Sony")).toBeNull();
  });

  it("does not override a title that names the class", () => {
    const result = enrich({
      title: "Persil Washing Machine Cleaner 1 L",
      brandField: "Persil",
      retailerSlug: "lulu",
      sourceCategory: null,
    });
    expect(result.category).toBe("washing-machines");
  });
});

describe("title category rules", () => {
  it("places the categories shoppers search for", () => {
    expect(categoryFromTitle("Samsung 8 kg Washing Machine")).toBe("washing-machines");
    expect(categoryFromTitle("Philips Air Fryer 4.1 L")).toBe("air-fryers");
    expect(categoryFromTitle("LG 55 inch Smart TV")).toBe("tv");
    expect(categoryFromTitle("Apple iPhone 17 Pro 256 GB")).toBe("phones");
    expect(categoryFromTitle("Sony WH-1000XM6 Headphones")).toBe("headphones");
    expect(categoryFromTitle("PlayStation 5 Slim Console")).toBe("gaming");
    expect(categoryFromTitle("Nivea Soft Cream")).toBe("beauty");
    expect(categoryFromTitle("Panadol Extra 500 mg")).toBe("medicine");
    expect(categoryFromTitle("Basmati Rice 5 kg")).toBe("pantry");
  });

  it("keeps an accessory class out of the wrong shelf", () => {
    expect(categoryFromTitle("TV Wall Mount Bracket")).toBe("tv");
    expect(categoryFromTitle("Dishwasher 12 place settings")).toBe("appliances");
    expect(categoryFromTitle("Apple Watch Band 42 mm")).toBe("watches");
  });
});

describe("measured sample classes", () => {
  it("keeps a food container word from turning food into homeware", () => {
    expect(categoryFromTitle("Ahmad Tea Rooibos & Cinnamon 20 Foil Tea Bags (6 x 30 g)")).toBe("pantry");
    expect(categoryFromTitle("Twinings Pure Anise Mint Tea Bags")).toBe("pantry");
    expect(categoryFromTitle("Storck Chocolate Toffees Bag 325 g")).toBe("snacks");
    expect(categoryFromTitle("Canderel Green Stevia Sweetener Tablets 100 pcs")).toBe("grocery");
    expect(categoryFromTitle("Awal Caramel Syrup 650 g")).toBe("pantry");
  });

  it("separates household fragrance and laundry from beauty and grocery", () => {
    expect(categoryFromTitle("Ambreeze Essential Oil Diffuser Refill Innovative Breeze 200 ML")).toBe("home-decor");
    expect(categoryFromTitle("Zone Scent Confidence Oil, 250 mL")).toBe("home");
    expect(categoryFromTitle("Downy Vanilla & Musk Concentrate Fabric Conditioner 2.9 L")).toBe("household");
    expect(categoryFromTitle("Eda Taspinar Bronzing Bomb Oil 200 ml")).toBe("beauty");
    expect(categoryFromTitle("IWhite Korea Bb Holic Everyday Bb Cream Beige 25 ML")).toBe("beauty");
    expect(categoryFromTitle("Fomme Kids Interdental Brushes 8 pcs")).toBe("beauty");
  });

  it("places toys, stationery and a calculator where a shopper looks", () => {
    expect(categoryFromTitle("Lego 42203 Tipping Dump Truck - LEGO-6526812")).toBe("toys-games");
    expect(categoryFromTitle("Spiderman Nerf Spiderbolt Blaster, E8575")).toBe("toys-games");
    expect(categoryFromTitle("Dragon Coffee spoon")).toBe("kitchen-dining");
    expect(categoryFromTitle("Casio Scientific Calculator FX-95MS-2-W-DT-V")).toBe("stationery-books");
  });

  it("keeps headphones and tablets out of the broader audio and phone shelves", () => {
    expect(categoryFromTitle("Sony Wired On-Ear Stereo Headphones - Black")).toBe("headphones");
    expect(categoryFromTitle("Apple iPad Pro (M5) 11-inch, 256 GB")).toBe("tablets");
  });

  it("places a phone companion and a watch strap in their device shelf", () => {
    expect(categoryFromTitle("Telesin Underwater Selfie With Remote Control")).toBe("phones");
    expect(categoryFromTitle("Yesido ST04 Passive Capacitor Touch Stylus Pen - White")).toBe("phones");
    expect(categoryFromTitle("Vonmahlen Classic Band 2 Strap 42/44/45/49mm - Sky")).toBe("watches");
  });

  it("lets a title decide over a department root", () => {
    const calculator = enrich({
      title: "Casio Scientific Calculator FX-95MS-2-W-DT-V",
      brandField: "Casio",
      retailerSlug: "best",
      sourceCategory: "it",
    });
    expect(calculator.category).toBe("stationery-books");
    expect(calculator.categorySource).toBe("title_rule");
  });

  it("keeps a food box, a pet aisle, a sports ball and a hair mask off the wrong shelf", () => {
    expect(categoryFromTitle("Al Baraka Premium Box- Sukkari Dates")).toBe("fresh");
    expect(categoryFromTitle("Arkemuza Smooth Mask 500 ML")).toBe("beauty");
    expect(categoryFromTitle("Fc Barcaleona Ball - 5 Standard")).toBe("sports");
  });

  it("reads a medical monitor as pharmacy, not gaming", () => {
    expect(categoryFromTitle("Beurer Bp Monitor BM35")).toBe("medical-devices");
    expect(categoryFromTitle("AOC 24 inch Gaming Monitor")).toBe("gaming");
  });

  it("places apparel, luggage, toys and stationery in Home", () => {
    expect(categoryFromTitle("Party Fusion Christmas Santa Hat 28x36cm")).toBe("fashion-women");
    expect(categoryFromTitle("Sumo Ifly Radiant Two Pieces 20” 24” Luggage Set")).toBe("bags");
    expect(categoryFromTitle("Skid Fusion 3.5 Channel Remote Control Helicopter")).toBe("toys-games");
    expect(categoryFromTitle("Value Pack - Staedtler Rasoplast Eraser 20 pieces")).toBe("stationery-books");
    expect(categoryFromTitle("Sports Inc Skating Shoes PW-117C")).toBe("shoes");
  });

  it("keeps the long-tail kitchen and IT shapes out of the wrong shelf", () => {
    expect(categoryFromTitle("Hexagonal silicone cake Mold")).toBe("kitchen-dining");
    expect(categoryFromTitle("Panasonic Meat Mincer 1700 w MK-GX1711WTZ")).toBe("kitchen-appliances");
    expect(categoryFromTitle("Pawa Chiller Portable Ice Maker")).toBe("kitchen-appliances");
    expect(categoryFromTitle("Philips Nano Protect Comfort Air Filter (FY2422/30)")).toBe("appliances");
    expect(categoryFromTitle("Metod High cab f fridge/freezer w 3 doors")).toBe("home");
    expect(categoryFromTitle("Port Yosemite Eco Xl laptop Backpack, 15.6 inch")).toBe("bags");
    expect(categoryFromTitle("12000 Mah Car Jumper with LCD Display & Torch")).toBe("electronics-accessories");
    expect(categoryFromTitle("Cleenwood Rechargeable Zoom Light 4000 mah")).toBe("home");
    expect(categoryFromTitle("Caterpillar Polarized Men's Sunglass Square")).toBe("watches-jewellery");
    expect(categoryFromTitle("Jld Wooden Detangling Hair Brush - Brown")).toBe("hair");
    expect(categoryFromTitle("Apple 49 mm Dark Green Alpine Loop - Small")).toBe("watches");
  });

  it("keeps a charger in Phones when its compatibility list names a laptop", () => {
    const charger = enrich({
      title: "Ugreen USB-A+2C 65 w Uno Gan Charger Mobile computer, Mobile phone, Laptop, Tablet",
      retailerSlug: "xcite",
      sourceCategory: "phones-chargers",
    });
    expect(charger.category).toBe("phones");
    expect(charger.accessory).toBe(true);
  });

  it("places the latest random-sample long-tail classes where a shopper looks", () => {
    expect(categoryFromTitle("Dabbous Korean Bear Xxl 2-Ply Embossed Blanket, 220 x 240 cm, Assorted")).toBe("bedding-bath");
    expect(categoryFromTitle("Ikon Rechargeable 3-in-1 Fly Swatter, IK-CF007")).toBe("home");
    expect(categoryFromTitle("Cannon Striped With Bamboo Poly Resin Bath Accessories 2 Piece")).toBe("home");
    expect(categoryFromTitle("Sot of 12 Oil Pastels Junior Colors by Camel")).toBe("stationery-books");
    expect(categoryFromTitle("HP 203A Black Original LaserJet Toner Cartridge")).toBe("electronics-accessories");
    expect(categoryFromTitle("Chanel Rouge Allure Luminous Intense Lip Colour - 96 Excentrique")).toBe("beauty");
    expect(categoryFromTitle("Chrissie Soothing Aftersun Face & Body Fluid Gel 150 ml")).toBe("beauty");
    expect(categoryFromTitle("Fiji Infused With Coconut Oil Coconut Lime Whole Body Sugar Scrub 591 ML")).toBe("beauty");
    expect(categoryFromTitle("Rudy La Mallorca Liquid Soap Rome Hand Wash - 500 ML")).toBe("personal-care");
    expect(categoryFromTitle("ICafilas Easy Delivery Coffee Brewer - Brown")).toBe("kitchen-appliances");
    expect(categoryFromTitle("Monchou Catfood Tuna With Chicken In Jelly For 1 Year Over 80 g")).toBe("home");
    const giftSet = enrich({
      title: "Paco Rabanne Invictus 3 Pcs Men's Gift Set - 100 ML",
      retailerSlug: "xcite",
      sourceCategory: "gift-sets",
    });
    expect(giftSet.category).toBe("beauty");
  });

  it("keeps the measured makeup shapes in Beauty, not Home, Grocery or Other", () => {
    expect(categoryFromTitle("Fenty Beauty Trace'd Out - Lip Liner")).toBe("makeup");
    expect(categoryFromTitle("Layla Eye Art Eyeshadow")).toBe("makeup");
    expect(categoryFromTitle("Benefit Cosmetics The Porefessional Face Primer")).toBe("makeup");
    expect(categoryFromTitle("Nyx Micro Brow Pencil")).toBe("makeup");
    expect(categoryFromTitle("Makeup By Mario Ultra Suede® Sculpting Lip Pencil")).toBe("makeup");
    expect(categoryFromSourcePath("chicbom", "lip-liner")).toBe("beauty");
    expect(categoryFromSourcePath("chicbom", "eyeshadow")).toBe("makeup");
    expect(categoryFromSourcePath("chicbom", "face-primer")).toBe("beauty");
    expect(categoryFromSourcePath("chicbom", "brow")).toBe("beauty");
    expect(categoryFromSourcePath("chicbom", "skin-tint")).toBe("beauty");
  });

  it("keeps a pressure washer out of the washing machines and a pen highlighter out of Beauty", () => {
    expect(categoryFromTitle("BLACK+DECKER Pressure Washer 2000 w BEPW2000-B5")).toBe("vacuums-cleaning");
    expect(categoryFromSourcePath("best", "pressure-washers")).toBe("vacuums-cleaning");
    expect(categoryFromTitle("Roco 90 Slim Highlighter, 1 - 4 mm Chisel Tip, Assorted Color")).toBe("stationery-books");
    expect(categoryFromTitle("Huda Beauty Blush Filter Blurring Blushlighters Palette")).toBe("makeup");
  });

  it("places the next random-sample long-tail classes where a shopper looks", () => {
    expect(categoryFromTitle("Barner Holly Glossy Screenglass - Crystal")).toBe("watches-jewellery");
    expect(categoryFromTitle("Kool Reading Glasses Brown C3 +1.50")).toBe("beauty");
    expect(categoryFromTitle("Entertainment One Pj Masks Backpack, Green/Red/Blue")).toBe("bags");
    expect(categoryFromTitle("Female Tap Adapter 1/2 Inch")).toBe("home");
    expect(categoryFromTitle("Pioneer VM-80 loudspeaker 2-way Black Wired")).toBe("audio");
    expect(categoryFromTitle("Rechargeable Mini Fan")).toBe("appliances");
    expect(categoryFromTitle("Teen Patti Gold 3.3 Cr Max Chips International")).not.toBe("grocery");
    expect(categoryFromTitle("Winter Candy Apple")).toBe("home");
    expect(categoryFromSourcePath("wibi", "outdoor-travel-sunglasses")).toBe("watches-jewellery");
    expect(categoryFromSourcePath("taw9eel", "ac-climate-control")).toBe("cooling");
  });

  it("maps the new fashion retailer's leaves to Home", () => {
    expect(categoryFromSourcePath("boutiqaat", "kidswear")).toBe("fashion-kids");
    expect(categoryFromSourcePath("boutiqaat", "joggers-sweatpants")).toBe("fashion-women");
    expect(categoryFromSourcePath("boutiqaat", "shemagh-ghutra")).toBe("fashion-men");
    expect(categoryFromSourcePath("boutiqaat", "footwear")).toBe("shoes");
    expect(categoryFromTitle("Basic Cotton Hoodie")).toBe("fashion-women");
  });

  it("places the next fresh-sample classes and keeps appliance bundles unflagged", () => {
    expect(categoryFromTitle("Black+Decker Juice Extractor 400 w 2 Speeds 1.3L")).toBe("kitchen-appliances");
    expect(categoryFromTitle("Black One Shoulder Top by The Loft")).toBe("fashion-women");
    expect(categoryFromTitle("Sumo Insect Killer 20 w - Sik - 205B")).toBe("household");
    expect(categoryFromTitle("Terminator Voltage Tester Tnt 202 l")).toBe("tools-diy");
    expect(categoryFromTitle("Apple Pro Stand (for 32\" Xdr display)")).toBe("gaming");
    expect(isAccessoryForCategory("Orca Stand Blender 1.5 Liter 500 w", "appliances")).toBe(false);
    expect(isAccessoryForCategory("Sades Gale Spill Proof Gaming Mousepad SA-P10", "gaming")).toBe(true);
    expect(isAccessoryForCategory("Gamertek 9 in 1 Starter Kit for Nintendo Switch 2", "gaming")).toBe(true);
  });

  it("places the held-out sample classes where a shopper looks", () => {
    expect(categoryFromTitle("Amalfi Fragrance Set - 3 pcs")).toBe("fragrance");
    expect(enrich({ title: "Benefit Cosmetics The Porefessional Hydro Pop", retailerSlug: "chicbom", sourceCategory: "hydration" }).category).toBe("beauty");
    expect(categoryFromTitle("Flormar Full Color Nail Enamel Fc09 Neo Love Story")).toBe("beauty");
    expect(categoryFromTitle("Pretty By Flormar Mattifying Pressed Powder Light Coffee 010")).toBe("makeup");
    expect(categoryFromTitle("Apple Mac Mini - M4 Pro / 24 GB RAM / 1 TB SSD")).toBe("laptops");
    expect(categoryFromTitle("Neewer 2 Pack RGB1200 LED Video Light")).toBe("home");
    expect(categoryFromTitle("Intex Wave Rider Swim Set 55647")).toBe("sports");
    expect(categoryFromTitle("Perkowski Patches & Pins - Multi")).toBe("home");
    expect(categoryFromTitle("Homewell Prayer Mat, 70 x 110 cm, GR500")).toBe("home");
    expect(categoryFromTitle("Chord RumourX Speaker Cable 50m")).toBe("audio");
    expect(categoryFromTitle("World of Warcraft [Eu] - 60Days - Prepaid Card")).toBe("gaming");
    expect(categoryFromTitle("Kfm Milk Toast With Vitamin D3")).toBe("fresh");
    expect(categoryFromTitle("Apple Watch Ultra 2 GPS + Cellular 49 mm with Blue Trail Loop")).toBe("watches");
    expect(isAccessoryForCategory("Apple Watch Ultra 2 GPS + Cellular 49 mm with Blue Trail Loop", "watches")).toBe(false);
    expect(isAccessoryForCategory("Statik Magnetic Tips - 1x Lightning, 1x USB-C", "phones")).toBe(true);
    expect(categoryFromSourcePath("boutiqaat", "bakhour-maamoul")).toBe("fragrance");
    expect(categoryFromSourcePath("boutiqaat", "all-over-spray")).toBe("fragrance");
    expect(categoryFromSourcePath("chicbom", "hydration")).toBe("beauty");
  });

  it("places the seed-20261225 fresh-sample classes where a shopper looks", () => {
    expect(categoryFromTitle("Aqua Leisure Crabby Swim Mask for Kids")).toBe("sports");
    expect(categoryFromTitle("Argan Oil Leave-In Conditioning Repair Cream - 453g")).toBe("beauty");
    expect(categoryFromTitle("Cosrx One Step Original Clear Pad – 70 Pads")).toBe("skincare");
    expect(categoryFromTitle("Uppfylld Cheese slicer")).toBe("home");
    expect(
      enrich({ title: "Beaphar Shampoo Aloe Vera Yellow Brown Coat 250 ML", retailerSlug: "taw9eel", sourceCategory: "pets-health-supplies" }).category,
    ).toBe("pets");
    expect(
      enrich({ title: "Dreamies Cheese 60G", retailerSlug: "ace-hardware", sourceCategory: "pet-food" }).category,
    ).toBe("pets");
    expect(
      enrich({ title: "Roco Epoxy Sticker, Coffee & Sweets", retailerSlug: "jarir-kw", sourceCategory: "school-supplies" }).category,
    ).toBe("stationery-books");
    // A prepaid term-length subscription is a gift card (the Gift cards
    // category exists now; this row was judged when it did not).
    expect(
      enrich({ title: "Storytel 3 Months Subscription Gcc", retailerSlug: "taw9eel", sourceCategory: "other" }).category,
    ).toBe("gift-cards");
    expect(
      enrich({ title: "Ethyl Alcohol 95% Solution 500 ML", retailerSlug: "taw9eel", sourceCategory: "facial-skin-bath-care" }).category,
    ).toBe("beauty");
    expect(
      enrich({ title: "Cosrx One Step Original Clear Pad", retailerSlug: "chicbom", sourceCategory: "calming-pad" }).category,
    ).toBe("skincare");
    const gimbal = enrich({ title: "Dji Osmo Mobile 8 Smartphone Gimbal Gray", retailerSlug: "eureka", sourceCategory: "photo-accessori" });
    expect(gimbal.category).toBe("phones");
    expect(gimbal.accessory).toBe(true);
    expect(
      enrich({ title: "Uniq Hybrid iPhone 17 Pro Max Magclick Heldro Pro Dallas Black", retailerSlug: "alpha-store", sourceCategory: "accessories" }).accessory,
    ).toBe(true);
    expect(isAccessoryForCategory("Sia Car Vacuum 3 Gears 18kpa With Two Filters", "appliances")).toBe(false);
    expect(
      isAccessoryForCategory(
        "Watch Ultra 4 GPS + Cell 49 mm Natural Titanium Case with Translucent Grey Ocean Band",
        "watches",
      ),
    ).toBe(false);
  });

  it("normalises the measured Black+Decker retailer spellings to one brand", () => {
    expect(resolveProductBrand({ title: "Black+Decker Steam Iron", brandField: "Blk N Deck" }).brand).toBe("Black+Decker");
    expect(resolveProductBrand({ title: "Black & Decker Pressure Washer", brandField: null }).brand).toBe("Black+Decker");
    expect(resolveProductBrand({ title: "BLACK+DECKER Blender 1.5L", brandField: null }).brand).toBe("Black+Decker");
  });

  it("does not take a product word as the brand when a maker leads the title", () => {
    expect(
      resolveProductBrand({ title: "KDD Apple Raspberry Juice (0% Sugar) 250 ML", brandField: null }),
    ).toEqual({ brand: "KDD", source: "title" });
    // The backfill feeds the stored brand back as the retailer field, so an
    // "Apple" field must not survive a KDD title.
    expect(
      resolveProductBrand({ title: "KDD Apple Raspberry Juice (0% Sugar) 250 ML", brandField: "Apple" }),
    ).toEqual({ brand: "KDD", source: "title" });
    expect(resolveProductBrand({ title: "Apple iPhone 15 128 GB", brandField: null })).toEqual({
      brand: "Apple",
      source: "title",
    });
    expect(
      resolveProductBrand({ title: "ESR Classic Hybrid Case for Apple iPhone 15", brandField: null }),
    ).toEqual({ brand: "ESR", source: "title" });
  });
});

describe("accessory flag", () => {
  it("flags a phone case inside Phones", () => {
    expect(isAccessoryForCategory("Spigen iPhone 17 Pro Case", "phones")).toBe(true);
    expect(isAccessoryForCategory("Apple iPhone 17 Pro 256 GB", "phones")).toBe(false);
  });

  it("flags a screen protector and a charger, not the device", () => {
    expect(isAccessoryForCategory("Tempered Glass Screen Protector", "phones")).toBe(true);
    expect(isAccessoryForCategory("65 W USB-C Charger", "phones")).toBe(true);
    expect(isAccessoryForCategory("Samsung Galaxy S24 Ultra", "phones")).toBe(false);
  });

  it("does not flag a watch that merely mentions its strap", () => {
    expect(isAccessoryForCategory("Casio MQ-24UC Unisex Watch, Resin Strap, 39 mm", "watches")).toBe(false);
    expect(isAccessoryForCategory("Apple Watch Band 42 mm", "watches")).toBe(true);
    expect(isAccessoryForCategory("Silicone Band for Apple Watch 42 mm", "watches")).toBe(true);
  });

  it("does not flag a watch whose own case and sport band are in the title", () => {
    expect(
      isAccessoryForCategory(
        "Apple Watch Series 12 GPS + Cellular, 46 mm, Black Aluminium Case with Black Sport Band",
        "watches",
      ),
    ).toBe(false);
  });

  it("does not flag a product bundle as a companion", () => {
    expect(
      isAccessoryForCategory("Bundle: 13-inch MacBook Air M5 + USB-C Hub + Bag", "laptops"),
    ).toBe(false);
  });

  it("flags a stylus and a selfie companion inside Phones", () => {
    expect(isAccessoryForCategory("Yesido ST04 Passive Capacitor Touch Stylus Pen", "phones")).toBe(true);
    expect(isAccessoryForCategory("Telesin Underwater Selfie With Remote Control", "phones")).toBe(true);
  });

  it("flags a crossbody strap inside Phones", () => {
    expect(isAccessoryForCategory("Apple Crossbody Strap, Crisp Blue - MK984ZM/A", "phones")).toBe(true);
  });

  it("flags a screen protect and a pencil companion", () => {
    expect(
      isAccessoryForCategory("PanzerGlass Anti Reflective Screen Protect iPhone 17 Pro", "phones"),
    ).toBe(true);
    expect(isAccessoryForCategory("Smartix Premium iPad Pencil", "laptops")).toBe(true);
  });

  it("flags an Alpine Loop watch band inside Watches", () => {
    expect(
      isAccessoryForCategory("Apple 49 mm Dark Green Alpine Loop - Small", "watches"),
    ).toBe(true);
  });

  it("never flags an accessory outside a device category", () => {
    expect(isAccessoryForCategory("Covered Chocolate Bars", "grocery")).toBe(false);
  });

  it("flags a memory card inside Phones", () => {
    expect(isAccessoryForCategory("PNY Pro Elite microSD 128 GB", "phones")).toBe(true);
    expect(isAccessoryForCategory("SanDisk 64 GB SD Card", "phones")).toBe(true);
  });

  it("does not read a fridge style as a mount", () => {
    expect(
      isAccessoryForCategory("Dexon Top Mount Refrigerator 245 L DNFTM-32ES", "refrigerators"),
    ).toBe(false);
    expect(isAccessoryForCategory("TV Wall Mount Bracket 32-65 inch", "tv")).toBe(true);
    expect(isAccessoryForCategory("Car Mount Holder for iPhone", "phones")).toBe(true);
  });
});

describe("the store path names an accessory class", () => {
  it("reads a phone case/cover path", () => {
    expect(sourcePathIsAccessory("phones-cases-covers")).toBe(true);
    expect(sourcePathIsAccessory("accessories-mobiles-tablets-mobiles-covers-cases")).toBe(true);
    expect(sourcePathIsAccessory("tablet-cases")).toBe(true);
    expect(sourcePathIsAccessory("iphone-cases-new")).toBe(true);
    expect(sourcePathIsAccessory("phones-screen-protectors")).toBe(true);
  });

  it("reads a phone accessory shelf whose leaf is accessories", () => {
    expect(sourcePathIsAccessory("smartphone-accessories", "phones")).toBe(true);
    expect(sourcePathIsAccessory("phones-accessories", "phones")).toBe(true);
    expect(sourcePathIsAccessory("iphone-accessories", "phones")).toBe(true);
  });

  it("does not read a device leaf that merely sits under an accessories root", () => {
    expect(sourcePathIsAccessory("accessories-audio-headphones", "headphones")).toBe(false);
    expect(sourcePathIsAccessory("accessories-audio-speakers", "audio")).toBe(false);
    expect(sourcePathIsAccessory("pc-accessories", "headphones")).toBe(false);
  });

  it("does not read an accessories shelf as an accessory for a non-phone device", () => {
    expect(sourcePathIsAccessory("mobile-accessories", "headphones")).toBe(false);
    expect(sourcePathIsAccessory("mobile-accessories", "phones")).toBe(true);
  });

  it("does not read a device word that looks like an accessory class", () => {
    expect(sourcePathIsAccessory("appliances-home-vacuum-cleaners-floor-cleaners")).toBe(false);
    expect(sourcePathIsAccessory("vacuum-cleaners")).toBe(false);
    expect(sourcePathIsAccessory(null)).toBe(false);
  });
});

describe("a model-only case title (REEA-1936)", () => {
  const greenland = "dbramante1928 Greenland Pro MS - iPhone 18 Pro/iPhone 17 Pro - Night Black GP63NIBL6743";

  it("flags the Dbramante1928 Greenland Pro MS row from its store path", () => {
    const result = enrich({ title: greenland, brandField: "Dbramante1928", sourceCategory: "phones-cases-covers" });
    expect(result.category).toBe("phones");
    expect(result.accessory).toBe(true);
  });

  it("flags the same row from its accessory brand when the store path is missing", () => {
    expect(enrich({ title: greenland, brandField: "Dbramante1928" }).accessory).toBe(true);
    expect(enrich({ title: "dbramante1928 Iceland Ultra D3O MS Kick - iPhone Duo - Clear IUFOCLKI5877", brandField: "Dbramante1928" }).accessory).toBe(true);
    expect(enrich({ title: "Dbramante1928 Roskilde KickICON iPhone 17 Pro Midnight ROK3ICBL6657", brandField: "Dbramante1928", sourceCategory: "phones-accessories" }).accessory).toBe(true);
  });

  it("flags a model-only Apple folio/wallet title", () => {
    expect(enrich({ title: "Apple Smart Folio for iPad Pro 13-inch (M4) - Denim MWK43ZM/A", brandField: "Apple" }).accessory).toBe(true);
    expect(enrich({ title: "Apple iPhone Fine Woven Wallet with MagSafe Black", brandField: "Apple" }).accessory).toBe(true);
  });

  it("flags a brandless model-only case title by its leading brand", () => {
    expect(
      enrich({ title: "Uniq Hybrid iPhone 17/18 Pro Magsafe Heldro Air – Lucent Clear" }).accessory,
    ).toBe(true);
    expect(
      enrich({ title: "UNIQ HYBRID IPHONE 17/18 PRO MAX Magsafe HELDRO AIR – LUCENT CLEAR" }).accessory,
    ).toBe(true);
    expect(enrich({ title: "Anker iPhone 15 PowerCore Magnetic Battery" }).accessory).toBe(true);
    expect(
      enrich({
        title: "jaexest Replacement S Pen for Samsung Galaxy S25 Ultra, 4096 Pressure Levels",
        brandField: "Samsung",
      }).accessory,
    ).toBe(true);
  });

  it("does not flag a device that merely starts with an accessory brand", () => {
    expect(enrich({ title: "Anker Soundcore 3 Bluetooth Speaker" }).accessory).toBe(false);
    expect(enrich({ title: "Logitech MX Keys S" }).accessory).toBe(false);
    expect(enrich({ title: "Belkin iPhone 15 128 GB" }).accessory).toBe(false);
    expect(enrich({ title: "Apple iPhone 17 Pro 256 GB" }).accessory).toBe(false);
  });

  it("flags a model-only laptop or tablet case title", () => {
    expect(
      enrich({ title: "Torrii Opal for MacBook Air 13.6-inch(M5/M4/ M3/M2) Clear" }).accessory,
    ).toBe(true);
    expect(enrich({ title: "UAG Surface Pro 11 Metropolis SE" }).accessory).toBe(true);
    expect(enrich({ title: "UAG iPad Pro 11 inch Scout - Black" }).accessory).toBe(true);
  });

  it("keeps a laptop with a storage spec a device", () => {
    expect(enrich({ title: "Torrii MacBook Air 256 GB", brandField: "Torrii" }).accessory).toBe(false);
  });

  it("keeps a device bundle that starts with the device maker a device", () => {
    expect(
      enrich({
        title: "Sony PlayStation 5 (PS5) Console Slim - Digital Edition + Logitech Driving Force G29 Racing Wheel",
        brandField: "Logitech",
      }).accessory,
    ).toBe(false);
    expect(
      enrich({
        title: "Sony PS5 Slim Console Digital Fortnite Cobalt Star Voucher Bundle with Hero Gaming Chair",
        brandField: "Sony",
      }).accessory,
    ).toBe(false);
  });

  it("does not read an electrical switch as a console", () => {
    expect(enrich({ title: "Powerey 2 Gang 1 Way Grey Switch", brandField: "Powerey" }).accessory).toBe(false);
    expect(
      enrich({ title: "Belkin Charging Grip for Nintendo Switch 2", brandField: "Belkin" }).accessory,
    ).toBe(true);
  });

  it("keeps a device with a storage spec a device in an accessories aisle", () => {
    expect(
      enrich({
        title: "Samsung Galaxy A17 5G (Black, 6GB RAM, 128GB Storage)",
        sourceCategory: "mobiles-accessories",
      }).accessory,
    ).toBe(false);
    expect(
      enrich({
        title: "Apple iPhone 18 Pro Max 256 GB, Black + Apple iPhone MagSafe Case (Assorted)",
        brandField: "Apple",
        sourceCategory: "phones-cases-covers",
      }).accessory,
    ).toBe(false);
  });

  it("keeps a bundle that mentions an included case a device", () => {
    expect(
      enrich({
        title: "Bundle: 13-inch MacBook Air M5 + USB-C Hub + Bag",
        brandField: "Apple",
      }).accessory,
    ).toBe(false);
    expect(
      enrich({
        title: "Bundle: iPhone 18 Pro 256GB Silver + ESR Bundle",
        brandField: "ESR",
      }).accessory,
    ).toBe(false);
  });

  it("does not flag a covered chocolate in grocery", () => {
    expect(enrich({ title: "Covered Chocolate Bars", sourceCategory: "chocolate" }).accessory).toBe(false);
  });
});

describe("brand normalisation", () => {
  it("rejects a distributor used as the brand and takes the product brand", () => {
    const decision = resolveProductBrand({
      title: "Samsung 8 kg Washing Machine WW80T",
      brandField: "Al Andalus Trading Estab",
    });
    expect(decision).toEqual({ brand: "Samsung", source: "title" });
  });

  it("gives one spelling per brand", () => {
    expect(resolveProductBrand({ title: "SAMSUNG Galaxy S24", brandField: "SAMSUNG" }).brand).toBe(
      "Samsung",
    );
    expect(resolveProductBrand({ title: "SONY WH-1000XM6", brandField: "SONY" }).brand).toBe("Sony");
  });

  it("uses the GTIN manufacturer prefix when the title and field are silent", () => {
    const decision = resolveProductBrand({
      title: "Wireless Earbuds Pro",
      brandField: "Al Andalus Trading Estab",
      gtin: "8801643000000",
    });
    expect(decision).toEqual({ brand: "Samsung", source: "gtin_prefix" });
  });

  it("recognises a seller-looking brand field", () => {
    expect(isSellerBrand("Al Andalus Trading Estab")).toBe(true);
    expect(isSellerBrand("Blink", "Blink")).toBe(true);
    expect(isSellerBrand("Samsung")).toBe(false);
  });

  it("rejects an aisle word used as a brand", () => {
    expect(isSellerBrand("Telecom")).toBe(true);
    expect(isSellerBrand("Accessories")).toBe(true);
    expect(resolveProductBrand({ title: "Apple iPhone 15 128 GB", brandField: "Telecom" })).toEqual({
      brand: "Apple",
      source: "title",
    });
  });

  it("rejects a store label and a legal-entity suffix", () => {
    expect(isSellerBrand("Essentials")).toBe(true);
    expect(isSellerBrand("Fressko Pty Ltd")).toBe(true);
    expect(isSellerBrand("Astore Kuwait", "Astore")).toBe(true);
    expect(isSellerBrand("Pc")).toBe(true);
    expect(
      resolveProductBrand({ title: "Atacand 8 mg 28 tablets", brandField: "Essentials" }),
    ).toEqual({ brand: "Atacand", source: "title" });
  });

  it("rejects the supplier placeholder and takes the title's lead brand", () => {
    expect(isSellerBrand("Misc Cash Supplier")).toBe(true);
    expect(isSellerBrand("Suppliers")).toBe(true);
    expect(isSellerBrand("Office Supplies")).toBe(true);
    // A model name that merely contains the letters is not a seller word, and
    // a real brand ending in the singular "Supply" must survive the widening.
    expect(isSellerBrand("Miscellaneous")).toBe(false);
    expect(isSellerBrand("Herschel Supply")).toBe(false);
    expect(
      resolveProductBrand({
        title: "Amouage Purpose EDP For Unisex 100ml",
        brandField: "Misc Cash Supplier",
      }),
    ).toEqual({ brand: "Amouage", source: "title" });
    expect(
      resolveProductBrand({
        title: "Lalique White In Black EDP For Men 125ml",
        brandField: "Misc Cash Supplier",
      }),
    ).toEqual({ brand: "Lalique", source: "title" });
    // A title whose lead word describes the product keeps the brand null
    // rather than inventing one.
    expect(
      resolveProductBrand({
        title: "Rechargeable Lantern - MR-364",
        brandField: "Misc Cash Supplier",
      }),
    ).toEqual({ brand: null, source: "none" });
  });

  it("rejects a consignment or services field and takes the title's lead brand", () => {
    expect(isSellerBrand("Al Nahar Plus (Consignment)")).toBe(true);
    expect(isSellerBrand("B2B Services")).toBe(true);
    expect(isSellerBrand("Royal International-Credit")).toBe(true);
    expect(
      resolveProductBrand({
        title: "Momax 1-Power S.Pass 5000mAh Qi2 Magnetic Wireless Battery Pack",
        brandField: "Al Nahar Plus (Consignment)",
      }),
    ).toEqual({ brand: "Momax", source: "title" });
    expect(
      resolveProductBrand({
        title: "PanzerGlass® Fender Camera Protector - iPhone 18 Pro Max",
        brandField: "SMART INFOCOMM (Consignment )",
      }),
    ).toEqual({ brand: "PanzerGlass", source: "title" });
    expect(
      resolveProductBrand({
        title: "Naturehike Cloud Up 2 Tent",
        brandField: "Ningbo Naturehike Import & Export Co., Ltd.",
      }),
    ).toEqual({ brand: "Naturehike", source: "title" });
    expect(
      resolveProductBrand({
        title: "Premium Outdoor Foldable Chair",
        brandField: "Brands Hub (Consignment )",
      }),
    ).toEqual({ brand: null, source: "none" });
  });
});

describe("beauty and household title classes", () => {
  it("places sunscreen by its SPF claim", () => {
    expect(categoryFromTitle("Acm Medisun Spf50+ Mattifying Gel - 40 ml")).toBe("skincare");
    expect(categoryFromTitle("Amara Monthly Lovely Forever Lenses-Mirage")).toBe("beauty");
    expect(categoryFromTitle("Bigen Speedy Conditioning Color, 61 Dark Ash Blonde")).toBe("beauty");
  });

  it("keeps a camera lens out of beauty", () => {
    expect(categoryFromTitle("Canon Camera Lens 50 mm")).not.toBe("beauty");
  });

  it("places household goods a supermarket aisle would call grocery", () => {
    expect(categoryFromTitle("Chefline Borosilicate Glass Round Baking Dish 2.0 Litre")).toBe("kitchen-dining");
    expect(categoryFromTitle("Ac Delco ULTRA-MAX Alkaline Aaa Batteries - 4 Pieces")).toBe("electronics-accessories");
    expect(categoryFromTitle("Casio Scientific Calculator")).toBe("stationery-books");
    expect(categoryFromTitle("Coleman FastPitch Shelter")).toBe("home");
    expect(categoryFromTitle("Anker Solix C800X Portable Power Station 768Wh")).toBe("electronics-accessories");
  });
});

describe("shopper display title", () => {
  it("calms an ALL CAPS title and keeps the brand spelling", () => {
    expect(shopperTitle("SAMSUNG 8KG WASHING MACHINE WW80T SILVER", "Samsung")).toBe(
      "Samsung 8 kg Washing Machine WW80T Silver",
    );
  });

  it("removes a duplicated brand", () => {
    expect(shopperTitle("Samsung Samsung Galaxy S24 Ultra 256GB", "Samsung")).toBe(
      "Samsung Galaxy S24 Ultra 256 GB",
    );
    expect(shopperTitle("Baraka Dates Baraka Dates Rigid Khudri Mumtaz 800g", "Baraka Dates")).toBe(
      "Baraka Dates Rigid Khudri Mumtaz 800g",
    );
    expect(
      shopperTitle("Ahmad Tea Ahmad Tea Green Ahmad Tea Mint 2 g (100 Ahmad Tea Bags)", "Ahmad Tea"),
    ).toBe("Ahmad Tea Green Mint 2 g (100 Bags)");
  });

  it("drops SKU noise", () => {
    expect(shopperTitle("Samsung Galaxy S24 Ultra [SM-S928B/DS] 256GB", "Samsung")).toBe(
      "Samsung Galaxy S24 Ultra 256 GB",
    );
    expect(shopperTitle("Apple iPhone 15 (SKU: APL-15-128) 128 GB", "Apple")).toBe(
      "Apple iPhone 15 128 GB",
    );
  });

  it("leaves an already-clean title readable", () => {
    expect(shopperTitle("Apple iPhone 17 Pro 256 GB", "Apple")).toBe("Apple iPhone 17 Pro 256 GB");
  });
});

describe("live-sample regressions", () => {
  // Titles from the random catalog sample that the first rules revision got
  // wrong; each must land in the aisle a shopper expects.
  const cases: [string, string][] = [
    ["2.0MP Wi-Fi Panoramic Bulb Camera", "cameras"],
    ["طقم فنجان قهوة عربي لون ازرق فاتح بتصميم الدلة عدد 6 حبة", "kitchen-dining"],
    ["Aaron 100 Yard Clear Tape", "home"],
    ["Class Xpointer Pens 2+1 Pack", "stationery-books"],
    ["Gentlemen's Tonic Soothing Aftershave Balm 100 ml", "personal-care"],
    ["Glucophage Xr 750mg for Type 2 Diabetes 30 Tablets", "medicine"],
    ["Krups Coffee Grinder, 110Watt, GVX231 - Black and Silver", "kitchen-appliances"],
    ["LePRESSO Smooth Crema Blended Coffee Capsules - Pink Color", "drinks"],
    ["Magnetic Rubber Bracelet (6 Pieces)", "watches-jewellery"],
    ["Optimal Narrow Neck Feeding Bottle 140 ml", "pharmacy"],
    ["Pampers Ultimate Comfort Taped Diapers, Size 4, Mega Pack", "mother-baby"],
    ["Porodo LifeStyle Neck and Back Massager - Dark Grey", "personal-care"],
    ["سكرية مع ملعقة - أخضر", "kitchen-dining"],
    ["Skid Fusion School Bus Play Tent, 668-75", "toys-games"],
    ["Slim Fit Suspender Set With girls' Shorts 3-4", "fashion-kids"],
    ["Terminator 2 Way 3 m Universal Power Extension – White", "electronics-accessories"],
    ["Xiaomi Air Fryer 6.5L BHR084KGB White", "air-fryers"],
    ["Master Kettle Cooked Sea Salt Potato Chips 76g", "snacks"],
  ];
  it.each(cases)("places %s", (title, expected) => {
    expect(categoryFromTitle(title)).toBe(expected);
  });

  it("keeps a broad aisle bucket out of a specific title", () => {
    expect(
      enrich({
        title: "Xiaomi Air Fryer 6.5L BHR084KGB White",
        brandField: "Xiaomi",
        retailerSlug: "taw9eel",
        sourceCategory: "grocery",
      }).category,
    ).toBe("air-fryers");
  });
});

describe("reviewer sample classes", () => {
  it("places supplements, syrups and creams by what they are", () => {
    expect(categoryFromTitle("Dr.Gummy Kids Iron 60 Gummies-Strawberry")).toBe("vitamins-supplements");
    expect(categoryFromTitle("Monin Lemon Glasco Syrup")).toBe("pantry");
    expect(categoryFromTitle("Korff Collagen Age Filler Facecream 50 ml")).toBe("beauty");
    expect(categoryFromTitle("Essence Eid Beauty Calendar")).toBe("beauty");
  });

  it("keeps household linen, mops and remote-control toys in Home", () => {
    expect(categoryFromTitle("Smart Klean Pva Mop AD1000")).toBe("household");
    expect(categoryFromTitle("Homewell Napkin Set, 4 PC, 40 x 40 cm, Olive Green")).toBe("kitchen-dining");
    expect(categoryFromTitle("Somer Field King Fitted Sheet, 200 x 200+30 cm")).toBe("bedding-bath");
    expect(categoryFromTitle("Skid Fusion Remote Controlled 1:12 5512-13")).toBe("toys-games");
    expect(categoryFromTitle("Passage Vi Room & linen Spray 400 ML")).toBe("home");
    expect(categoryFromTitle("Green Pitted Olives 300 g")).toBe("grocery");
  });

  it("keeps IT companions in Phones and monitors in Gaming", () => {
    expect(categoryFromTitle("Sandisk Ultra Dual Drive Go USB 64 GB Flash Drive")).toBe("phones");
    expect(categoryFromTitle("Smartix Premium 3 in 1 Hub (USB-C)")).toBe("phones");
    expect(categoryFromTitle("Kuwes Cable C13 to Uk 3 Pin Plug")).toBe("phones");
    expect(categoryFromTitle("J5create JCD543P USB-C Triple Display Docking Station")).toBe("phones");
    expect(categoryFromTitle('BenQ GW2790 Monitor -27" FHD')).toBe("gaming");
    expect(categoryFromTitle("Huawei Matepad Mini Tablet 8.8 256 GB")).toBe("tablets");
  });

  it("does not call a gift card a game", () => {
    expect(
      enrich({
        title: "Namshi Gift Card 200 Sar",
        retailerSlug: "namshi",
        sourceCategory: "digital-gift-cards",
      }).category,
    ).toBe("gift-cards");
    expect(
      enrich({
        title: "PlayStation Network Card 100$",
        retailerSlug: "xcite",
        sourceCategory: "digital-gift-cards",
      }).category,
    ).toBe("gift-cards");
  });

  it("keeps a smart watch in Electronics whatever the title says", () => {
    const cases: [string, string | null, string | null][] = [
      ["Xiaomi Watch S3", "boutiqaat", "smart-watches"],
      ["Honor Choice Watch 2 Pro White", "best", "telecom"],
      ["Samsung Galaxy Watch8 Classic - AMOLED / 64GB / 46mm / 4G", "wibi", "smart-watches"],
      ["Smartix Premium Crossfit Diva", "wibi", "smart-watches"],
      ["Huawei Band 11 Pro", "xcite", "smart-wearables"],
    ];
    for (const [title, retailer, path] of cases) {
      const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory: path, brandField: null, gtin: null });
      expect([title, result.category]).toEqual([title, "watches"]);
    }
    // An analogue watch and a watch case are not devices.
    expect(
      enrich({ title: "Casio Enticer Analogue Watch", retailerSlug: "xcite", sourceCategory: "watches" }).category,
    ).toBe("watches-jewellery");
    expect(
      enrich({ title: "Araree Case for Watch GT6", retailerSlug: "wibi", sourceCategory: "watch-cases" }).category,
    ).toBe("watches-jewellery");
  });

  it("lets a device title beat an accessory shelf, and files gift cards", () => {
    expect(
      enrich({ title: "Sony PlayStation PS5 Slim", retailerSlug: "boutiqaat", sourceCategory: "sunglasses" }).category,
    ).toBe("gaming");
    expect(
      enrich({ title: "PS5 Slim Console Digital Fortnite + Gift Card", retailerSlug: "noon-kw", sourceCategory: "video-games" }).category,
    ).toBe("gaming");
    expect(
      enrich({ title: "Gift Card KWD 10", retailerSlug: "boutiqaat", sourceCategory: "gift-cards" }).category,
    ).toBe("gift-cards");
    expect(
      enrich({ title: "Xbox Gift Card 15 KWD", retailerSlug: "noon-kw", sourceCategory: "video-games" }).category,
    ).toBe("gift-cards");
  });

  it("keeps a monitor in one category and a frother out of groceries", () => {
    // The same Legion model from two stores must read as one category.
    expect(
      enrich({ title: "Lenovo Legion 27-1R 27\" FHD Monitor", retailerSlug: "taw9eel", sourceCategory: "monitors-and-projectors" }).category,
    ).toBe("gaming");
    expect(
      enrich({ title: "Lenovo Legion 27-1r Monitor - 27\" FHD / 0.5ms / 280Hz", retailerSlug: "wibi", sourceCategory: "monitors-projectors-gaming-monitors" }).category,
    ).toBe("gaming");
    // A medical monitor and a monitor stand are not displays.
    expect(
      enrich({ title: "Omron BP Monitor HEM-7121", retailerSlug: "pharmazone", sourceCategory: "blood-pressure" }).category,
    ).toBe("medical-devices");
    expect(
      enrich({ title: "Adjustable Monitor Stand", retailerSlug: "xcite", sourceCategory: "monitors-and-projectors" }).category,
    ).toBe("electronics-accessories");
    // A milk frother beside the milk aisle is still a kitchen appliance.
    expect(
      enrich({ title: "Philips Baristina Milk Frother, BAR311/60 - Black", retailerSlug: "wibi", sourceCategory: "appliances-kitchen-milk-frothers" }).category,
    ).toBe("kitchen-appliances");
    expect(
      enrich({ title: "Xavax Milk Frother - Black", retailerSlug: "xcite", sourceCategory: "coffee-accessories" }).category,
    ).toBe("kitchen-appliances");
    // "Monitor" as an adjective or an accessory is not a display.
    expect(
      enrich({ title: "Marshall Monitor III ANC Headphones - Cream", retailerSlug: null, sourceCategory: null }).category,
    ).toBe("headphones");
    expect(
      enrich({ title: "Samsung Galaxy Ring Fitness Monitor Sleep Tracker AI Smart Ring Size 7", retailerSlug: "noon-kw", sourceCategory: "samsung" }).category,
    ).toBe("watches-jewellery");
    expect(
      enrich({ title: "Ugreen 4K Displayport to HDMI Cable for HDTV Monitor Projector Computer, 2M", retailerSlug: null, sourceCategory: null }).category,
    ).not.toBe("gaming");
  });

  it("classifies the no-path long tail: game titles, subscriptions, trees, seafood", () => {
    const cases: [string, string | null, string | null, string][] = [
      ["Call of Duty: Black Ops 6 (International Version) - playstation_5_ps5", null, null, "gaming"],
      ["Sony Horizon Zero Dawn Remastered - playstation_5_ps5", null, null, "gaming"],
      ["Storytel 3 Months Subscription GCC - Delivered by Whatsapp & Email", "xcite", "other", "gift-cards"],
      ["RED BULL RECHARGE CARD 115 SAR 7044", "xcite", "other", "gift-cards"],
      ["Feeric Blooming Fir Tree 240 cm (8 ft) Green", null, null, "home-decor"],
      ["Seara Breaded Shrimps Zingzo", null, null, "fresh"],
    ];
    for (const [title, retailer, path, expected] of cases) {
      expect([title, enrich({ title, retailerSlug: retailer, sourceCategory: path }).category]).toEqual([title, expected]);
    }
  });

  it("flags hubs, cables and a watch case as accessories", () => {
    expect(isAccessoryForCategory("Smartix Premium 3 in 1 Hub (USB-C)", "phones")).toBe(true);
    expect(isAccessoryForCategory("Kuwes Cable C13 to Uk 3 Pin Plug", "phones")).toBe(true);
    expect(isAccessoryForCategory("Araree Fit Case for Watch GT6 41", "watches")).toBe(true);
    expect(
      isAccessoryForCategory("J5create JCD543P USB-C Triple Display Docking Station", "phones"),
    ).toBe(true);
  });

  it("takes the manufacturer for an accessory and names pharma brands", () => {
    expect(
      resolveProductBrand({
        title: "ESR iPhone 15 Screen Protector for Apple iPhone 15",
        brandField: "ESR",
      }),
    ).toEqual({ brand: "ESR", source: "retailer_field" });
    expect(
      resolveProductBrand({ title: "Atacand 16Mg Anti-hypertension 28 Tablets", brandField: "Essentials" }).brand,
    ).toBe("Atacand");
    expect(
      resolveProductBrand({ title: "Dr.Gummy Kids Iron 60 Gummies-Strawberry" }).brand,
    ).toBe("Dr.Gummy");
  });

  it("collapses a repeated SKU token", () => {
    expect(shopperTitle("Kendall & Kylie Crop Top - 8B-AP05318 8B-AP05318", null)).toBe(
      "Kendall & Kylie Crop Top - 8B-AP05318",
    );
    expect(shopperTitle("5 Pocket Shorts - 19627-0086 19627-0086", null)).toBe(
      "5 Pocket Shorts - 19627-0086",
    );
  });

  it("places the fresh-sample long tail", () => {
    expect(categoryFromTitle("Amco Precision Screwdriver Set - 6 Pcs")).toBe("tools-diy");
    expect(categoryFromTitle("HP 37 Original Ink Cartridge Tri-Color - 7FP44AE")).toBe("electronics-accessories");
    expect(categoryFromTitle("Aushadhi Pitnil Herbal Antacid Syrup 200 ml")).toBe("medicine");
    expect(categoryFromTitle("S-26 Goat Milk Growing Up Formula Stage 3 (1-3 Years)")).toBe("pharmacy");
    expect(categoryFromTitle("Tynor knee Cap Open Patella (Single) - D07")).toBe("pharmacy");
    expect(categoryFromTitle("Tiger Stainless Steel Handy Jug, 1.2L - Blue")).toBe("kitchen-dining");
    expect(categoryFromTitle("Mima Gardens Light Kashkaval Cheese 350 g")).toBe("fresh");
    expect(categoryFromTitle("Volvic Sport Cap Mineral Water 12 x 750 ML")).toBe("drinks");
  });

  it("flags a card reader, a keyboard and a console screen protector", () => {
    expect(isAccessoryForCategory("Transcend RDF9 Card Reader USB A", "phones")).toBe(true);
    expect(isAccessoryForCategory("Apple Magic Keyboard for iPad Pro 11inch (M4)", "laptops")).toBe(true);
    expect(
      enrich({
        title: "Transnovo Anti-Blue Light Screen Protector (2-Pack)",
        retailerSlug: "zayoom",
        sourceCategory: "nintendo-switch-accessories-new",
      }),
    ).toMatchObject({ category: "gaming", accessory: true });
  });

  it("places the second-review long tail", () => {
    expect(categoryFromTitle("IBRIT Pro Plus Wireless Earbuds")).toBe("headphones");
    expect(categoryFromTitle("Anker Soundcore Life U2i - Black")).toBe("headphones");
    expect(categoryFromTitle("Ibrit Wireless Sports Neckband")).toBe("headphones");
    expect(categoryFromTitle("Opaque Tights (2 pcs) - Black")).toBe("fashion-women");
    expect(categoryFromTitle("Bahar Dishwashing Liquid Max Power")).toBe("household");
    expect(categoryFromTitle("Dettol Anti-Bacterial Cleaner Pine Scent")).toBe("household");
    expect(categoryFromTitle("Galaxy Minstrels Milk Chocolate Mini Eggs 80g")).toBe("snacks");
    expect(categoryFromTitle("Samsung Galaxy S24 Ultra")).toBe("phones");
    expect(categoryFromTitle("Taj Mahal Saffron Plastic Box 2 g")).toBe("pantry");
    expect(
      isAccessoryForCategory("PanzerGlass Hoops Camera Lens Protector For Fold 8 Ultra", "phones"),
    ).toBe(true);
  });

  it("keeps a chocolate brand Galaxy out of Phones", () => {
    expect(
      enrich({
        title: "Galaxy Minstrels Milk Chocolate Mini Eggs 80g",
        brandField: "Galaxy",
        retailerSlug: "lulu",
        sourceCategory: "chocolate-candy",
      }).category,
    ).toBe("snacks");
  });

  it("places the third-review long tail", () => {
    expect(categoryFromTitle("Bingo Pro Max Dishwashers 60 Capsules")).toBe("home");
    expect(
      categoryFromTitle("Corsair iCUE Link QX140 RGB 140 mm Pwm Case Fan Starter Kit With iCUE Link System Hub"),
    ).toBe("gaming");
    expect(categoryFromTitle("Dr. Marcus Pump Spray Car Freshener")).toBe("home-decor");
    expect(categoryFromTitle("Fresh Balsam")).toBe("home");
    expect(categoryFromTitle("Golf Set of 2 Men's Boxer White")).toBe("fashion-men");
    expect(categoryFromTitle("Korkmaz Browni 28 cm Granite Frypan, A2919")).toBe("kitchen-dining");
    expect(categoryFromTitle("McVitie's The Original Digestive Biscuits 400g")).toBe("snacks");
    expect(categoryFromTitle("Septona Alcohol Antibacterial Wipes (2 x 15 Wipes)")).toBe("household");
    expect(
      enrich({
        title: "Essie Quick Drying Drops 13.5 ML",
        brandField: "Essie",
        retailerSlug: "lulu",
        sourceCategory: "al-nasaem",
      }).category,
    ).toBe("beauty");
    expect(
      enrich({
        title: "Wella Soft Color Kit 40 Medium Brown",
        retailerSlug: "lulu",
        sourceCategory: "hair-colorants",
      }).category,
    ).toBe("beauty");
    expect(
      enrich({
        title: "Whiskas Indoor Formula Dry Cat Food",
        retailerSlug: "taw9eel",
        sourceCategory: "cat-food",
      }).category,
    ).toBe("pets");
  });

  it("places the fourth-review long tail", () => {
    expect(categoryFromTitle("Adjustable Water Bottle Holder Strap for Stanley 40oz")).toBe("kitchen-dining");
    expect(categoryFromTitle("Arcopal Lanciar Long Water Glasses Set Of 6 Pcs")).toBe("home");
    expect(categoryFromTitle("Lustrous Earrings 103")).toBe("watches-jewellery");
    expect(categoryFromTitle("Make-Up Remover Wipes Travel Size")).toBe("beauty");
    expect(categoryFromTitle("Philips 7-in-1 Multi Grooming Kit MG3920/15")).toBe("beauty");
    expect(categoryFromTitle("Sanita Bambi Baby Pants 4 Large From 8 to 14 KG")).toBe("pharmacy");
    expect(categoryFromTitle("Staedtler Noris Glue Stick, 20g x 3 pcs")).toBe("stationery-books");
    expect(categoryFromTitle("Tefal Tempo Flame Kebbe Oven Dish, 30 cm")).toBe("kitchen-dining");
    expect(categoryFromTitle("Sundus Asma Allah Al Hosna Speaker")).toBe("audio");
    expect(categoryFromTitle("Waterpik Classic High-Pressure Jet Tip")).toBe("beauty");
    expect(isAccessoryForCategory("Powerey 4 Way Privacy Glass For iPhone 16 Pro", "phones")).toBe(true);
    expect(isAccessoryForCategory("Privacy Filter For Notebook And LCD Monitors", "gaming")).toBe(true);
    expect(isAccessoryForCategory("AndaSeat Stealth Ii A6D Ergonomic Single Monitor Arm", "gaming")).toBe(true);
    expect(
      enrich({ title: "Beeztees Cotton Rope Perch Small", retailerSlug: "taw9eel", sourceCategory: "birds-fish" }).category,
    ).toBe("pets");
    expect(
      enrich({ title: "Classic Black Slip-Ons -10008356", retailerSlug: "toms", sourceCategory: "slip-ons" }).category,
    ).toBe("shoes");
    expect(
      enrich({ title: "GoPro Macro Lens Mod for Hero 13 - Black", retailerSlug: "taw9eel", sourceCategory: "cameras-accessories" }).category,
    ).toBe("cameras");
    expect(
      enrich({
        title: "Booby Tape Skin Anti-Wrinkle Silicone Chest Pad 1 Piece",
        retailerSlug: "taw9eel",
        sourceCategory: "hair-skin-care",
      }).category,
    ).toBe("skincare");
  });

  it("places the fifth-review long tail", () => {
    expect(categoryFromTitle("Aptamil Lactose Free Milk Formula From 0-6 Months 400 g")).toBe("pharmacy");
    expect(categoryFromTitle("Ava Geranium Water 250 ML")).toBe("beauty");
    expect(categoryFromTitle("Hourglass Ambient Lighting Edit - Flushed Edit")).toBe("beauty");
    expect(categoryFromTitle("Inglot Lab Micellar Water - Multi Lab Micellar Water")).toBe("skincare");
    expect(categoryFromTitle("Kiddicare Size 4 Toddler Ultra Dry 30 Nappy Pants 10-14kg")).toBe("pharmacy");
    expect(
      categoryFromTitle("Powerology Solar Power Bank with Fm Radio Speaker and Lights - 16000 mah"),
    ).toBe("phones");
    expect(
      categoryFromTitle("Purina Fancy Feast Grilled Chicken Feast In Gravy Cat Food 6 x 85 g"),
    ).toBe("pets");
    expect(
      categoryFromTitle("Qaadu Soothing Baby Massage Oil With Essential Oils Grapeseed Oil Shea Butter"),
    ).toBe("mother-baby");
    expect(
      categoryFromTitle("Vatika Naturals Hair Fall Control Styling Hair Cream Ghergir Cactus & Olive"),
    ).toBe("hair");
    expect(categoryFromTitle("Swiss Military Strap for Rhine 3 Smart Band, Blue")).toBe("watches");
    expect(enrich({ title: "Champagne Toast", retailerSlug: "bath-body-works" }).category).toBe("other");
    expect(
      isAccessoryForCategory("Samsung Galaxy Watch 9 Sport Band, (S/M), ET-SNL34SGEGWW", "watches"),
    ).toBe(true);
    expect(
      isAccessoryForCategory("Apple Watch Series 12, 42 mm, GPS, Sport Band", "watches"),
    ).toBe(false);
  });

  it("places the sixth-review long tail", () => {
    expect(categoryFromTitle("Chanel Chance Eau Vive Hair Mist For Her 35 ML")).toBe("hair");
    expect(categoryFromTitle("Chef Seasons Pasta Spice Blend Tomato with Grinder 150 g")).toBe("pantry");
    expect(
      categoryFromTitle("Kosas Revealer Concealer - Tone 06 O - Medium+ With Olive Undertones"),
    ).toBe("makeup");
    expect(categoryFromTitle("Kingston 2 TB External SSD Portable Drive SXS1000R/2TB Red")).toBe("phones");
    expect(categoryFromTitle("Skid Fusion Soft Bullet Gun Set, 111-15A")).toBe("toys-games");
    expect(
      enrich({
        title: "Zwilling Bbq Digital Thermometer, ZG-1026-120 - Black",
        retailerSlug: "lulu",
        sourceCategory: "kitchen",
      }).category,
    ).toBe("kitchen-dining");
    expect(isAccessoryForCategory("Kingston 2 TB External SSD Portable Drive", "phones")).toBe(true);
    expect(isAccessoryForCategory("Projector Mount, Universal, Black", "tv")).toBe(true);
    expect(
      isAccessoryForCategory("PanzerGlass Bundle Protection 3 in 1 For iPhone 17 Pro Max", "phones"),
    ).toBe(true);
    expect(
      isAccessoryForCategory("Bundle: 13-inch MacBook Air + USB-C Hub + Bag", "laptops"),
    ).toBe(false);
    expect(
      resolveProductBrand({ title: "Gerber Organic Apple Banana Blueberry Puree", brandField: "Gerber" }),
    ).toEqual({ brand: "Gerber", source: "retailer_field" });
    expect(
      resolveProductBrand({ title: "Natureland Organic Apple Blueberry & Strawberry Puree", brandField: "Natureland" }),
    ).toEqual({ brand: "Natureland", source: "retailer_field" });
    expect(shopperTitle("Long Sleeve Fur Hoodie Jacket - Navy - Bp M8343 Bp M8343", null)).toBe(
      "Long Sleeve Fur Hoodie Jacket - Navy - Bp M8343",
    );
  });

  it("places the seventh-review long tail", () => {
    expect(
      categoryFromTitle("Babyliss Hair Dryer with Diffuser With Fast-Protect Drying, 2100 w"),
    ).toBe("appliances");
    expect(categoryFromTitle("Water Jet Steam Mop")).toBe("household");
    expect(categoryFromTitle("Energizer Vision Head Light")).toBe("home");
    expect(categoryFromTitle("Vileda Extra Soft Ironing Board Cover, 125 x 46 cm")).toBe("home");
    expect(categoryFromTitle("Refy Tinted Lip Gloss")).toBe("makeup");
    expect(categoryFromTitle("Olaplex No.7 Bond Oil")).toBe("beauty");
    expect(categoryFromTitle("Sinarline Register Book A4 2QR")).toBe("stationery-books");
    expect(categoryFromTitle("Maxiplus Syrup 100 ML")).toBe("medicine");
    expect(
      categoryFromTitle("Johnson's Vita-Rich Revitalizing Body Wash With Aloe Vera & Vitamin E"),
    ).toBe("personal-care");
    expect(categoryFromTitle("J5create JDSH814 8K HDMI 2.1 4-Way Splitter")).toBe("tv");
    expect(isAccessoryForCategory("J5create JDSH814 8K HDMI 2.1 4-Way Splitter", "tv")).toBe(true);
    expect(
      enrich({
        title: "Felix As Good As It Looks Sardine in Jelly Adult",
        retailerSlug: "sultan-center",
        sourceCategory: "cat-food",
      }).category,
    ).toBe("pets");
    expect(
      enrich({
        title: "Whiskas Bites Chicken In Sauce",
        retailerSlug: "sultan-center",
        sourceCategory: "cat-food",
      }).category,
    ).toBe("pets");
    expect(
      isAccessoryForCategory(
        "Apple iPhone 18 Pro Max 512 GB + iPhone 18 Pro Max Silicone MagSafe Case",
        "phones",
      ),
    ).toBe(false);
    expect(
      isAccessoryForCategory("PanzerGlass Bundle Protection 3 in 1 For iPhone 17 Pro Max", "phones"),
    ).toBe(true);
  });

  it("places the eighth-review long tail", () => {
    expect(categoryFromTitle("Babyliss Hair Straightner, ST251PSDE")).toBe("appliances");
    expect(categoryFromTitle("Cathejell Lidocaine C Sterile Lubricant Gel 12.5Gm")).toBe("medicine");
    expect(
      categoryFromTitle(
        "Corsair iCUE SP140 RGB Elite Performance Pwm Fan Dual Fan Kit With Lighting Node Core",
      ),
    ).toBe("gaming");
    expect(
      categoryFromTitle("Dr.Brown's Super Soft Bandana Bib With Snap On Teether Whales"),
    ).toBe("mother-baby");
    expect(categoryFromTitle("Future Cursive Writing Book Assorted")).toBe("stationery-books");
    expect(categoryFromTitle("Kistenmacher Domestic Cable Reel 10M")).toBe("home");
    expect(categoryFromTitle("Layla F106 Blush & Highlighter")).toBe("makeup");
    expect(
      categoryFromTitle("Nana Goodnight Maxi Thick Extra Long Sanitary Pads with Wings 45 pcs"),
    ).toBe("personal-care");
    expect(categoryFromTitle("Printed Pocket Padded Rucksack - Grey 796736-CATH")).toBe("bags");
    expect(categoryFromTitle("سكرية مع حامل لملاعق الشاي - رمادي/أسود")).toBe("kitchen-dining");
    expect(
      categoryFromTitle("دولكة زجاجية للماء والعصائر من الزجاج مع غطاء ومصفاة"),
    ).toBe("home");
    expect(categoryFromTitle("Yasmin Farms Stirred Yoghurt With Pear Caramel Cup")).toBe("fresh");
    expect(
      isAccessoryForCategory(
        "Ravpower Bundle 2X 4-IN-1 Gan 25 w Travel Adapter RP-PC1092",
        "phones",
      ),
    ).toBe(true);
    expect(
      isAccessoryForCategory("Bundle: 13-inch MacBook Air + USB-C Hub + Bag", "laptops"),
    ).toBe(false);
  });

  it("places the ninth-review long tail", () => {
    expect(categoryFromTitle("Apple Wrist Strap - Black")).toBe("watches");
    expect(categoryFromTitle("Danny Home Glass Storage Jar, 12 cm, CB-62")).toBe("storage");
    expect(
      categoryFromTitle("Elgato Stream Deck + LCD Keys, for Gaming Laptop/Gaming Desktop Computer"),
    ).toBe("gaming");
    expect(categoryFromTitle("Johnsons Baby Powder 400+200g")).toBe("personal-care");
    expect(categoryFromTitle("Maggi Air Fryer Garlic & Herbs Seasoning Mix")).toBe("pantry");
    expect(categoryFromTitle("Oxi Abaya Shampoo Automatic Laundry Detergent Gel 3 kg")).toBe("household");
    expect(
      categoryFromTitle("Papco Clear Round Microwave Containers with Lids 32 Oz 2 x 5 Pcs"),
    ).toBe("home");
    expect(
      enrich({
        title: "Nikon AF-S Dx Nikkor 55-200mmVR Lens",
        retailerSlug: "taw9eel",
        sourceCategory: "photography",
      }).category,
    ).toBe("cameras");
    expect(
      enrich({
        title: "Corsair iCUE SP140 RGB Elite Performance 140 mm Fan",
        retailerSlug: "wibi",
        sourceCategory: "accessories-cooling-fans-gaming-zone",
      }).category,
    ).toBe("gaming");
    expect(
      enrich({
        title: "Gerber Organic for Baby Mango Peach Chickpeas Smash 110 g",
        brandField: "Gerber",
        retailerSlug: "taw9eel",
      }).category,
    ).toBe("pharmacy");
    expect(
      isAccessoryForCategory("Orca Aluminium TV Cart - Fits Sizes 37-inch to 86-inch", "tv"),
    ).toBe(true);
    expect(isAccessoryForCategory("Apple Wrist Strap - Black", "watches")).toBe(true);
  });
});

describe("enrichItem", () => {
  it("combines the source path, the accessory flag and the brand decision", () => {
    const result = enrichItem({
      title: "SAMSUNG Galaxy S24 Ultra Case Cover",
      brandField: "Al Andalus Trading Estab",
      retailerSlug: "blink",
      sourceCategory: "mobile-phones",
    });
    expect(result.category).toBe("phones");
    expect(result.categorySource).toBe("title_rule");
    expect(result.accessory).toBe(true);
    expect(result.brand).toBe("Samsung");
    expect(result.displayTitle).toBe("Samsung Galaxy S24 Ultra Case Cover");
  });
});

describe("the board's named classification misses (2026-12-09)", () => {
  it("routes a body-care store's candle scent to Home decor, not Grocery", () => {
    const result = enrich({
      title: "Cinnamon Caramel Swirl 3-Wick Candle",
      retailerSlug: "bath-body-works",
      sourceCategory: "home-fragrance",
    });
    expect(result.category).toBe("home-decor");
    expect(departmentOf(result.category)).toBe("home-furniture");
    // A store whose whole tree is one department keeps it even when the leaf
    // is a promotion bucket and the title says "Cinnamon".
    const promo = enrich({
      title: "Cinnamon Caramel Swirl",
      retailerSlug: "bath-body-works",
      sourceCategory: "promotions-new-arrivals",
    });
    expect(departmentOf(promo.category)).toBe("beauty-care");
  });

  it("keeps an electronics store's cable in Electronics", () => {
    const result = enrich({
      title: "AudioQuest Cinnamon HDMI Cable 1.5m",
      retailerSlug: "xcite",
      sourceCategory: "home-theater-system-tvs-home-theaters-projectors-home-cinema",
    });
    expect(departmentOf(result.category)).toBe("electronics");
  });

  it("keeps a bookstore's accessory in Electronics and its books in Toys", () => {
    const tag = enrich({ title: "Apple AirTag", retailerSlug: "jarir-kw", sourceCategory: "accessories" });
    expect(departmentOf(tag.category)).toBe("electronics");
    const book = enrich({ title: "Arabic Books - Novel", retailerSlug: "jarir-kw", sourceCategory: "arabic-books" });
    expect(departmentOf(book.category)).toBe("toys");
    expect(book.category).toBe("stationery-books");
  });

  it("keeps a PC case in Electronics, not Grocery", () => {
    const result = enrich({
      title: "HYTE Y70 Milky Edition Taro Milk PC Case",
      retailerSlug: "wibi",
      sourceCategory: "cases",
    });
    expect(departmentOf(result.category)).toBe("electronics");
  });

  it("keeps a perfume store's Cool Water in Beauty", () => {
    const result = enrich({
      title: "Cool Water Eau de Toilette 125 ml",
      retailerSlug: "boutiqaat",
      sourceCategory: "perfumes",
    });
    expect(departmentOf(result.category)).toBe("beauty-care");
    expect(result.category).toBe("fragrance");
  });

  it("routes pet food to Toys, kids & more", () => {
    const result = enrich({
      title: "Whiskas Cat Food Tuna 400 g",
      retailerSlug: "ace-hardware",
      sourceCategory: "pet-food",
    });
    expect(departmentOf(result.category)).toBe("toys");
    expect(result.category).toBe("pets");
  });

  it("routes an air conditioner to Electronics cooling", () => {
    const result = enrich({
      title: "LG Split AC 18000 BTU Inverter",
      retailerSlug: "xcite",
      sourceCategory: "air-conditioners",
    });
    expect(departmentOf(result.category)).toBe("electronics");
    expect(result.category).toBe("cooling");
  });

  it("routes washing powder and washing-up liquid to Grocery household", () => {
    const powder = enrich({
      title: "Ariel Washing Powder 3kg",
      retailerSlug: "lulu",
      sourceCategory: "household-laundry-washing-powder",
    });
    expect(powder.category).toBe("household");
    expect(departmentOf(powder.category)).toBe("groceries");
    const up = enrich({
      title: "Fairy Washing Up Liquid 500 ml",
      retailerSlug: "lulu",
      sourceCategory: "dishwashing-washing-up",
    });
    expect(up.category).toBe("household");
  });

  it("keeps a dishwasher out of the washing machines", () => {
    const result = enrich({ title: "غسالة صحون بوش 12 مكان" });
    expect(result.category).toBe("appliances");
  });

  it("places the Arabic phone, charger, case and earphone words", () => {
    expect(enrich({ title: "شاحن ايفون 20 واط" }).category).toBe("phones");
    expect(enrich({ title: "كفر ايفون 15 برو" }).category).toBe("phones");
    expect(enrich({ title: "سماعة ابل ايربودز برو" }).category).toBe("headphones");
  });

  it("routes AIVI's breadcrumb to Fashion and its subcategory", () => {
    const sandals = enrich({
      title: "Strappy Sandals",
      retailerSlug: "aivi",
      sourceCategory: "women-shoes-sandals",
    });
    expect(departmentOf(sandals.category)).toBe("fashion");
    expect(sandals.category).toBe("shoes");
    const dress = enrich({
      title: "Floral Midi Dress",
      retailerSlug: "aivi",
      sourceCategory: "women-clothing-dresses",
    });
    expect(dress.category).toBe("fashion-women");
  });
});

describe("REEA-1874 — the matching review's classification findings", () => {
  it("M4: a washing path is laundry, not a washing machine", () => {
    expect(enrich({ title: "Ariel Washing Powder 3kg", retailerSlug: "lulu", sourceCategory: "household/laundry/washing-powder" }).category).toBe("household");
    expect(enrich({ title: "Persil Washing Liquid", retailerSlug: "sultan-center", sourceCategory: "household-laundry-washing-liquid" }).category).toBe("household");
    expect(enrich({ title: "Fairy Washing Up Liquid", retailerSlug: "lulu", sourceCategory: "dishwashing-washing-up" }).category).toBe("household");
    expect(enrich({ title: "Car Shampoo", retailerSlug: "lulu", sourceCategory: "car-care/car-washing" }).category).not.toBe("washing-machines");
  });

  it("M5: AC titles land in Electronics cooling", () => {
    for (const title of [
      "Gree Split AC 18000 BTU",
      "Samsung Wind-Free AC 24000 BTU Inverter",
      "LG Window AC 2 Ton with Remote Control",
      "مكيف سبليت جري 18000 وحدة",
    ]) {
      expect(enrich({ title }).category).toBe("cooling");
    }
    expect(enrich({ title: "LG Window AC 2 Ton with Remote Control", retailerSlug: "xcite", sourceCategory: "home-appliances/air-conditioners" }).category).toBe("cooling");
  });

  it("M5: washer fluid, a window washer robot and a dishwasher are not laundry machines", () => {
    expect(enrich({ title: "Car Washer Fluid" }).category).not.toBe("washing-machines");
    expect(enrich({ title: "Window Washer Robot" }).category).not.toBe("washing-machines");
    expect(enrich({ title: "Washer Fluid 5L" }).category).not.toBe("washing-machines");
    expect(enrich({ title: "غسالة صحون بوش" }).category).toBe("appliances");
  });

  it("M5: Arabic phone, charger and case titles are Phones (and accessories)", () => {
    for (const title of ["شاحن ايفون", "كفر ايفون 15"]) {
      const result = enrich({ title });
      expect(result.category).toBe("phones");
      expect(result.accessory).toBe(true);
    }
    expect(enrich({ title: "سماعة ابل ايربودز" }).category).toBe("headphones");
  });

  it("M5: kettle chips are a snack, not an appliance", () => {
    expect(enrich({ title: "Kettle Chips Sea Salt" }).category).toBe("snacks");
  });

  it("L3: device consumables and a standalone watch band are accessories", () => {
    expect(isAccessoryForCategory("Apple Watch Sport Band 45mm", "watches")).toBe(true);
    expect(isAccessoryForCategory("Air Fryer Liners Paper 100 pcs", "air-fryers")).toBe(true);
    expect(isAccessoryForCategory("Air Fryer Silicone Pot", "air-fryers")).toBe(true);
    expect(isAccessoryForCategory("Refrigerator Deodorizer", "refrigerators")).toBe(true);
    expect(isAccessoryForCategory("Fridge Organizer Bins", "refrigerators")).toBe(true);
    expect(isAccessoryForCategory("Washing Machine Cleaner Tablets", "washing-machines")).toBe(true);
    expect(isAccessoryForCategory("Air Conditioner Cleaner Spray", "appliances")).toBe(true);
    // A vacuum cleaner is the appliance itself, not a cleaner for one.
    expect(isAccessoryForCategory("Sia Car Vacuum 18kpa", "appliances")).toBe(false);
  });

  it("L5: diapers have one aisle", () => {
    expect(enrich({ title: "Pampers Baby Dry Size 4" }).category).toBe("pharmacy");
    expect(enrich({ title: "Pampers Diapers" }).category).toBe("mother-baby");
    expect(categoryFromBrand("Huggies")).toBe("pharmacy");
  });
});

describe("the v35 sample fixes (2026-12-09)", () => {
  const classify = (title: string, retailerSlug: string, sourceCategory: string | null) =>
    enrich({ title, retailerSlug, retailerName: retailerSlug, sourceCategory, brandField: null, gtin: null });

  it("keeps a supermarket's own aisle over an incidental title word", () => {
    expect(classify("Lindt Lindor Milk Truffles", "sultan-center", "chocolate").category).toBe("snacks");
    expect(
      classify("Tops Protein Bar 70% Dark Chocolate with Pistachio", "sultan-center", "protein-special-diet")
        .category,
    ).toBe("snacks");
  });

  it("routes the sample's fashion and home aisles to Fashion and Home", () => {
    expect(classify("Charles Round Black Noir Sunglasses", "boutiqaat", "sunglasses").category).toBe(
      "watches-jewellery",
    );
    expect(classify("Adicolor Classic Trefoil Baseball Cap - White", "boutiqaat", "caps").category).toBe(
      "fashion-women",
    );
    expect(
      classify("American Tourister Maxplus 79 cm Polypropylene Hard Trolley", "lulu", null).category,
    ).toBe("bags");
    expect(
      classify("Corelle Anders Vitrelle Glass Dinnerware Set, 12 pcs", "lulu", null).category,
    ).toBe("kitchen-dining");
  });

  it("keeps the sample's electronics, beauty and toys aisles in their department", () => {
    expect(
      classify("BRAUN PUREASE FOOD PROCESSOR SIMPLY ONE TOUCH", "eureka", "food-preparatn").category,
    ).toBe("kitchen-appliances");
    expect(
      classify("Marske Electric Steaming Hair Straightener", "taw9eel", "hair-care").category,
    ).toBe("hair");
    expect(
      classify("Revlon One Step Blow Dry 5-in-1 Multi Air Styler", "lulu", "hair-stylers").category,
    ).toBe("hair");
    expect(
      classify("Melissa & Doug Wooden Make-a-Cake Mixer Set", "xcite", "roleplay").category,
    ).toBe("toys-games");
    expect(
      classify(
        "Bestway Mickey Mouse Swim Tube - 56cm",
        "wibi",
        "outdoor-travel-summer-essentials-water-inflatables",
      ).category,
    ).toBe("sports");
    expect(classify("Philips Avent Sil Teats 2 Holes x2", "taw9eel", "feeding-mealtime").category).toBe(
      "mother-baby",
    );
    expect(classify("Persil Renew Sport Liquid Detergent 3 Litres", "lulu", null).category).toBe(
      "household",
    );
  });
});

describe("the v36 sample fixes (2026-12-09)", () => {
  const classify = (title: string, retailerSlug: string, sourceCategory: string | null) =>
    enrich({ title, retailerSlug, retailerName: retailerSlug, sourceCategory, brandField: null, gtin: null });

  it("keeps a misspelled brand and a home scent on the right shelf", () => {
    expect(classify("Gillete Pro Glide5 1 Handle + 2 Blades", "taw9eel", "special-promotions").category).toBe(
      "beauty",
    );
    expect(classify("Gardenia Rushoosh - 500ml", "boutiqaat", "home-scents").category).toBe("home-decor");
    expect(classify("Al Hob Al Kaber Scented Powder - 100g", "boutiqaat", "scented-powder").category).toBe(
      "personal-care",
    );
    expect(classify("Milkbar Sea Salt Body Scrub - 250g", "boutiqaat", "body-scrubs-exfoliators").category).toBe(
      "personal-care",
    );
  });

  it("places the sample's store aisles in their real child category", () => {
    expect(classify("PORT TANGER BUNAA ACETATE TOBACCO LENS", "astore", "sunglasses").category).toBe(
      "watches-jewellery",
    );
    expect(classify("Govee Permanent Outdoor Lights 30m", "astore", "smart-diy").category).toBe("lighting");
    expect(classify("League Of Legends - GBP18 Riot Points Card", "xcite", "league-of-legends").category).toBe(
      "gaming",
    );
    expect(classify("Epson EcoTank 3-in-1 Ink Tank Printer", "lulu", "printers-scanners-accessories").category).toBe(
      "electronics-accessories",
    );
    expect(
      classify("5five Stainless Steel Non-Slip Salad Bowl 4.5 L", "ace-hardware", "bowls").category,
    ).toBe("kitchen-dining");
    expect(classify("International Mill Nougat Apricot Rectangle", "taw9eel", "candy-gum").category).toBe(
      "snacks",
    );
    expect(classify("Fabiola Stand Kitchen Set, 6021", "lulu", null).category).toBe("kitchen-dining");
  });
});

describe("the v37 sample fixes (2026-12-09)", () => {
  const classify = (title: string, retailerSlug: string, sourceCategory: string | null) =>
    enrich({ title, retailerSlug, retailerName: retailerSlug, sourceCategory, brandField: null, gtin: null });

  it("keeps a home store's bath aisle in Home, not Grocery", () => {
    expect(
      classify(
        "Emperador Spanish Soap Dispenser",
        "home-centre",
        "household-bathandlaundry-bathaccessories-soapdishesanddispensers",
      ).category,
    ).toBe("bedding-bath");
    expect(classify("Slip King Zippered Pillowcase - White", "chicbom", "pillow-case").category).toBe(
      "bedding-bath",
    );
  });

  it("places personal-care gadgets and beauty appliances in Beauty", () => {
    expect(classify("Philips Cordless Electric Shaver for Men", "wibi", "cool-gadgets-health-personal-care").category).toBe(
      "beauty",
    );
    expect(classify("Babyliss Air Power Smooth Hair Straightener", "xcite", "hair-stylers").category).toBe("hair");
    expect(classify("BABYLISS HAIR DRYER BAB6715DSDE", "eureka", "personal-care").category).toBe("hair");
  });

  it("places the sample's cards, toys and accessories in their real shelf", () => {
    expect(classify("Cashmere Portfolio - Brown", "boutiqaat", "card-holders").category).toBe("bags");
    expect(classify("Skid Fusion Battery Operated Hole Gatling Gun", "lulu", null).category).toBe("toys-games");
    expect(classify("Samsung 404 Toner Cartridge Black", "noon-kw", "samsung").category).toBe(
      "electronics-accessories",
    );
    expect(classify("Terminator Multiadaptor With 2 USB Type-C", "taw9eel", "emergency-needs").category).toBe(
      "electronics-accessories",
    );
    expect(classify("Bio Honey Natural Honey With Comb 250 g", "lulu", null).category).toBe("pantry");
  });
});

describe("Classification v2 — the review corpus (2026-12-09)", () => {
  const decide = (title: string, retailer: string | null, sourceCategory: string | null) => {
    const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory, brandField: null, gtin: null });
    return departmentOf(result.category);
  };

  it("lands every review example in the right department", () => {
    const cases: [string, string | null, string | null, string][] = [
      // review-code-backend finding 1
      ["Bosch Heat Pump Dryer 9kg", "xcite", "heat-pump-dryers", "electronics"],
      ["Samsung Tumble Dryer 8kg Heat Pump", null, null, "electronics"],
      ["Philips Electric Breast Pump", null, null, "pharmacy-health"],
      ["Philips Avent Breast Pump", "wibi", "baby-mommy-health-care", "pharmacy-health"],
      ["Bike Floor Pump with Gauge", null, null, "toys"],
      ["Ice Cube Trays Flat", null, null, "home-furniture"],
      ["Car Boot Organiser", null, null, "home-furniture"],
      ["Boots Pharmacy Vitamin C 1000mg", null, null, "pharmacy-health"],
      ["Ring Doorbell Video Pro 2", null, null, "electronics"],
      ["Orca USB Luggage Scale 50kg", "wibi", "outdoor-travel-luggage-scales", "home-furniture"],
      ["HP 203A Toner Cartridge", "blink", "office-supplies", "electronics"],
      ["Brother Ink Bottle", "jarir-kw", "office-supplies", "electronics"],
      ["Logitech M185 Wireless Mouse", "jarir-kw", "office-supplies", "electronics"],
      ["Logitech USB Optical Mouse", "taw9eel", "storage-accessories", "electronics"],
      ["Canon Ink Cartridge", "taw9eel", "storage-accessories", "electronics"],
      ["Dickie Parking Station", "xcite", "toys-kids-essentials", "toys"],
      ["Art & Fun Drawing Board", "xcite", "baby-toddler", "toys"],
      ["Amouage EDP For Women", "zayoom", "women", "beauty-care"],
      ["Moulinex Quick Hand Mixer 300W", "xcite", "kitchen-mixers", "electronics"],
      ["Moulinex Hand Mixer 450W", "taw9eel", "groceries-food", "electronics"],
      ["Black+Decker Rice Cooker", "taw9eel", "rice-cooker", "electronics"],
      ["Sharp Wet and Dry Cordless Vacuum Cleaner", "taw9eel", "vacuums-floor-cleaners", "electronics"],
      ["Miele UltraColor Liquid Detergent 1.5L", "xcite", "washers-dryers-accessories", "groceries"],
      ["McCain Frozen Vegan Airfryer Potato Chips", "lulu", "frozen", "groceries"],
      ["Nescafe Dolce Gusto Flat White", "lulu", null, "groceries"],
      ["Huawei nova 15 Max Wi-Fi Mobile", "xcite", "gadgets", "electronics"],
      ["Dunhill Desire Red For Him EDT", "taw9eel", null, "beauty-care"],
      // review-data finding 6, the worst store pairs
      ["Freshly Baked Croissant", "lulu", "home-baking-and-sweeteners", "groceries"],
      ["Tefal Fry Pan 28cm", "lulu", "cooking-dining", "home-furniture"],
      ["Palmolive Shower Gel 500ml", "sultan-center", "shower-bath", "beauty-care"],
      ["Samsung Galaxy Watch 7", "boutiqaat", "smart-watches", "electronics"],
      ["iPhone 16 Screen Protector", "boutiqaat", "screen-protectors", "electronics"],
      ["Philips Avent Baby Bottle", "sultan-center", "bottles-accessories", "pharmacy-health"],
      ["Waterproof Tablecloth", "taw9eel", "storage-accessories", "home-furniture"],
      ["LED Flood Light 50W", "taw9eel", "emergency-needs", "home-furniture"],
      ["Cable Ties 100 Pack", "ace-hardware", "cable-ties", "home-furniture"],
      ["Wooden Vase", "xcite", "decorative-accessories", "home-furniture"],
      ["Toaster 2 Slice", "eureka", "kitchen-table-t", "electronics"],
      ["Robot Vacuum Cleaner", "wibi", "appliances-home-cleaning-equipment", "electronics"],
      ["Laundry Hamper", "ace-hardware", "laundry-bags-and-hampers", "home-furniture"],
      // review-data finding 7, one canonical home per class
      ["Colgate Toothpaste 100ml", "taw9eel", "oral-care", "beauty-care"],
      ["Colgate Toothpaste 100ml", "lulu", "dental-health-care", "beauty-care"],
      ["Babyliss Hair Dryer", "best", "wellness", "beauty-care"],
      ["NAN Infant Formula Stage 1", "lulu", "baby-food-drinks", "pharmacy-health"],
      ["Duracell AA Batteries 4 Pack", "ace-hardware", "household", "electronics"],
      ["Glade Air Freshener", "taw9eel", "air-fresheners-candles", "home-furniture"],
      // the board spot check of v44 (2026-12-09)
      ["Black+Decker Garment Steamer GST1620", "xcite", "garment-steamers", "electronics"],
      ["Duracell Lithium Coin Battery 2032", "ace-hardware", "batteries", "electronics"],
      ["Masterplug 8-Gang Extension Lead", "ace-hardware", "power-strips-surge-protectors", "electronics"],
      ["Rexel AutoFeed+ 50X shredder", "ace-hardware", "shredders", "electronics"],
      ["Wansa Cross Trainer + Philips Digital Fryer", "best", "air-fryers", "electronics"],
      ["Bestway Inflation Pump 37cm", "zayoom", "outdoor-play", "toys"],
      ["Tesla Toys+ AA Alkaline Batteries", "taw9eel", "emergency-needs", "electronics"],
      ["Roco Copy Paper A5", "jarir-kw", "office-supplies", "toys"],
      ["Roco Certificate Paper, Brief Card", "jarir-kw", "office-supplies", "toys"],
      ["Atrium Mug, stainless", "jarir-kw", "office-supplies", "home-furniture"],
      ["Roco 3 \"O\" Ring Presentation Binder", null, null, "toys"],
      ["Homewell Single Flat Bed Sheet Set", null, null, "home-furniture"],
      ["Playzo Suitcase 2-in-1 Ride On Car", null, null, "toys"],
    ];
    for (const [title, retailer, path, expected] of cases) {
      expect(`${title} -> ${decide(title, retailer, path)}`).toBe(`${title} -> ${expected}`);
    }
  });
});

describe("Classification v3 — a specific store leaf beats a bare title word (2026-12-10)", () => {
  const decide = (title: string, retailer: string | null, sourceCategory: string | null) => {
    const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory, brandField: null, gtin: null });
    return departmentOf(result.category);
  };

  it("keeps a specific beauty, home or electronics leaf over a food/beauty homonym", () => {
    const cases: [string, string | null, string | null, string][] = [
      // The v51 stratified read's misses: bare title words vetoing a correct
      // specific leaf. Each is a fixture so a fix for one homonym cannot move
      // another.
      ["Madagascar Centella Poremizing Fresh Ampoule - 50ml", "boutiqaat", "face-serums-treatments", "beauty-care"],
      ["OSiS Curl Jam Curl Defining Gel - 300ml", "boutiqaat", "hair-styling", "beauty-care"],
      ["Dear Me Body oil - 200ml", "boutiqaat", "body-oils", "beauty-care"],
      ["NAJ.OLEARI Pink Butter Nourishing Hand & Nail Cream", "lulu", "hand-nail-cream", "beauty-care"],
      ["Eva Collagen Deep Lines Filler For Mature Skin 50 ml", "lulu", "face-body-skincare", "beauty-care"],
      ["Vaseline Lip Therapy Aloe Vera Petroleum Jelly 20 g", "lulu", null, "beauty-care"],
      ["Murphy Fresh Scent Oil Soap Liquid 32 Oz", "ace-hardware", "floor-cleaners", "groceries"],
      ["Honey-Can-Do Double Floating Wall Shelf, Black/Natural", "ace-hardware", "shelving-and-cabinets", "home-furniture"],
      ["WATCO Gloss Clear Oil-Based Alkyd Wood Finish Lacquer Spray 11.25 oz", "ace-hardware", "general-purpose-spray-paints", "home-furniture"],
      ["Ace Fixed Staple Hasp 1 3/4In (4.45Cm) Zinc", "ace-hardware", "hardware", "home-furniture"],
      ["Maggi Magic Sarap All In One Seasoning 55 g", "lulu", "world-foods", "groceries"],
      ["Casio Ergonomic Desktop Calculator", "taw9eel", "calculators-dictionaries", "toys"],
      ["Gullon Zero Sugar Choco Ring Biscuit 128g", "taw9eel", "chocolate-candy", "groceries"],
      ["Tea Set 12 Pieces", "taw9eel", "kitchen-dining", "home-furniture"],
      ["Ezy Set of 6 Mesh File", "taw9eel", "writing-drawing", "toys"],
      ["Al Muharraq Dates Lemon Pickle 750 g", "taw9eel", "groceries", "groceries"],
      ["HP Toner 126A Toner Yellow", "xcite", "toner-cartridges", "electronics"],
      ["Fender Debut Series Precision Bass Guitar, 037-9700-554 - Dakota Red", "xcite", "musical-instruments", "electronics"],
      ["Pioneer Turntable PLX-500 Classic DJ - Black", "xcite", "dj-mixer-turntables", "electronics"],
      ["Campingaz Party Grill 400 BBQ Grills, 2000035499 - Grey", "xcite", "bbq-grills", "home-furniture"],
      ["Lofra Venere 90cm Ceramic Electric Hob", "xcite", "electric-stove-tops", "electronics"],
      ["Waterman Perspective Executive Pen, Black/Blue Ink Color, Medium, Ballpoint", "jarir-kw", "office-supplies", "toys"],
      ["Cozy Planner (Cozy Colouring) - Undated Monthly & Weekly Planner", "jarir-kw", "default-category", "toys"],
      ["Florence Indoor Slippers - L-XL", "home-centre", "household-bathandlaundry-bathlinen-bathrobesandslippers-slippers", "fashion"],
      ["Avalon High Heel Sandals - Blush", "aivi", "sandals", "fashion"],
      ["Planet School Patches Set - 3 pcs", "boutiqaat", "fashion-accessories", "fashion"],
      ["Beifa PP A4 Sheet Protectors, 25 pcs", "lulu", null, "toys"],
      ["Philips Avent Breast Pump", "wibi", "baby-mommy-health-care", "pharmacy-health"],
      ["Car Shampoo", "lulu", "car-care/car-washing", "home-furniture"],
      ["NAN Infant Formula Stage 1", "lulu", "baby-food-drinks", "pharmacy-health"],
      ["Kiddicare Size 4 Toddler Ultra Dry 16 Nappies 10 - 14 kg", "taw9eel", "diapers-wipes-potty", "pharmacy-health"],
      ["BabyJoy Compressed Diamond Medium Size 3 Diapers 6-12 kg 68 Pcs", "taw9eel", "diapers-and-wipes", "pharmacy-health"],
      ["Bestway13'1\" X 6'11\" X 32\"/4.00M X 2.11M X 81Cm Pool Set", "ace-hardware", "swimming-pools", "toys"],
      ["Kdd Good For Me No Added Sugar Vanilla Ice Cream Cup", "sultan-center", "cups", "groceries"],
      // The Laptops page's non-laptops: monitors, a PC case, hubs, cables and
      // a laptop case were all in the laptops category.
      ["Samsung 27 inch S7 ViewFinity Monitor 4K UHD Display", "noon-kw", "samsung", "electronics"],
      ["Samsung Odyssey G91SD G9 Gaming Curved Monitor, 49\" OLED", "noon-kw", "samsung", "electronics"],
      ["YUWELL Upper Arm Blood Pressure Monitor YE660E", "wibi", "cool-gadgets-health-personal-care", "pharmacy-health"],
      ["Rossmax Automatic Blood Pressure Monitor-Z1", "taw9eel", "medical-devices", "pharmacy-health"],
      ["FSP S380-BA 3 ARGB Fans ATX Case - Black", "quadra", "computer-cases", "electronics"],
      ["FeelTek Multi-port Station, USB-C, 6 Port", "jarir-kw", "computer-supplies", "electronics"],
      ["AudioQuest Splitter Flexible 3.5mm Mini Plug", "xcite", "laptop-chargers-adapters", "electronics"],
      ["Macbook Pro 16\" Frame Snap on Case - Transparent", "boutiqaat", "computer-accessories", "electronics"],
      ["DICOTA D3250603 laptop case 40.6 cm (16\") Briefcase Black", "xcite", "messenger-shoulder-bags", "fashion"],
      ["HP 2024 Newest ProBook 460 G11 Laptop With 16-Inch IPS Display", "noon-kw", "hp", "electronics"],
      // The Arabic titles from the same read (Nest's own tree).
      ["طقم ملاعق شاي نحل 6 قطع باللون الذهبي اللامع", "nest", "utensils", "home-furniture"],
      ["جنطة باليد مصنوعة من الجلد باللون اوف وايت", "nest", "bags", "fashion"],
      ["طقم فناجين قهوة عربية - رمادي", "nest", "istikana-finjan", "home-furniture"],
      ["طقم كراكيش بوهو شاي وقهوة", "nest", "thermos-tassels", "home-furniture"],
    ];
    for (const [title, retailer, path, expected] of cases) {
      expect(`${title} -> ${decide(title, retailer, path)}`).toBe(`${title} -> ${expected}`);
    }
  });
});

describe("Classification v4 — the v52 stratified read's store-leaf misses (2026-12-10)", () => {
  const decide = (title: string, retailer: string | null, sourceCategory: string | null) => {
    const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory, brandField: null, gtin: null });
    return departmentOf(result.category);
  };

  it("keeps a store leaf that names a different department out of its department", () => {
    const cases: [string, string | null, string | null, string][] = [
      ["Atrium Classic Clutch Bag, Grey", "jarir-kw", "office-supplies", "fashion"],
      ["Lekue Tropical Lolly Moulds", "best", "small-appliances", "home-furniture"],
      ["Faber Castell Multi Permanent Marker Medium Pack of 4, FC152504", "xcite", "computers-tablets", "toys"],
      ["Black Bull Super Pro Gaming Chair - Black+Red", "blink", "accessories-chairs-gaming-zone", "home-furniture"],
      ["Pipetto Classic Fit Sleeve For MacBook Neo 13 ( A18 Pro), 13 inch", "xcite", "laptop-sleeves", "fashion"],
      ["Philips Battery Alkaline AAA 1.5V 12Pcs Lr03P12B/97", "wibi", "accessories-other-peripherals", "electronics"],
      ["MoGo 4 Google TV 1080p Portable Projector - Grey", "boutiqaat", "tv-projector", "electronics"],
      ["Charlie Brushed Square Cufflinks - Silver Colour", "boutiqaat", "cufflinks", "fashion"],
      ["Qc-82 Pro Strength Dgrsr 15Oz", "ace-hardware", "degreaser", "groceries"],
      ["Presto Household 72-Piece Bathroom Wet Wipes Set", "home-centre", "household-generalaccessories-hygieneessentials", "groceries"],
      ["Dr Beckman multi - colour stain remover - 400g", "ace-hardware", "detergent-and-fabric-softeners", "groceries"],
      ["Marvel Spider-Man: Transfer Activities", "taw9eel", "creative-corner", "toys"],
      ["Darlings Advanced Size 4+ Super Maxi (10-20Kg)", "sultan-center", "12-22-kg", "pharmacy-health"],
      ["SanDisk Extreme PRO microSD SDSQXCD 1TB", "lulu", "pc-accessories", "electronics"],
      ["Labello Fruity Shine Strawberry Lip Balm", "sultan-center", "pharmacy", "pharmacy-health"],
      ["Kwik Surface Sanitizer Alcohol Spray Advanced 500 ml", "lulu", null, "groceries"],
      ["Black And Blum Glass Water Bottle Olive", "sultan-center", "office-school-supplies", "home-furniture"],
      ["Roco Basic Backpack with Accessory, for 15\" (Device), Beige/Black", "jarir-kw", "school-supplies", "fashion"],
      ["Disney PJ Masks Trolley Bag with Accessory, Blue/Red", "jarir-kw", "school-supplies", "fashion"],
      ["Sayona Clothes Drying Rack SCD-2343", "zayoom", "led-new", "home-furniture"],
      ["40oz Insulated Cup Sleeve with Handle - Pink", "chicbom", "insulated-cup-sleeve", "home-furniture"],
      // A watch set in a gift-sets aisle is a fashion watch: the title, not
      // the leaf, decides the smart/analogue axis.
      ["Rotore Watch Set - 2 pcs", "boutiqaat", "gift-sets", "fashion"],
    ];
    for (const [title, retailer, path, expected] of cases) {
      expect(`${title} -> ${decide(title, retailer, path)}`).toBe(`${title} -> ${expected}`);
    }
  });
});

describe("Classification v5 — the fresh v54 read's store-leaf misses (2026-12-10)", () => {
  const decide = (title: string, retailer: string | null, sourceCategory: string | null) => {
    const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory, brandField: null, gtin: null });
    return departmentOf(result.category);
  };

  it("keeps a store leaf that names a different department out of its department", () => {
    const cases: [string, string | null, string | null, string][] = [
      ["TEFAL TRATTORIA 24 CM STEWPOT WITH LID E2184614 BLACK", "eureka", "kitchen-wares", "home-furniture"],
      ["Philips 5000 Series Facial Hair Remover, BRR454/00 - Pink", "wibi", "cool-gadgets-health-personal-care", "beauty-care"],
      ["HTM 1:24 Scale Die Cast Pull Back Car, Assorted, CZ150B", "lulu", null, "toys"],
      ["Libman High Power 15 In. W Stiff Recycled Pet Broom", "ace-hardware", "brooms", "groceries"],
      ["Elite Mops and Brooms 24 oz Cut End Rayon Mop Refill 1 pk", "ace-hardware", "mops", "groceries"],
      ["Xiaomi Mi Smart Scale S200, 450W, BHR9230GL - White", "xcite", "personal-scales", "beauty-care"],
      ["Ring Solar Panel USB-C, 4W, for Stick Up Cam and Spotlight Cam Plus", "best", "it", "electronics"],
      ["Wall Clock - Brown", "boutiqaat", "clocks", "home-furniture"],
      ["HARTON BLOOD PRESSURE MONITOR HYE670A WHITE", "eureka", "personal-care", "pharmacy-health"],
      ["Vapor Classic Training Gloves - Black", "boutiqaat", "fitness-gear-accessories", "toys"],
      ["Chefline Galaxy 6 pcs Stainless Steel Coffee Spoon", "lulu", null, "home-furniture"],
      ["STP Gasoline Fuel Injector Cleaner 5.25 oz", "ace-hardware", "fuel-system-cleaners", "home-furniture"],
      ["Hima Elastic Waterproof Adjustable Running Belt", "taw9eel", "workout-accessories", "toys"],
      ["Kuwait Flag Lightning Stick 40 x 60 cm", "taw9eel", "new-trendy", "toys"],
      ["Isntree Hyaluronic Acid Natural Sun Cream SPF50+ PA++++ 50ml", "taw9eel", "pharmacy", "beauty-care"],
      ["Luxe Hair Color Miss Magic S 6.75", "taw9eel", "pharmacy", "beauty-care"],
      ["HP AERO LAPTOP AMD RYZEN 7 13.3 INCH 1TB SSD 13-BG0002NE", "eureka", "note-books", "electronics"],
      ["INSTA 360 BIKE BUNDLE", "eureka", "photo-accessori", "electronics"],
      ["800W Quartz Heater By Powerey", "taw9eel", "camping-essentials", "electronics"],
    ];
    for (const [title, retailer, path, expected] of cases) {
      expect(`${title} -> ${decide(title, retailer, path)}`).toBe(`${title} -> ${expected}`);
    }
  });
});

describe("Classification v6 — the fresh v55 read's store-leaf misses (2026-12-10)", () => {
  const decide = (title: string, retailer: string | null, sourceCategory: string | null) => {
    const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory, brandField: null, gtin: null });
    return departmentOf(result.category);
  };

  it("keeps a store leaf that names a different department out of its department", () => {
    const cases: [string, string | null, string | null, string][] = [
      ["Next Level Racing Gaming Chair, PU Leather/Steel Frame, Black", "jarir-kw", "video-pc-gaming", "home-furniture"],
      ["ANDASEAT Luna Pro Fabric Gaming Chair with Footrest - Black/Red", "xcite", "gaming-chairs", "home-furniture"],
      ["Govee Smart Mini Panel Lights, 10 Packs, H8069", "xcite", "smart-panel-lighting", "home-furniture"],
      ["Fressko Leather Sleeve for Camino/Grande - Lemon", "astore", "fressko", "fashion"],
      ["Wansa Electronic Fireproof Safe, SF-2001 - Steel", "xcite", "fireproof-burglar-safes", "home-furniture"],
      ["Arabest Pro LED 600 Photography Equipment - TV Video Studio Photo Shooting LED Flat Lamp", "noon-kw", "camera-photo-video", "electronics"],
      ["Undawn 5000 + 1200 RC US - Delivered by Whatsapp & Email", "taw9eel", "mobile-gaming", "electronics"],
      ["Araree Aero Flex Ring Cover For Z Flip 8", "blink", "case", "electronics"],
      ["Tynor Anklet Pair - XL", "taw9eel", "medical-devices", "pharmacy-health"],
      ["Bambi Slides - Brown", "boutiqaat", "slides-flip-flops", "fashion"],
      ["Kaftan - Red", "boutiqaat", "kaftans", "fashion"],
      ["Desk Organizer & Tissue Box 18 x 14.5 x 9 cm", "taw9eel", "storage-organizers", "home-furniture"],
      ["RUHENS 8 INCH POST BLOCK CARBON FILTER DEXON WATER DISPENSE", "eureka", "peripherals-w-g", "electronics"],
      ["Aquasan Bathroom Accessories Set 5 Pieces - White", "taw9eel", "bathroom", "home-furniture"],
      ["Byphasse Discos Cotton Pads 120 Pieces", "taw9eel", "special-promotions", "beauty-care"],
      ["Tannery Original Scent Leather Cleaner and Conditioner 10 oz Spray", "ace-hardware", "leather-conditioners-and-cleaners", "home-furniture"],
      ["Fitness Crunchy Caramel Breakfast Cereal Bars 23.5 g", "taw9eel", "supplements-nutrition-bars", "groceries"],
      ["Dettol Skincare Antibacterial Skin Wipes 40 Wipes", "taw9eel", "baby", "beauty-care"],
      ["Portable Massager Ring With Belt By Power Fit", "taw9eel", "workout-accessories", "beauty-care"],
      ["Huntrix Kids K-Pop 9 Color Eyeshadow Palette", "taw9eel", "creative-corner", "beauty-care"],
    ];
    for (const [title, retailer, path, expected] of cases) {
      expect(`${title} -> ${decide(title, retailer, path)}`).toBe(`${title} -> ${expected}`);
    }
  });
});

describe("Classification v7 — the CEO's live v56 review (2026-12-10)", () => {
  const decide = (title: string, retailer: string | null, sourceCategory: string | null) => {
    const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory, brandField: null, gtin: null });
    return departmentOf(result.category);
  };

  it("lands the live v44 rows and the catch-all misses in their department", () => {
    const cases: [string, string | null, string | null, string][] = [
      // The two live v44 spot-check rows that were still wrong.
      ["Masterplug Ben2 8-Gang Extension Lead", "xcite", "power-strips-surge-protectors", "electronics"],
      ["Bestway Inflation Pump 37cm", "xcite", "outdoor-play", "toys"],
      // Laptops: the router and the HP ink that the HP filter showed.
      ["Asus RT-BE58U 4K-QAM, Mlo, AI Detection 2.5G WAN/LAN port", "xcite", "laptops", "electronics"],
      ["Asus RT-BE58U 4K-QAM, Mlo, AI Detection 2.5G WAN/LAN port", "jarir-kw", "laptops", "electronics"],
      ["HP 650 Inkjet Cartridge, Tri-colour (Cyan;Magenta;Yellow)", "jarir-kw", "office-supplies", "electronics"],
      ["HP 216A Black LaserJet TonerCartridge", "best", "it", "electronics"],
      // The swimwear that fell to Grocery/snacks.
      ["Swim Shorts - Sweet Home", "boutiqaat", "swimwear", "fashion"],
      // The ACE home fallback: tools and kitchen leaves.
      ["Craftsman 15 Mm X 3/8 In. Drive Metric 6 Point Shallow Socket 1 Pc", "ace-hardware", "sockets", "home-furniture"],
      ["Rust-Oleum Painter'S Touch 2X Ultra Cover Flat White Paint+Primer Spray Paint 12", "ace-hardware", "general-purpose-spray-paints", "home-furniture"],
      ["Norpro Pepper Mill", "ace-hardware", "mills", "home-furniture"],
      ["Bestway Ball Pit", "ace-hardware", "outdoor-play", "toys"],
      // The Boutiqaat beauty fallback: fashion and electronics leaves.
      ["Bangle", "boutiqaat", "bangles", "fashion"],
      ["Loafers", "boutiqaat", "loafers", "fashion"],
      ["Belt", "boutiqaat", "belts", "fashion"],
      ["TravelGo Adapter", "boutiqaat", "adapters", "electronics"],
      ["35W Fast Charger", "boutiqaat", "chargers", "electronics"],
      ["Bathrobe - Green", "boutiqaat", "robes", "fashion"],
      // The electronics-accessories fallback: bags and art supplies.
      ["Naturehike Camping Equipment Storage Bag 19.3L", "taw9eel", "outdoor-camping", "fashion"],
      ["Roco Acrylic Colour", "jarir-kw", "arts-crafts", "toys"],
    ];
    for (const [title, retailer, path, expected] of cases) {
      expect(`${title} -> ${decide(title, retailer, path)}`).toBe(`${title} -> ${expected}`);
    }
  });
});

describe("Classification v8 — the fresh v57 read's store-leaf misses (2026-12-10)", () => {
  const decide = (title: string, retailer: string | null, sourceCategory: string | null) => {
    const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory, brandField: null, gtin: null });
    return departmentOf(result.category);
  };

  it("keeps a store leaf that names a different department out of its department", () => {
    const cases: [string, string | null, string | null, string][] = [
      ["Hair Straightener - Black", "boutiqaat", "hair-straighteners-flat-irons", "beauty-care"],
      ["Yaz Contraceptives Tablets 28 Pieces", "taw9eel", "pharmacy", "pharmacy-health"],
      ["Skid Fusion Girls Kids Play Tent 995-5020C", "lulu", "dolls-accessories", "toys"],
      ["Danchetz Bottle - Pink", "aivi", "travel", "home-furniture"],
      ["Gel Effect Top Coat 17", "aivi", "nails", "beauty-care"],
      ["Bestway Queen Built-in Rechargeable Pump Tritech Air Mattress", "taw9eel", null, "home-furniture"],
      ["Naturehike TB03-shimmer-TPU Wet And Dry Separation Waterproof Bag - 30L", "wibi", "outdoor-travel-bags", "fashion"],
      ["Tang Orange Flavoured Drinking Powder Reduced Sugar 300 g", "lulu", null, "groceries"],
      ["Frostlite Cooling Mini Makeup Fridge with LED Mirror - Pink", "boutiqaat", "small-appliances", "electronics"],
      ["Silicone Sport Nike+ Band for Google Fitbit Air (Pack of 3)", "blink", "bands", "fashion"],
      ["Black & Brown Steri-Strip 8 Pieces", "taw9eel", "first-aid-kit-wound-care", "pharmacy-health"],
      ["Johnson & Johnson 24Hour Moisture Soft Cream 200 ml + 100 ml", "lulu", "grocery", "beauty-care"],
      ["Chicco Sensitive Softener Sweet Talcum 1.5LT (0M+)", "taw9eel", "hygiene-essentials", "beauty-care"],
      ["Slim Meal Prep Bag - Dark Grey", "boutiqaat", "fitness-gear-accessories", "fashion"],
      ["Lux Perfumed Hand Wash Magical orchid 500 ml", "lulu", "health-personal-care", "beauty-care"],
    ];
    for (const [title, retailer, path, expected] of cases) {
      expect(`${title} -> ${decide(title, retailer, path)}`).toBe(`${title} -> ${expected}`);
    }
  });
});

describe("Classification v9 — the board's judged v57 sample (2026-12-10)", () => {
  const decide = (title: string, retailer: string | null, sourceCategory: string | null) => {
    const result = enrich({ title, retailerSlug: retailer, retailerName: retailer, sourceCategory, brandField: null, gtin: null });
    return departmentOf(result.category);
  };

  it("lands the judged sample in the right department", () => {
    const cases: [string, string | null, string | null, string][] = [
      ["Buzio Duet Series Water Bottle with 2 Lids and Sleeve - 1.9L / Purple/", "wibi", "outdoor-travel-bottles-accessories", "home-furniture"],
      ["DQB Handle - Steel, 5\' x 15/16\"", "ace-hardware", "brooms", "groceries"],
      ["Russett Soap Dish", "home-centre", "household-bathandlaundry-bathaccess", "home-furniture"],
      ["Havana Banana Leaf Basket", "home-centre", "household-storage-storagesolutions-", "home-furniture"],
      ["Eyebrow Definer Pencil - N.06 -Ebony", "boutiqaat", "eyebrows", "beauty-care"],
      ["Master Of Mixes Margarita Mixer", "sultan-center", "juice", "groceries"],
      ["Roco 1427 Dry Ink Pen, Black;Blue;Green;Red Ink Color, 1 mm, Ballpoint", "jarir-kw", "office-supplies", "toys"],
      ["Tynor Elastic Wrist Splint Left E01 XL", "taw9eel", "medical-devices", "pharmacy-health"],
      ["Pigeon Peristaltic Nipple (7+ Months) Large 3 Pieces", "taw9eel", "baby", "pharmacy-health"],
      ["Rivacase Clark 36.1 cm (14.2\") Sleeve case Black", "xcite", "laptop-sleeves", "fashion"],
      ["Belkin Surge Protector Power Extension with 4 Outlets & USB-C + USB-A,", "xcite", "belkin-surge", "electronics"],
      ["Clorox Bleach 1Gallon + Lavender Spray 500ml", "taw9eel", "home-center", "groceries"],
      ["Choco Shock Tanning Oil - 200ml", "boutiqaat", "tanning-lotions-creams", "beauty-care"],
      ["TP2 Steel Date Bowl with Handle - Shiny Silver", "boutiqaat", "sweets-nuts-bowls", "home-furniture"],
      ["BERGENES Holder for mobile phone/tablet", "ikea-kw", "mobile-tablet-stands", "home-furniture"],
      ["Spokane iPad Air Sleeve - Orange 10192-02073-OS", "aivi", "tech-sleeve", "fashion"],
      ["Barner Chamberi Sunglasses - Honey", "wibi", "outdoor-travel-sunglasses", "fashion"],
      ["Roco Memo Notebook, Kraft Sheets, A7, 120 Pages (60 Sheets), Lined, Bl", "jarir-kw", "school-supplies", "toys"],
      ["Skid Fusion Battery Operated Dancing Happy Robot, 5968B-2", null, null, "toys"],
      ["Cuddly Pet School Patches Set - 3 pcs", "boutiqaat", "fashion-accessories", "fashion"],
      ["Iron-Hold 30 gal No Scent Recycling Bags Twist Tie 20 pk", "ace-hardware", "trash-bags", "groceries"],
      ["FJÄDERHARV Magazine file", "ikea-kw", "magazine-files", "toys"],
      ["Panacea 6 in. H X 5.9 in. W X 0.75 in. D Brown Wood Plant Label", "ace-hardware", "plant-supports-and-accessories", "home-furniture"],
      ["Momaz Coffee & Tea Thermos 1L", "taw9eel", "kitchen-dining", "home-furniture"],
      ["BabyJoy Healthy Skin Wet Wipes 4 x 50 Wipes", "taw9eel", "diapers-wipes-potty", "pharmacy-health"],
      ["Travisil Sugar Free Cough Syrup 200Ml", "taw9eel", "medicine-cabinet", "pharmacy-health"],
      ["Act II Butter Lovers Microwave Popcorn 255 g", "lulu", "chips-snacks", "groceries"],
      ["Amirah Iron Serving Tray", "home-centre", "household-dining-serveware-servingt", "home-furniture"],
      ["Ettore 4.75 In. L X 2 In. D Plastic Squeegee Adapter Black", "ace-hardware", "floor-squeegees", "groceries"],
      ["NHE Cotton Candy Maker", "zayoom", "specialty-appliances-new", "electronics"],
      ["JB Clutch Bag, Black", "jarir-kw", "office-supplies", "fashion"],
      ["3.5mm Male to 2.5mm Male Audio Cable 1m - Black", "boutiqaat", "cables", "electronics"],
      ["Karmer Reversible Belt - Black", "boutiqaat", "belts", "fashion"],
      ["5five Simply Smart Glass Jam Jar, 280 ml", "ace-hardware", "jars", "home-furniture"],
      ["Almarai UHT Milk Added Vitamins Full Fat 200 ml (5 + 1 Free)", "taw9eel", "dairy-eggs", "groceries"],
      ["Sandisk USB Type-C Dual Drive, 64 GB, SDDDC4-G46", "lulu", "pc-accessories", "electronics"],
      ["APPLE SILICONE CASE WITH MAGSAFE FOR IPHONE 18 PRO MK8T4ZM/A", "eureka", "mobile-access", "electronics"],
      ["Noir Scented Oil - 500ml", "boutiqaat", "home-scents", "home-furniture"],
      ["Vida Vitamin C Orange Sparkling Flavoured Drink 325 ml", "taw9eel", "soft-drinks-more", "groceries"],
      ["Creme 21 Xtra Bright Wash Vitamin C", "sultan-center", "face-body", "beauty-care"],
      ["Leila Multifunctional Soap Dish", "home-centre", "household-bathandlaundry-bathaccess", "home-furniture"],
      ["Luxury Rectangular Plush Blanket - 150x200 cms", "home-centre", "kids-beddingandwindows-bedding-blan", "home-furniture"],
      ["GOUI Rechargeable AAA Battery - 400mAh / 750mWh / 1.5V / USB-C", "wibi", "accessories-other-peripherals", "electronics"],
      ["Majdi Garlic Powder 135 g", "taw9eel", "groceries", "groceries"],
      ["Naturehike Storage Bag Dark Grey - 45L", "taw9eel", "outdoor-camping", "fashion"],
      ["Maybelline New York Super Stay Matte Ink Lipstick Ruler 80 1 pc", "lulu", "make-up", "beauty-care"],
      ["Orange Tab 510 Skinny Fit Jeans 29989-0002 30", "aivi", "jeans", "fashion"],
      ["Air Wick Freshmatic Fresh Waters Scent Air Freshener Refill 6.17 oz Li", "ace-hardware", "home-air-freshners-kepx3", "home-furniture"],
      ["Long Tote Bag - Aqua", "boutiqaat", "shopper-totes", "fashion"],
      ["Johnson’s Baby Wipes Ultimate Clean 48 Wipes 3 +1 Free", "taw9eel", "baby-care", "pharmacy-health"],
      ["تحت سماء واطئة", "jarir-kw", "arabic-books", "toys"],
      ["Aquasan Kruno Bath Mixer Without Shower Set - Chrome", "taw9eel", "home-center", "home-furniture"],
      ["Round Cufflinks - Silver Colour", "boutiqaat", "cufflinks", "fashion"],
      ["Skid Fusion Battery Operated ATM Piggy Bank, Assorted, SF-7031", null, null, "home-furniture"],
      ["Rock Pow Hybrid Slim Case for Samsung Galaxy Tab S6 Lite 10.4 Inch 202", "noon-kw", "tablets-accessories", "electronics"],
      ["Honey-Can-Do 3-Piece Seagrass Nesting Basket Set, Natural", "ace-hardware", "Baskets-XN7z2", "home-furniture"],
      ["Alex Textured Cufflinks - Gunmetal & Black", "boutiqaat", "cufflinks", "fashion"],
      ["Johnson’s Kids Conditioner Spray 200 ml", "taw9eel", "baby-care", "pharmacy-health"],
      ["Funko Pop! TV: House of the Dragon S4 - Alicent Hightower", "blink", "action-figure", "toys"],
      ["Cherin Kitten Heel Pumps - Black 30014001-CHERIN", "aivi", "pumps", "fashion"],    ];
    for (const [title, retailer, path, expected] of cases) {
      expect(`${title} -> ${decide(title, retailer, path)}`).toBe(`${title} -> ${expected}`);
    }
  });
});
