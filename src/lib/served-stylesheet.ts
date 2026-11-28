import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * REEA-1290 — the compiled route stylesheet, served as ONE plain `<style>`
 * element per document.
 *
 * Why this exists: `experimental.inlineCss` (REEA-1275) made Next emit the
 * stylesheet as a React `precedence` style *resource*. Every dynamic route
 * renders a shell pass and a page pass, and React re-emits its hoisted style
 * resource in each render root, so the served results document carried the
 * same ~104 KB CSS three times: once as the hoisted `<style>` and twice as RSC
 * text chunks (measured on a62b750: 541,269 B document, 104,361 B × 3). The
 * documented "once in <style>, once in the RSC payload" trade-off is really
 * 3× on a streamed dynamic route.
 *
 * Serving it externally (`inlineCss: false`) does dedupe to one copy, but on
 * this box every request pays a ~1 s TTFB floor, so the render-blocking
 * `<link>` moved first-card paint to p75 2302 ms — worse than the 1819 ms the
 * inline copy bought. A plain `<style>` (no `precedence`, so not a React
 * resource) is rendered into the document by the server: the head/body copy is
 * the paint path and the single RSC copy is the layout tree itself. That is 2
 * copies (313 KB → 209 KB of CSS) with no extra request.
 *
 * The text is the compiled artifact from the build output — the same bytes
 * Tailwind/PostCSS emitted, not a second hand-written stylesheet. The CSS is
 * built because `src/app/api/health/route.ts` imports it for its side effect
 * (a route handler renders no HTML, so it emits no `<link>`); the layout then
 * reads the emitted chunk once per process. Dockerfile runtime layout:
 * `COPY --from=build /app/.next/static ./.next/static` under WORKDIR /app, so
 * `process.cwd()/.next/static/chunks/*.css` is the served artifact.
 */
let cached: string | null = null;

export function servedStylesheetCss(): string {
  if (cached !== null) return cached;
  try {
    const dir = path.join(process.cwd(), ".next", "static", "chunks");
    const files = readdirSync(dir)
      .filter((name) => name.endsWith(".css"))
      .sort();
    const sheets = files.map((name) => readFileSync(path.join(dir, name), "utf8"));
    // The next/font CSS chunk is already delivered as a React style resource
    // (inlined by REEA-1275); inlining it here too would ship the font faces a
    // fourth time. The app stylesheet is the chunk that defines the design
    // tokens. Fail-safe: if the marker ever moves, inline every chunk rather
    // than ship an unstyled document.
    // REEA-1286 — match the token DEFINITION, not any use: surfaces.css
    // references var(--rc-ink) throughout, so a bare includes("--rc-ink") would
    // pull the other-surface rules back into the results document.
    const app = sheets.filter((css) => css.includes("--rc-ink:"));
    cached = (app.length > 0 ? app : sheets).join("\n");
  } catch {
    // Build-time render before the chunk is written (or a dev run): fall back
    // to an empty style rather than failing the render. Production always has
    // the chunk on disk.
    cached = "";
  }
  return cached;
}
