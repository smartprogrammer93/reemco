import LocaleLink from "@/components/LocaleLink";
import { type Locale } from "@/lib/i18n";


/**
 * Brand v2 lockup: the tag mark (a price tag with a punched-out R) plus the
 * wordmark in the locale's own face. The mark never mirrors in RTL; the
 * Arabic wordmark simply sits after it.
 *
 * Both marks ship in the document and CSS shows the one that matches the
 * theme, so the first paint is correct without a client-side swap.
 */
export function BrandMark({ size = "header" }: { size?: "header" | "footer" }) {
  const cls = size === "footer" ? "sc-mark sc-mark--footer" : "sc-mark";
  return (
    <>
      <svg
        className={`${cls} sc-mark-light`}
        viewBox="0 0 48 48"
        role="img"
        aria-label="Reemco"
        aria-hidden="true"
      >
        <path
          fill="#0F5F56"
          d="M13 2H35A11 11 0 0 1 46 13V34L34 46H13A11 11 0 0 1 2 35V13A11 11 0 0 1 13 2Z"
        />
        <g transform="translate(5 6.5) scale(0.85)">
          <path
            fillRule="evenodd"
            fill="#FFFFFF"
            d="M13 10H26.5C31.5 10 35.5 13.9 35.5 18.9C35.5 22.9 33.2 25.9 29.8 26.9L35.8 38H28.8L23.9 28H20V38H13ZM20 16H25.8C28.3 16 29.8 17.4 29.8 19.4C29.8 21.4 28.3 22.9 25.8 22.9H20Z"
          />
        </g>
      </svg>
      <svg
        className={`${cls} sc-mark-dark`}
        viewBox="0 0 48 48"
        role="img"
        aria-label="Reemco"
        aria-hidden="true"
      >
        <path
          fill="#45C7B4"
          d="M13 2H35A11 11 0 0 1 46 13V34L34 46H13A11 11 0 0 1 2 35V13A11 11 0 0 1 13 2Z"
        />
        <g transform="translate(5 6.5) scale(0.85)">
          <path
            fillRule="evenodd"
            fill="#06231F"
            d="M13 10H26.5C31.5 10 35.5 13.9 35.5 18.9C35.5 22.9 33.2 25.9 29.8 26.9L35.8 38H28.8L23.9 28H20V38H13ZM20 16H25.8C28.3 16 29.8 17.4 29.8 19.4C29.8 21.4 28.3 22.9 25.8 22.9H20Z"
          />
        </g>
      </svg>
    </>
  );
}

export default function BrandLockup({
  locale,
  size = "header",
  wordmark,
  aria,
}: {
  locale: Locale;
  size?: "header" | "footer";
  /** The locale's wordmark, supplied by the caller so this lockup renders in
   *  both Server and Client trees without importing either string table. */
  wordmark: string;
  aria: string;
}) {
  return (
    <LocaleLink
      href="/"
      className={`sc-brand${size === "footer" ? " sc-brand--footer" : ""}`}
      aria-label={aria}
    >
      <BrandMark size={size} />
      <span className="sc-wordmark" lang={locale}>
        {wordmark}
      </span>
    </LocaleLink>
  );
}
