/**
 * Registered retailer ingesters. Adding a retailer means adding its
 * `RetailerSource` here and a row in the catalog (the worker upserts it from
 * the source on first run).
 *
 * Wave 1: the six Kuwait Shopify storefronts share one parser and one source
 * factory; Alpha Store, Jarir Kuwait, Sultan Center, Lulu, Next Store and Nest
 * are the structured sources; Xcite, Eureka and Best Al-Yousifi are the
 * electronics and appliance catalogs.
 * Wave 2: Taw9eel, IKEA Kuwait, Home Centre, Ubuy Kuwait and ACE Hardware are
 * the structured sources; Wave 2b adds noon Kuwait, AIVI and Ooredoo. Ubuy is
 * registered but disabled: it ships to Kuwait from abroad.
 * Wave 3: Boutiqaat (its storefront payload), Bath & Body Works Kuwait (its
 * storefront Algolia index) and Chicbom (a Kuwait beauty Shopify storefront
 * carrying the Huda Beauty line) are the Kuwait storefronts this wave can read
 * politely; the rest are documented blocks in docs/retailers.md. R3.3 adds
 * Sephora Kuwait, the stc device shop and the Zain device shop. The pharmacy
 * gap adds Oscar (a Shopify pharmacy), Al-Mutawa Pharmacies (a Magento pharmacy
 * behind the Kuwait egress) and Yiaco Med Shop (a WooCommerce medical-equipment
 * storefront). The D5 pharmacy lanes add Boots Kuwait (its public Algolia
 * product index), Spirit Pharmacy (its own JSON API), Pharmazone (a Shopify
 * pharmacy whose tags name the aisle) and Metro Pharmacy (an OpenCart category
 * tree and product pages), so Pharmacy & health has eight rule-qualified
 * stores.
 */
import type { RetailerSource } from "@/lib/retailers/types";
import { aceHardwareSource } from "@/lib/retailers/ace-hardware/source";
import { aiviSource } from "@/lib/retailers/aivi/source";
import { alphaStoreSource } from "@/lib/retailers/alpha-store/source";
import { almutawaSource } from "@/lib/retailers/almutawa/source";
import { astoreSource } from "@/lib/retailers/astore/source";
import { bestSource } from "@/lib/retailers/best/source";
import { bathBodyWorksSource } from "@/lib/retailers/bath-body-works/source";
import { blinkSource } from "@/lib/retailers/blink/source";
import { bootsSource } from "@/lib/retailers/boots/source";
import { boutiqaatSource } from "@/lib/retailers/boutiqaat/source";
import { chicbomSource } from "@/lib/retailers/chicbom/source";
import { eurekaSource } from "@/lib/retailers/eureka/source";
import { homeCentreSource } from "@/lib/retailers/home-centre/source";
import { ikeaKuwaitSource } from "@/lib/retailers/ikea-kw/source";
import { jarirKuwaitSource } from "@/lib/retailers/jarir-kw/source";
import { luluSource } from "@/lib/retailers/lulu/source";
import { nestSource } from "@/lib/retailers/nest/source";
import { metroPharmacySource } from "@/lib/retailers/metro-pharmacy/source";
import { nextStoreSource } from "@/lib/retailers/next-store/source";
import { noonKuwaitSource } from "@/lib/retailers/noon-kw/source";
import { ooredooSource } from "@/lib/retailers/ooredoo/source";
import { oscarSource } from "@/lib/retailers/oscar/source";
import { pharmazoneSource } from "@/lib/retailers/pharmazone/source";
import { quadraSource } from "@/lib/retailers/quadra/source";
import { sephoraKuwaitSource } from "@/lib/retailers/sephora-kw/source";
import { spiritSource } from "@/lib/retailers/spirit/source";
import { stcKuwaitSource } from "@/lib/retailers/stc-kw/source";
import { sultanCenterSource } from "@/lib/retailers/sultan-center/source";
import { switchSource } from "@/lib/retailers/switch/source";
import { taw9eelSource } from "@/lib/retailers/taw9eel/source";
import { ubuyKuwaitSource } from "@/lib/retailers/ubuy-kw/source";
import { wibiSource } from "@/lib/retailers/wibi/source";
import { xciteSource } from "@/lib/retailers/xcite/source";
import { yiacoMedShopSource } from "@/lib/retailers/yiaco-medshop/source";
import { zainKuwaitSource } from "@/lib/retailers/zain-kw/source";
import { zayoomSource } from "@/lib/retailers/zayoom/source";

export const RETAILER_SOURCES: Record<string, RetailerSource> = {
  [aceHardwareSource.slug]: aceHardwareSource,
  [aiviSource.slug]: aiviSource,
  [alphaStoreSource.slug]: alphaStoreSource,
  [almutawaSource.slug]: almutawaSource,
  [astoreSource.slug]: astoreSource,
  [bathBodyWorksSource.slug]: bathBodyWorksSource,
  [bestSource.slug]: bestSource,
  [blinkSource.slug]: blinkSource,
  [bootsSource.slug]: bootsSource,
  [boutiqaatSource.slug]: boutiqaatSource,
  [chicbomSource.slug]: chicbomSource,
  [eurekaSource.slug]: eurekaSource,
  [homeCentreSource.slug]: homeCentreSource,
  [ikeaKuwaitSource.slug]: ikeaKuwaitSource,
  [jarirKuwaitSource.slug]: jarirKuwaitSource,
  [luluSource.slug]: luluSource,
  [nestSource.slug]: nestSource,
  [metroPharmacySource.slug]: metroPharmacySource,
  [nextStoreSource.slug]: nextStoreSource,
  [noonKuwaitSource.slug]: noonKuwaitSource,
  [ooredooSource.slug]: ooredooSource,
  [oscarSource.slug]: oscarSource,
  [pharmazoneSource.slug]: pharmazoneSource,
  [quadraSource.slug]: quadraSource,
  [sephoraKuwaitSource.slug]: sephoraKuwaitSource,
  [spiritSource.slug]: spiritSource,
  [stcKuwaitSource.slug]: stcKuwaitSource,
  [sultanCenterSource.slug]: sultanCenterSource,
  [switchSource.slug]: switchSource,
  [taw9eelSource.slug]: taw9eelSource,
  [ubuyKuwaitSource.slug]: ubuyKuwaitSource,
  [wibiSource.slug]: wibiSource,
  [xciteSource.slug]: xciteSource,
  [yiacoMedShopSource.slug]: yiacoMedShopSource,
  [zainKuwaitSource.slug]: zainKuwaitSource,
  [zayoomSource.slug]: zayoomSource,
};

export function sourceFor(slug: string): RetailerSource | null {
  return RETAILER_SOURCES[slug] ?? null;
}

export function registeredSources(): RetailerSource[] {
  return Object.values(RETAILER_SOURCES);
}
