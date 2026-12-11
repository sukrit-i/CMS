import { describe, expect, it } from "vitest";
import { createAiProviderFromEnv } from "../provider.js";
import { AiAssistant } from "../helpers.js";

describe("ai-assistant", () => {
  it("uses stub provider without API keys and meters calls", async () => {
    delete process.env["OPENAI_API_KEY"];
    const assistant = new AiAssistant(createAiProviderFromEnv());
    const polished = await assistant.polishCopy("Hello world");
    expect(polished).toContain("Hello world");
    expect(assistant.meter.calls).toBe(1);
    expect(assistant.meter.estimatedCostUsd).toBe(0);
  });

  it("rejects invalid frontier literal suggestions", async () => {
    const assistant = new AiAssistant({
      name: "openai",
      async complete() {
        return {
          provider: "openai",
          tier: "frontier",
          text: "not a literal",
          inputTokens: 1,
          outputTokens: 1,
          estimatedCostUsd: 0
        };
      }
    });
    const value = await assistant.suggestLiteralForDynamicExpression("fetch('/api').then(r => r.json())");
    expect(value).toBeNull();
  });
});
