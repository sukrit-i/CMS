import fs from "node:fs";
import path from "node:path";
import MagicString from "magic-string";
import {
  normalizeLineEndingsAndBom,
  restoreLineEndingsAndBom,
  type EditableElement,
  type WebsiteProjectRepresentation
} from "@webpilot/wpr-schema";

const SKIP_COPY_DIRS = new Set([".git", "node_modules", ".next", "dist", "build", "out"]);

function copyRepoSourceTree(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (SKIP_COPY_DIRS.has(entry.name)) continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyRepoSourceTree(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

function instrumentHtmlContent(
  rawHtml: string,
  elements: EditableElement[]
): string {
  const { normalized, hasBom, lineEnding } = normalizeLineEndingsAndBom(rawHtml);
  const s = new MagicString(normalized);

  const injectedTagOffsets = new Set<number>();

  for (const el of elements) {
    const { openTagInsertOffset, start, end } = el.sourceBinding;

    if (el.segmentMode === "text_segment") {
      s.prependLeft(
        start,
        `<wp-seg data-wp-id="${el.wpNodeId}" data-wp-seg="${el.sourceBinding.segmentIndex ?? 0}" style="display:contents">`
      );
      s.appendRight(end, `</wp-seg>`);
    } else if (!injectedTagOffsets.has(openTagInsertOffset)) {
      injectedTagOffsets.add(openTagInsertOffset);
      s.appendLeft(openTagInsertOffset, ` data-wp-id="${el.wpNodeId}"`);
    }
  }

  const inspectorScript = `\n<script src="/__webpilot/inspector.js" defer></script>\n`;
  const bodyCloseIdx = normalized.toLowerCase().lastIndexOf("</body>");
  if (bodyCloseIdx !== -1) {
    s.appendLeft(bodyCloseIdx, inspectorScript);
  } else {
    s.append(inspectorScript);
  }

  return restoreLineEndingsAndBom(s.toString(), { hasBom, lineEnding });
}

/**
 * Provisions an ephemeral preview copy (`repo-preview/`) from `repo-clean/` and injects
 * temporary `data-wp-id` / `wp-seg` markers and the inspector script (never committed to Git).
 */
export function prepareStaticPreviewWorkspace(options: {
  repoCleanDir: string;
  repoPreviewDir: string;
  wpr: WebsiteProjectRepresentation;
}): void {
  fs.rmSync(options.repoPreviewDir, { recursive: true, force: true });
  copyRepoSourceTree(options.repoCleanDir, options.repoPreviewDir);

  for (const page of options.wpr.pages) {
    const absCleanFile = path.join(options.repoCleanDir, page.entryFile);
    const absPreviewFile = path.join(options.repoPreviewDir, page.entryFile);
    if (!fs.existsSync(absCleanFile)) continue;

    const rawHtml = fs.readFileSync(absCleanFile, "utf8");
    const pageElements = page.sections.flatMap((sec) => sec.elements);
    const instrumented = instrumentHtmlContent(rawHtml, pageElements);
    fs.writeFileSync(absPreviewFile, instrumented, "utf8");
  }
}
