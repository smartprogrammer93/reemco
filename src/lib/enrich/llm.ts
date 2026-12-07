/**
 * Bounded, cached model classification for products the retailer tree and the
 * title rules could not place (Recovery Plan R2.2 item 1).
 *
 * It reuses the box's local OpenAI-compatible model — the same `MATCH_LLM_URL`
 * the matcher's adjudicator uses — with a fixed JSON schema and a fixed
 * category enum. The answer is advisory: a product keeps "Other" when the
 * model is unavailable or returns something outside the enum. Every answer is
 * cached in `enrichment_decisions`, so a title is classified once and a rules
 * re-run costs no model call.
 */
import { CATALOG_CATEGORY_SLUGS, type CategoryDecision } from "./taxonomy";

export interface CategoryClassification {
  category: CategoryDecision;
  accessory: boolean;
  confidence: number;
}

export interface CategoryClassifier {
  /** Null when the model could not answer (timeout, bad JSON, …). */
  classify(input: {
    title: string;
    sourceCategory?: string | null;
    retailer?: string | null;
  }): Promise<CategoryClassification | null>;
  /** Recorded with the cached decision, for the coverage report. */
  readonly model: string;
}

const CATEGORY_ENUM = [...CATALOG_CATEGORY_SLUGS, "other"] as const;

export const CLASSIFICATION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["category", "accessory", "confidence"],
  properties: {
    category: { type: "string", enum: CATEGORY_ENUM },
    accessory: { type: "boolean" },
    confidence: { type: "number", minimum: 0, maximum: 1 },
  },
} as const;

const SYSTEM_PROMPT = [
  "You classify one product from a Kuwait retail catalog into exactly one category.",
  `Allowed categories: ${CATEGORY_ENUM.join(", ")}.`,
  "Use other when none fits (books, cameras, printers, toys, stationery).",
  "accessory is true when the item is a companion of a device rather than the device itself: a case, cover, screen protector, cable, charger, strap, lens protector or mount. A phone case is Phones, accessory true.",
  "Answer only with the JSON object: category, accessory, confidence (0..1).",
].join(" ");

/** Stable cache key for one classification input. */
export function decisionKey(title: string, sourceCategory?: string | null): string {
  const normalized = `${title.toLowerCase().replace(/\s+/g, " ").trim()}|${(sourceCategory ?? "").toLowerCase()}`;
  let a = 0x811c9dc5;
  let b = 0x9e3779b9;
  for (let i = 0; i < normalized.length; i += 1) {
    const code = normalized.charCodeAt(i);
    a = Math.imul(a ^ code, 0x01000193) >>> 0;
    b = Math.imul(b ^ code, 0x85ebca6b) >>> 0;
  }
  return `${a.toString(16).padStart(8, "0")}${b.toString(16).padStart(8, "0")}-${normalized.length}`;
}

function parseClassification(text: string): CategoryClassification | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const category = record.category;
  if (typeof category !== "string" || !(CATEGORY_ENUM as readonly string[]).includes(category)) return null;
  const confidence = typeof record.confidence === "number" ? record.confidence : 0.5;
  return {
    category: category as CategoryDecision,
    accessory: record.accessory === true,
    confidence: Math.min(1, Math.max(0, confidence)),
  };
}

/**
 * The classifier from env. Returns null when `MATCH_LLM_URL` is not set, so a
 * box without a model simply leaves the unmapped products in the honest Other
 * bucket instead of guessing.
 */
export function createCategoryClassifier(
  env: Record<string, string | undefined> = process.env,
): CategoryClassifier | null {
  const baseUrl = env.MATCH_LLM_URL?.trim();
  if (!baseUrl) return null;
  const model = env.MATCH_LLM_MODEL?.trim() || "reemco-matcher";
  const apiKey = env.MATCH_LLM_API_KEY?.trim();
  const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;

  return {
    model,
    async classify(input) {
      const user = [
        `Title: ${input.title}`,
        input.sourceCategory ? `Retailer category: ${input.sourceCategory}` : "",
        input.retailer ? `Retailer: ${input.retailer}` : "",
      ]
        .filter(Boolean)
        .join("\n");
      try {
        const response = await fetch(url, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
          },
          body: JSON.stringify({
            model,
            temperature: 0,
            messages: [
              { role: "system", content: SYSTEM_PROMPT },
              { role: "user", content: user },
            ],
            response_format: {
              type: "json_schema",
              json_schema: { name: "category", strict: true, schema: CLASSIFICATION_SCHEMA },
            },
          }),
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) return null;
        const body = (await response.json()) as {
          choices?: { message?: { content?: string } }[];
        };
        const content = body.choices?.[0]?.message?.content;
        return typeof content === "string" ? parseClassification(content) : null;
      } catch {
        return null;
      }
    },
  };
}
