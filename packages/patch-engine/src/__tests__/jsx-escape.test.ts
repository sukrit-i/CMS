import { describe, expect, it } from "vitest";
import { escapeJsxText, normalizeJsxMultilineText, isJsxSourceFile } from "../jsx-escape.js";

describe("jsx-escape", () => {
  it("escapes curly braces and angle brackets", () => {
    expect(escapeJsxText("Hello {world} <tag>")).toBe("Hello &#123;world&#125; &lt;tag&gt;");
  });

  it("normalizes multiline JSX whitespace", () => {
    const input = "Hello  \n   world  \n";
    expect(normalizeJsxMultilineText(input)).toBe("Hello\nworld\n");
  });

  it("detects jsx source files", () => {
    expect(isJsxSourceFile("src/App.tsx")).toBe(true);
    expect(isJsxSourceFile("index.html")).toBe(false);
  });
});
