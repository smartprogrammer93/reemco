import type { MetadataRoute } from "next";
import { siteOrigin } from "@/lib/site-origin";

// See sitemap.ts: robots handlers are cached at build by default, so force a
// per-request render to read the runtime serving origin.
export const dynamic = "force-dynamic";

/**
 * AI crawlers (GPTBot, Reflectionbot, CCBot, Google-Extended, ClaudeBot,
 * PerplexityBot) made ~16% of requests, mostly the live `/results` fan-out.
 * They are useful for discovery but must not pay the fan-out cost on every
 * query URL: disallow the search surfaces and the API for them, while keeping
 * product and category pages crawlable. Every other crawler (Googlebot, Bing,
 * shoppers) keeps the full site.
 */
export const AI_CRAWLERS = [
  "GPTBot",
  "ChatGPT-User",
  "OAI-SearchBot",
  "Google-Extended",
  "CCBot",
  "ClaudeBot",
  "anthropic-ai",
  "PerplexityBot",
  "Reflectionbot",
] as const;

export const AI_DISALLOW = ["/results", "/ar/results", "/search", "/ar/search", "/api/", "/ar/api/"] as const;

/** Plan §3.1 — the admin surfaces are board-auth only and never indexed. */
export const ADMIN_DISALLOW = ["/admin"] as const;

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: [...ADMIN_DISALLOW] },
      ...AI_CRAWLERS.map((userAgent) => ({
        userAgent,
        allow: "/",
        disallow: [...AI_DISALLOW, ...ADMIN_DISALLOW],
      })),
    ],
    sitemap: `${siteOrigin()}/sitemap.xml`,
  };
}
