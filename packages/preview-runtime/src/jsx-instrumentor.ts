import fs from "node:fs";
import path from "node:path";
import MagicString from "magic-string";
import {
  normalizeLineEndingsAndBom,
  restoreLineEndingsAndBom,
  type EditableElement,
  type WebsiteProjectRepresentation
} from "@webpilot/wpr-schema";

/**
 * Instrument intrinsic JSX/HTML tags in repo-preview source files with data-wp-id.
 * Supports single-file re-instrumentation for Vite HMR after draft edits.
 */
export function instrumentJsxContent(raw: string, elements: EditableElement[]): string {
  const { normalized, hasBom, lineEnding } = normalizeLineEndingsAndBom(raw);
  const s = new MagicString(normalized);
  const injected = new Set<number>();

  const jsxElements = elements.filter((el) => el.sourceBinding.parser === "babel-tsx");

  for (const el of jsxElements) {
    const { openTagInsertOffset, start, end, segmentIndex } = el.sourceBinding;
    if (el.segmentMode === "text_segment") {
      s.prependLeft(
        start,
        `<wp-seg data-wp-id="${el.wpNodeId}" data-wp-seg="${segmentIndex ?? 0}" style={{display:'contents'}}>`
      );
      s.appendRight(end, `</wp-seg>`);
    } else if (!injected.has(openTagInsertOffset)) {
      injected.add(openTagInsertOffset);
      const mapIdx =
        el.editability.lockReason?.startsWith("map_index:")
          ? ` data-wp-idx="${el.editability.lockReason.slice("map_index:".length)}"`
          : "";
      s.appendLeft(openTagInsertOffset, ` data-wp-id="${el.wpNodeId}"${mapIdx}`);
    }
  }

  return restoreLineEndingsAndBom(s.toString(), { hasBom, lineEnding });
}

export function reinstrumentJsxFile(options: {
  absPreviewFile: string;
  elements: EditableElement[];
}): void {
  const raw = fs.readFileSync(options.absPreviewFile, "utf8");
  const next = instrumentJsxContent(raw, options.elements);
  fs.writeFileSync(options.absPreviewFile, next, "utf8");
}

export function prepareJsxPreviewWorkspace(options: {
  repoCleanDir: string;
  repoPreviewDir: string;
  wpr: WebsiteProjectRepresentation;
}): void {
  for (const page of options.wpr.pages) {
    if (!/\.(jsx|tsx)$/i.test(page.entryFile)) continue;
    const absClean = path.join(options.repoCleanDir, page.entryFile);
    const absPreview = path.join(options.repoPreviewDir, page.entryFile);
    if (!fs.existsSync(absClean)) continue;
    fs.mkdirSync(path.dirname(absPreview), { recursive: true });
    const elements = page.sections.flatMap((sec) => sec.elements);
    const raw = fs.readFileSync(absClean, "utf8");
    fs.writeFileSync(absPreview, instrumentJsxContent(raw, elements), "utf8");
  }
}
