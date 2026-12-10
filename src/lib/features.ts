/**
 * Build-time feature switches.
 *
 * These are plain constants, never environment reads: the bundler folds them
 * at build time, so a disabled feature leaves no dead branch in the client
 * bundle and turning it back on is a one-line change with a new deploy.
 */

/**
 * Compare (plan §5.3 item 6) — hidden from shoppers on 2026-12-10 (board
 * decision with the user).
 *
 * The table can only compare price, store count, warranty and brand: the
 * catalog carries no category specs (battery life, noise cancelling, RAM), so
 * two different products side by side tell a shopper nothing. The route and
 * every component stay in the tree behind this switch; the page comes back
 * with the specs project.
 *
 * Read by the header, the mobile menu, the footer, the PDP actions and the
 * proxy (a direct visit to `/compare` redirects home while it is off).
 */
export const COMPARE_ENABLED = false;
