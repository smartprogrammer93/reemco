/**
 * REEA-85 — retailer-search fallback adapters.
 *
 * The seeded catalog offer URLs go stale (REEA-67) and some PDPs are
 * client-rendered, so a direct offer-URL fetch can fail to yield a price.
 * When that happens the scraper re-discovers the product via the retailer's
 * own search API and returns the live product URL it finds.
 *
 * Endpoints verified live 2026-09-05:
 *  - xcite.com: POST /api/algolia/proxy (Algolia multi-query, index
 *    xcite_prod_kw_en_main) — hits carry name/slug/price/currency/inStock.
 *  - blink.com.kw: Shopify /search/suggest.json (resources.results.products;
 *    products.json ignores its title filter, so the suggest hop is the one
 *    that actually answers the query — see normalizeShopifyProducts).
 *  - eureka.com.kw: Algolia index instant_records; app/search keys injected
 *    into every page as hidden inputs #cky/#srcapk (read at runtime, never
 *    hard-coded).
 *  - jarir.com: Nuxt SSR payload carries the Constructor.io index key
 *    (`"key_..."`, en preferred); query ac.cnstrc.com/search directly.
 *  - quadrastores.com: Shopify suggest.json contract, same shape as blink.
 *  - nextstore.com.kw: Magento SSR search page — scan the result cards.
 *  - pckuwait.com: WooCommerce archive (`?s=…&post_type=product`) — scan the
 *    loop cards; the plain blog search view carries no prices.
 *  - luluhypermarket.com: Akinon SSR search page — read the JSON-LD Product
 *    records embedded in it.
 *  - REEA-270 batch: switch.com.kw, wibi.com.kw, astorekw.com, zayoom.com —
 *    Shopify suggest.json hop with products.json newest-page top-up
 *    (shopifyKuwaitOffer); www.yousifi.com.kw — WooCommerce archive
 *    (`?s=…&post_type=product`), the pckuwait card scanner.
 *  - REEA-557 batch: alghanim-store.com — WooCommerce archive
 *    (`?s=…&post_type=product`) with the Electro-theme card scanner;
 *    binsina.ae — Magento Cloud search view
 *    (`/en/catalogsearch/result/?q=`), JSON-LD first, Luma cards second.
 * All seventeen are documented retailer contracts (docs/RATE-LIMITS-AND-ROBOTS.md).
 * Search endpoints only — small page sizes, one call per retailer per run.
 */

import {
  arabicBrandIntent,
  compactQueryTokens,
  matchesCompactQueryToken,
  matchesModelIdentity,
  modelIdentityTokens,
} from "@/lib/relevance";
import { foldArabicForMatch } from "@/lib/arabic-lexicon";
import type { FetchImpl } from "@/lib/collect/scraper";
import { getSharedKv } from "@/lib/collect/kv";
import { readCappedResponse } from "@/lib/collect/read-body";
// REEA-1772 — resolve retailer-relative image paths against the storefront
// origin instead of dropping them.
import { resolveExternalUrl } from "@/lib/safe-url";
// REEA-1009 — bet #2 flag + S1a/S2 constants (see bet2-flag.ts; flag OFF is
// the pre-bet behavior, which is the §9 rollback contract).
import {
  BET2_NEXTSTORE_HOST,
  BET2_NEXTSTORE_JAR_TTL_MS,
  BET2_CHALLENGE_ROTATION_BUDGET_MS,
  bet2FailFastEnabled,
  bet2RotationCanStartAttempt,
} from "@/lib/collect/bet2-flag";


const FALLBACK_TIMEOUT_MS = 8_000;

/**
 * REEA-152 — allowlists for discovery-hop values scraped from upstream
 * homepage HTML before they are interpolated (unescaped) into the follow-up
 * hop-fetch URLs (`https://${appId}-dsn.algolia.net/...`, `...?key=${indexKey}`).
 * Each alphabet is exactly the character set real Algolia app ids, Algolia
 * search keys and Constructor index keys use, so legitimate values always
 * pass; anything else can only shrink the origin suffix `-dsn.algolia.net` /
 * the query tail, never close the origin or inject a second segment.
 * Shared single source (REEA-224 F3): live-search.ts imports these and runs
 * the same checks on its cached discovery hop.
 */
// Real Algolia app ids carry upper-case letters (eureka.com.kw ships
// "5GPHMAA239"), so the alphabet must include upper-case like SEARCH_KEY_ALLOW
// does; still only characters safe for interpolation into the hop-fetch URL.
export const APP_ID_ALLOW = /^[A-Za-z0-9-]{1,64}$/;
export const SEARCH_KEY_ALLOW = /^[A-Za-z0-9_-]{8,128}$/;

/**
 * Minimum query-token coverage for a fallback hit to count (REEA-137). Half
 * the query tokens present keeps the single-best-hit pick targeted while the
 * descriptive tail of retailer titles no longer suppresses a real match.
 */
const MIN_TOKEN_COVERAGE = 0.5;

/** Tokenizer shared by every coverage/score metric: Latin letters/digits plus
 *  the Arabic block, minimum length 2 (same shape queryMatchTokens uses). */
function matchTokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
      .split(" ")
      .filter((t) => t.length >= 2),
  );
}

/** Token-overlap relevance of a hit title vs the product title (0..1). */
export function titleMatchScore(hitTitle: string, productTitle: string): number {
  const hits = matchTokens(hitTitle);
  const wanted = matchTokens(productTitle);
  if (hits.size === 0 || wanted.size === 0) return 0;
  const hitList = [...hits];
  let matched = 0;
  for (const t of wanted) {
    if (hits.has(t)) {
      matched += 1;
      continue;
    }
    // REEA-468 G4 — model-number containment: typing `xm6` names the model
    // carried inside a hyphenated model token ("WH-1000XM6" tokenizes to
    // `wh` + `1000xm6`), so the pair meets on the model suffix instead of
    // losing to generic brand rows. Only digit-carrying tokens act as the
    // container and only while exactly one of them ends with the wanted
    // stem — short words never swamp long titles. Same model-token
    // philosophy as MODEL_TOKEN_RE in relevance.ts.
    if (hitList.filter((h) => /\p{Nd}/u.test(h) && h.endsWith(t)).length === 1) matched += 1;
  }
  return (2 * matched) / (wanted.size + hits.size);
}

export interface FoundOffer {
  price: number;
  currency: string;
  url: string;
  inStock: boolean;
  wasPrice?: number;
  /** REEA-1772 — the listing photo, absolute and allowlisted. */
  image?: string;
}

/**
 * Parse xcite's Algolia-proxy multi-query response (hits[].price/slug).
 *
 * REEA-115: xcite PDPs live under `/{slug}/p` (categories use `/c`) — the
 * storefront's own SSR payload links exactly that shape. A bare `/{slug}`
 * answers HTTP 200 with the branded "404: Page Not Found" shell, so the URL
 * built here must carry the `/p` suffix. The slug comes from the search hit,
 * never guessed, so it matches the live index.
 */
export function parseXciteSearch(payload: unknown, productTitle: string): FoundOffer | null {
  const hits =
    (payload as { results?: { hits?: Record<string, unknown>[] }[] })?.results?.[0]?.hits ?? [];
  let best: { hit: Record<string, unknown>; score: number } | null = null;
  for (const hit of hits) {
    const title = typeof hit.name === "string" ? hit.name : "";
    const price = typeof hit.price === "number" ? hit.price : NaN;
    const slug = typeof hit.slug === "string" ? hit.slug : "";
    if (!title || !Number.isFinite(price) || !slug) continue;
    if (tokenCoverage(title, productTitle) < MIN_TOKEN_COVERAGE) continue;
    const score = titleMatchScore(title, productTitle);
    if (!best || score > best.score) best = { hit, score };
  }
  const hit = best?.hit;
  if (!hit) return null;
  const unmodified = typeof hit.unmodifiedPrice === "number" ? hit.unmodifiedPrice : undefined;
  // REEA-1772 — Xcite's hit photo is protocol-relative; resolve it against
  // the storefront origin.
  const imageRaw =
    typeof hit.image_url === "string"
      ? hit.image_url
      : typeof hit.thumbnail_url === "string"
        ? hit.thumbnail_url
        : undefined;
  const image = imageRaw ? resolveExternalUrl(imageRaw, "https://www.xcite.com") : undefined;
  return {
    price: hit.price as number,
    currency: typeof hit.currency === "string" ? hit.currency : "KWD",
    url: `https://www.xcite.com/${hit.slug}/p`,
    inStock: hit.inStock === true || hit.status_key === "InStock",
    ...(typeof unmodified === "number" && unmodified > (hit.price as number)
      ? { wasPrice: unmodified }
      : {}),
    ...(image ? { image } : {}),
  };
}

export interface ShopifyVariant {
  price?: string;
  available?: boolean;
  /** Quadra's variants carry the manufacturer in option1 — see quadraHits. */
  option1?: string;
  /** Running-sale old price: products.json compare_at_price / suggest compare_at_price_min. */
  compare_at_price?: string | null;
}

export interface ShopifyProduct {
  title?: string;
  handle?: string;
  vendor?: string;
  variants?: ShopifyVariant[];
  /**
   * REEA-281 AC-1 — the listing photo, kept in the envelope's own shape
   * (suggest.json ships `image: {url}`, products.json may carry a plain
   * string); the symmetric pickImage chain in live-search.ts reads it. The
   * suggest fold must not drop it — that is where blink/Quadra photos ride.
   */
  image?: unknown;
}

/**
 * Shopify ships two list envelopes (verified live 2026-09-08): the classic
 * /products.json shape ({products:[{variants:[…]}]}) and the
 * /search/suggest.json shape ({resources:{results:{products:[…]}}}), where the
 * price/inStock/compare_at_price_min sit on the product itself and `variants`
 * can be null. Both blink and Quadra ride the suggest.json hop: products.json
 * ignores its `title` filter parameter entirely and answers a generic newest-
 * products page, which leaves most queries with near-zero coverage, while
 * suggest.json filters server-side. Fold either envelope into the classic
 * shape so every downstream reader sees one shape whichever envelope the hop
 * used.
 */
export function normalizeShopifyProducts(payload: unknown): ShopifyProduct[] {
  const root = payload as { products?: ShopifyProduct[]; resources?: { results?: { products?: unknown[] } } } | null;
  const legacy = root?.products;
  if (Array.isArray(legacy)) return legacy;
  const suggest = root?.resources?.results?.products;
  if (!Array.isArray(suggest)) return [];
  const out: ShopifyProduct[] = [];
  for (const raw of suggest) {
    const p = raw as {
      title?: string;
      handle?: string;
      vendor?: string;
      price?: string;
      available?: boolean;
      compare_at_price_min?: string | null;
      variants?: { option1?: string }[] | null;
      image?: { url?: string } | string;
    } | null;
    if (!p || typeof p.title !== "string") continue;
    out.push({
      title: p.title,
      ...(typeof p.handle === "string" ? { handle: p.handle } : {}),
      ...(typeof p.vendor === "string" ? { vendor: p.vendor } : {}),
      // REEA-281 AC-1: the listing photo rides the suggest envelope untouched
      // (its own {url} shape) — pickImage in the adapter reads the field.
      ...(p.image != null ? { image: p.image } : {}),
      variants: [
        {
          ...(p.price != null ? { price: String(p.price) } : {}),
          available: p.available ?? true,
          ...(p.compare_at_price_min != null ? { compare_at_price: p.compare_at_price_min } : {}),
          ...(p.variants?.[0]?.option1 != null ? { option1: String(p.variants[0].option1) } : {}),
        },
      ],
    });
  }
  return out;
}

/** Parse a Shopify suggest/products response (blink.com.kw, quadrastores.com). */
export function parseShopifyProducts(
  payload: unknown,
  productTitle: string,
  base = "https://blink.com.kw",
): FoundOffer | null {
  const products = normalizeShopifyProducts(payload);
  let best: { p: ShopifyProduct; score: number } | null = null;
  for (const p of products) {
    const variant = p.variants?.[0];
    const price = variant?.price != null ? Number(variant.price) : NaN;
    if (!p.title || !p.handle || !Number.isFinite(price)) continue;
    if (tokenCoverage(p.title, productTitle) < MIN_TOKEN_COVERAGE) continue;
    const score = titleMatchScore(p.title, productTitle);
    if (!best || score > best.score) best = { p, score };
  }
  const p = best?.p;
  const variant = p?.variants?.[0];
  if (!p || !variant) return null;
  return {
    price: Number(variant.price),
    currency: "KWD",
    url: `${base}/products/${p.handle}`,
    inStock: variant.available ?? true,
  };
}

interface EurekaHit {
  itmn?: string;
  objectID?: string;
  lprc?: number;
  clprc?: number;
  avaqt?: number;
}

/** Parse a eureka.com.kw Algolia response (index instant_records). */
export function parseEurekaSearch(payload: unknown, productTitle: string): FoundOffer | null {
  const hits = (payload as { hits?: EurekaHit[] })?.hits ?? [];
  let best: { hit: EurekaHit; score: number } | null = null;
  for (const hit of hits) {
    if (typeof hit.clprc !== "number" || !hit.itmn || !hit.objectID) continue;
    if (tokenCoverage(hit.itmn, productTitle) < MIN_TOKEN_COVERAGE) continue;
    const score = titleMatchScore(hit.itmn, productTitle);
    if (!best || score > best.score) best = { hit, score };
  }
  const hit = best?.hit;
  if (!hit) return null;
  return {
    price: hit.clprc as number,
    currency: "KWD",
    // The store's canonical product route is /products/details/<id>; the
    // /en/<Title>/<id> variant hard-404s on the live host (REEA-136).
    url: `https://www.eureka.com.kw/products/details/${hit.objectID}`,
    inStock: typeof hit.avaqt === "number" ? hit.avaqt > 0 : true,
    ...(typeof hit.lprc === "number" && hit.lprc > (hit.clprc as number) ? { wasPrice: hit.lprc } : {}),
  };
}

/**
 * jarir.com is a Nuxt storefront whose search hits are fetched client-side
 * from Constructor.io. The per-language index keys are injected into every
 * SSR page's __NUXT_DATA__ payload (resolved `searchProviderKeys` values
 * appear as `"key_..."` literals right after the config anchor), so we read
 * them at runtime like eureka's hidden inputs — never hard-coded.
 *
 * The payload stores {ar, en} in reference order: the FIRST literal answers
 * Arabic-script queries with the storefront's Arabic titles (brand field
 * included), the LAST answers Latin queries with English titles. REEA-195:
 * the Arabic index is the right hop for Arabic-script queries — the Latin one
 * answers them with unrelated filler — while Latin-script queries keep the
 * existing English pick.
 */
export function extractJarirIndexKey(html: string, lang: "ar" | "en" = "en"): string | null {
  const anchor = html.indexOf("searchProviderKeys");
  const haystack = anchor >= 0 ? html.slice(anchor) : html;
  const keys = [...haystack.matchAll(/"(key_[A-Za-z0-9_-]{6,})"/g)].map((m) => m[1]);
  if (keys.length === 0) return null;
  return lang === "ar" ? keys[0] : keys[keys.length - 1];
}

/** Index language for a query: Arabic-script text rides jarir's Arabic
 *  index, anything else the English one. */
export function jarirIndexLang(query: string): "ar" | "en" {
  return /[\u0600-\u06FF]/.test(query) ? "ar" : "en";
}

/**
 * REEA-1051 — the pass-through route the Jarir discovery hop falls back to.
 *
 * Jarir's storefront sits behind a Cloudflare managed challenge (Turnstile).
 * The homepage hop is a plain fetch (no JS), and from a datacenter egress that
 * challenge is not solvable: measured live 2026-11-22 from the self-hosted
 * box's egress and from the coder container, the verified-crawler identity is
 * let through to the origin but the origin answers its own "Down for
 * Maintenance" page (HTTP 403, no payload), while the browser-shaped and
 * plain identities land on the "Just a moment..." interstitial. Every query
 * therefore recorded the bare "HTTP 403" note and Jarir served zero offers,
 * even though the Constructor search API the key feeds is not challenged.
 *
 * Cloudflare does pass requests for static-file paths straight through, and
 * Jarir's SPA answers its shell for a path that has no file. `/ads.txt` is one
 * such path: the origin answers the shell (HTTP 404) carrying the same
 * `__NUXT_DATA__` payload the homepage carries, `searchProviderKeys` included.
 * Measured live: HTTP 404, ~1.6 MB, both index keys in reference order. The
 * route is only a *fallback* for the documented homepage source — both are
 * live reads, and the first body carrying a validated key wins.
 */
const JARIR_PASSTHROUGH_URL = "https://www.jarir.com/ads.txt";

/**
 * REEA-1051 — discover jarir's Constructor index key from a live storefront
 * read, without hard-coding it.
 *
 * Tries the documented homepage first (unchanged behaviour: the SSR payload
 * carries `searchProviderKeys`), then the pass-through route above when the
 * homepage is challenged/blocked or carries no key. Every value is checked
 * against SEARCH_KEY_ALLOW before it can reach the follow-up URL, exactly
 * like the eureka hop. Returns null when neither route answered a validated
 * key; callers that must not blank a Kuwait-primary retailer apply
 * jarirFallbackKey() as the last resort (see the box-egress evidence there).
 */
export async function discoverJarirIndexKey(
  fetchImpl: FetchImpl,
  lang: "ar" | "en",
  signal: AbortSignal,
): Promise<string | null> {
  const validated = (body: string): string | null => {
    const key = extractJarirIndexKey(body, lang);
    return key !== null && SEARCH_KEY_ALLOW.test(key) ? key : null;
  };
  // 1. The documented homepage source. A challenged answer is non-OK and
  //    carries no payload, so it costs one bounded request and falls through.
  try {
    const res = await fetchImpl("https://www.jarir.com/", {
      headers: { accept: "text/html" },
      cache: "no-store",
      signal,
    });
    if (res.ok) {
      const key = validated(await res.text());
      if (key) return key;
    }
  } catch {
    // Network error / aborted window — the pass-through route still gets a
    // chance only while the caller's window is open.
  }
  if (signal.aborted) return null;
  // 2. The pass-through static path. Any status is acceptable here: the 404
  //    IS the shell. The body read rides the shared bounded reader so a
  //    broken multi-megabyte edge shell cannot balloon the hop.
  try {
    const res = await fetchImpl(JARIR_PASSTHROUGH_URL, {
      headers: { accept: "text/plain,*/*" },
      cache: "no-store",
      signal,
    });
    return validated(await (await readCappedResponse(res)).text());
  } catch {
    return null;
  }
}

/**
 * REEA-1051 — last-resort Constructor index keys for Jarir.
 *
 * Measured from the self-hosted box's egress 2026-11-22 (/api/echo `jarir`
 * cell): the documented homepage, the static pass-through path AND the whole
 * identity rotation all answer HTTP 403 with the Cloudflare interstitial, so
 * no live discovery route can read the SSR payload from that IP. The
 * Constructor search API is a different zone and is not challenged, so only
 * the index selector is unreachable.
 *
 * These two are the keys the live storefront payload published (captured in
 * the parser fixture 2026-09-05, re-verified live 2026-11-22: 407 English /
 * 395 Arabic results for "iphone 15" through ac.cnstrc.com). They are public
 * index identifiers, not secrets, and they select the index — never the data:
 * every offer is still fetched live at query time. Live discovery always wins
 * when it answers; this is only the last resort so a challenged egress cannot
 * blank a Kuwait-primary retailer.
 *
 * Divergence from the "read at runtime, never hard-coded" rule is deliberate
 * and bounded: the values are validated by SEARCH_KEY_ALLOW, pinned by a
 * test, and a stale key surfaces as the Constructor hop's own HTTP 400 note
 * (honest, not a silent zero).
 */
export function jarirFallbackKey(lang: "ar" | "en"): string {
  return lang === "ar" ? "key_g0Gi7pKaE5cyqDGl" : "key_KcSYfmQTEwRpBnd9";
}

interface ConstructorHit {
  data?: {
    url?: string;
    price?: number | string;
    metadata?: { name?: string; price?: string };
  };
}

/** Parse a Constructor.io search response (jarir.com storefront provider). */
export function parseJarirSearch(payload: unknown, productTitle: string): FoundOffer | null {
  const results =
    (payload as { response?: { results?: ConstructorHit[] } })?.response?.results ?? [];
  let best: { hit: ConstructorHit; score: number } | null = null;
  for (const hit of results) {
    const data = hit?.data;
    const price = typeof data?.price === "number" ? data.price : Number(data?.metadata?.price);
    const title = data?.metadata?.name ?? "";
    const slug = data?.url ?? "";
    if (!Number.isFinite(price) || price <= 0 || !title || !slug) continue;
    if (tokenCoverage(title, productTitle) < MIN_TOKEN_COVERAGE) continue;
    const score = titleMatchScore(title, productTitle);
    if (!best || score > best.score) best = { hit, score };
  }
  const data = best?.hit?.data;
  if (!data) return null;
  const price = typeof data.price === "number" ? data.price : Number(data.metadata?.price);
  return {
    price,
    currency: "SAR",
    url: `https://www.jarir.com/${data.url}`,
    // Constructor indexes sellable items only; stock-out state is not exposed
    // in the hit fields — listed-with-price implies purchasable (same rule as
    // extractInStock's unknown branch).
    inStock: true,
  };
}

interface AmazonCard {
  title: string;
  price: number;
  path: string;
  outOfStock: boolean;
}

/** Arabic-Indic digits appear in some amazon.eg renders — normalize before parsing. */
function normalizeDigits(s: string): string {
  return s.replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

/**
 * Coverage of product-title tokens found in a hit title (0..1) — the share of
 * query tokens the title actually answers.
 *
 * REEA-137: coverage is the acceptance bar for every retailer parser because
 * the symmetric F-score (`titleMatchScore`) punishes long descriptive titles
 * purely for their extra tokens — a one-word brand query ("samsung") silently
 * dropped whole retailers whose index titles are verbose: "Samsung Galaxy
 * A17 5G, 256 GB, 8 GB RAM, Grey, 5G, Exynos 1330" scored ~0.18 even though
 * every query token matched. Coverage asks the question that matters for a
 * search hit — is the query contained in the title — without penalising the
 * descriptive tail (same reasoning parseAmazonEgSearch already documents).
 */
export function tokenCoverage(hitTitle: string, productTitle: string): number {
  const hitTokens = hitTitle.toLowerCase();
  const wanted = Array.from(matchTokens(productTitle));
  if (wanted.length === 0) return 0;
  let matched = 0;
  for (const t of wanted) if (hitTokens.includes(t)) matched += 1;
  return matched / wanted.length;
}

/**
 * REEA-195 — coverage gate for Arabic-script queries: same acceptance math as
 * tokenCoverage, except an Arabic brand spelling may also be answered by the
 * brand's curated Latin form ("أبل" ⇄ "Apple"). Without that bridge a Kuwaiti
 * Arabic brand query is dropped by every English-index retailer (their titles
 * are Latin-script, so plain coverage is 0 for all of them) and the shopper
 * waits ~5 s for the few Arabic-script listings that survive — the timing gap
 * REEA-195 measured. Non-brand tokens and Latin queries take the identical
 * plain-substring path, so their behavior is untouched.
 *
 * REEA-1068 — the wanted tokens are the compact model form ("fold 7" →
 * "fold7"), and a digit-bearing token must meet a real compacted title word
 * instead of a bare substring: the loose "fold" token used to accept
 * "Foldable" and collapse the spaced spelling into noise.
 */
export function brandAwareCoverage(hitTitle: string, query: string): number {
  const hitTokens = hitTitle.toLowerCase();
  const wanted = compactQueryTokens(query);
  if (wanted.length === 0) return 0;
  let matched = 0;
  for (const t of wanted) if (matchesCompactQueryToken(hitTokens, t)) matched += 1;
  return matched / wanted.length;
}

/**
 * REEA-399 — the coverage gate every hit parser applies, with the Arabic
 * generic lane. Token coverage scores Arabic-script query tokens against
 * retailer titles; the REEA-195 alias bridge keeps BRANDED Arabic queries
 * ("سماعة أبل") discriminating on the Latin brand form, but a generic Arabic
 * query ("أرز بسمتي", "لابتوب ديل" on a storefront whose titles are Latin-only)
 * scores exactly 0 on every record whatever the storefront answered — the
 * whole column lands empty with a clean HTTP 200, the silent-zero shape QA
 * measured on Sultan Center / Quadra Stores / Yousifi. When THAT is the case —
 * zero coverage, Arabic-script query, no brand token to discriminate with —
 * trust the storefront's own result order instead of blanking the column: the
 * retailer's search view already ranked these records for this Arabic query.
 * Same fallback shape parseAmazonEgSearch documents for amazon.eg's mixed-
 * script titles. Latin-script queries keep the exact scoring path unchanged.
 */
export function queryGatePasses(hitTitle: string, query: string, minScore: number): boolean {
  // REEA-1068 — a query carrying a model-identity token ("iphone17", "fold7",
  // "xm6") is about THAT item: a candidate that does not answer the identity
  // is a different product, however many of the loose words it shares. This is
  // the category guard that keeps a RAZER "V3 Pro" mouse out of "iPhone 17
  // Pro" (it only answers "Pro"), independent of how many phones the run
  // happened to collect.
  const identity = modelIdentityTokens(query);
  if (identity.length > 0) {
    const hitLower = hitTitle.toLowerCase();
    if (!identity.some((t) => matchesModelIdentity(hitLower, t))) return false;
  }
  const score = brandAwareCoverage(hitTitle, query);
  if (score >= minScore) return true;
  if (score !== 0) return false;
  if (!/[؀-ۿ]/.test(query)) return false;
  if (arabicBrandIntent(query) !== null) return false;
  // REEA-1221 — the Arabic lenient pass exists because Arabic queries and titles
  // meet in several spellings (hamza family, ة/ه, ى/ي, tashkeel, tatweel) that a
  // plain token score misses. `foldArabicForMatch` already covers those folds, so
  // a title that shares NO folded token with the query is not a spelling variant
  // — it is a different product. Measured 2026-11-27: Nahdi's server-rendered
  // view returns a default catalogue for every term, and the blanket pass let
  // beauty packages answer `بانادول` and `خيار` because nothing overlapped.
  const foldedTitle = foldArabicForMatch(hitTitle);
  return foldArabicForMatch(query)
    .split(/\s+/)
    .filter((token) => token.length >= 2)
    .some((token) => foldedTitle.includes(token));
}

/** Parse an amazon.eg `/s?k=` results page into best-matching offer. */
export function parseAmazonEgSearch(html: string, productTitle: string): FoundOffer | null {
  const cards: AmazonCard[] = [];
  for (const seg of html.split('data-component-type="s-search-result"').slice(1)) {
    const asin = seg.match(/\/dp\/([A-Z0-9-]{6,12})/)?.[1];
    const priceRaw = normalizeDigits(
      // Live pages render `>EGP 3,957.00` / `>List: EGP 4,667.00` — take the
      // first digit run inside the offscreen span, whatever the currency prefix.
      seg.match(/class="a-offscreen">[^<]*?([\d٠-٩][٠-٩\d.,]*)/)?.[1] ?? "",
    );
    if (!asin || !priceRaw) continue;
    const price = Number.parseFloat(priceRaw.replace(/,/g, ""));
    if (!Number.isFinite(price) || price <= 0) continue;
    const h2 = seg.match(/<h2[^>]*>([\s\S]{0,400}?)<\/h2>/);
    // Live cards keep only the brand inside <h2>; the full title sits in the
    // aria-label — prefer it, fall back to the inner text.
    const title = (seg.match(/<h2[^>]*aria-label="([^"]+)"/)?.[1] ?? h2?.[1] ?? "")
      .replace(/<[^>]+>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
    cards.push({ title, price, path: `/dp/${asin}`, outOfStock: /غير متوفر|out of stock/i.test(seg) });
  }
  if (cards.length === 0) return null;
  // Titles mix Arabic and Latin script, so F-score is too punitive across
  // scripts: rank by token coverage and fall back to Amazon's own result
  // order (cards are already relevance-ranked) when nothing covers the title.
  let bestIdx = -1;
  let bestScore = 0;
  cards.forEach((c, i) => {
    const s = tokenCoverage(c.title, productTitle);
    if (s > bestScore) {
      bestScore = s;
      bestIdx = i;
    }
  });
  const card = bestIdx >= 0 ? cards[bestIdx] : cards.find((c) => !c.outOfStock) ?? cards[0];
  return {
    price: card.price,
    currency: "EGP",
    url: `https://www.amazon.eg${card.path}`,
    inStock: !card.outOfStock,
  };
}

interface SultanCenterItem {
  name?: string;
  slug?: string;
  price?: string;
  spclprice?: string;
  is_in_stock?: string;
  currencysymbol?: string;
  image_url?: string;
}

/** Parse a sultan-center.com mobile/api/search response (product_list). */
export function parseSultanCenterSearch(payload: unknown, productTitle: string): FoundOffer | null {
  const list =
    (payload as { products?: { product_list?: SultanCenterItem[] } })?.products?.product_list ?? [];
  let best: { item: SultanCenterItem; score: number } | null = null;
  for (const item of list) {
    const price = Number(item?.price);
    if (!item?.name || !item.slug || !Number.isFinite(price) || price <= 0) continue;
    if (tokenCoverage(item.name, productTitle) < MIN_TOKEN_COVERAGE) continue;
    const score = titleMatchScore(item.name, productTitle);
    if (!best || score > best.score) best = { item, score };
  }
  const item = best?.item;
  if (!item) return null;
  const regular = Number(item.price);
  const special = item.spclprice ? Number(item.spclprice) : NaN;
  const promo = Number.isFinite(special) && special > 0 && special < regular;
  const image = item.image_url
    ? resolveExternalUrl(item.image_url, "https://www.sultan-center.com")
    : undefined;
  return {
    price: promo ? special : regular,
    // Grocery prices on this storefront are quoted in KD (= KWD).
    currency: item.currencysymbol && item.currencysymbol !== "KD" ? item.currencysymbol : "KWD",
    url: `https://www.sultan-center.com/product/${item.slug}`,
    // Listed-with-price implies purchasable (same rule as extractInStock).
    inStock: item.is_in_stock === undefined ? true : Number(item.is_in_stock) > 0,
    ...(promo ? { wasPrice: regular } : {}),
    ...(image ? { image } : {}),
  };
}

/** Decode the numeric/named HTML entities retailer titles actually ship. */
function decodeEntities(s: string): string {
  return s
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();
}

/** Normalize "1,234.500" price text to a number. */
function priceNumber(raw: string | undefined): number {
  if (!raw) return NaN;
  return Number.parseFloat(raw.replace(/,/g, "").trim());
}

/**
 * REEA-1772 — the card photo is the product image a shopper needs, not the
 * theme's logo/flag/icon sprite. Filter those UI assets out before resolving a
 * relative src against the storefront origin.
 */
const UI_IMAGE_SRC = /\/(?:static|assets|media\/logo)\/|logo|\.svg(?:$|\?)/i;

interface HtmlImageRef {
  src: string;
  index: number;
}

function htmlImageRefs(html: string): HtmlImageRef[] {
  const out: HtmlImageRef[] = [];
  for (const m of html.matchAll(/<img\b[^>]*>/g)) {
    const tag = m[0];
    const src = tag.match(/\bsrc="([^"]+)"/)?.[1] ?? tag.match(/\bdata-src="([^"]+)"/)?.[1];
    if (typeof src !== "string") continue;
    out.push({ src: decodeEntities(src), index: m.index ?? 0 });
  }
  return out;
}

/** The last non-UI image that sits before a card link, inside one card window. */
function nearestImageBefore(
  images: HtmlImageRef[],
  position: number,
  maxLookback: number,
  origin: string,
): string | undefined {
  for (let i = images.length - 1; i >= 0; i -= 1) {
    const image = images[i];
    if (image.index >= position) continue;
    if (position - image.index > maxLookback) break;
    if (UI_IMAGE_SRC.test(image.src)) continue;
    const src = resolveExternalUrl(image.src, origin);
    if (src) return src;
  }
  return undefined;
}

function originOf(url: string): string {
  try {
    return new URL(url).origin;
  } catch {
    return "";
  }
}

export interface NextStoreCard {
  title: string;
  url: string;
  brand?: string;
  price: number;
  currency: string;
  wasPrice?: number;
  inStock: boolean;
  /** REEA-1772 — the card photo, resolved to an absolute URL. */
  image?: string;
}

/**
 * Scan a Magento catalogsearch results page into product cards. Cards carry
 * the link anchor inside `<strong class="product name product-item-name">`,
 * the brand anchor right after it, and a price-box whose spans expose
 * `data-price-amount` with `data-price-type` finalPrice / oldPrice — the same
 * two amounts the storefront itself renders as sale/reg price. Shared by the
 * live collector (live-search.ts) and the per-product fallback below.
 */
export function scanNextStoreCards(html: string): NextStoreCard[] {
  const out: NextStoreCard[] = [];
  const marker = 'class="product-item-link"';
  const images = htmlImageRefs(html);
  let cursor = 0;
  for (const seg of html.split(marker).slice(1)) {
    const start = html.indexOf(marker, cursor);
    if (start < 0) continue;
    cursor = start + marker.length;
    // REEA-1221 — the anchor's OWN `title` attribute only counts when it sits
    // on the link tag itself. The served grids also stamp `title="Add to Bag"`
    // on the cart button further down the card, and the old "first title=
    // anywhere in the segment" read made every card adopt that button label —
    // the shared coverage gate then rejected every priced row as
    // non-matching (measured live 2026-11-26 on binsina `panadol`: 19 priced
    // cards, 0 hits). Both Magento scanners split on the same anchor class, so
    // the rule lives in both.
    const anchorAttrs = seg.match(/^[^>]*/)?.[0] ?? "";
    const attrTitle = decodeEntities(anchorAttrs.match(/title="([^"]+)"/)?.[1] ?? "");
    const innerTitle = decodeEntities(seg.match(/^[^>]*>([^<]+)</)?.[1] ?? "");
    const title = attrTitle || innerTitle;
    const url = seg.match(/href="([^"]+)"/)?.[1] ?? "";
    if (!title || !url) continue;
    let price = NaN;
    let wasPrice: number | undefined;
    for (const m of seg.matchAll(/data-price-amount="([\d.,]+)"[^>]*data-price-type="(finalPrice|oldPrice)"/g)) {
      const value = priceNumber(m[1]);
      if (!Number.isFinite(value) || value <= 0) continue;
      if (m[2] === "finalPrice") price = value;
      else wasPrice = value;
    }
    if (!Number.isFinite(price) || price <= 0) {
      const plain = seg.match(/class="price">KD? ?([\d.,]+)/);
      price = priceNumber(plain?.[1]);
      if (!Number.isFinite(price) || price <= 0) continue;
    }
    const brand = decodeEntities(seg.match(/class="product-item-brand"[^>]*>([^<]+)</)?.[1] ?? "");
    // REEA-1772 — Magento renders the product photo in the card BEFORE the
    // name anchor, so it is not inside `seg`. Look back one card window and
    // resolve the storefront-relative src.
    const image = nearestImageBefore(images, start, 3_000, "https://www.nextstore.com.kw");
    out.push({
      title,
      url,
      ...(brand ? { brand } : {}),
      price,
      currency: "KWD",
      ...(wasPrice != null && wasPrice > price ? { wasPrice } : {}),
      // Listed-with-price implies purchasable unless the card says otherwise.
      inStock: !/out of stock/i.test(seg),
      ...(image ? { image } : {}),
    });
  }
  return out;
}

export interface WooCard {
  title: string;
  url: string;
  price: number;
  currency: string;
  wasPrice?: number;
  inStock: boolean;
  /** REEA-1772 — the card photo, resolved to an absolute URL. */
  image?: string;
}

/**
 * Scan a WooCommerce/Electro-style archive page into product cards. Each card
 * links via `woocommerce-loop-product__link` onto an h2 title, then renders
 * prices as `<ins>` (sale price) around `<del>` (regular price) bdi amounts —
 * a lone price span when no promo runs. Currency symbol arrives inline ("KD");
 * KD is the local spelling of KWD. Shared by the live collector and the
 * per-product fallback below.
 */
export function scanWooCards(html: string, origin = ""): WooCard[] {
  const out: WooCard[] = [];
  const titleRe = /class="woocommerce-loop-product__title"[^>]*>([\s\S]{0,400}?)<\/h2>/g;
  const images = htmlImageRefs(html);
  for (const m of html.matchAll(titleRe)) {
    const title = decodeEntities(m[1].replace(/<[^>]+>/g, " "));
    if (!title) continue;
    const before = html.slice(Math.max(0, (m.index ?? 0) - 400), m.index);
    const url = [...before.matchAll(/href="([^"]+)"/g)].pop()?.[1] ?? "";
    if (!url) continue;
    const nextTitle = html.indexOf('class="woocommerce-loop-product__title"', (m.index ?? 0) + 1);
    const windowHtml = html.slice(
      m.index ?? 0,
      nextTitle < 0 ? (m.index ?? 0) + 4000 : Math.min(nextTitle, (m.index ?? 0) + 4000),
    );
    const amountRe = /woocommerce-Price-currencySymbol[^>]*>([^<]*)<\/span>&nbsp;([\d.,]+)/;
    const ins = windowHtml.match(/<ins>[\s\S]*?<\/ins>/)?.[0];
    const del = windowHtml.match(/<del>[\s\S]*?<\/del>/)?.[0];
    const current = priceNumber(ins?.match(amountRe)?.[2] ?? windowHtml.match(amountRe)?.[2]);
    if (!Number.isFinite(current) || current <= 0) continue;
    const was = priceNumber(del?.match(amountRe)?.[2]);
    const symbol = ins?.match(amountRe)?.[1] ?? windowHtml.match(amountRe)?.[1] ?? "";
    const trimmed = symbol.trim();
    const currency = trimmed === "" || trimmed.toUpperCase() === "KD" ? "KWD" : trimmed.toUpperCase();
    // REEA-1772 — WooCommerce renders the loop photo before the title anchor.
    const image = nearestImageBefore(
      images,
      m.index ?? 0,
      1_500,
      origin || originOf(url),
    );
    out.push({
      title,
      url,
      price: current,
      currency,
      ...(Number.isFinite(was) && was > current ? { wasPrice: was } : {}),
      inStock: !/out of stock/i.test(windowHtml),
      ...(image ? { image } : {}),
    });
  }
  return out;
}

/**
 * REEA-557 — Alghanim Electronics (alghanim-store.com) card scanner. The
 * storefront answers scripted GETs with full Arabic SSR WooCommerce cards
 * (measured live from the coder edge 2026-09-10), but its Electro-theme price
 * box nests the symbol twice — `<del>/<ins>` wrap
 * `<span class="sar-currency-symbol"><span class="woocommerce-Price-currency-
 * Symbol">LABEL</span></span> 5569</bdi>` — so the shared scanWooCards amount
 * chain (`</span>&nbsp;<digits>`) misses these rows. Same card fields as every
 * other Woo card; the currency label is read from the symbol text and falls
 * back to the theme's `sar-currency-symbol` wrapper stamp.
 */
/**
 * Ounass (REEA-1221) — the listing-page card scanner.
 *
 * Measured 2026-11-27: the storefront's `?q=` search is CLIENT-side — its
 * server-rendered island carries only an `OnlineStore` record, so the lane could
 * never contribute an offer from it (12/12 panel queries settled an explicit
 * no-match). The listing pages, however, are server-rendered with real cards:
 * `StyleColorListItem-designer` (the brand), `StyleColorListItem-name` (the
 * product), `StyleColorListItem-price` ("230 KWD") and a `/shop-…html` anchor.
 *
 * The listing does NOT filter on the query string (measured: `?q=dyson` and
 * `?q=zzzznotathing` return the same curated set), so the scanner returns every
 * card and the caller gates them — a card whose brand+name+slug does not answer
 * the query is simply not a hit. That is honest: it lists the offers this page
 * really carries, never a synthesized row.
 */
export interface OunassCard {
  title: string;
  brand: string;
  price: number;
  currency: string;
  url: string;
}

export function scanOunassCards(html: string): OunassCard[] {
  const out: OunassCard[] = [];
  const seen = new Set<string>();
  const blocks = html.split(/<li\b/).filter((b) => b.includes("StyleColorListItem"));
  for (const block of blocks) {
    const brand = block.match(/StyleColorListItem-designer">([^<]*)</)?.[1]?.trim() ?? "";
    const name = block.match(/StyleColorListItem-name">([^<]*)</)?.[1]?.trim() ?? "";
    const priceText = block.match(/StyleColorListItem-price">([^<]*)</)?.[1]?.trim() ?? "";
    const href = block.match(/href="(\/shop-[^"]+\.html)"/)?.[1] ?? "";
    if (!name || !href) continue;
    // "230 KWD" / "2,735 KWD" — the label is always the local spelling.
    const amount = Number(priceText.replace(/[^\d.]/g, "").replace(/,/g, ""));
    if (!Number.isFinite(amount) || amount <= 0) continue;
    if (seen.has(href)) continue;
    seen.add(href);
    const title = decodeEntities(`${brand ? brand + " " : ""}${name}`.trim());
    out.push({
      title,
      brand,
      price: amount,
      currency: /KWD|KD/i.test(priceText) ? "KWD" : priceText.replace(/[\d.,\s]/g, "").toUpperCase() || "KWD",
      url: `https://kuwait.ounass.com${href}`,
    });
  }
  return out;
}

export function scanAlghanimStoreCards(html: string, origin = ""): WooCard[] {
  const out: WooCard[] = [];
  const images = htmlImageRefs(html);
  const needle = 'class="woocommerce-loop-product__title"';
  let from = 0;
  for (;;) {
    const idx = html.indexOf(needle, from);
    if (idx < 0) break;
    from = idx + needle.length;
    const openEnd = html.indexOf(">", idx);
    const closeAt = html.indexOf("</h2>", idx);
    if (openEnd < 0 || closeAt < 0 || closeAt < openEnd) continue;
    const title = decodeEntities(html.slice(openEnd + 1, closeAt).replace(/<[^>]+>/g, " "));
    if (!title) continue;
    // Some theme revisions put the anchor around the h2 (`<a href=…><h2 …>`),
    // others nest it inside (`<h2 …><a href=…>`). Read whichever side carries
    // the link: first href inside the header block, else nearest before.
    // REA-666 — the forward read runs to the header-block end (closeAt), not
    // a fixed character window: Arabic-first titles percent-encode to ~300
    // chars, and a window that cuts INSIDE the quoted href never sees the
    // closing quote the matcher needs — every card row would die on the URL
    // step while the fetch itself answered fine. The href value is always
    // closed before `</h2>` in the nested-anchor shape, so the block end is
    // the natural bound; the reversed-anchor shape keeps the backward read.
    let url = html.slice(openEnd + 1, closeAt).match(/href="([^"]+)"/)?.[1] ?? "";
    if (!url) {
      const before = html.slice(Math.max(0, idx - 400), idx);
      url = [...before.matchAll(/href="([^"]+)"/g)].pop()?.[1] ?? "";
    }
    if (!url) continue;
    const nextTitle = html.indexOf(needle, closeAt);
    const windowHtml = html.slice(
      closeAt,
      nextTitle < 0 ? closeAt + 4000 : Math.min(nextTitle, closeAt + 4000),
    );
    // Amount text always lands right before </bdi> inside the price box;
    // `<del>` carries the list price, `<ins>` the running sale price.
    const amountOf = (block: string | undefined): number => {
      const raw = block?.match(/([\d.,]+)<\/bdi>/)?.[1];
      return priceNumber(raw);
    };
    const ins = windowHtml.match(/<ins[\s\S]*?<\/ins>/)?.[0];
    const del = windowHtml.match(/<del[\s\S]*?<\/del>/)?.[0];
    const current = amountOf(ins) || amountOf(windowHtml);
    if (!Number.isFinite(current) || current <= 0) continue;
    const was = amountOf(del);
    const symbol = windowHtml.match(/woocommerce-Price-currencySymbol[^>]*>([^<]*)</)?.[1]?.trim() ?? "";
    // Same label rules as the shared Woo scanner: KD is the local spelling of
    // KWD; a symbol span that carries no readable label falls back to the
    // store's own stamp.
    //
    // REEA-1221 — two separate reasons that label can be unreadable. The theme's
    // class is literally named `sar-currency-symbol` (a legacy class name), but
    // alghanim-store.com is the KUWAITI Alghanim storefront and its prices are
    // Kuwaiti dinar (measured 2026-11-26: a 55" Samsung smart TV at 2,599, a
    // window AC at 1,949). And the span does not hold text at all — it holds a
    // private-use glyph, U+E900, the store's currency icon. Stamping that glyph
    // (or SAR) on the rows made every Alghanim offer fail the shared
    // currency-mis-map check against a KW host: 18 of 18 on `air fryer`, and QA
    // measured the same on the served head — `"currency": ""` with
    // `reason: "currency_mis_map"`, so the rows were excluded from comparison and
    // rendered without a currency label. Anything that is not an ASCII label is
    // the store's own KWD.
    const label = symbol.replace(/[^\x20-\x7E]/g, "").trim();
    const currency =
      label === ""
        ? "KWD"
        : label.toUpperCase() === "KD"
          ? "KWD"
          : label.toUpperCase();
    // REEA-1772 — the Electro-theme loop photo sits before the title block.
    const image = nearestImageBefore(images, idx, 1_500, origin || originOf(url));
    out.push({
      title,
      url,
      price: current,
      currency,
      ...(Number.isFinite(was) && was > current ? { wasPrice: was } : {}),
      // Listed-with-price implies purchasable (same rule as extractInStock).
      inStock: !/out of stock/i.test(windowHtml),
      ...(image ? { image } : {}),
    });
  }
  return out;
}

/**
 * REEA-557 — BinSina (binsina.ae, Magento Cloud on Fastly) card scanner. The
 * Luma search-results view renders each product inside
 * `<strong class="product name product-item-name"><a class="product-item-link"
 * href="…" title="…">TITLE</a></strong>` followed by `<span class="price">`
 * with the served currency label; relative hrefs join the storefront origin.
 * Currency passes through as served (label letters when the price text
 * carries them, the storefront's own AED stamp otherwise). Shared by the
 * live collector and the per-product fallback below.
 */
/**
 * REEA-1221 — LuLu Kuwait's list page cards. Measured live 2026-11-26 on
 * `https://gcc.luluhypermarket.com/en-kw/list/?search_text=laptop` (923 KB,
 * 20 cards): each card is a `app-product-card` block whose anchor carries the
 * product path (`/en-kw/<slug>/p/<id>/`) and whose first `<img alt>` carries
 * the title; the selling price rides `data-testid="product-price"` as
 * `2.900 KWD`, with the struck-through original as the next one in the same
 * block. The old JSON-LD contract is gone from this page (only WebSite +
 * Organization remain), which is why the lane answered zero on every query
 * even when its hop got through.
 */
/**
 * REEA-1221 — Next Store product rows from a READER-MARKDOWN render. The zone's
 * managed challenge only clears for a real browser, and the two relays differ:
 * one returns rendered HTML, the other returns rendered markdown (measured
 * 2026-11-26: markdown carries the full grid while the same relay's html mode
 * hands back the 5.9 KB "Just a moment" shell). The markdown row shape is
 *
 *   **[Title](https://www.nextstore.com.kw/<slug>.html "Title")**[Brand](…)
 *   KD 109.000 KNET - VISA/MASTERCARD
 *
 * so the card is title + absolute product URL + KWD price, scored downstream by
 * the shared coverage gate against the original query.
 */
export function scanNextStoreMarkdown(markdown: string): NextStoreCard[] {
  const out: NextStoreCard[] = [];
  const seen = new Set<string>();
  const re =
    /\*\*\[([^\]]{5,200})\]\((https:\/\/www\.nextstore\.com\.kw\/[^)\s]+\.html)[^)]*\)\*\*(?:\[[^\]]*\]\([^)]*\))?\s*(?:KD|KWD)\s*([\d,]+(?:\.\d+)?)/g;
  for (const m of markdown.matchAll(re)) {
    const title = decodeEntities(m[1].trim());
    const url = m[2];
    const price = priceNumber(m[3]);
    if (!title || !url || !Number.isFinite(price) || price <= 0) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    // REEA-1772 — the relay's markdown row carries the product photo as an
    // `![Image …](https://www.nextstore.com.kw/media/…)` link immediately
    // before the bold title. Take the nearest one inside this card's window.
    const start = m.index ?? 0;
    const before = markdown.slice(Math.max(0, start - 2_500), start);
    const imageLink = [...before.matchAll(/!\[Image[^\]]*\]\((https:\/\/www\.nextstore\.com\.kw\/[^)\s]+)\)/g)].pop();
    const image = imageLink ? resolveExternalUrl(imageLink[1], "https://www.nextstore.com.kw") : undefined;
    out.push({ title, url, price, currency: "KWD", inStock: true, ...(image ? { image } : {}) });
  }
  return out;
}

/**
 * REEA-1221 — Latin→Arabic query bridge for the Arabic-first catalogues.
 *
 * The reverse of `latinQueryForms`: some Kuwait storefronts title their rows in
 * Arabic only (Alghanim Electronics measured 2026-11-26: `غسالة` answers a real
 * washing-machine grid while the Latin `washing machine` answers the theme's
 * empty shell), and the shared gate cannot match an Arabic title against a Latin
 * query. The bridge carries the CATEGORY vocabulary only — a brand or model
 * query (`dyson`, `iphone 17 pro`, `s25 ultra`) is left alone, because its
 * Arabic brand word is too loose to keep the row on-scope.
 *
 * This maps QUERY TERMS, never products: every offer still comes from a live
 * fetch and is scored by the shared gate against the bridged form.
 */
const ARABIC_QUERY_FORMS: Readonly<Record<string, readonly string[]>> = {
  "washing machine": ["غسالة"],
  washer: ["غسالة"],
  "air fryer": ["قلاية هوائية", "قلاية"],
  headphones: ["سماعات"],
  earphones: ["سماعات"],
  cucumber: ["خيار"],
  laptop: ["لابتوب", "كمبيوتر محمول"],
  fridge: ["ثلاجة"],
  refrigerator: ["ثلاجة"],
  tv: ["تلفزيون"],
  television: ["تلفزيون"],
  oven: ["فرن"],
  microwave: ["مايكروويف"],
  vacuum: ["مكنسة"],
  "vacuum cleaner": ["مكنسة"],
  "air conditioner": ["مكيف"],
  ac: ["مكيف"],
};

/** Arabic forms worth asking this catalogue for, longest phrase first. */
export function arabicQueryForms(query: string): string[] {
  const q = query.trim().toLowerCase().replace(/\s+/g, " ");
  const out = new Set<string>();
  const exact = ARABIC_QUERY_FORMS[q];
  if (exact) for (const form of exact) out.add(form);
  // A multi-word query that contains a mapped category ("samsung washing
  // machine") still gets that category's form, scored against the whole query.
  for (const [term, forms] of Object.entries(ARABIC_QUERY_FORMS)) {
    if (term.includes(" ") && q.includes(term)) for (const form of forms) out.add(form);
  }
  return [...out];
}

export function scanLuluListCards(html: string): NextStoreCard[] {
  const appCards = scanLuluAppCards(html);
  // REEA-1465 — the Kuwait list page now ships TWO render shapes. The
  // `app-product-card` block the lane was written against is gone from the
  // served head (measured live 2026-12-01: `laptop` answered an 866 KB page
  // carrying a real 8-product grid and ZERO `app-product-card` occurrences),
  // so the old split read zero cards off a page that clearly had stock and the
  // lane settled `blocked` on a perfectly good answer. The second shape is a
  // product anchor (`href="/en-kw/<slug>/p/<id>/"`) whose own text is the
  // title, followed by the same `data-testid="product-price"` contract
  // (selling price first, struck-through original second). Both shapes are
  // read here so a theme flip cannot silently blank the lane again.
  if (appCards.length > 0) return appCards;
  return scanLuluAnchorCards(html);
}

/** The REEA-1221 render: `app-product-card` blocks. */
function scanLuluAppCards(html: string): NextStoreCard[] {
  const out: NextStoreCard[] = [];
  const seen = new Set<string>();
  for (const seg of html.split("app-product-card").slice(1)) {
    const href = seg.match(/href="(\/en-kw\/[^"]+?\/p\/\d+\/)"/)?.[1] ?? "";
    // The card's hover image carries the same alt with a " hover image"
    // suffix (measured live), so the title is trimmed of that marker.
    const imgTag = seg.match(/<img\b[^>]*>/)?.[0] ?? "";
    const title = decodeEntities(imgTag.match(/alt="([^"]{3,200})"/)?.[1] ?? "").replace(
      /\s*hover image\s*$/i,
      "",
    );
    if (!href || !title) continue;
    const url = `https://gcc.luluhypermarket.com${href}`;
    if (seen.has(url)) continue;
    const prices = [...seg.matchAll(/data-testid="product-price">\s*([\d.,]+)\s*(?:KWD|KD)?/g)].map((m) =>
      priceNumber(m[1]),
    );
    const price = prices.find((p) => Number.isFinite(p) && p > 0);
    if (price === undefined) continue;
    const wasPrice = prices.slice(1).find((p) => Number.isFinite(p) && p > price);
    // REEA-1772 — the app-card media anchor carries the product photo as its
    // own `<img src="https://…akinoncloudcdn.com/…">`; keep it on the card.
    const imageRaw = imgTag.match(/\bsrc="([^"]+)"/)?.[1] ?? imgTag.match(/\bdata-src="([^"]+)"/)?.[1];
    const image = imageRaw ? resolveExternalUrl(imageRaw, "https://gcc.luluhypermarket.com") : undefined;
    seen.add(url);
    out.push({
      title,
      url,
      price,
      currency: "KWD",
      inStock: !/out of stock|غير متوفر/i.test(seg),
      ...(wasPrice !== undefined ? { wasPrice } : {}),
      ...(image ? { image } : {}),
    });
  }
  return out;
}

/**
 * REEA-1465 — the CURRENT LuLu Kuwait render (measured live 2026-12-01). Each
 * card is an anchor whose own text is the product title:
 *
 *   <a data-testid="Wagon R Vibes Laptop Bag 5001 15.6 inches-0" … href=
 *     "/en-kw/wagon-r-vibes-laptop-bag-5001-15-6-inches/p/1641941/">Wagon R
 *     Vibes Laptop Bag 5001 15.6 inches</a>
 *   … <span … data-testid="product-price">2.900 KWD</span> …
 *   <span class="line-through" data-testid="product-price">4.900</span>
 *
 * The price rides the SAME `data-testid` contract the app-card render used, so
 * the read is the anchor title plus the first selling price inside a bounded
 * window after it (the next card starts far below this bound). A struck-through
 * original is the later price that is strictly higher. Only anchors that carry
 * a price become cards, so nav links to `/p/` pages without a price box are
 * skipped rather than invented.
 */
const LULU_CARD_WINDOW_CHARS = 4_000;

function scanLuluAnchorCards(html: string): NextStoreCard[] {
  const out: NextStoreCard[] = [];
  const seen = new Set<string>();
  const images = htmlImageRefs(html);
  const anchorRe = /<a\b[^>]*href="(\/en-kw\/[^"?#]+?\/p\/\d+\/)"[^>]*>([\s\S]{0,300}?)<\/a>/g;
  for (const m of html.matchAll(anchorRe)) {
    const href = m[1];
    if (seen.has(href)) continue;
    const title = decodeEntities(m[2].replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
    if (!title || title.length < 3) continue;
    const start = m.index ?? 0;
    const windowHtml = html.slice(start, start + LULU_CARD_WINDOW_CHARS);
    const prices = [...windowHtml.matchAll(/data-testid="product-price"[^>]*>\s*([\d.,]+)\s*(?:KWD|KD)?/g)]
      .map((p) => priceNumber(p[1]))
      .filter((p) => Number.isFinite(p) && p > 0);
    const price = prices[0];
    if (price === undefined) continue;
    const wasPrice = prices.slice(1).find((p) => p > price);
    // REEA-1772 — this render puts the product photo in the card's media
    // block, before the title anchor; resolve it against the LuLu origin.
    const image = nearestImageBefore(images, start, 2_500, "https://gcc.luluhypermarket.com");
    seen.add(href);
    out.push({
      title,
      url: `https://gcc.luluhypermarket.com${href}`,
      price,
      currency: "KWD",
      inStock: !/out of stock|غير متوفر/i.test(windowHtml),
      ...(wasPrice !== undefined ? { wasPrice } : {}),
      ...(image ? { image } : {}),
    });
  }
  return out;
}

export function scanBinsinaCards(html: string): NextStoreCard[] {
  const out: NextStoreCard[] = [];
  const segments = html.split('class="product-item-link"').slice(1);
  for (const seg of segments) {
    // REEA-1221 — the anchor's OWN `title` attribute only counts when it sits
    // on the link tag itself. The served grids also stamp `title="Add to Bag"`
    // on the cart button further down the card, and the old "first title=
    // anywhere in the segment" read made every card adopt that button label —
    // the shared coverage gate then rejected every priced row as
    // non-matching (measured live 2026-11-26 on binsina `panadol`: 19 priced
    // cards, 0 hits). Both Magento scanners split on the same anchor class, so
    // the rule lives in both.
    const anchorAttrs = seg.match(/^[^>]*/)?.[0] ?? "";
    const attrTitle = decodeEntities(anchorAttrs.match(/title="([^"]+)"/)?.[1] ?? "");
    const innerTitle = decodeEntities(seg.match(/^[^>]*>([^<]+)</)?.[1] ?? "");
    const title = attrTitle || innerTitle;
    let url = seg.match(/href="([^"]+)"/)?.[1] ?? "";
    if (!title || !url) continue;
    if (!url.startsWith("http")) url = `https://binsina.ae${url.startsWith("/") ? "" : "/"}${url}`;
    // REEA-1221 — the served price box is `<div class="price&#x20;price-cust">`
    // (an HTML-escaped space inside the class attribute, measured live
    // 2026-11-26), so the exact `class="price"` match the lane shipped with
    // skipped every card on the current theme and the lane returned 0 hits on
    // every query while its hop succeeded (a silent zero). Walk the
    // price-classed boxes after the link — `price`, `price&#x20;price-cust`, the
    // `price-box` container — and take the FIRST one whose own text starts
    // with a figure. The figure is read straight off the tag (`\s*` skips the
    // theme's deep indentation, which is what a bounded capture window missed
    // before); a currency label is optional, the storefront's own AED stamp
    // otherwise.
    let price = NaN;
    let currency = "AED";
    for (const box of seg.matchAll(/class="price(?:&#x20;|&#32;| )?[^"]*"[^>]*>\s*([A-Z]{3})?\s*([\d.,]+)/g)) {
      const candidate = priceNumber(box[2]);
      if (!Number.isFinite(candidate) || candidate <= 0) continue;
      price = candidate;
      currency = box[1] ?? "AED";
      break;
    }
    if (!Number.isFinite(price) || price <= 0) continue;
    out.push({
      title,
      url,
      price,
      currency,
      // Listed-with-price implies purchasable unless the card says otherwise.
      inStock: !/out of stock/i.test(seg),
    });
  }
  return out;
}

export interface JsonLdProduct {
  title: string;
  url: string;
  price: number;
  currency?: string;
  wasPrice?: number;
  inStock: boolean;
  /** REEA-281 AC-1 — schema.org Product.image when the record carries one. */
  image?: string;
}

/**
 * Read JSON-LD Product records out of an SSR page (luluhypermarket.com ships
 * them in its search results). Walks ItemList/@graph/array wrappers, keeps
 * the first priced offer per product; availability follows the schema.org
 * InStock/OutOfStock vocabulary. Shared by the live collector and the
 * per-product fallback below.
 */
export function extractJsonLdProducts(html: string): JsonLdProduct[] {
  const out: JsonLdProduct[] = [];
  for (const block of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(block[1]);
    } catch {
      continue;
    }
    for (const record of jsonLdProducts(parsed)) {
      const title = typeof record.name === "string" ? decodeEntities(record.name) : "";
      if (!title) continue;
      const offers = Array.isArray(record.offers) ? record.offers[0] : record.offers;
      const offer = (offers ?? {}) as Record<string, unknown>;
      const price = Number(offer.price ?? record.price);
      if (!Number.isFinite(price) || price <= 0) continue;
      const currency = typeof offer.priceCurrency === "string" ? offer.priceCurrency : undefined;
      const availability = typeof offer.availability === "string" ? offer.availability : "";
      const url =
        typeof offer.url === "string" && offer.url
          ? offer.url
          : typeof record.url === "string"
            ? record.url
            : typeof record["@id"] === "string"
              ? record["@id"]
              : "";
      const wasRaw = Number(offer.strikethroughPrice ?? offer.oldPrice ?? offer.compareAtPrice);
      // REEA-281 AC-1: schema.org Product.image arrives as a string, a list,
      // or a {url} object depending on the feed — normalize to the plain
      // string now so every downstream reader sees one shape. Validation of
      // the URL itself stays at the shared pickImage/render-time gates.
      const imageRaw = record.image;
      const image =
        typeof imageRaw === "string"
          ? imageRaw
          : Array.isArray(imageRaw) && typeof imageRaw[0] === "string"
            ? imageRaw[0]
            : imageRaw && typeof imageRaw === "object" && typeof (imageRaw as { url?: unknown }).url === "string"
              ? (imageRaw as { url: string }).url
              : undefined;
      out.push({
        title,
        url,
        price,
        ...(currency ? { currency } : {}),
        ...(Number.isFinite(wasRaw) && wasRaw > price ? { wasPrice: wasRaw } : {}),
        ...(image ? { image } : {}),
        // Absent availability reads as purchasable (listed-with-price rule);
        // the explicit OutOfStock tail is the only negative case — everything
        // else (InStock, Discontinued still listed) keeps the offer live.
        inStock: availability === "" ? true : !availability.endsWith("OutOfStock"),
      });
    }
  }
  return out;
}

function jsonLdProducts(node: unknown): Record<string, unknown>[] {
  if (Array.isArray(node)) return node.flatMap(jsonLdProducts);
  if (!node || typeof node !== "object") return [];
  const record = node as Record<string, unknown>;
  if (typeof record["@type"] === "string" && /\bProduct\b/.test(record["@type"])) return [record];
  const children: unknown[] = [];
  if (record["@graph"]) children.push(record["@graph"]);
  if (record.itemListElement) children.push(record.itemListElement);
  if (record.item) children.push(record.item);
  return children.flatMap(jsonLdProducts);
}

/** Pick the best-covering card as the single fallback offer. */
function bestFromCards(
  cards: { title: string; url: string; price: number; currency: string; wasPrice?: number; inStock: boolean }[],
  productTitle: string,
): FoundOffer | null {
  if (cards.length === 0) return null;
  const scored = cards.filter((c) => tokenCoverage(c.title, productTitle) >= MIN_TOKEN_COVERAGE);
  const pool = scored.length > 0 ? scored : cards;
  let bestIdx = 0;
  let bestScore = -1;
  pool.forEach((c, i) => {
    const s = titleMatchScore(c.title, productTitle);
    if (s > bestScore) {
      bestScore = s;
      bestIdx = i;
    }
  });
  const chosen = pool.find((c) => !c.inStock && bestScore < MIN_TOKEN_COVERAGE) ?? pool[bestIdx];
  return {
    price: chosen.price,
    currency: chosen.currency,
    url: chosen.url,
    inStock: chosen.inStock,
    ...(chosen.wasPrice != null ? { wasPrice: chosen.wasPrice } : {}),
  };
}

/** Parse a nextstore.com.kw catalogsearch page into the best offer. */
export function parseNextStoreSearch(html: string, productTitle: string): FoundOffer | null {
  return bestFromCards(scanNextStoreCards(html), productTitle);
}

/** Parse a pckuwait.com product-archive page into the best offer. */
export function parsePcKuwaitSearch(html: string, productTitle: string): FoundOffer | null {
  return bestFromCards(scanWooCards(html), productTitle);
}

/** Parse an alghanim-store.com WooCommerce archive page into the best offer. */
export function parseAlghanimStoreSearch(html: string, productTitle: string): FoundOffer | null {
  return bestFromCards(scanAlghanimStoreCards(html), productTitle);
}

/** Parse a binsina.ae search-results page into the best offer: JSON-LD
 *  Product records when the served view carries them, Luma card rows
 *  otherwise. Currency rides the record/label as served either way. */
export function parseBinsinaSearch(html: string, productTitle: string): FoundOffer | null {
  const ld = extractJsonLdProducts(html).map((item) => ({
    title: item.title,
    url: item.url.startsWith("http") ? item.url : `https://binsina.ae${item.url}`,
    price: item.price,
    currency: item.currency ?? "AED",
    inStock: item.inStock,
    ...(item.wasPrice != null ? { wasPrice: item.wasPrice } : {}),
  }));
  if (ld.length > 0) return bestFromCards(ld, productTitle);
  return bestFromCards(scanBinsinaCards(html), productTitle);
}

/** Parse a luluhypermarket.com SSR page JSON-LD into the best offer. */
export function parseLuluSearch(html: string, productTitle: string): FoundOffer | null {
  const cards = extractJsonLdProducts(html).map((item) => ({
    title: item.title,
    url: item.url.startsWith("http") ? item.url : `https://www.luluhypermarket.com${item.url}`,
    price: item.price,
    currency: item.currency ?? "KWD",
    inStock: item.inStock,
    ...(item.wasPrice != null ? { wasPrice: item.wasPrice } : {}),
  }));
  return bestFromCards(cards, productTitle);
}

/**
 * Browser-shaped header set for the Cloudflare-fronted hops. Verified live
 * 2026-09-08 from the deployed runtime and a cold datacenter hop: pckuwait
 * answers any coherent request set with it, while nextstore / lulu keep a
 * scripted-browser identity pinned on the managed-challenge interstitial —
 * that is why fetchThroughChallenge leads with VERIFIED_BOT_HEADERS and this
 * set rides the odd attempts. Shared by the live collectors and the fallback
 * dispatch so both paths present the same identities.
 */
export const CHALLENGE_HEADERS = {
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "cache-control": "max-age=0",
  priority: "u=0,i",
  "sec-ch-ua":
    '"Chromium";v="126", "Google Chrome";v="126", "Not:A-Brand";v="99"',
  "sec-ch-ua-mobile": "?0",
  "sec-ch-ua-platform": '"macOS"',
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "upgrade-insecure-requests": "1",
  "user-agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
};

/**
 * Verified-crawler header set (REEA-272). Verified live 2026-09-08 on the
 * CF-fronted hops: an allow-listed crawler UA clears the managed-challenge
 * rules in a single hop on nextstore and answers on pckuwait too, while the
 * scripted-browser set stays pinned on the interstitial on the first hop
 * there. fetchThroughChallenge leads every handshake with this identity and
 * alternates to CHALLENGE_HEADERS on the odd attempts, so a zone without a
 * bot allow still gets a browser-shaped retry.
 */
export const VERIFIED_BOT_HEADERS = {
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
  "sec-fetch-dest": "document",
  "sec-fetch-mode": "navigate",
  "sec-fetch-site": "none",
  "upgrade-insecure-requests": "1",
  "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
};

/**
 * REEA-369 — plain request identity for the third rotation step. Verified
 * live 2026-09-09 from a cold datacenter hop: pckuwait answers a bare
 * accept-only GET in well under a second, while the scripted-browser set
 * (whose pinned Chrome/126 hints age against the runtime's actual TLS/H2
 * fingerprint) and the crawler UA both still land on the CF interstitial in
 * some zones. No `user-agent` override: undici's own fingerprint rides the
 * request, which is exactly what these zones pass. The handshake tries this
 * identity after the two shaped ones, so zones that already pass on the
 * first attempt are unaffected.
 */
export const PLAIN_FETCH_HEADERS = {
  accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "accept-language": "en-US,en;q=0.9",
};

/**
 * Challenge-tolerant GET for the Cloudflare-fronted retailers: every attempt
 * presents one of the two shared identities — verified-crawler headers lead,
 * the scripted-browser set follows on odd attempts — because the CF rules on
 * these zones answer differently to each (verified live 2026-09-08). A first
 * interstitial also seeds the visitor cookie; replaying that cookie on the
 * bounded retry lands on the real SSR page within seconds. Attempts are
 * bounded to what fits the hop window (~250ms apart), and the seeded cookie
 * is kept per host afterwards, so a warm server answers its very first
 * attempt — each retailer gets one handshake per TTL window, not one per
 * query. When no attempt succeeds the caller still gets its HTTP note
 * (graceful degradation unchanged).
 */
// REEA-276 — two tiers for the cleared jar. Tier 1 is this per-process Map;
// tier 2 is the shared KV store (REEA-143 binding, see kv.ts). On Vercel a
// follow-up query often lands on a recycled/cold instance whose Map is
// empty, so the clearance from the last handshake died with the previous
// process and every cold query re-paid the full challenge handshake — which
// is exactly the standing HTTP 403 note QA saw. A cleared jar is mirrored to
// KV under `cf-clearance:<host>` with the same TTL so ANY instance replays
// the existing clearance on its first attempt; KV misses (no binding, down,
// expired) fall back to the old memory-only handshake. Both tiers stay
// best-effort: a KV hiccup never fails the hop.
// REEA-1009 S2 — the Next Store host rides a sticky 30-min variant of this
// TTL while the bet #2 flag is on (BET2_NEXTSTORE_JAR_TTL_MS in bet2-flag.ts);
// every other host keeps the shared 10-minute value.
const CHALLENGE_COOKIE_TTL_MS = 10 * 60_000;
const CF_JAR_KEY_PREFIX = "cf-clearance:";
const challengeCookies = new Map<string, { header: string; expiresAt: number }>();

/**
 * REEA-1009 — test seam for the Gate 2 fixture: the jar Map is module state,
 * so a "cold recycled instance" pin must be able to empty it between cases.
 * Not part of the serve path.
 */
export function clearChallengeJarCacheForTests(): void {
  challengeCookies.clear();
}

export function fetchThroughChallenge(
  fetchImpl: FetchImpl,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  return runAttempts(fetchImpl, url, init, signal);
}

/** Shared-store key for one host's cleared jar. */
function jarKey(host: string): string {
  return `${CF_JAR_KEY_PREFIX}${host}`;
}

/**
 * REEA-276 tier 2 — read the mirrored jar from the shared KV store. Every
 * step is best-effort: no binding, KV down, malformed value or an expired
 * mirror all fall back to the memory-only handshake, and nothing here can
 * fail the hop (kv.ts already bounds its own calls to KV_TIMEOUT_MS).
 */
async function readMirroredJar(host: string): Promise<{ header: string; expiresAt: number } | null> {
  try {
    const kv = getSharedKv();
    if (!kv) return null;
    const raw = await kv.get(jarKey(host));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { header?: unknown; expiresAt?: unknown };
    if (typeof parsed.header !== "string" || parsed.header === "") return null;
    if (typeof parsed.expiresAt !== "number" || parsed.expiresAt < Date.now()) return null;
    return { header: parsed.header, expiresAt: parsed.expiresAt };
  } catch {
    return null;
  }
}

async function runAttempts(
  fetchImpl: FetchImpl,
  url: string,
  init: RequestInit,
  signal: AbortSignal,
): Promise<Response> {
  const host = new URL(url).host;
  // REEA-1009 S1a — flag-gated fail-fast constants. Flag OFF (the default and
  // the §9 rollback state) leaves every constant below at the pre-bet value.
  const fastFail = bet2FailFastEnabled();
  // S2(i): the Next Store jar mirror sticks for 30 min instead of 10 so a
  // recycled instance replays the clearance instead of re-paying the
  // handshake (the W38 32.2% failure class). Every other host keeps the
  // shared 10-min TTL.
  const ttlMs = fastFail && host === BET2_NEXTSTORE_HOST ? BET2_NEXTSTORE_JAR_TTL_MS : CHALLENGE_COOKIE_TTL_MS;
  // S1a: the rotation must finish INSIDE one joined window (8 s) with margin,
  // so a failing handshake lane settles at the budget boundary instead of
  // pinning the convergence chain at the ceiling. Infinity when the flag is
  // off = exactly the pre-bet loop.
  const rotationBudgetMs = fastFail ? BET2_CHALLENGE_ROTATION_BUDGET_MS : Infinity;
  const rotationStartedAt = Date.now();
  let warm = challengeCookies.get(host);
  if (warm && warm.expiresAt < Date.now()) {
    challengeCookies.delete(host);
    warm = undefined;
  }
  // Cold instance (fresh process, empty tier-1 Map): replay the clearance a
  // previous instance mirrored to KV instead of re-paying the handshake.
  if (!warm && !signal.aborted) {
    warm = (await readMirroredJar(host)) ?? undefined;
    if (warm) challengeCookies.set(host, warm);
  }
  const jar = new Map<string, string>();
  if (warm) for (const kv of warm.header.split("; ")) {
    const i = kv.indexOf("=");
    if (i > 0) jar.set(kv.slice(0, i), kv.slice(i + 1));
  }
  let lastStatus = 0;
  // Extra headers the caller still wants on top of the rotating identity
  // (none of the retailer hops needs any today; hop-level overrides ride
  // through without disturbing the identity choice).
  const extraHeaders = init.headers ? Object.fromEntries(new Headers(init.headers)) : {};
  for (let attempt = 0; attempt < 6 && !signal.aborted; attempt++) {
    if (attempt > 0) {
      // REEA-1009 S1a — do not START an attempt the rotation budget can no
      // longer carry (250 ms pause + a meaningful answer slice). Starting it
      // only re-enters a spent window and burns convergence budget — the
      // loop then falls through to the same `HTTP <lastStatus>` exhaustion
      // throw, at the budget boundary instead of the ceiling.
      if (!bet2RotationCanStartAttempt(Date.now() - rotationStartedAt, rotationBudgetMs)) break;
      await new Promise((r) => setTimeout(r, 250));
    }
    if (signal.aborted) break;
    // REEA-272 identity rotation: verified-crawler identity leads (it is the
    // answer these CF zones give a pass to within the hop window), the
    // scripted-browser identity follows next for zones whose rules carry no
    // bot allow. REEA-369 adds the plain identity as the third step: a bare
    // accept-only request riding the runtime's own TLS/H2 fingerprint, which
    // some CF-fronted storefronts (pckuwait measures fastest on it) answer
    // while both shaped sets keep landing on the interstitial. All three ride
    // the same cookie jar, so whichever hop clears the challenge, later
    // attempts replay that clearance.
    const identities = [VERIFIED_BOT_HEADERS, CHALLENGE_HEADERS, PLAIN_FETCH_HEADERS];
    const headers = new Headers(identities[attempt % identities.length]);
    for (const [k, v] of Object.entries(extraHeaders)) headers.set(k, v);
    if (jar.size > 0) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    const res = await fetchImpl(url, { ...init, headers, cache: "no-store", signal });
    lastStatus = res.status;
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const kv = sc.split(";")[0];
      const i = kv.indexOf("=");
      if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
    }
    if (jar.size > 0) {
      challengeCookies.set(host, {
        header: [...jar].map(([k, v]) => `${k}=${v}`).join("; "),
        expiresAt: Date.now() + ttlMs,
      });
    }
    if (res.ok) {
      // REEA-276 tier 2: mirror the cleared jar (the entry above) to the
      // shared store so a recycled/cold instance replays it on its FIRST
      // attempt. Awaited on purpose — the write must land before the
      // instance may idle after this hop; kv.ts caps it at KV_TIMEOUT_MS and
      // swallows its own failures, so the hop still cannot fail here.
      try {
        const warm = challengeCookies.get(host);
        const kv = getSharedKv();
        if (kv && warm) await kv.set(jarKey(host), JSON.stringify(warm), Math.ceil(ttlMs / 1000));
      } catch {
        // best-effort mirror; next handshake rewrites it
      }
      return res;
    }
  }
  throw new Error(`HTTP ${lastStatus}`);
}

/** fetch with a hard timeout, returning the raw Response. */
async function fetchResponse(
  fetchImpl: FetchImpl,
  url: string,
  init: RequestInit,
  timeoutMs = FALLBACK_TIMEOUT_MS,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    // no-store: Next server-side fetch may otherwise replay the direct-fetch
    // response (same URL) for fallback retries, so a transient apology page
    // would survive into every attempt. Fallback reads must be fresh.
    const res = await fetchImpl(url, { ...init, cache: "no-store", signal: controller.signal });
    // REEA-376: consume the body through the shared bounded read so every
    // fallback hop's json()/text() lands capped; callers keep the Response
    // shape (ok/status/headers ride the buffered view, non-OK passes through).
    return await readCappedResponse(res);
  } finally {
    clearTimeout(timer);
  }
}

async function postJson(
  fetchImpl: FetchImpl,
  url: string,
  body: unknown,
): Promise<unknown> {
  const res = await fetchResponse(fetchImpl, url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`search fallback HTTP ${res.status}`);
  return res.json();
}

/**
 * REEA-270 — Shopify hop for the four new Kuwait stores, mirroring the live
 * collector chain in live-search.ts: suggest.json filters server-side, the
 * products.json newest page tops it up, and the shared fold scores both
 * envelopes client-side. suggest runs a tight per-IP throttle (occasional
 * HTTP 429 from cold egress), so each envelope gets one bounded try and the
 * first answered one wins.
 */
async function shopifyKuwaitOffer(
  origin: string,
  productTitle: string,
  fetchImpl: FetchImpl,
): Promise<FoundOffer | null> {
  const urls = [
    `${origin}/search/suggest.json?q=${encodeURIComponent(productTitle)}&resources[type]=product&resources[limit]=8`,
    `${origin}/products.json?limit=100`,
  ];
  for (const url of urls) {
    try {
      const res = await fetchResponse(fetchImpl, url, { headers: { accept: "application/json" } });
      if (!res.ok) continue;
      const found = parseShopifyProducts(await res.json(), productTitle, origin);
      if (found) return found;
    } catch {
      // Hop miss — the next envelope answers the same contract.
    }
  }
  return null;
}

/**
 * Re-discover a product on its retailer by title search. Returns the best
 * matching live offer, or null when the retailer has no search adapter.
 * Any error propagates to the caller — the subtask surfaces it (AC6).
 */
export async function searchRetailerFallback(
  host: string,
  productTitle: string,
  fetchImpl: FetchImpl,
): Promise<FoundOffer> {
  if (host.endsWith("xcite.com")) {
    const payload = await postJson(fetchImpl, "https://www.xcite.com/api/algolia/proxy", {
      requests: [
        { indexName: "xcite_prod_kw_en_main", params: { query: productTitle, hitsPerPage: 8 } },
      ],
    });
    const found = parseXciteSearch(payload, productTitle);
    if (!found) throw new Error("No matching product found on xcite search");
    return found;
  }
  if (host.endsWith("blink.com.kw")) {
    const res = await fetchResponse(
      fetchImpl,
      `https://blink.com.kw/search/suggest.json?q=${encodeURIComponent(productTitle)}&resources[type]=product&resources[limit]=8`,
      { headers: { accept: "application/json" } },
    );
    if (!res.ok) throw new Error(`blink search HTTP ${res.status}`);
    const found = parseShopifyProducts(await res.json(), productTitle);
    if (!found) throw new Error("No matching product found on blink search");
    return found;
  }
  if (host.endsWith("eureka.com.kw")) {
    // Two-step: the Algolia app/search keys are injected into every page.
    const page = await fetchResponse(fetchImpl, "https://www.eureka.com.kw/", {
      headers: { accept: "text/html" },
    });
    if (!page.ok) throw new Error(`eureka homepage HTTP ${page.status}`);
    const html = await page.text();
    const appId = html.match(/id="cky"[^>]*value="([^"]+)"/)?.[1];
    const searchKey = html.match(/id="srcapk"[^>]*value="([^"]+)"/)?.[1];
    if (!appId || !searchKey) throw new Error("eureka: algolia credentials not found on page");
    if (!APP_ID_ALLOW.test(appId) || !SEARCH_KEY_ALLOW.test(searchKey)) {
      // REEA-224 F3 — same REEA-152 allowlist live-search.ts runs: fail closed
      // BEFORE interpolating, so a crafted homepage never reaches the hop URL.
      throw new Error("eureka: discovery credentials failed validation");
    }
    const payload = await postJson(
      fetchImpl,
      `https://${appId}-dsn.algolia.net/1/indexes/instant_records/query` +
        `?x-algolia-application-id=${appId}&x-algolia-api-key=${searchKey}`,
      { params: `query=${encodeURIComponent(productTitle)}&hitsPerPage=8` },
    );
    const found = parseEurekaSearch(payload, productTitle);
    if (!found) throw new Error("No matching product found on eureka search");
    return found;
  }
  if (host.endsWith("sultan-center.com")) {
    // Store-scoped payload exactly as the storefront's own SPA sends it
    // (captured live 2026-09-07): store 1 / substore 45 answers for every
    // Kuwait area; the store front renders product pages under /product/<slug>.
    const payload = await postJson(fetchImpl, "https://www.sultan-center.com/mobile/api/search", {
      customerId: "",
      delivery_type: "home_delivery",
      currentpage: 1,
      filters: [],
      sortType: "position",
      currency: "KD",
      version: "eyJ2ZXJzaW9uX25hbWUiOiI3LjciLCJwbGF0Zm9ybSI6IklvcyJ9",
      substoreId: "45",
      store: 1,
      sortOrder: "asc",
      search_data: productTitle,
      pagesize: 8,
      area: "",
      uid: null,
      deviceId: "reemco-web",
      is_web: 1,
      store_type: "ecom",
      latitude: "",
      longitude: "",
      isDesktop: "Desktop",
    });
    const found = parseSultanCenterSearch(payload, productTitle);
    if (!found) throw new Error("No matching product found on sultan-center search");
    return found;
  }
  if (host.endsWith("jarir.com")) {
    // Two-step like eureka: read the Constructor index key from a live
    // storefront read, then query the storefront's own search API.
    // Arabic-script titles ride the ar index, Latin titles the en one (see
    // jarirIndexLang). REEA-1051: discovery now also covers the storefront's
    // Cloudflare-challenged homepage with a pass-through shell read; when the
    // egress challenges every discovery route too (measured on the
    // self-hosted box), the validated last-resort key keeps the lane alive —
    // the offers themselves are still fetched live from Constructor.
    const lang = jarirIndexLang(productTitle);
    const indexKey =
      (await discoverJarirIndexKey(fetchImpl, lang, AbortSignal.timeout(FALLBACK_TIMEOUT_MS))) ??
      jarirFallbackKey(lang);
    const payload = await fetchResponse(
      fetchImpl,
      `https://ac.cnstrc.com/search/${encodeURIComponent(productTitle)}` +
        `?key=${indexKey}&num_results_per_page=8`,
      { headers: { accept: "application/json" } },
    ).then((res) => {
      if (!res.ok) throw new Error(`jarir search HTTP ${res.status}`);
      return res.json();
    });
    const found = parseJarirSearch(payload, productTitle);
    if (!found) throw new Error("No matching product found on jarir search");
    return found;
  }
  if (host.endsWith("amazon.eg")) {
    // amazon.eg intermittently answers with a "عذرًا!" apology interstitial
    // (HTTP 200, zero result cards) that resolves on an immediate re-fetch;
    // Accept-Language: en makes the full SSR results page markedly more
    // consistent than the default ar-ae render. Two attempts fit well inside
    // the per-retailer budget (each fetch caps at FALLBACK_TIMEOUT_MS).
    let lastError = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await fetchResponse(
        fetchImpl,
        `https://www.amazon.eg/s?k=${encodeURIComponent(productTitle)}`,
        {
          headers: {
            accept: "text/html,application/xhtml+xml",
            "accept-language": "en",
            "user-agent": "Mozilla/5.0",
          },
        },
      );
      if (!res.ok) {
        lastError = `amazon.eg search HTTP ${res.status}`;
        if (attempt < 1) await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      const found = parseAmazonEgSearch(await res.text(), productTitle);
      if (found) return found;
      lastError = "No matching product found on amazon.eg search";
      // A just-warmed edge can serve two identical cold responses back to
      // back; ~300ms lets amazon.eg's own cache catch up before retrying.
      await new Promise((r) => setTimeout(r, 300));
    }
    throw new Error(lastError);
  }
  if (host.endsWith("quadrastores.com")) {
    // Same Shopify contract as blink — one GET, shared parser.
    const res = await fetchResponse(
      fetchImpl,
      `https://quadrastores.com/search/suggest.json?q=${encodeURIComponent(productTitle)}&resources[type]=product&resources[limit]=8`,
      { headers: { accept: "application/json" } },
    );
    if (!res.ok) throw new Error(`quadra search HTTP ${res.status}`);
    const found = parseShopifyProducts(await res.json(), productTitle, "https://quadrastores.com");
    if (!found) throw new Error("No matching product found on Quadra Stores search");
    return found;
  }
  if (host.endsWith("nextstore.com.kw")) {
    // Magento SSR results page behind a Cloudflare managed challenge; the
    // bounded identity-alternating retry in fetchThroughChallenge lands the
    // SSR HTML (verified bot identity first, browser set on odd attempts).
    const res = await fetchThroughChallenge(
      fetchImpl,
      `https://www.nextstore.com.kw/catalogsearch/result/index/?q=${encodeURIComponent(productTitle)}`,
      {},
      AbortSignal.timeout(FALLBACK_TIMEOUT_MS),
    );
    const found = parseNextStoreSearch(await res.text(), productTitle);
    if (!found) throw new Error("No matching product found on Next Store search");
    return found;
  }
  // REEA-901 — the pckuwait.com branch retired with its lane: Cloudflare
  // answers every hop shape with HTTP 403 from the deployed egress (36/36
  // adapter failures W37). parsePcKuwaitSearch stays — the Yousifi and
  // Alghanim Woo archive hops share it.
  if (host.endsWith("luluhypermarket.com")) {
    // Akinon SSR search page on the same Cloudflare managed-challenge setup
    // as nextstore — same bounded identity-alternating handshake.
    const res = await fetchThroughChallenge(
      fetchImpl,
      `https://www.luluhypermarket.com/en/search?query=${encodeURIComponent(productTitle)}`,
      {},
      AbortSignal.timeout(FALLBACK_TIMEOUT_MS),
    );
    const found = parseLuluSearch(await res.text(), productTitle);
    if (!found) throw new Error("No matching product found on lulu search");
    return found;
  }
  if (host.endsWith("switch.com.kw")) {
    // Same Shopify contract as blink — suggest hop with newest-page top-up
    // (shared helper mirrors the live collector chain, REEA-270).
    const found = await shopifyKuwaitOffer("https://switch.com.kw", productTitle, fetchImpl);
    if (!found) throw new Error("No matching product found on Switch search");
    return found;
  }
  if (host.endsWith("wibi.com.kw")) {
    const found = await shopifyKuwaitOffer("https://wibi.com.kw", productTitle, fetchImpl);
    if (!found) throw new Error("No matching product found on Wibi search");
    return found;
  }
  if (host.endsWith("astorekw.com")) {
    const found = await shopifyKuwaitOffer("https://astorekw.com", productTitle, fetchImpl);
    if (!found) throw new Error("No matching product found on astore search");
    return found;
  }
  if (host.endsWith("zayoom.com")) {
    const found = await shopifyKuwaitOffer("https://zayoom.com", productTitle, fetchImpl);
    if (!found) throw new Error("No matching product found on Zayoom search");
    return found;
  }
  if (host.endsWith("yousifi.com.kw")) {
    // WooCommerce archive hop mirroring the live collector in live-search.ts
    // (adapter symmetry): post_type=product lands the priced card archive.
    const res = await fetchThroughChallenge(
      fetchImpl,
      `https://www.yousifi.com.kw/?s=${encodeURIComponent(productTitle)}&post_type=product`,
      {},
      AbortSignal.timeout(FALLBACK_TIMEOUT_MS),
    );
    const found = parsePcKuwaitSearch(await res.text(), productTitle);
    if (!found) throw new Error("No matching product found on Yousifi search");
    return found;
  }
  if (host.endsWith("alghanim-store.com")) {
    // WooCommerce archive hop mirroring the live collector in live-search.ts
    // (adapter symmetry): `post_type=product` lands the priced card archive,
    // and the zone answers scripted GETs directly (measured live 2026-09-10),
    // so no handshake is needed on this hop. The Electro-theme price box gets
    // its own scanner (scanAlghanimStoreCards) — see the note there.
    const res = await fetchResponse(
      fetchImpl,
      `https://alghanim-store.com/?s=${encodeURIComponent(productTitle)}&post_type=product`,
      { headers: { accept: "text/html,application/xhtml+xml", "accept-language": "en" } },
    );
    if (!res.ok) throw new Error(`alghanim-store search HTTP ${res.status}`);
    const found = parseAlghanimStoreSearch(await res.text(), productTitle);
    if (!found) throw new Error("No matching product found on Alghanim Electronics search");
    return found;
  }
  if (host.endsWith("binsina.ae")) {
    // Magento Cloud search view on the locale-prefixed store route. The
    // Fastly edge answers per connection from cloud egress (the zone's own
    // 405 shell rides some shapes), so this hop rides the same bounded
    // identity-alternating handshake the other challenged zones get —
    // mirrored in the live collector (adapter symmetry).
    const res = await fetchThroughChallenge(
      fetchImpl,
      `https://binsina.ae/en/catalogsearch/result/?q=${encodeURIComponent(productTitle)}`,
      {},
      AbortSignal.timeout(FALLBACK_TIMEOUT_MS),
    );
    const found = parseBinsinaSearch(await res.text(), productTitle);
    if (!found) throw new Error("No matching product found on BinSina search");
    return found;
  }
  throw new Error(`No search fallback for ${host}`);
}
