#!/usr/bin/env node
/**
 * Stamp public/sw.js with the deployed commit sha.
 *
 * The service worker's cache names are `rc-shell-<sha>` / `rc-pages-<sha>` /
 * `rc-last-<sha>`. The image build replaces the `__REEMCO_BUILD_SHA__`
 * placeholder here, so every deploy serves different worker bytes: the browser
 * sees the update, installs the new worker and its `activate` deletes every
 * older `rc-*` cache. Before this the version was the literal "v1", so the
 * cache never rotated and the design/brand art was served from the old cache
 * forever.
 *
 * Runs in infra/Dockerfile before `npm run build`; a local build without a
 * commit in the environment keeps the placeholder (the dev worker is not
 * registered, so it never matters).
 *
 * Usage: REEMCO_COMMIT=<40-char sha> node scripts/stamp-sw.mjs
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const PLACEHOLDER = "__REEMCO_BUILD_SHA__";
const sha = (process.env.REEMCO_COMMIT || process.env.VERCEL_GIT_COMMIT_SHA || "").trim();
if (!/^[0-9a-f]{40}$/.test(sha)) {
  console.log(`stamp-sw: no 40-char commit in the environment, ${PLACEHOLDER} stays in place`);
  process.exit(0);
}

const file = join(process.cwd(), "public", "sw.js");
const source = readFileSync(file, "utf8");
if (!source.includes(PLACEHOLDER)) {
  // The build context is the checked-out tree, so this only happens when the
  // script is run twice on the same tree (a local build after an image build).
  console.log(`stamp-sw: ${file} is already stamped`);
  process.exit(0);
}
writeFileSync(file, source.split(PLACEHOLDER).join(sha));
console.log(`stamp-sw: service worker cache versioned by ${sha}`);
