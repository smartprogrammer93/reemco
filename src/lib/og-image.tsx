/**
 * REEA-1335 AC-5 — the deterministic share card behind `og:image`.
 *
 * A 1200x630 PNG in the site's own identity: the price-tag R mark and the
 * locale's wordmark, the tagline, and — on a product or results card — the
 * asserted price with the store count and checked age. There is no "live"
 * claim and no LIVE badge anywhere on it: the site is catalog-first, prices
 * are checked at each store on a schedule, and the card says what the page
 * says. The AR variant is rendered RTL with the amount in an LTR isolate
 * followed by د.ك. No per-share generation: the card is a pure function of the
 * figures the page itself asserted, encoded in the URL by lib/social-card.ts,
 * so the image can never disagree with the title/description it ships with.
 *
 * Fonts are the repo-vendored IBM Plex Sans Arabic TTFs (the same bilingual
 * superfamily the site self-hosts), read from public/og so the standalone
 * runtime image (infra/Dockerfile copies public/) always has them. Satori
 * supports TTF/OTF/WOFF, not woff2, hence the explicit TTF assets.
 *
 * Layout note: every block is absolutely positioned on the 1200x630 canvas.
 * Satori's flex engine lays children out left-to-right regardless of
 * `direction` and treats React fragments as one flex item, so a flex-based
 * RTL layout is fragile; explicit `left`/`right` + `textAlign` is the reliable
 * form on both locales.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { ImageResponse } from "next/og";
import { formatKwdLabel, formatKWD, formatPrice } from "@/lib/format";
import { checkedAgeLabel, fill, getStrings, type Locale } from "@/lib/i18n";

export const OG_CARD_WIDTH = 1200;
export const OG_CARD_HEIGHT = 630;
/** AC-5 byte ceiling. The rendered cards measure well under this. */
export const OG_CARD_MAX_BYTES = 300 * 1024;

/** Paper / ink / primary / brand — the token values from globals.css. */
const PAPER = "#F4F5F0";
const INK = "#0D1117";
const BODY = "#2A3038";
const MUTED = "#5A6472";
const LINE = "#D5D8D0";
const PRIMARY = "#2438E8";
const BRAND = "#0F5F56";
const BRAND_DEEP = "#06231F";

/** The surfaces the card renders. Product/results carry a price; the browse
 *  and brand surfaces carry the mark, the tagline and the page's own line. */
export type OgSurface =
  | "product"
  | "results"
  | "category"
  | "department"
  | "store"
  | "home";

export interface OgCardParams {
  lang: Locale;
  surface: OgSurface;
  name: string;
  /** A short page line under the name on a brand card (already localized). */
  line?: string;
  /** Effective best price; null = no amount asserted. */
  price: number | null;
  /** ISO-4217 code of the asserted figure (the offer currency). */
  currency: string;
  min: number | null;
  max: number | null;
  retailers: number;
  /** Whole minutes since the headline observation; null = unknown. */
  ageMinutes: number | null;
}

interface FontSpec {
  name: string;
  data: Buffer;
  style: "normal";
  weight: 400 | 700;
}

let fontsPromise: Promise<FontSpec[]> | null = null;

async function loadFonts(): Promise<FontSpec[]> {
  if (!fontsPromise) {
    fontsPromise = (async (): Promise<FontSpec[]> => {
      const base = join(process.cwd(), "public", "og");
      const [regular, bold] = await Promise.all([
        readFile(join(base, "IBMPlexSansArabic-Regular.ttf")),
        readFile(join(base, "IBMPlexSansArabic-Bold.ttf")),
      ]);
      const specs: FontSpec[] = [
        { name: "PlexArabic", data: regular, style: "normal", weight: 400 },
        { name: "PlexArabic", data: bold, style: "normal", weight: 700 },
      ];
      return specs;
    })().catch((): FontSpec[] => []);
  }
  return fontsPromise!;
}

/** Cap the title so the card never overflows the 630px height. */
export function clampCardTitle(raw: string, max = 92): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, max - 1).trimEnd()}…`;
}

/**
 * The brand's price-tag mark with the punched-out R — the same path the header
 * lockup ships (components/chrome/BrandLockup.tsx), so a shared link looks like
 * the site it opens. Never mirrored in RTL.
 */
function TagMark({ size }: { size: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" fill="none">
      <path
        fill={BRAND}
        d="M13 2H35A11 11 0 0 1 46 13V34L34 46H13A11 11 0 0 1 2 35V13A11 11 0 0 1 13 2Z"
      />
      <g transform="translate(5 6.5) scale(0.85)">
        <path
          fillRule="evenodd"
          fill={BRAND_DEEP}
          d="M13 10H26.5C31.5 10 35.5 13.9 35.5 18.9C35.5 22.9 33.2 25.9 29.8 26.9L35.8 38H28.8L23.9 28H20V38H13ZM20 16H25.8C28.3 16 29.8 17.4 29.8 19.4C29.8 21.4 28.3 22.9 25.8 22.9H20Z"
        />
      </g>
    </svg>
  );
}

/** A brand card: mark, wordmark, tagline, the page's own name and line. */
function BrandCard({
  params,
  isAr,
  name,
  line,
}: {
  params: OgCardParams;
  isAr: boolean;
  name: string;
  line: string | null;
}) {
  const t = getStrings(params.lang);
  const anchor = isAr ? { right: 64 } : { left: 64 };
  const align = isAr ? "right" : "left";
  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        direction: isAr ? "rtl" : "ltr",
        background: PAPER,
        color: INK,
        fontFamily: "PlexArabic",
        position: "relative",
      }}
    >
      <div
        style={{
          display: "flex",
          position: "absolute",
          left: 64,
          right: 64,
          top: 56,
          height: 6,
          background: BRAND,
        }}
      />
      <div
        style={{
          display: "flex",
          position: "absolute",
          top: 92,
          ...anchor,
          alignItems: "center",
          gap: 16,
        }}
      >
        <TagMark size={76} />
        <div style={{ display: "flex", fontSize: 52, fontWeight: 700, letterSpacing: "-0.01em" }}>
          {t.wordmark}
        </div>
      </div>
      <div
        style={{
          display: "flex",
          position: "absolute",
          top: 250,
          width: 1072,
          ...anchor,
          fontSize: 64,
          lineHeight: 1.12,
          fontWeight: 700,
          letterSpacing: "-0.02em",
          whiteSpace: "pre-wrap",
          color: INK,
          textAlign: align,
        }}
      >
        {t.footerTagline}
      </div>
      {name ? (
        <div
          style={{
            display: "flex",
            position: "absolute",
            top: 360,
            width: 1072,
            ...anchor,
            fontSize: 34,
            lineHeight: 1.25,
            fontWeight: 600,
            color: BODY,
            textAlign: align,
            maxHeight: 88,
            overflow: "hidden",
          }}
        >
          {name}
        </div>
      ) : null}
      {line ? (
        <div
          style={{
            display: "flex",
            position: "absolute",
            top: 458,
            width: 1072,
            ...anchor,
            fontSize: 24,
            lineHeight: 1.35,
            color: MUTED,
            textAlign: align,
            maxHeight: 66,
            overflow: "hidden",
          }}
        >
          {line}
        </div>
      ) : null}
      <div
        style={{
          display: "flex",
          position: "absolute",
          left: 64,
          right: 64,
          bottom: 54,
          height: 2,
          background: LINE,
        }}
      />
      <div
        style={{
          display: "flex",
          position: "absolute",
          bottom: 22,
          ...anchor,
          fontSize: 20,
          fontWeight: 600,
          color: MUTED,
          letterSpacing: "0.02em",
        }}
      >
        {t.ogImageMarket}
      </div>
      <div
        style={{
          display: "flex",
          position: "absolute",
          bottom: 22,
          ...(isAr ? { left: 64 } : { right: 64 }),
          fontSize: 20,
          fontWeight: 600,
          color: MUTED,
          letterSpacing: "0.02em",
        }}
      >
        {t.ogImagePending}
      </div>
    </div>
  );
}

/**
 * Render the card. Always resolves to a PNG (never throws on missing fonts:
 * the Arabic text would fall back to the bundled Geist, but the assets are
 * committed, so the shipped path carries the bilingual face).
 */
export async function renderShareCardPng(params: OgCardParams): Promise<ImageResponse> {
  const locale = params.lang === "ar" ? "ar" : "en";
  const t = getStrings(locale);
  const isAr = locale === "ar";
  const dir = isAr ? "rtl" : "ltr";
  const fonts = await loadFonts();
  const name = clampCardTitle(params.name || t.ogSiteName);
  const line = params.line ? clampCardTitle(params.line, 150) : null;

  // Home, department, category and store pages are branded surfaces, not one
  // product: the mark and the tagline name the site, the page line names the
  // shelf. Only a product/results card asserts an amount.
  const brandCard =
    params.surface === "home" ||
    params.surface === "department" ||
    params.surface === "category" ||
    params.surface === "store";
  if (brandCard) {
    return new ImageResponse(<BrandCard params={params} isAr={isAr} name={name} line={line} />, {
      width: OG_CARD_WIDTH,
      height: OG_CARD_HEIGHT,
      fonts: fonts.length > 0 ? fonts : undefined,
    });
  }

  const hasPrice = params.price !== null && Number.isFinite(params.price) && params.price > 0;
  const retailers = Number.isFinite(params.retailers) ? Math.max(0, Math.round(params.retailers)) : 0;
  const ageSecondsValue =
    params.ageMinutes === null ? null : Math.max(0, Math.round(params.ageMinutes * 60));
  const checked = ageSecondsValue === null ? null : checkedAgeLabel(locale, ageSecondsValue);
  const retailerLine =
    retailers === 1
      ? t.ogImageRetailersOne
      : fill(t.ogImageRetailers, { n: String(retailers) });
  const spread =
    params.min !== null &&
    params.max !== null &&
    Number.isFinite(params.min) &&
    Number.isFinite(params.max) &&
    params.max > params.min
      ? `${t.ogImageSpread}: ${formatKwdLabel(params.min, locale)} – ${formatKwdLabel(params.max, locale)}`
      : null;

  // The layout edge every block aligns to: EN anchors on the left, AR on the
  // right (the RTL reading start). `textAlign` mirrors the same edge.
  const anchor = isAr ? { right: 56 } : { left: 56 };
  const align = isAr ? "right" : "left";
  const titleSize = name.length > 46 ? 50 : 62;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          direction: dir,
          background: PAPER,
          color: INK,
          fontFamily: "PlexArabic",
          position: "relative",
        }}
      >
        {/* Top rule: the site's own brand line. */}
        <div
          style={{
            display: "flex",
            position: "absolute",
            left: 56,
            right: 56,
            top: 56,
            height: 6,
            background: BRAND,
          }}
        />

        {/* Brand mark + wordmark (never mirrored). */}
        <div
          style={{
            display: "flex",
            position: "absolute",
            top: 82,
            ...anchor,
            alignItems: "center",
            gap: 10,
          }}
        >
          <TagMark size={34} />
          <div style={{ display: "flex", fontSize: 34, fontWeight: 700, letterSpacing: "-0.01em" }}>
            {t.wordmark}
          </div>
        </div>

        {/* The tagline on the opposite edge — the only claim this card makes
            about the site itself. No LIVE badge: prices are checked on a
            schedule, not streamed. */}
        <div
          style={{
            display: "flex",
            position: "absolute",
            top: 88,
            ...(isAr ? { left: 56 } : { right: 56 }),
            fontSize: 20,
            fontWeight: 600,
            color: MUTED,
            letterSpacing: "0.01em",
          }}
        >
          {t.footerTagline}
        </div>

        {/* Product / category / home name. */}
        <div
          style={{
            display: "flex",
            position: "absolute",
            top: 150,
            width: 1088,
            ...anchor,
            fontSize: titleSize,
            lineHeight: 1.08,
            fontWeight: 700,
            letterSpacing: "-0.02em",
            textAlign: align,
            maxHeight: 140,
            overflow: "hidden",
          }}
        >
          {name}
        </div>

        {/* Price block. */}
        {hasPrice ? (
          <>
            <div
              style={{
                display: "flex",
                position: "absolute",
                top: 318,
                width: 1088,
                ...anchor,
                fontSize: 22,
                fontWeight: 600,
                color: MUTED,
                textAlign: align,
              }}
            >
              {t.ogImageBestLabel}
            </div>
            <div
              style={{
                display: "flex",
                position: "absolute",
                top: 350,
                width: 1088,
                ...anchor,
                fontSize: 108,
                lineHeight: 1,
                fontWeight: 700,
                letterSpacing: "-0.03em",
                direction: "ltr",
                color: INK,
                textAlign: align,
              }}
            >
              {params.currency.trim().toUpperCase() === "KWD"
                  ? formatKwdLabel(params.price as number, locale)
                  : formatPrice(params.price as number, params.currency, locale)}
            </div>
          </>
        ) : (
          <div
            style={{
              display: "flex",
              position: "absolute",
              top: 360,
              width: 1088,
              ...anchor,
              fontSize: 56,
              lineHeight: 1.1,
              fontWeight: 700,
              color: INK,
              textAlign: align,
            }}
          >
            {t.ogImagePending}
          </div>
        )}

        {/* Meta: stores, checked age, price spread. A pending card (the
            /results head, emitted before the shelf lands) knows no store
            count; printing "0 stores compared" would be a claim, so the line
            is withheld instead. */}
        {retailers > 0 ? (
          <div
            style={{
              display: "flex",
              position: "absolute",
              top: 480,
              width: 1088,
              ...anchor,
              fontSize: 24,
              lineHeight: 1.3,
              color: BODY,
              textAlign: align,
            }}
          >
            {retailerLine}
          </div>
        ) : null}
        {checked ? (
          <div
            style={{
              display: "flex",
              position: "absolute",
              top: 508,
              width: 1088,
              ...anchor,
              fontSize: 24,
              lineHeight: 1.3,
              color: MUTED,
              textAlign: align,
            }}
          >
            {checked}
          </div>
        ) : null}
        {spread ? (
          <div
            style={{
              display: "flex",
              position: "absolute",
              top: 536,
              width: 1088,
              ...anchor,
              fontSize: 24,
              lineHeight: 1.3,
              fontWeight: 600,
              color: PRIMARY,
              textAlign: align,
            }}
          >
            {spread}
          </div>
        ) : null}

        {/* Footer band: market on one edge, the tagline on the other. */}
        <div
          style={{
            display: "flex",
            position: "absolute",
            left: 56,
            right: 56,
            bottom: 54,
            height: 2,
            background: LINE,
          }}
        />
        <div
          style={{
            display: "flex",
            position: "absolute",
            bottom: 22,
            ...anchor,
            fontSize: 20,
            fontWeight: 600,
            color: MUTED,
            letterSpacing: "0.02em",
          }}
        >
          {t.ogImageMarket}
        </div>
        <div
          style={{
            display: "flex",
            position: "absolute",
            bottom: 22,
            ...(isAr ? { left: 56 } : { right: 56 }),
            fontSize: 20,
            fontWeight: 600,
            color: MUTED,
            letterSpacing: "0.02em",
          }}
        >
          {t.footerTagline}
        </div>
      </div>
    ),
    {
      width: OG_CARD_WIDTH,
      height: OG_CARD_HEIGHT,
      fonts: fonts.length > 0 ? fonts : undefined,
    },
  );
}

/** Pure formatter used by tests/probes: the figure the card prints. */
export function cardPriceText(price: number, locale: Locale): string {
  return formatKwdLabel(price, locale);
}

export { formatKWD };
