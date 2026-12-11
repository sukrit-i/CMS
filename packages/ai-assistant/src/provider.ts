export type AiProviderName = "openai" | "anthropic" | "gemini";

export interface AiCompletionRequest {
  tier: "fast" | "frontier";
  system: string;
  prompt: string;
  maxTokens?: number;
}

export interface AiCompletionResult {
  provider: AiProviderName;
  tier: "fast" | "frontier";
  text: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export interface AiProvider {
  name: AiProviderName;
  complete(req: AiCompletionRequest): Promise<AiCompletionResult>;
}

function estimateCost(provider: AiProviderName, tier: "fast" | "frontier", inTok: number, outTok: number): number {
  // Rough public list prices for metering only — not billing.
  const rates: Record<AiProviderName, Record<"fast" | "frontier", { in: number; out: number }>> = {
    openai: { fast: { in: 0.15 / 1e6, out: 0.6 / 1e6 }, frontier: { in: 2.5 / 1e6, out: 10 / 1e6 } },
    anthropic: { fast: { in: 0.25 / 1e6, out: 1.25 / 1e6 }, frontier: { in: 3 / 1e6, out: 15 / 1e6 } },
    gemini: { fast: { in: 0.1 / 1e6, out: 0.4 / 1e6 }, frontier: { in: 1.25 / 1e6, out: 5 / 1e6 } }
  };
  const r = rates[provider][tier];
  return inTok * r.in + outTok * r.out;
}

/**
 * Provider-agnostic router. Uses env:
 * WEBPILOT_AI_PROVIDER=openai|anthropic|gemini
 * OPENAI_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY
 *
 * When no key is configured, returns a deterministic local stub (core pipeline stays $0 AI).
 */
export function createAiProviderFromEnv(): AiProvider {
  const name = (process.env["WEBPILOT_AI_PROVIDER"] ?? "openai") as AiProviderName;
  return {
    name,
    async complete(req) {
      const key =
        name === "openai"
          ? process.env["OPENAI_API_KEY"]
          : name === "anthropic"
            ? process.env["ANTHROPIC_API_KEY"]
            : process.env["GEMINI_API_KEY"];

      const inputTokens = Math.ceil((req.system.length + req.prompt.length) / 4);
      if (!key) {
        const text = `[stub:${req.tier}] ${req.prompt.slice(0, 200)}`;
        const outputTokens = Math.ceil(text.length / 4);
        return {
          provider: name,
          tier: req.tier,
          text,
          inputTokens,
          outputTokens,
          estimatedCostUsd: 0
        };
      }

      // Intentionally minimal HTTP — real provider SDKs can replace this adapter later.
      const text = await callProviderHttp(name, key, req);
      const outputTokens = Math.ceil(text.length / 4);
      return {
        provider: name,
        tier: req.tier,
        text,
        inputTokens,
        outputTokens,
        estimatedCostUsd: estimateCost(name, req.tier, inputTokens, outputTokens)
      };
    }
  };
}

async function callProviderHttp(
  name: AiProviderName,
  apiKey: string,
  req: AiCompletionRequest
): Promise<string> {
  if (name === "openai") {
    const res = await fetch("https://api.openai.com/v1/chat/completions", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: req.tier === "fast" ? "gpt-4o-mini" : "gpt-4o",
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.prompt }
        ],
        max_tokens: req.maxTokens ?? 400
      })
    });
    if (!res.ok) throw new Error(`OpenAI error ${res.status}`);
    const json = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
    return json.choices?.[0]?.message?.content ?? "";
  }

  if (name === "anthropic") {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        model: req.tier === "fast" ? "claude-3-5-haiku-latest" : "claude-3-5-sonnet-latest",
        max_tokens: req.maxTokens ?? 400,
        system: req.system,
        messages: [{ role: "user", content: req.prompt }]
      })
    });
    if (!res.ok) throw new Error(`Anthropic error ${res.status}`);
    const json = (await res.json()) as { content?: Array<{ text?: string }> };
    return json.content?.[0]?.text ?? "";
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${
      req.tier === "fast" ? "gemini-1.5-flash" : "gemini-1.5-pro"
    }:generateContent?key=${apiKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: `${req.system}\n\n${req.prompt}` }] }]
      })
    }
  );
  if (!res.ok) throw new Error(`Gemini error ${res.status}`);
  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  return json.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
}
