// Resolve the "@/..." TS path alias to ./src/... for node --experimental-strip-types
// so repo scripts can import the app's own matcher code (one matcher, one eval).
import { register } from "node:module";
import { pathToFileURL, fileURLToPath } from "node:url";
import { existsSync } from "node:fs";
import path from "node:path";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith("@/")) {
    const base = specifier.slice(2).replace(/\.(ts|tsx)$/, "");
    for (const ext of [".ts", ".tsx", "/index.ts"]) {
      const abs = `${ROOT}/src/${base}${ext}`;
      if (existsSync(abs)) return { url: pathToFileURL(abs).href, shortCircuit: true };
    }
  }
  return nextResolve(specifier, context);
}

register(new URL("./ts-alias.mjs", import.meta.url).href);
export { resolve };
