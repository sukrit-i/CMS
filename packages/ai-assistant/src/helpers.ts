import { parse } from "@babel/parser";
import type { AiProvider } from "./provider.js";

export interface MeterLedger {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

export class AiAssistant {
  readonly meter: MeterLedger = { calls: 0, inputTokens: 0, outputTokens: 0, estimatedCostUsd: 0 };

  constructor(private readonly provider: AiProvider) {}

  private track(result: { inputTokens: number; outputTokens: number; estimatedCostUsd: number }) {
    this.meter.calls += 1;
    this.meter.inputTokens += result.inputTokens;
    this.meter.outputTokens += result.outputTokens;
    this.meter.estimatedCostUsd += result.estimatedCostUsd;
  }

  /** Fast-tier copy polish for editable text. */
  async polishCopy(text: string): Promise<string> {
    const result = await this.provider.complete({
      tier: "fast",
      system: "You polish website copy. Return only the improved text, no quotes.",
      prompt: text
    });
    this.track(result);
    return result.text.trim();
  }

  /** Fast-tier image alt text generation. */
  async generateAltText(context: string): Promise<string> {
    const result = await this.provider.complete({
      tier: "fast",
      system: "Write a short accessible HTML image alt text. Return only the alt text.",
      prompt: context
    });
    this.track(result);
    return result.text.trim();
  }

  /** Fast-tier PR summary. */
  async summarizePr(diffSummary: string): Promise<string> {
    const result = await this.provider.complete({
      tier: "fast",
      system: "Write a concise GitHub PR title and 2-bullet summary.",
      prompt: diffSummary
    });
    this.track(result);
    return result.text.trim();
  }

  /**
   * Frontier fallback for dynamic_locked expressions.
   * Validates that the model returned a string literal expression via AST re-parse.
   */
  async suggestLiteralForDynamicExpression(expressionSource: string): Promise<string | null> {
    const result = await this.provider.complete({
      tier: "frontier",
      system:
        "Propose a single JavaScript/TypeScript string literal that could replace this dynamic expression for a static website edit. Return ONLY a quoted string literal.",
      prompt: expressionSource
    });
    this.track(result);
    const candidate = result.text.trim();
    try {
      const ast = parse(`const __wp = ${candidate}`, {
        sourceType: "module",
        plugins: ["typescript"]
      });
      const decl = ast.program.body[0];
      if (
        decl &&
        decl.type === "VariableDeclaration" &&
        decl.declarations[0]?.init?.type === "StringLiteral"
      ) {
        return decl.declarations[0].init.value;
      }
    } catch {
      return null;
    }
    return null;
  }
}
