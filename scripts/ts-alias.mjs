// Resolve the "@/..." TS path alias to ./src/... for node --experimental-strip-types
// so repo scripts can import the app's own matcher code (one matcher, one eval).
import { register } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** Try `<abs>.ts` / `<abs>.tsx` / `<abs>/index.ts` for an extensionless path. */
function withTsExtension(abs) {
  for (const ext of [".ts", ".tsx", "/index.ts"]) {
    if (existsSync(`${abs}${ext}`)) return `${abs}${ext}`;
  }
  return null;
}

async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const base = specifier.slice(2).replace(/\.(ts|tsx)$/, "");
    const abs = withTsExtension(`${ROOT}/src/${base}`);
    if (abs) return { url: pathToFileURL(abs).href, shortCircuit: true };
  }
  // Node's strip-types loader does not append `.ts`, and the app's modules use
  // extensionless relative imports (the bundler resolves them). A script that
  // imports matcher code directly needs the same resolution.
  if ((specifier.startsWith("./") || specifier.startsWith("../")) && !/\.[a-z]+$/i.test(specifier)) {
    const parent = context.parentURL ? path.dirname(fileURLToPath(context.parentURL)) : ROOT;
    const abs = withTsExtension(path.resolve(parent, specifier));
    if (abs) return { url: pathToFileURL(abs).href, shortCircuit: true };
  }
  return nextResolve(specifier, context);
}

register(new URL("./ts-alias.mjs", import.meta.url).href);
export { resolve };
