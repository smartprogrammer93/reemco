/**
 * REEA-1785 — build the matcher golden set (`src/lib/match/golden/pairs.jsonl`)
 * from the captured production title corpus.
 *
 * The corpus (`corpus.json`) is real Kuwait retailer listing titles captured
 * from production: catalog card titles plus each KW offer's own listing URL
 * slug. Nothing is invented.
 *
 * This script is the LABELLER, not the matcher. It must not import the app's
 * matcher code: the answer key is built from the title text and the family
 * table below (a hand-written, auditable list of product families), so a
 * matcher bug cannot label itself correct.
 *
 *   node scripts/build-golden.mjs
 *
 * Output is deterministic; re-running over the same corpus reproduces the same
 * 500 pairs. The committed pairs.jsonl is the answer key — do not regenerate
 * it casually, and never edit a label to make the matcher look better.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CORPUS = path.join(ROOT, "src/lib/match/golden/corpus.json");
const OUT = path.join(ROOT, "src/lib/match/golden/pairs.jsonl");

/* ------------------------------------------------------------------ */
/* Product family table. Each entry is one sellable product family;    */
/* two titles in the same family are `same` or `variant` by their      */
/* stated attributes. Different families are `different`.              */
/* ------------------------------------------------------------------ */
const FAMILIES = [
  // phones
  { key: "iphone-18-pro-max", cat: "phones", re: /iphone 18 pro max/ },
  { key: "iphone-18-pro", cat: "phones", re: /iphone 18 pro(?! max)/ },
  { key: "iphone-17-pro-max", cat: "phones", re: /iphone 17 pro max/ },
  { key: "iphone-17-pro", cat: "phones", re: /iphone 17 pro(?! max)/ },
  { key: "iphone-17e", cat: "phones", re: /iphone 17e/ },
  { key: "iphone-16-plus", cat: "phones", re: /iphone 16 plus/ },
  { key: "iphone-16", cat: "phones", re: /iphone 16(?! plus)/ },
  { key: "pixel-10-pro-fold", cat: "phones", re: /pixel 10 pro fold/ },
  { key: "pixel-10-pro", cat: "phones", re: /pixel 10 pro(?! fold)/ },
  { key: "galaxy-s26-ultra", cat: "phones", re: /galaxy s26 ultra|samsung s26 ultra/ },
  { key: "galaxy-s25-fe", cat: "phones", re: /s25 fe/ },
  { key: "galaxy-s25-edge", cat: "phones", re: /galaxy s25 edge/ },
  { key: "galaxy-s25-ultra", cat: "phones", re: /galaxy s25 ultra/ },
  { key: "galaxy-s25", cat: "phones", re: /galaxy s25\b|samsung s25\b/ },
  { key: "honor-x7e-plus", cat: "phones", re: /honor x7e plus/ },
  { key: "honor-x7e", cat: "phones", re: /honor x7e(?! plus)/ },
  { key: "honor-x6c", cat: "phones", re: /honor x6c/ },
  { key: "honor-play20a", cat: "phones", re: /honor play20a/ },
  { key: "honor-magic-7-pro", cat: "phones", re: /honor magic 7 pro/ },
  { key: "honor-magic-8-pro", cat: "phones", re: /honor magic 8 pro/ },
  { key: "honor-magic-v6", cat: "phones", re: /honor magic v6/ },
  { key: "honor-600-pro", cat: "phones", re: /honor 600 pro/ },
  { key: "honor-win-2", cat: "phones", re: /honor win 2/ },
  { key: "huawei-nova-15-max", cat: "phones", re: /huawei nova 15 max/ },
  { key: "realme-c61", cat: "phones", re: /realme c61/ },
  { key: "realme-12", cat: "phones", re: /realme 12\b/ },
  { key: "xiaomi-17-ultra", cat: "phones", re: /xiaomi 17 ultra/ },
  { key: "redmi-note-17-pro-max", cat: "phones", re: /redmi note 17/ },
  { key: "samsung-a57", cat: "phones", re: /\ba57\b/ },
  { key: "samsung-a37", cat: "phones", re: /\ba37\b/ },
  { key: "samsung-a07", cat: "phones", re: /\ba07\b/ },
  { key: "samsung-z-fold8-ultra", cat: "phones", re: /z fold8 ultra/ },
  { key: "samsung-z-fold8", cat: "phones", re: /z fold ?8/ },
  { key: "samsung-z-fold7", cat: "phones", re: /z fold ?7/ },
  { key: "samsung-ring", cat: "phones", re: /galaxy smart ring|galaxy ring|sm q509/ },
  // tablets
  { key: "ipad-air-m4", cat: "tablets", re: /ipad air m4/ },
  { key: "ipad-pro-m5", cat: "tablets", re: /ipad pro m5/ },
  { key: "ipad-pro-2021", cat: "tablets", re: /ipad pro 2021/ },
  { key: "ipad-11th-gen", cat: "tablets", re: /ipad 11th gen/ },
  { key: "ipad-9", cat: "tablets", re: /ipad 9 2021/ },
  { key: "honor-pad-20", cat: "tablets", re: /honor pad 20/ },
  // laptops
  { key: "macbook-air-m4", cat: "laptops", re: /macbook air/ },
  { key: "macbook-pro-m6-14", cat: "laptops", re: /macbook pro.*m6|macbook pro 2026/ },
  { key: "hp-15-fc0070ne", cat: "laptops", re: /15 fc0070ne/ },
  { key: "hp-probook-4-g1i", cat: "laptops", re: /probook 4 g1i/ },
  // audio
  { key: "airpods-max-2", cat: "audio", re: /airpods max 2\b/ },
  { key: "airpods-max", cat: "audio", re: /airpods max(?! 2)/ },
  { key: "airpods-pro-3", cat: "audio", re: /airpods pro 3/ },
  { key: "airpods-pro-2", cat: "audio", re: /airpods pro 2/ },
  { key: "airpods-5", cat: "audio", re: /airpods 5/ },
  { key: "airpods-4", cat: "audio", re: /airpods (white )?4\b/ },
  { key: "samsung-buds-4-pro", cat: "audio", re: /buds 4 pro/ },
  { key: "soundcore-liberty-5-pro-max", cat: "audio", re: /liberty 5 pro max/ },
  { key: "soundcore-space-one-pro", cat: "audio", re: /space one pro/ },
  { key: "soundcore-q30", cat: "audio", re: /\bq30\b/ },
  { key: "soundcore-q11i", cat: "audio", re: /\bq11i\b/ },
  { key: "soundcore-q20i", cat: "audio", re: /\bq20i\b/ },
  { key: "ugreen-hitune-max5", cat: "audio", re: /hitune max5|25255/ },
  { key: "bose-qc-ultra", cat: "audio", re: /quietcomfort ultra/ },
  { key: "sony-wh1000xm5", cat: "audio", re: /wh1000xm5/ },
  { key: "huawei-freeclip", cat: "audio", re: /freeclip/ },
  { key: "realme-buds-t100", cat: "audio", re: /realme buds t100/ },
  { key: "xiaomi-soundbar-s22v", cat: "audio", re: /soundbar 2 0.*s22v|s22v/ },
  { key: "gameon-sonicstorm-x", cat: "audio", re: /sonicstorm x/ },
  // tv
  { key: "tcl-65p6l", cat: "tv", re: /65p6l/ },
  { key: "samsung-qn70h", cat: "tv", re: /qn70h/ },
  { key: "samsung-m80h", cat: "tv", re: /m80h/ },
  { key: "samsung-m70h", cat: "tv", re: /m70h/ },
  { key: "hisense-50a61q", cat: "tv", re: /50a61q/ },
  { key: "skyworth-43-qled", cat: "tv", re: /skyworth 43/ },
  { key: "samsung-odyssey-g9", cat: "tv", re: /odyssey neo g9|ls57cg952/ },
  { key: "govee-envisual-3s", cat: "tv", re: /envisual.*3s|h6098/ },
  { key: "govee-tv-light-bars", cat: "tv", re: /govee rgbic tv light bars|tv led backlight/ },
  // appliances
  { key: "bd-af3500", cat: "appliances", re: /af3500|saf80w/ },
  { key: "maggi-airfryer-seasoning", cat: "grocery", re: /maggi/ },
  { key: "xiaomi-air-fryer-65", cat: "appliances", re: /xiaomi air fryer 6 5|xiaomi smart air fryer 6 5/ },
  { key: "kenwood-air-fryer-grill", cat: "appliances", re: /kenwood air fryer grill/ },
  { key: "philips-dual-air-fryer", cat: "appliances", re: /philips dual air fryer/ },
  { key: "xiaomi-mijia-steam-air-fryer", cat: "appliances", re: /mijia smart steam air fryer/ },
  { key: "wansa-fridge-23cft", cat: "appliances", re: /wansa.*(23 cft|650 liter)|top freezer refrigerator/ },
  { key: "samsung-fridge-combo", cat: "appliances", re: /rt75dg7a10s9|27 cft/ },
  { key: "midea-fridge-single-door", cat: "appliances", re: /midea single door refrigerator/ },
  { key: "midea-ac-32500", cat: "appliances", re: /mft4ga|32 500 btu/ },
  { key: "panasonic-ac-42200", cat: "appliances", re: /s 45puy2f5|42 200 btu/ },
  { key: "dyson-v16", cat: "appliances", re: /v16 piston/ },
  { key: "dyson-v15", cat: "appliances", re: /v15 detect/ },
  { key: "dyson-v11", cat: "appliances", re: /v11 advanced/ },
  { key: "dyson-v10", cat: "appliances", re: /v10 absolute|sv27/ },
  { key: "dyson-v8", cat: "appliances", re: /v8 absolute|sv25/ },
  { key: "dyson-pencilvac", cat: "appliances", re: /pencilvac|dyson 683/ },
  { key: "bd-car-vac-nv1210av", cat: "appliances", re: /nv1210av/ },
  { key: "bd-sva420", cat: "appliances", re: /sva420/ },
  { key: "bd-vm1880", cat: "appliances", re: /vm1880/ },
  { key: "bd-vw252br", cat: "appliances", re: /vw252br/ },
  { key: "bd-pv1820l", cat: "appliances", re: /pv1820l/ },
  { key: "fanttik-v10-apex", cat: "appliances", re: /fanttik.*v10 apex|slim v10 apex/ },
  { key: "featherweight-vac", cat: "appliances", re: /featherweight/ },
  { key: "dr-kadi-vacuum-bottle", cat: "kitchen", re: /vacuum bottle/ },
  { key: "siafa-vacuum-dates", cat: "grocery", re: /sukkary|vacuum dates/ },
  { key: "delonghi-ec260", cat: "appliances", re: /ec260|stilosa/ },
  { key: "ferrari-soccer-ball", cat: "toys", re: /soccer ball/ },
  { key: "nutricook-frost-ncfrs330bg", cat: "appliances", re: /ncfrs330bg|frost ice cream maker/ },
  { key: "nutricook-ice-cream-maker", cat: "appliances", re: /nutricook ice cream maker/ },
  { key: "krups-xl100840", cat: "appliances", re: /xl100840/ },
  { key: "philips-bar311", cat: "appliances", re: /bar311/ },
  { key: "lepresso-forthmate", cat: "appliances", re: /forthmate/ },
  { key: "lepresso-foamflex", cat: "appliances", re: /foamflex/ },
  { key: "aerolatte-frother", cat: "appliances", re: /aerolatte/ },
  { key: "handheld-frother", cat: "appliances", re: /double coil|546 svxr/ },
  { key: "hibrew-m2a", cat: "appliances", re: /hibrew.*m2a/ },
  { key: "eufy-e10", cat: "appliances", re: /eufy.*e10|portable milk cooler/ },
  { key: "bd-steam-iron", cat: "appliances", re: /black ?decker steam iron/ },
  { key: "bd-kettle-jc70", cat: "appliances", re: /jc70/ },
  { key: "bd-toaster-750w", cat: "appliances", re: /black ?decker 2 slice toaster/ },
  { key: "wansa-toaster-ta7000", cat: "appliances", re: /ta7000/ },
  { key: "bd-oven-70l", cat: "appliances", re: /black ?decker.*70l.*oven/ },
  { key: "sharp-oven-60l", cat: "appliances", re: /eo 60nk|sharp electric oven/ },
  { key: "taurus-oven-60l", cat: "appliances", re: /taurus horizon 60l/ },
  { key: "vestel-dishwasher", cat: "appliances", re: /dwa227b4x|vestel.*dishwasher/ },
  { key: "sharp-air-purifier", cat: "appliances", re: /fp j50sa/ },
  { key: "daewoo-air-purifier", cat: "appliances", re: /daewoo air purifier/ },
  { key: "bd-fan-fd1620", cat: "appliances", re: /fd1620/ },
  { key: "xiaomi-standing-fan", cat: "appliances", re: /xiaomi smart standing fan/ },
  { key: "bd-food-steamer", cat: "appliances", re: /black ?decker food steamer/ },
  { key: "bd-rice-cooker-rc2850", cat: "appliances", re: /rc2850/ },
  { key: "bd-rice-cooker-rc650", cat: "appliances", re: /rc650/ },
  { key: "bd-rice-cooker-rc1860", cat: "appliances", re: /rc1860/ },
  { key: "tcl-washer-p610flg", cat: "appliances", re: /p610flg/ },
  { key: "samsung-washer-ww11bb944d", cat: "appliances", re: /ww11bb944/ },
  { key: "samsung-washer-wa80f13b6bgk", cat: "appliances", re: /wa80f13b6bgk|top load washing machine 13 kg/ },
  { key: "samsung-washer-ww90cgc04dab", cat: "appliances", re: /ww90cgc04dab|9 kg washing machine bubble/ },
  { key: "bd-bx4030", cat: "appliances", re: /bx4030/ },
  { key: "bd-bxh1200", cat: "appliances", re: /bxh1200|1200w.*blender|blender.*1200w|1 85l/ },
  { key: "bd-sbx300", cat: "appliances", re: /sbx300/ },
  { key: "bd-glass-blender", cat: "appliances", re: /glass blender/ },
  { key: "bd-3in1-hand-blender", cat: "appliances", re: /3 in 1 hand blender/ },
  { key: "bd-bx365j", cat: "appliances", re: /bx365j/ },
  { key: "bd-cordless-blender", cat: "appliances", re: /cordless portable blender/ },
  { key: "ikon-3in1-blender", cat: "appliances", re: /ikon 3 in 1 blender|ik cb6703/ },
  { key: "wansa-hb6071z", cat: "appliances", re: /hb6071z/ },
  { key: "xiaomi-portable-blender", cat: "appliances", re: /xiaomi portable blender/ },
  { key: "bd-mz2005p", cat: "appliances", re: /mz2005p/ },
  { key: "toshiba-mm20p", cat: "appliances", re: /mm20p/ },
  { key: "wansa-mm720cww", cat: "appliances", re: /mm720cww/ },
  { key: "sultan-microwave-container", cat: "kitchen", re: /microwave container/ },
  { key: "apple-watch-ultra-4", cat: "watches", re: /watch ultra 4|ultra4/ },
  { key: "apple-watch-series-12", cat: "watches", re: /watch series 12/ },
  { key: "gravastar-v75", cat: "keyboards", re: /gravastar|mercury v75/ },
  { key: "yamaha-psr-a350", cat: "keyboards", re: /psr a350/ },
  { key: "smartix-keyboard", cat: "keyboards", re: /smartix/ },
  // printers
  { key: "hp-officejet-9130", cat: "printers", re: /officejet pro 9130/ },
  { key: "hp-color-laser-150nw", cat: "printers", re: /150nw/ },
  { key: "hp-deskjet-5127", cat: "printers", re: /5127/ },
  { key: "hp-deskjet-2975", cat: "printers", re: /2975/ },
  { key: "hp-color-laser-179fnw", cat: "printers", re: /179fnw/ },
  { key: "hp-smart-tank-580", cat: "printers", re: /smart tank 580/ },
  { key: "hp-smart-tank-585", cat: "printers", re: /smart tank 585/ },
  { key: "epson-l6270", cat: "printers", re: /l6270/ },
  { key: "epson-l3252", cat: "printers", re: /l3252/ },
  { key: "canon-g3410", cat: "printers", re: /g3410/ },
  { key: "canon-tr4645", cat: "printers", re: /tr4645/ },
  // networking
  { key: "tp-link-nx200", cat: "networking", re: /nx200/ },
  { key: "tp-link-be3600", cat: "networking", re: /be3600/ },
  { key: "tp-link-be9300", cat: "networking", re: /be9300/ },
  { key: "tp-link-ac1200-4g", cat: "networking", re: /ac1200.*4g|4g lte router/ },
  { key: "tp-link-ax12", cat: "networking", re: /ax12\b|ax1500/ },
  { key: "mercusys-mr70x", cat: "networking", re: /mr70x/ },
  { key: "mercusys-mr80x", cat: "networking", re: /mr80x/ },
  { key: "zte-u30", cat: "networking", re: /zte u30/ },
  { key: "xiaomi-5g-cpe", cat: "networking", re: /5g cpe pro/ },
  { key: "xiaomi-router-ax3000t", cat: "networking", re: /ax3000t|dvb4425gl/ },
  // power
  { key: "belkin-10k", cat: "power", re: /belkin.*10k|bpb027/ },
  { key: "anker-maggo-10k", cat: "power", re: /maggo/ },
  // cameras
  { key: "xiaomi-camera-c100", cat: "cameras", re: /smart camera c100/ },
  { key: "xiaomi-camera-bw300", cat: "cameras", re: /outdoor camera bw300/ },
  { key: "xiaomi-camera-c500", cat: "cameras", re: /smart camera c500/ },
  // gaming
  { key: "sony-dualsense-edge", cat: "gaming", re: /dualsense edge/ },
  { key: "sony-dualsense-ps5", cat: "gaming", re: /dualsense/ },
  { key: "xbox-elite-2", cat: "gaming", re: /xbox elite wireless controller series 2/ },
  { key: "xbox-wireless-controller", cat: "gaming", re: /xbox wireless controller/ },
  { key: "corsair-t1-race", cat: "gaming", re: /corsair t1 race/ },
  { key: "dxracer-air", cat: "gaming", re: /dxracer air/ },
  { key: "asus-rog-destrier", cat: "gaming", re: /rog destrier/ },
  { key: "asus-rog-courser", cat: "gaming", re: /rog sl302 courser/ },
  // grocery / pharmacy / personal care
  { key: "almarai-full-fat", cat: "grocery", re: /almarai.*full fat/ },
  { key: "almarai-low-fat", cat: "grocery", re: /almarai.*low fat/ },
  { key: "baraka-dates", cat: "grocery", re: /baraka dates/ },
  { key: "lulu-dates", cat: "grocery", re: /lulu dates/ },
  { key: "ferrero-rocher", cat: "grocery", re: /ferrero rocher/ },
  { key: "afia-oil", cat: "grocery", re: /afia pure/ },
  { key: "basmati-rice", cat: "grocery", re: /basmati rice/ },
  { key: "prolife-pro-heroes", cat: "grocery", re: /prolife pro heroes/ },
  { key: "nivea-soft", cat: "personal-care", re: /nivea soft/ },
  { key: "nivea-creme-tin", cat: "personal-care", re: /nivea creme tin/ },
  { key: "nivea-moisturizing", cat: "personal-care", re: /nivea moisturizing cream/ },
  { key: "nivea-men-fairness", cat: "personal-care", re: /nivea men.*fairness/ },
  { key: "nivea-men-sensitive", cat: "personal-care", re: /nivea men.*after shave/ },
  { key: "nivea-sun", cat: "personal-care", re: /nivea sun/ },
  { key: "perfume-pret-a-porter", cat: "personal-care", re: /pret a porter/ },
  { key: "perfume-air-val", cat: "personal-care", re: /اير فال|air val/ },
  { key: "dove-daily-care", cat: "personal-care", re: /dove.*daily care/ },
  { key: "dove-intensive-repair", cat: "personal-care", re: /dove.*intensive repair/ },
  { key: "loreal-elvive", cat: "personal-care", re: /loreal elvive/ },
  { key: "herbal-essences", cat: "personal-care", re: /herbal essences/ },
  { key: "head-shoulders", cat: "personal-care", re: /head shoulders/ },
  { key: "big-d-carpet-shampoo", cat: "personal-care", re: /big d carpet shampoo/ },
  { key: "panadol-advance", cat: "pharmacy", re: /panadol advance/ },
  { key: "lusine-apple-puff", cat: "grocery", re: /apple puff/ },
  { key: "s26-formula", cat: "grocery", re: /\bs ?26\b.*(gold|pdf|ultima)|wyeth|infant formula|baby milk/ },
  // water / flossers / dispensers
  { key: "xiaomi-water-flosser", cat: "personal-care", re: /xiaomi water flosser/ },
  { key: "waterpik-freedom", cat: "personal-care", re: /waterpik.*freedom|wf 03me012/ },
  { key: "orca-flosser", cat: "personal-care", re: /orca portable water flosser/ },
  { key: "panasonic-water-purifier", cat: "appliances", re: /panasonic water purifier/ },
  { key: "midea-water-dispenser", cat: "appliances", re: /midea water dispenser|yl1635t/ },
  { key: "hitachi-dispenser-top", cat: "appliances", re: /hitachi.*top loading/ },
  { key: "hitachi-dispenser-bottom", cat: "appliances", re: /hitachi.*bottom loading/ },
  { key: "naturehike-water-bag", cat: "kitchen", re: /naturehike outdoor water/ },
  // Arabic toasters
  { key: "uakeen-toaster", cat: "appliances", re: /uakeen/ },
  { key: "akai-toaster", cat: "appliances", re: /akai.*toaster|bl685/ },
];

/* ------------------------------------------------------------------ */
/* Attribute extraction — the stated facts that make a variant,        */
/* independent of the matcher's canonicalFields.                      */
/* ------------------------------------------------------------------ */
const COLORS = [
  ["black", /\bblack\b/], ["white", /\bwhite\b/], ["blue", /\bblue\b/],
  ["sky blue", /\bsky ?blue\b/], ["gray", /\bgr[ae]y\b/], ["silver", /\bsilver\b/],
  ["gold", /\bgold\b/], ["violet", /\bviolet\b/], ["burgundy", /\bburgundy\b/],
  ["cream", /\bcream\b/], ["midnight", /\bmidnight\b/], ["starlight", /\bstarlight\b/],
  ["porcelain", /\bporcelain\b/], ["glacier", /\bglacier\b/], ["navy", /\bnavy\b/],
  ["orange", /\borange\b/], ["yellow", /\byellow\b/], ["purple", /\bpurple\b/],
  ["beige", /\bbeige\b/], ["red", /\bred\b/], ["teal", /\bteal\b/],
  ["graphite", /\bgraphite\b/], ["titanium", /\btitanium\b/], ["moonstone", /\bmoonstone\b/],
  ["obsidian", /\bobsidian\b/], ["indigo", /\bindigo\b/], ["emerald", /\bemerald\b/],
];

function norm(title) {
  return title
    .toLowerCase()
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[إأآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/[^\p{L}\p{N}.]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/\b(\d{1,2}) (\d) (inch|inches|in)\b/g, "$1.$2 inch")
    .replace(/\b(\d{1,2}) (\d{1,2}) cft\b/g, "$1.$2 cft")
    .replace(/\b(\d{2,3}) (\d{3}) btu\b/g, "$1$2 btu");
}

function familyOf(title) {
  const n = norm(title);
  for (const f of FAMILIES) if (f.re.test(n)) return f;
  return null;
}

function canonUnit(u) {
  const m = { l: "l", ltr: "l", liter: "l", litre: "l", ml: "ml", kg: "kg", g: "g", cft: "cft", btu: "btu", ton: "ton" };
  return m[u] ?? u;
}

const BRAND_PATTERNS = [
  ["samsung", /samsung/], ["apple", /apple/], ["xiaomi", /xiaomi/], ["honor", /honor/],
  ["realme", /realme/], ["sony", /sony/], ["huawei", /huawei/], ["hisense", /hisense/],
  ["tcl", /tcl/], ["sharp", /sharp/], ["toshiba", /toshiba/], ["philips", /philips/],
  ["kenwood", /kenwood/], ["black+decker", /black[\s+]*(?:and[\s+]*)?decker/], ["wansa", /wansa/],
  ["midea", /midea/], ["panasonic", /panasonic/], ["dyson", /dyson/],
  ["delonghi", /delonghi/], ["krups", /krups/], ["lepresso", /lepresso/],
  ["aerolatte", /aerolatte/], ["eufy", /eufy/], ["govee", /govee/],
  ["tp-link", /tp[\s-]?link/], ["mercusys", /mercusys/], ["zte", /zte/], ["asus", /asus/],
  ["corsair", /corsair/], ["dxracer", /dxracer/], ["canon", /canon/], ["epson", /epson/],
  ["hp", /\bhp\b/], ["ikon", /ikon/], ["taurus", /taurus/], ["vestel", /vestel/],
  ["daewoo", /daewoo/], ["hitachi", /hitachi/], ["waterpik", /waterpik/], ["orca", /orca/],
  ["almarai", /almarai/], ["baraka", /baraka/], ["lulu", /lulu/], ["dove", /dove/],
  ["loreal", /loreal/], ["herbal-essences", /herbal essences/], ["head-shoulders", /head shoulders/],
  ["ferrero", /ferrero/], ["daawat", /daawat/], ["indus-valley", /indus valley/],
  ["afia", /afia/], ["gameon", /gameon/], ["akai", /akai/],
  ["uakeen", /uakeen/], ["nivea", /nivea/], ["colgate", /colgate/], ["panadol", /panadol/],
  ["prolife", /prolife/], ["naturehike", /naturehike/], ["anker", /anker/],
  ["soundcore", /soundcore/], ["bose", /bose/], ["ugreen", /ugreen/], ["belkin", /belkin/],
  ["gravastar", /gravastar/], ["yamaha", /yamaha/], ["smartix", /smartix/],
  ["pret-a-porter", /pret a porter/], ["air-val", /اير فال|air val/], ["sultan", /sultan/],
  ["nutricook", /nutricook/], ["lusine", /lusine/], ["dr-kadi", /dr kadi/],
  ["siafa", /siafa/], ["fanttik", /fanttik/], ["featherweight", /featherweight/],
  ["google", /google/], ["microsoft", /microsoft/], ["ferrari", /ferrari/],
];

function attrsOf(title) {
  const n = norm(title);
  const out = {};
  // storage: gb/tb that are not RAM; when several are stated take the largest
  // (phones state RAM and storage in one title: 12GB RAM / 512GB).
  const noRam = n.replace(/\b\d+\s?(gb|tb)\s?(ram|ddr\d?)\b/g, " ");
  const storageMatches = [...noRam.matchAll(/\b(\d+)\s?(gb|tb)\b/g)]
    .map((m) => ({ v: Number(m[1]) * (m[2] === "tb" ? 1024 : 1), s: `${m[1]}${m[2]}` }))
    .sort((a, b) => b.v - a.v);
  if (storageMatches.length) out.storage = storageMatches[0].s;
  let size = n.match(/\b(\d+(?:\.\d+)?)\s?(inch|inches|in)\b/) || n.match(/\b(\d+(?:\.\d+)?)\s?["”]/);
  if (!size && /\b(macbook air|ipad)\b/.test(n)) {
    const bare = n.match(/\b(11|13|15|16|17)\b/);
    if (bare) size = [null, bare[1], "in"];
  }
  if (size) out.size = `${size[1]}in`;
  const cap = n.match(/\b(\d+(?:\.\d+)?)\s?(kg|ltr|liter|litre|ml|cft|btu|ton|l)\b/);
  if (cap) out.capacity = `${cap[1]}${canonUnit(cap[2])}`;
  const pack = n.match(/\b(\d+)\s?x\s?(\d+(?:\.\d+)?)\s?(ml|g|l|kg)\b/);
  if (pack) out.pack = `${pack[1]}x${pack[2]}${canonUnit(pack[3])}`;
  const tablets = n.match(/\b(\d+)\s?(tablets|tablet|capsules|caps|pcs|pieces)\b/);
  if (tablets) out.count = `${tablets[1]}${tablets[2]}`;
  for (const [c, re] of COLORS) {
    if (re.test(n)) { out.color = c; break; }
  }
  const region = n.match(/\b(middle east|ksa|japanese|us version|international version|global version|chinese|eu)\b/);
  if (region) out.region = region[1];
  if (/\brenewed\b|\brefurbished\b|\bopen box\b/.test(n)) out.condition = "renewed";
  if (/\bps5\b/.test(n)) out.platform = "ps5";
  if (/\bps4\b/.test(n)) out.platform = "ps4";
  if (/\bleitzphone\b/.test(n)) out.edition = "leitzphone";
  const ch = n.match(/\b(barbie|paw patrol)\b/) || title.match(/باربي|باو باترول/);
  if (ch) out.character = ch[1] ?? ch[0];
  const stage = n.match(/\bstage ?(\d)\b/);
  if (stage) out.stage = stage[1];
  for (const [b, re] of BRAND_PATTERNS) {
    if (re.test(n)) { out.brand = b; break; }
  }
  return out;
}

const ATTR_ORDER = ["storage", "size", "capacity", "pack", "count", "color", "region", "condition", "platform", "edition", "character", "stage"];

/* Category keyword fallback, used only to prove two unclassified titles are
 * from different departments (never to label same/variant). */
function catOf(title) {
  const n = norm(title);
  const rules = [
    ["phones", /iphone|galaxy|pixel|honor|xiaomi|redmi|realme|phone|mobile|5g/],
    ["tablets", /ipad|tablet/],
    ["laptops", /macbook|laptop|probook/],
    ["audio", /airpods|headphone|earbud|buds|soundcore|bose|hitune|speaker/],
    ["tv", /\btv\b|qled|oled/],
    ["appliances", /air fryer|microwave|blender|refrigerator|fridge|washing machine|washer|air conditioner|vacuum|coffee|frother|ice cream maker|iron|kettle|toaster|oven|dishwasher|purifier|fan|freezer/],
    ["grocery", /milk powder|infant formula|dates|rice|oil|water|detergent|diapers|puff/],
    ["pharmacy", /panadol|tablet|capsule|vitamin/],
    ["personal-care", /nivea|cream|lotion|balm|shampoo|toothpaste|perfume|عطر/],
    ["printers", /printer/],
    ["networking", /router/],
    ["power", /power bank/],
    ["keyboards", /keyboard/],
    ["watches", /watch/],
    ["toys", /soccer ball/],
    ["kitchen", /container|bottle/],
  ];
  for (const [c, re] of rules) if (re.test(n)) return c;
  return "other";
}

function labelPair(a, b) {
  const fa = familyOf(a.title);
  const fb = familyOf(b.title);
  if (!fa || !fb || fa.key !== fb.key) {
    const ca = fa ? fa.cat : catOf(a.title);
    const cb = fb ? fb.cat : catOf(b.title);
    const ka = fa ? fa.key : `unclassified (${ca})`;
    const kb = fb ? fb.key : `unclassified (${cb})`;
    return { label: "different", note: `Different product families: ${ka} vs ${kb}.` };
  }
  const aa = attrsOf(a.title);
  const ab = attrsOf(b.title);
  if (aa.brand && ab.brand && aa.brand !== ab.brand) {
    return { label: "different", note: `Different brands within ${fa.key}: ${aa.brand} vs ${ab.brand}.` };
  }
  const diffs = [];
  for (const k of ATTR_ORDER) {
    if (aa[k] && ab[k] && aa[k] !== ab[k]) diffs.push(`${k}: ${aa[k]} vs ${ab[k]}`);
  }
  if (diffs.length) return { label: "variant", note: `Variant of ${fa.key}: ${diffs.join("; ")}.` };
  const stated = ATTR_ORDER.filter((k) => aa[k] || ab[k]).map((k) => `${k}=${aa[k] ?? ab[k]}`);
  return {
    label: "same",
    note: stated.length
      ? `Same SKU (${fa.key}): no stated attribute differs (${stated.join(", ")}).`
      : `Same SKU (${fa.key}): titles state no differing attribute.`,
  };
}

/* ------------------------------------------------------------------ */
/* Deterministic PRNG.                                                */
/* ------------------------------------------------------------------ */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function shuffle(items, seed) {
  const rnd = mulberry32(seed);
  const out = items.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const corpus = JSON.parse(fs.readFileSync(CORPUS, "utf8"));
const titles = corpus.titles;
console.log(`Corpus: ${titles.length} captured titles (${corpus.captured_at})`);

const byFamily = new Map();
const unclassified = [];
for (const t of titles) {
  const f = familyOf(t.title);
  if (!f) { unclassified.push(t); continue; }
  if (!byFamily.has(f.key)) byFamily.set(f.key, []);
  byFamily.get(f.key).push(t);
}
console.log(`Families with 2+ titles: ${[...byFamily.values()].filter((v) => v.length > 1).length}`);
console.log(`Unclassified titles: ${unclassified.length}`);

/* ---- same / variant candidates: within a family ---- */
const sameByCat = new Map();
const variantByCat = new Map();
const withinDifferent = [];
for (const [key, list] of byFamily) {
  if (list.length < 2) continue;
  const cat = familyOf(list[0].title)?.cat ?? "other";
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const { label, note } = labelPair(list[i], list[j]);
      const rec = { a: list[i], b: list[j], label, note, family: key };
      if (label === "different") { withinDifferent.push(rec); continue; }
      const target = label === "same" ? sameByCat : variantByCat;
      if (!target.has(cat)) target.set(cat, []);
      target.get(cat).push(rec);
    }
  }
}
for (const map of [sameByCat, variantByCat]) {
  for (const [cat, list] of map) map.set(cat, shuffle(list, 0x51 + cat.length));
}
const sameAvail = [...sameByCat.values()].reduce((n, v) => n + v.length, 0);
const variantAvail = [...variantByCat.values()].reduce((n, v) => n + v.length, 0);
console.log(`Within-family candidates: same ${sameAvail}, variant ${variantAvail}`);

/* ---- different candidates: curated bad cases first, then cross-family ---- */
const CURATED = [
  ["maggi air fryer hot buffalo mix 65 g", "black decker af3500 air fryer"],
  ["sultan microwave container round black with lid", "black decker mz2005p b5 microwave oven 700w 20l black"],
  ["dr kadi kd9096 vacuum bottle 1900 ml", "dyson v11 advanced cordless vacuum"],
  ["siafa sukkary vacuum dates 1 kg", "dyson v11 advanced cordless vacuum"],
  ["ferrari machine sewn soccer ball size 5", "delonghi coffee machine stilosa manual espresso maker 15 bar ec260 bk"],
  ["colgate sensitive pro whitening toothpaste 75ml", "apple airpods pro 3"],
  ["lusine apple puff 70 g", "watch series 12 gps 46mm"],
  ["eufy e10 portable milk cooler", "lepresso forthmate 3 in1 milk frother interchangeable whisks"],
  ["hp laptop amd ryzen 5 8gb ram 512gb ssd amd radeon 15.6 inch windows 11 home 15 fc0070ne silver", "hp officejet pro 9130 all in one printer"],
  ["xiaomi router wireless ax dual band dvb4425gl white", "xiaomi portable blender eu"],
  ["nivea soft cream", "nivea sun spf30 moisturising sun lotion 200ml"],
  ["apple ipad air m4 11 inch 128gb wifi blue", "apple airpods pro 3"],
  ["tcl smart google tv 65 inch 4k ultra hd led hdr10 hlg 65p6l black", "samsung 65 inch neo qled 4k vision ai tv 2026 qa65qn70hau"],
  ["honor magic v6 512gb 16gb 5g gold", "honor magic 7 pro 5g"],
  ["black decker af3500 air fryer", "black decker blender bx4030 400w 1mill"],
  ["black decker mz2005p b5 microwave oven 700w 20l black", "toshiba microwave oven 800w 20l mm mm20p white"],
  ["nivea soft cream", "nivea moisturizing cream 60ml"],
  ["apple airpods pro 2", "apple airpods pro 3"],
  ["apple iphone 18 pro 256gb black middle east version", "apple iphone 18 pro max 256gb black ksa version"],
  ["samsung galaxy z fold8 ultra cream", "samsung galaxy z fold"],
  // Arabic-title coverage: same-family Arabic pairs and cross-family pairs
  ["محمصة خبز كهربائية من يواكين UAKEEN، توستر لشريحتين توست بقوة 1000 واط، تصميم ريترو بلون كريمي ومستويات تحميص متعددة", "Akai Electric Toaster BL685 - محمصة خبز كهربائية من اكاي BL685 - Made in Turkey"],
  ["Natural Halfa Grass Storage Basket, Handwoven Plant Pot Cover, Decorative Container سلة زراعة حالفا - وعاء نباتات هالفا (25CM)", "dr kadi kd9096 vacuum bottle 1900 ml"],
  ["عطر Pret A Porter Paris Eau de Parfum للنساء - 100 مل", "اير فال باربي ماء عطر للأطفال 30 مل"],
];

const byNorm = new Map(titles.map((t) => [norm(t.title), t]));
const curated = [];
for (const [a, b] of CURATED) {
  const ta = byNorm.get(norm(a));
  const tb = byNorm.get(norm(b));
  if (!ta || !tb) { console.log(`  curated pair skipped (title not in corpus): ${a} / ${b}`); continue; }
  const { note } = labelPair(ta, tb);
  curated.push({ a: ta, b: tb, label: "different", note, family: "curated" });
}
console.log(`Curated different pairs: ${curated.length}`);

const curatedKeys = new Set(curated.map((p) => `${norm(p.a.title)}|${norm(p.b.title)}`));
const crossByCat = new Map();
for (let i = 0; i < titles.length; i++) {
  for (let j = i + 1; j < titles.length; j++) {
    const a = titles[i];
    const b = titles[j];
    const fa = familyOf(a.title);
    const fb = familyOf(b.title);
    if (fa && fb && fa.key === fb.key) continue;
    const ca = fa ? fa.cat : catOf(a.title);
    const cb = fb ? fb.cat : catOf(b.title);
    // a pair is only labelled different when at least one side is classified,
    // or when the two unclassified titles are from different departments.
    if (!fa && !fb && ca === cb) continue;
    if (!fa && !fb && ca === "other" && cb === "other") continue;
    const key = `${norm(a.title)}|${norm(b.title)}`;
    if (curatedKeys.has(key)) continue;
    const { note } = labelPair(a, b);
    const rec = { a, b, label: "different", note, family: "cross" };
    if (!crossByCat.has(ca)) crossByCat.set(ca, []);
    crossByCat.get(ca).push(rec);
  }
}
for (const [cat, list] of crossByCat) crossByCat.set(cat, shuffle(list, 0x71 + cat.length));
for (const rec of withinDifferent) {
  const c = familyOf(rec.a.title)?.cat ?? catOf(rec.a.title);
  if (!crossByCat.has(c)) crossByCat.set(c, []);
  crossByCat.get(c).push(rec);
}
for (const [cat, list] of crossByCat) crossByCat.set(cat, shuffle(list, 0x71 + cat.length));
const crossAvail = [...crossByCat.values()].reduce((n, v) => n + v.length, 0);
console.log(`Cross-family different candidates: ${crossAvail}`);

/* ------------------------------------------------------------------ */
/* Selection — exact 500, balanced across categories, deterministic.   */
/* ------------------------------------------------------------------ */
const TARGETS = { same: 200, variant: 150, different: 150 };

function roundRobinByCategory(map, want, seed) {
  const cats = shuffle([...map.keys()], seed);
  const idx = new Map(cats.map((c) => [c, 0]));
  const out = [];
  let progressed = true;
  while (out.length < want && progressed) {
    progressed = false;
    for (const c of cats) {
      const list = map.get(c);
      const i = idx.get(c);
      if (i < list.length) {
        out.push(list[i]);
        idx.set(c, i + 1);
        progressed = true;
        if (out.length >= want) break;
      }
    }
  }
  return out;
}

const picked = {
  same: roundRobinByCategory(sameByCat, TARGETS.same, 0x1001),
  variant: roundRobinByCategory(variantByCat, TARGETS.variant, 0x2002),
  different: [
    ...curated,
    ...roundRobinByCategory(crossByCat, TARGETS.different - curated.length, 0x3003),
  ].slice(0, TARGETS.different),
};

let deficit = 500 - (picked.same.length + picked.variant.length + picked.different.length);
if (deficit > 0) {
  const used = new Set(Object.values(picked).flat().map((p) => `${norm(p.a.title)}|${norm(p.b.title)}`));
  const extra = [
    ...roundRobinByCategory(sameByCat, sameAvail, 0x1001),
    ...roundRobinByCategory(variantByCat, variantAvail, 0x2002),
    ...roundRobinByCategory(crossByCat, crossAvail, 0x3003),
  ].filter((p) => !used.has(`${norm(p.a.title)}|${norm(p.b.title)}`));
  const take = extra.slice(0, deficit);
  for (const p of take) {
    if (p.label === "same") picked.same.push(p);
    else if (p.label === "variant") picked.variant.push(p);
    else picked.different.push(p);
  }
  deficit -= take.length;
}

const all = [
  ...picked.different.map((p) => ({ ...p, label: "different" })),
  ...picked.same.map((p) => ({ ...p, label: "same" })),
  ...picked.variant.map((p) => ({ ...p, label: "variant" })),
];
console.log(`Selected: same ${picked.same.length}, variant ${picked.variant.length}, different ${picked.different.length}, total ${all.length}`);

/* ---- write ---- */
const lines = all.map((p, i) => {
  const id = `g${String(i + 1).padStart(4, "0")}`;
  const fa = familyOf(p.a.title);
  const fb = familyOf(p.b.title);
  const side = (t) => ({
    title: t.title,
    merchant: t.source === "offer" ? t.merchant : "catalog",
    lang: /[\u0600-\u06FF]/.test(t.title) ? "ar" : "en",
    query: t.query ?? "",
    product_id: t.product_id ?? "",
  });
  return JSON.stringify({
    id,
    category: fa?.cat ?? fb?.cat ?? catOf(p.a.title),
    label: p.label,
    a: side(p.a),
    b: side(p.b),
    note: p.note,
    captured_at: corpus.captured_at,
  });
});
fs.writeFileSync(OUT, lines.join("\n") + "\n");
console.log(`Wrote ${lines.length} pairs to ${OUT}`);

/* ---- distribution report ---- */
const cats = {};
for (const p of all) {
  const c = familyOf(p.a.title)?.cat ?? familyOf(p.b.title)?.cat ?? catOf(p.a.title);
  cats[c] = (cats[c] ?? 0) + 1;
}
console.log("Categories:", JSON.stringify(cats));
const ar = all.filter((p) => /[\u0600-\u06FF]/.test(p.a.title + p.b.title)).length;
console.log(`Pairs containing an Arabic title: ${ar}`);
const langs = {};
for (const p of all) for (const s of [p.a, p.b]) langs[s.lang] = (langs[s.lang] ?? 0) + 1;
console.log("Side languages:", JSON.stringify(langs));
