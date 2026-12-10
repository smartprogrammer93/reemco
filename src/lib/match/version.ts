/**
 * The matcher version. Bump it when the join rules change in a way that must
 * re-resolve the catalog: `runMatcherRematchIfNeeded` runs one resumable pass
 * per version, and the post-swap repair records the version it repaired.
 *
 * It lives in its own module so the repair lane can read it without importing
 * the rebuild module that calls the repair.
 */
export const MATCHER_VERSION = 14;
