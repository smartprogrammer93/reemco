/* Reemco brand v2 — mark geometry, shared by the asset builder and the chrome
 * mockups so the favicon, the PWA set and the screens cannot drift.
 *
 * The mark is a price tag with a punched-out "R": the tag silhouette carries
 * the category (comparison, price) and the R carries the name. It is drawn on
 * one 48-unit grid, filled flat (no gradients, no shadows), and it is legible
 * at 16 px because the glyph is solid white on a solid brand tile.
 *
 * Colours come from docs/design/theme.css: brand-700 light, brand-500 dark.
 */

export const TILE =
  "M13 2H35A11 11 0 0 1 46 13V34L34 46H13A11 11 0 0 1 2 35V13A11 11 0 0 1 13 2Z";

/* R drawn inside a 48 grid, then placed in the tag. */
export const R_PATH =
  "M13 10H26.5C31.5 10 35.5 13.9 35.5 18.9C35.5 22.9 33.2 25.9 29.8 26.9L35.8 38H28.8L23.9 28H20V38H13ZM20 16H25.8C28.3 16 29.8 17.4 29.8 19.4C29.8 21.4 28.3 22.9 25.8 22.9H20Z";
const PLACE = { tx: 5, ty: 6.5, s: 0.85 };
/* Centre of the placed R inside the 48 grid — used to optically centre the
 * glyph in the full-bleed app icons. */
const R_CENTRE = { x: 25.74, y: 26.9 };

export const LIGHT = { tile: "#0F5F56", glyph: "#FFFFFF" };
export const DARK = { tile: "#45C7B4", glyph: "#06231F" };

function rGroup(fill) {
  return `<g transform="translate(${PLACE.tx} ${PLACE.ty}) scale(${PLACE.s})"><path fill-rule="evenodd" fill="${fill}" d="${R_PATH}"/></g>`;
}

/** Full tag-tile mark: favicon, app icon, header lockup. */
export function markSvg(colours = LIGHT, attrs = "") {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" role="img" aria-label="Reemco" ${attrs}><path fill="${colours.tile}" d="${TILE}"/>${rGroup(colours.glyph)}</svg>`;
}

/** One-colour mark: the tag with the R punched out (mask, so it stays a hole). */
export function markMonoSvg(id = "reemco-mono", attrs = "") {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48" role="img" aria-label="Reemco" ${attrs}><mask id="${id}"><rect width="48" height="48" fill="#fff"/><g transform="translate(${PLACE.tx} ${PLACE.ty}) scale(${PLACE.s})"><path fill="#000" fill-rule="evenodd" d="${R_PATH}"/></g></mask><path fill="currentColor" mask="url(#${id})" d="${TILE}"/></svg>`;
}

/** Full-bleed app icon: solid background, the R optically centred. */
export function appIconSvg(bg, glyph, glyphScale = 1) {
  const g = PLACE.s * glyphScale;
  const tx = 24 - g * R_CENTRE.x;
  const ty = 24 - g * R_CENTRE.y;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 48 48"><rect width="48" height="48" fill="${bg}"/><g transform="translate(${tx} ${ty}) scale(${g})"><path fill-rule="evenodd" fill="${glyph}" d="${R_PATH}"/></g></svg>`;
}
