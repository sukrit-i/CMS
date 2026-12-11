import type { LineEnding } from "./schema.js";

export interface NormalizedTextResult {
  normalized: string;
  hasBom: boolean;
  lineEnding: LineEnding;
}

/**
 * Strips a leading UTF-8 BOM and normalizes CRLF/CR line endings to LF so
 * parser offsets and magic-string UTF-16 indices match deterministically.
 */
export function normalizeLineEndingsAndBom(raw: string): NormalizedTextResult {
  const hasBom = raw.charCodeAt(0) === 0xfeff;
  const withoutBom = hasBom ? raw.slice(1) : raw;
  const lineEnding: LineEnding = withoutBom.includes("\r\n") ? "\r\n" : "\n";
  const normalized = withoutBom.replace(/\r\n/g, "\n").replace(/\r/g, "\n");

  return {
    normalized,
    hasBom,
    lineEnding
  };
}

/**
 * Restores the original line endings and UTF-8 BOM after patching LF-normalized source text.
 */
export function restoreLineEndingsAndBom(
  normalizedText: string,
  meta: { hasBom: boolean; lineEnding: LineEnding }
): string {
  const unixText = normalizedText.replace(/\r\n/g, "\n");
  const withLineEndings = meta.lineEnding === "\r\n" ? unixText.replace(/\n/g, "\r\n") : unixText;
  return meta.hasBom ? `\uFEFF${withLineEndings}` : withLineEndings;
}

/**
 * Normalizes a repo-root-relative path to POSIX format and rejects directory traversal.
 */
export function normalizeRepoRelativePath(filePath: string): string {
  const posixPath = filePath.replace(/\\/g, "/").replace(/^\.\//, "").replace(/^\/+/, "");
  const segments = posixPath.split("/").filter((seg) => seg.length > 0 && seg !== ".");
  if (segments.some((seg) => seg === "..")) {
    throw new Error(`Invalid repo-relative path containing traversal: "${filePath}"`);
  }
  return segments.length === 0 ? "." : segments.join("/");
}
