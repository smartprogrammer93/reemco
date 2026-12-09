#!/usr/bin/env node
/**
 * Hash the ingest worker's real build inputs: the transitive import graph of
 * worker/index.mjs, the migrations it applies, and its dependency files.
 *
 * deploy.sh runs this inside the ingest image against the checked-out source
 * and compares the result with the hash recorded at the worker's last restart.
 * Only modules the worker actually loads count: a change to shopper-only code
 * (src/app, src/components, src/lib/results, ...) must leave the running
 * worker — and the long Kuwait sweep it is in the middle of — alone.
 *
 * Usage: node scripts/ingest-source.mjs <repo-root>
 * Prints one sha256 hex digest. Exits non-zero if a relative import cannot be
 * resolved, so the caller treats the source as changed instead of guessing.
 */
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const root = path.resolve(process.argv[2] || ".");
const entry = path.join(root, "worker", "index.mjs");
const files = new Set();
const unresolved = [];

function resolveFile(from, specifier) {
  let base;
  if (specifier.startsWith("@/")) base = path.join(root, "src", specifier.slice(2));
  else if (specifier.startsWith(".")) base = path.resolve(path.dirname(from), specifier);
  else return null; // bare package specifier: covered by the lockfile
  for (const candidate of [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}.mjs`,
    `${base}.js`,
    path.join(base, "index.ts"),
  ]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  unresolved.push(`${path.relative(root, from)} -> ${specifier}`);
  return null;
}

const IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["']([^"']+)["']/g;

function walk(file) {
  if (files.has(file)) return;
  files.add(file);
  const source = fs.readFileSync(file, "utf8");
  for (const match of source.matchAll(IMPORT)) {
    const resolved = resolveFile(file, match[1]);
    if (resolved) walk(resolved);
  }
}

function addTree(dir) {
  if (!fs.existsSync(dir)) return;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) addTree(full);
    else files.add(full);
  }
}

walk(entry);
// The worker applies db/migrations/*.sql at startup; they are read at runtime,
// so they are not reachable through the import graph.
addTree(path.join(root, "db"));
// worker/index.mjs registers the TypeScript path loader by path string, so the
// import scan cannot see it.
for (const name of ["scripts/ts-path-loader.mjs", "package.json", "package-lock.json"]) {
  const file = path.join(root, name);
  if (fs.existsSync(file)) files.add(file);
}

if (unresolved.length > 0) {
  process.stderr.write(`ingest-source: unresolved imports: ${unresolved.join(", ")}\n`);
  process.exit(1);
}

const list = [...files].sort().map((file) => path.relative(root, file));
if (process.argv.includes("--list")) {
  process.stdout.write(`${list.join("\n")}\n`);
  process.exit(0);
}

const hash = createHash("sha256");
for (const file of [...files].sort()) {
  hash.update(path.relative(root, file));
  hash.update("\0");
  hash.update(fs.readFileSync(file));
  hash.update("\0");
}
process.stdout.write(`${hash.digest("hex")}\n`);
