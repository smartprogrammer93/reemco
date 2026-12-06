/**
 * Module resolution for running the TypeScript catalog/ingest code under plain
 * `node` (the worker container and local proofs). Maps the repo's `@/` alias to
 * `src/` and adds the `.ts` extension Node's type stripping requires.
 *
 * It only affects the ingest worker entry point; Next.js and Vitest have their
 * own resolution.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const srcRoot = path.resolve(process.cwd(), "src");

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const base = path.join(srcRoot, specifier.slice(2));
    for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
      if (existsSync(candidate)) return nextResolve(pathToFileURL(candidate).href, context);
    }
  }
  if (
    (specifier.startsWith("./") || specifier.startsWith("../")) &&
    context.parentURL?.endsWith(".ts")
  ) {
    const filePath = fileURLToPath(new URL(specifier, context.parentURL));
    if (!path.extname(filePath) && existsSync(`${filePath}.ts`)) {
      return nextResolve(`${specifier}.ts`, context);
    }
  }
  return nextResolve(specifier, context);
}
