/**
 * Matcher v2 — LLM adjudication (Recovery Plan §3.3 item 5).
 *
 * When identity and attributes cannot decide a pair, the matcher asks the
 * local model one fixed question with a fixed JSON schema:
 *
 *   same_product  — the same sellable SKU (one product, several stores)
 *   variant_of    — one family, different storage/colour/region/condition
 *   different     — two different products
 *
 * The answer is advisory, never authoritative: a decision is used only when
 * the model returns a valid schema and a confidence the caller accepts, and
 * the pair is cached in `aliases` so it is decided once. When no model is
 * configured (or the call fails), the caller queues the pair for review
 * instead of guessing — a wrong match is worse than a missing one.
 *
 * The transport is OpenAI-compatible (`/chat/completions`) because that is
 * what the box's local model server speaks; `MATCH_LLM_URL` is the base URL,
 * `MATCH_LLM_MODEL` the model name. No key is required for a local server;
 * `MATCH_LLM_API_KEY` is used when the endpoint wants one.
 */

export type AdjudicationDecision = "same_product" | "variant_of" | "different";

export interface AdjudicationRequest {
  aTitle: string;
  bTitle: string;
  /** Extracted tuples, so the model sees the same normalized evidence. */
  aAttributes: Record<string, string>;
  bAttributes: Record<string, string>;
  category?: string | null;
}

export interface AdjudicationResult {
  decision: AdjudicationDecision;
  confidence: number;
  reason: string;
}

/** The exact JSON schema the model must answer with. */
export const ADJUDICATION_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["decision", "confidence", "reason"],
  properties: {
    decision: { type: "string", enum: ["same_product", "variant_of", "different"] },
    confidence: { type: "number", minimum: 0, maximum: 1 },
    reason: { type: "string" },
  },
} as const;

export interface Adjudicator {
  /** Returns null when the model could not answer (timeout, bad JSON, …). */
  decide(request: AdjudicationRequest): Promise<AdjudicationResult | null>;
}

const DECISIONS: ReadonlySet<string> = new Set(["same_product", "variant_of", "different"]);

/** Parse a model answer into a decision, or null when it is not usable. */
export function parseAdjudication(text: string): AdjudicationResult | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const record = parsed as Record<string, unknown>;
  const decision = record.decision;
  const confidence = record.confidence;
  if (typeof decision !== "string" || !DECISIONS.has(decision)) return null;
  if (typeof confidence !== "number" || !Number.isFinite(confidence)) return null;
  return {
    decision: decision as AdjudicationDecision,
    confidence: Math.min(1, Math.max(0, confidence)),
    reason: typeof record.reason === "string" ? record.reason.slice(0, 500) : "",
  };
}

/** Symmetric cache key for one pair — sorted so the order never matters. */
export function pairCacheKey(aTitle: string, bTitle: string): string {
  const a = aTitle.trim().toLowerCase();
  const b = bTitle.trim().toLowerCase();
  return (a <= b ? `${a} || ${b}` : `${b} || ${a}`).slice(0, 900);
}

const SYSTEM_PROMPT = [
  "You are Reemco's product matcher for a Kuwait price-comparison catalog.",
  "You are given two retailer listings with their normalized attributes.",
  "Decide whether they are the same sellable SKU (same_product), the same product family in a different variant such as storage/colour/region/condition (variant_of), or two different products (different).",
  "Identity beats wording: a shared GTIN/model number is decisive; a shared brand alone is not.",
  "Answer only with the JSON object: decision, confidence (0..1), reason.",
].join(" ");

function attributesLine(attributes: Record<string, string>): string {
  return Object.entries(attributes)
    .filter(([, value]) => value !== "")
    .map(([key, value]) => `${key}=${value}`)
    .join(", ");
}

/**
 * Build the local-model adjudicator from env. Returns null when
 * `MATCH_LLM_URL` is not set, so the caller falls back to the review queue.
 */
export function createLocalAdjudicator(
  env: Record<string, string | undefined> = process.env,
): Adjudicator | null {
  const baseUrl = env.MATCH_LLM_URL?.trim();
  const model = env.MATCH_LLM_MODEL?.trim() || "reemco-matcher";
  if (!baseUrl) return null;
  const url = `${baseUrl.replace(/\/+$/, "")}/chat/completions`;
  const apiKey = env.MATCH_LLM_API_KEY?.trim();

  return {
    async decide(request: AdjudicationRequest): Promise<AdjudicationResult | null> {
      const user = [
        `Listing A: ${request.aTitle}`,
        `Attributes A: ${attributesLine(request.aAttributes)}`,
        `Listing B: ${request.bTitle}`,
        `Attributes B: ${attributesLine(request.bAttributes)}`,
        request.category ? `Category: ${request.category}` : "",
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
              json_schema: { name: "match_decision", strict: true, schema: ADJUDICATION_SCHEMA },
            },
          }),
          signal: AbortSignal.timeout(8_000),
        });
        if (!response.ok) return null;
        const body = (await response.json()) as {
          choices?: { message?: { content?: string } }[];
        };
        const content = body.choices?.[0]?.message?.content;
        return typeof content === "string" ? parseAdjudication(content) : null;
      } catch {
        return null;
      }
    },
  };
}
