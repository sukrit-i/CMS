/**
 * Escape text for JSX text nodes so `{`, `}`, `<`, `>` cannot break the AST.
 */
export function escapeJsxText(text: string): string {
  return text
    .replace(/\\/g, "\\\\")
    .replace(/\{/g, "&#123;")
    .replace(/\}/g, "&#125;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * Preserve JSX multi-line whitespace semantics: keep significant newlines,
 * collapse only pure indentation-only cosmetic runs when requested.
 */
export function normalizeJsxMultilineText(text: string): string {
  const lines = text.split("\n");
  if (lines.length <= 1) return text;
  return lines
    .map((line, idx) => {
      if (idx === 0) return line.replace(/\s+$/, "");
      if (idx === lines.length - 1) return line.replace(/^\s+/, "");
      return line.trim() === "" ? "" : line.replace(/^\s+/, "").replace(/\s+$/, "");
    })
    .join("\n");
}

export function isJsxSourceFile(filePath: string): boolean {
  return /\.(jsx|tsx)$/i.test(filePath);
}
