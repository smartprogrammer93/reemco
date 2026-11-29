/**
 * REEA-1335 AC-5 — the deterministic share card behind `og:image`.
 *
 * A 1200x630 PNG in the Mizan identity (paper/ink/electric-blue/lime live
 * chip), carrying the product name, the best effective price (or "Collecting
 * live prices"), the retailer count, the checked age and the Reemco mark. The
 * AR variant is rendered RTL with the amount in an LTR isolate followed by
 * د.ك. No per-share generation: the card is a pure function of the figures the
 * page itself asserted, encoded in the URL by lib/social-card.ts, so the image
 * can never disagree with the title/description it ships with.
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

/** Paper / ink / primary / live — the Mizan token values from globals.css. */
const PAPER = "#F4F5F0";
const INK = "#0D1117";
const BODY = "#2A3038";
const MUTED = "#5A6472";
const LINE = "#D5D8D0";
const PRIMARY = "#2438E8";
const LIVE = "#D7F55B";
const LIVE_INK = "#0D1117";

export interface OgCardParams {
  lang: Locale;
  surface: "product" | "category" | "home" | "results";
  name: string;
  /** Effective best price; null = pending (no amount asserted). */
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

/** The Mizan beam glyph (the site's symmetric balance mark; never mirrored). */
function BeamMark({ size, color }: { size: number; color: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <path
        d="M3 6h18M12 6v12M8 18h8M3 6v2M21 6v2"
        stroke={color}
        strokeWidth={1.8}
        strokeLinecap="round"
      />
    </svg>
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
  const name = clampCardTitle(params.name || "Reemco");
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
        {/* Top rule: the ledger's ink line. */}
        <div
          style={{
            display: "flex",
            position: "absolute",
            left: 56,
            right: 56,
            top: 56,
            height: 6,
            background: INK,
          }}
        />

        {/* Brand mark (the Mizan beam + wordmark; never mirrored). */}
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
          <BeamMark size={30} color={INK} />
          <div style={{ display: "flex", fontSize: 34, fontWeight: 700, letterSpacing: "-0.01em" }}>
            reemco<span style={{ color: PRIMARY }}>.</span>
          </div>
        </div>

        {/* LIVE chip on the opposite edge. */}
        <div
          style={{
            display: "flex",
            position: "absolute",
            top: 82,
            ...(isAr ? { left: 56 } : { right: 56 }),
            alignItems: "center",
            gap: 8,
            background: LIVE,
            color: LIVE_INK,
            borderRadius: 2,
            padding: "6px 12px",
            fontSize: 20,
            fontWeight: 700,
          }}
        >
          <div
            style={{
              display: "flex",
              width: 10,
              height: 10,
              borderRadius: 5,
              background: LIVE_INK,
            }}
          />
          {t.datelineLive}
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
              fontSize: 64,
              lineHeight: 1.1,
              fontWeight: 700,
              color: INK,
              textAlign: align,
            }}
          >
            {t.ogImagePending}
          </div>
        )}

        {/* Meta: retailers, checked age, price spread. REEA-1398 — a pending
            card (e.g. the /results head, which is emitted before the live
            fan-out lands) knows no retailer count; printing "0 retailers
            compared" would be a claim, so the line is withheld instead. */}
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

        {/* Footer band: market on one edge, the claim label on the other. */}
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
          {hasPrice ? t.ogImageBestLabel : t.ogImagePending}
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
