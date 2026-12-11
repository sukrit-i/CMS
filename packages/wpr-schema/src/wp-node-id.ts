import { createHash } from "node:crypto";
import { normalizeRepoRelativePath } from "./normalization.js";

export interface WpNodeIdInput {
  filePath: string;
  astPath: string;
  tagName: string;
}

/**
 * Generates a stable deterministic node identifier from repo-root-relative file path,
 * structural AST path, and normalized tag name (without redundant positional index).
 */
export function computeWpNodeId(input: WpNodeIdInput): string {
  const cleanFilePath = normalizeRepoRelativePath(input.filePath);
  const tag = input.tagName.trim().toLowerCase();
  const payload = `${cleanFilePath}::${input.astPath}::${tag}`;
  const digest = createHash("sha256").update(payload, "utf8").digest("hex");
  return `wp_${digest.slice(0, 12)}`;
}
