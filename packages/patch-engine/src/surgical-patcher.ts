import fs from "node:fs";
import path from "node:path";
import MagicString from "magic-string";
import { parse } from "parse5";
import { analyzeRepo } from "@webpilot/analysis-engine";
import {
  normalizeLineEndingsAndBom,
  normalizeRepoRelativePath,
  restoreLineEndingsAndBom,
  type EditableElement,
  type QuoteStyle,
  type WprPatchOperation
} from "@webpilot/wpr-schema";
import { escapeJsxText, isJsxSourceFile, normalizeJsxMultilineText } from "./jsx-escape.js";

export class PatchDriftError extends Error {
  constructor(
    message: string,
    public readonly opId: string,
    public readonly filePath: string
  ) {
    super(message);
    this.name = "PatchDriftError";
  }
}

export interface StagedFileChange {
  filePath: string;
  content: string | Buffer;
  encoding: "utf8" | "binary";
  summary: string;
}

export interface ApplyPatchesOptions {
  repoCleanDir: string;
  operations: WprPatchOperation[];
  uploadsDir?: string;
  writeToDisk?: boolean;
  overrideFrontendDir?: string;
}

export interface ApplyPatchesResult {
  changes: StagedFileChange[];
  remappedCount: number;
}

function escapeHtmlText(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeHtmlAttr(value: string, quoteStyle: QuoteStyle): string {
  const base = value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  if (quoteStyle === "'") return base.replace(/'/g, "&#39;");
  return base.replace(/"/g, "&quot;");
}

function getAllElementsFromWpr(repoCleanDir: string, overrideFrontendDir?: string): EditableElement[] {
  const { wpr } = analyzeRepo({
    projectId: "remap",
    repoRoot: repoCleanDir,
    overrideFrontendDir
  });
  if (!wpr) return [];
  return wpr.pages.flatMap((p) => p.sections.flatMap((s) => s.elements));
}

function verifyOperationMatchesSource(
  normalized: string,
  op: WprPatchOperation
): boolean {
  if (op.type === "update_text") {
    return normalized.slice(op.start, op.end) === op.oldValue;
  }

  if (normalized.slice(op.srcStart, op.srcEnd) !== op.oldSrc) {
    return false;
  }
  if (op.altStart !== undefined && op.altEnd !== undefined && op.oldAlt !== undefined) {
    return normalized.slice(op.altStart, op.altEnd) === op.oldAlt;
  }
  return true;
}

function remapDriftedOperation(
  op: WprPatchOperation,
  freshElements: EditableElement[]
): WprPatchOperation | null {
  const targetType = op.type === "update_text" ? "text" : "image";
  const expectedOld = op.type === "update_text" ? op.oldValue : op.oldSrc;

  // 1. Primary remap: exact wpNodeId match with matching old value
  const byWpId = freshElements.find((el) => {
    if (el.wpNodeId !== op.wpNodeId || el.type !== targetType) return false;
    const val = typeof el.currentValue === "string" ? el.currentValue : el.currentValue.src;
    return val === expectedOld;
  });

  // 2. Deterministic fallback: (filePath, tagName, oldValue) if sibling insertion shifted AST path
  let matched = byWpId;
  if (!matched) {
    const cleanTargetFile = normalizeRepoRelativePath(op.filePath);
    const fallbackMatches = freshElements.filter((el) => {
      if (el.type !== targetType) return false;
      if (el.sourceBinding.filePath !== cleanTargetFile) return false;
      if (el.tagName.toLowerCase() !== op.tagName.toLowerCase()) return false;
      const val = typeof el.currentValue === "string" ? el.currentValue : el.currentValue.src;
      return val === expectedOld;
    });
    if (fallbackMatches.length === 1) {
      matched = fallbackMatches[0];
    }
  }

  if (!matched) return null;

  if (op.type === "update_text") {
    return {
      ...op,
      wpNodeId: matched.wpNodeId,
      elementId: matched.elementId,
      start: matched.sourceBinding.start,
      end: matched.sourceBinding.end
    };
  }

  const altSpan = matched.sourceBinding.attributeSpans?.["alt"];
  return {
    ...op,
    wpNodeId: matched.wpNodeId,
    elementId: matched.elementId,
    srcStart: matched.sourceBinding.start,
    srcEnd: matched.sourceBinding.end,
    altStart: altSpan?.start,
    altEnd: altSpan?.end,
    altInsertOffset: matched.sourceBinding.attributeInsertOffset,
    oldAlt: typeof matched.currentValue === "object" ? matched.currentValue.alt : op.oldAlt
  };
}

interface SpanEdit {
  start: number;
  end: number;
  replacement: string;
  isInsert?: boolean;
}

/**
 * Applies verified UTF-16 `magic-string` edits strictly to `repo-clean/`.
 * Asserts `normalizedSource.slice(start, end) === oldValue` prior to patching and
 * automatically remaps via `wpNodeId` or `(filePath, tagName, oldValue)` on branch drift.
 */
export function applyPatchOperations(options: ApplyPatchesOptions): ApplyPatchesResult {
  const { repoCleanDir, operations, uploadsDir, writeToDisk = true, overrideFrontendDir } = options;
  if (operations.length === 0) {
    return { changes: [], remappedCount: 0 };
  }

  // Group operations by repo-root-relative filePath
  const byFile = new Map<string, WprPatchOperation[]>();
  for (const op of operations) {
    const cleanPath = normalizeRepoRelativePath(op.filePath);
    const list = byFile.get(cleanPath) ?? [];
    list.push({ ...op, filePath: cleanPath });
    byFile.set(cleanPath, list);
  }

  let cachedFreshElements: EditableElement[] | null = null;
  let remappedCount = 0;
  const changes: StagedFileChange[] = [];
  const stagedBinaryPaths = new Set<string>();

  for (const [relPath, fileOps] of byFile.entries()) {
    const absFile = path.resolve(repoCleanDir, relPath);
    if (!absFile.startsWith(path.resolve(repoCleanDir) + path.sep)) {
      throw new Error(`Unsafe patch target path "${relPath}"`);
    }
    if (!fs.existsSync(absFile)) {
      throw new PatchDriftError(`Target file "${relPath}" no longer exists on branch`, fileOps[0]!.opId, relPath);
    }

    const raw = fs.readFileSync(absFile, "utf8");
    const { normalized, hasBom, lineEnding } = normalizeLineEndingsAndBom(raw);

    const verifiedOps: WprPatchOperation[] = [];
    for (const op of fileOps) {
      if (verifyOperationMatchesSource(normalized, op)) {
        verifiedOps.push(op);
      } else {
        if (!cachedFreshElements) {
          cachedFreshElements = getAllElementsFromWpr(repoCleanDir, overrideFrontendDir);
        }
        const remapped = remapDriftedOperation(op, cachedFreshElements);
        if (!remapped || !verifyOperationMatchesSource(normalized, remapped)) {
          throw new PatchDriftError(
            `Source content drifted for element "${op.elementId}" in "${relPath}". Re-analysis could not safely match oldValue.`,
            op.opId,
            relPath
          );
        }
        remappedCount += 1;
        verifiedOps.push(remapped);
      }
    }

    const spanEdits: SpanEdit[] = [];
    const summaries: string[] = [];

    for (const op of verifiedOps) {
      if (op.type === "update_text") {
        const replacement = isJsxSourceFile(op.filePath)
          ? escapeJsxText(normalizeJsxMultilineText(op.newValue))
          : escapeHtmlText(op.newValue);
        spanEdits.push({
          start: op.start,
          end: op.end,
          replacement
        });
        summaries.push(`Updated <${op.tagName}> text`);
      } else {
        // Stage uploaded image binary if available
        if (uploadsDir) {
          const absUpload = path.resolve(uploadsDir, path.basename(op.localUploadId));
          if (!fs.existsSync(absUpload)) {
            throw new Error(`Uploaded image "${op.localUploadId}" not found in "${uploadsDir}"`);
          }
          const cleanTargetAsset = normalizeRepoRelativePath(op.targetRepoAssetPath);
          const absTargetAsset = path.resolve(repoCleanDir, cleanTargetAsset);
          if (!absTargetAsset.startsWith(path.resolve(repoCleanDir) + path.sep)) {
            throw new Error(`Unsafe staged asset path "${cleanTargetAsset}"`);
          }
          const bin = fs.readFileSync(absUpload);
          if (!stagedBinaryPaths.has(cleanTargetAsset)) {
            stagedBinaryPaths.add(cleanTargetAsset);
            if (writeToDisk) {
              fs.mkdirSync(path.dirname(absTargetAsset), { recursive: true });
              fs.writeFileSync(absTargetAsset, bin);
            }
            changes.push({
              filePath: cleanTargetAsset,
              content: bin,
              encoding: "binary",
              summary: `Added replacement image ${cleanTargetAsset}`
            });
          }
        }

        const srcQuote: QuoteStyle = normalized[op.srcStart - 1] === "'" ? "'" : '"';
        spanEdits.push({
          start: op.srcStart,
          end: op.srcEnd,
          replacement: escapeHtmlAttr(op.newSrc, srcQuote)
        });

        if (op.newAlt !== undefined) {
          if (op.altStart !== undefined && op.altEnd !== undefined) {
            const altQuote: QuoteStyle = normalized[op.altStart - 1] === "'" ? "'" : '"';
            spanEdits.push({
              start: op.altStart,
              end: op.altEnd,
              replacement: escapeHtmlAttr(op.newAlt, altQuote)
            });
          } else if (op.altInsertOffset !== undefined) {
            spanEdits.push({
              start: op.altInsertOffset,
              end: op.altInsertOffset,
              replacement: ` alt="${escapeHtmlAttr(op.newAlt, '"')}"`,
              isInsert: true
            });
          }
        }
        summaries.push(`Replaced <img> (${op.targetRepoAssetPath})`);
      }
    }

    // Apply edits from end to start so earlier UTF-16 indices remain valid
    spanEdits.sort((a, b) => b.start - a.start || b.end - a.end);
    const s = new MagicString(normalized);
    for (const edit of spanEdits) {
      if (edit.isInsert || edit.start === edit.end) {
        s.appendLeft(edit.start, edit.replacement);
      } else {
        s.overwrite(edit.start, edit.end, edit.replacement);
      }
    }

    const patchedNormalized = s.toString();
    // HTML validity gate for HTML files; JSX relies on escape rules + later Babel re-parse in callers
    if (!isJsxSourceFile(relPath)) {
      parse(patchedNormalized);
    }

    const finalContent = restoreLineEndingsAndBom(patchedNormalized, { hasBom, lineEnding });
    if (writeToDisk) {
      fs.writeFileSync(absFile, finalContent, "utf8");
    }

    changes.push({
      filePath: relPath,
      content: finalContent,
      encoding: "utf8",
      summary: summaries.join("; ")
    });
  }

  return { changes, remappedCount };
}
