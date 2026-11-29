/**
 * REEA-1335 AC-7 — the home page's Organization + WebSite JSON-LD.
 *
 * Server-rendered in the document (no client JS). Organization carries the
 * brand name, the serving origin and the Mizan mark as its logo; WebSite
 * carries the SearchAction that targets the live `/results?q=` surface (the
 * only indexable search address — `/search` is the duplicate). The origin is
 * the request's own serving host (lib/site-origin.ts), never a build-time
 * alias, so the node validates on whatever host answers.
 */
import {
  buildOrganizationJsonLd,
  buildWebsiteJsonLd,
} from "@/lib/social-card";
import { serializeJsonLd } from "@/lib/structured-data";

export default function HomeStructuredData({ origin }: { origin: string }) {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: serializeJsonLd(buildOrganizationJsonLd(origin)),
        }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: serializeJsonLd(buildWebsiteJsonLd(origin)),
        }}
      />
    </>
  );
}
