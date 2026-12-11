import fs from "node:fs";
import path from "node:path";
import { parse, type DefaultTreeAdapterMap } from "parse5";
import {
  computeWpNodeId,
  normalizeLineEndingsAndBom,
  normalizeRepoRelativePath,
  type EditableElement,
  type PageNode,
  type QuoteStyle
} from "@webpilot/wpr-schema";

type Document = DefaultTreeAdapterMap["document"];
type Element = DefaultTreeAdapterMap["element"];
type ChildNode = DefaultTreeAdapterMap["childNode"];
type TextNode = DefaultTreeAdapterMap["textNode"];

const EDITABLE_TEXT_TAGS = new Set([
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "p",
  "span",
  "a",
  "button",
  "li",
  "figcaption",
  "label",
  "strong",
  "em",
  "b",
  "i",
  "u",
  "s",
  "blockquote",
  "small",
  "td",
  "th",
  "dt",
  "dd"
]);

const SKIP_SUBTREE_TAGS = new Set(["script", "style", "noscript", "template", "svg", "head"]);

function isElement(node: ChildNode): node is Element {
  return "tagName" in node;
}

function isTextNode(node: ChildNode): node is TextNode {
  return node.nodeName === "#text";
}

function extractTitle(doc: Document, fallback: string): string {
  const walk = (nodes: ChildNode[]): string | null => {
    for (const node of nodes) {
      if (!isElement(node)) continue;
      if (node.tagName === "title") {
        const text = node.childNodes
          .filter(isTextNode)
          .map((t) => t.value)
          .join("")
          .trim();
        if (text) return text;
      }
      const found = walk(node.childNodes);
      if (found) return found;
    }
    return null;
  };
  return walk(doc.childNodes) ?? fallback;
}

function parseAttrValueSpan(
  normalizedHtml: string,
  rawStart: number,
  rawEnd: number
): { start: number; end: number; quoteStyle: QuoteStyle } {
  const rawAttr = normalizedHtml.slice(rawStart, rawEnd);
  const eqIndex = rawAttr.indexOf("=");
  if (eqIndex === -1) {
    return { start: rawEnd, end: rawEnd, quoteStyle: "unquoted" };
  }

  let valOffset = eqIndex + 1;
  while (valOffset < rawAttr.length && /\s/.test(rawAttr[valOffset] ?? "")) {
    valOffset += 1;
  }

  const firstChar = rawAttr[valOffset];
  if (firstChar === '"' || firstChar === "'") {
    const start = rawStart + valOffset + 1;
    const closeIdx = rawAttr.indexOf(firstChar, valOffset + 1);
    const end = closeIdx !== -1 ? rawStart + closeIdx : rawEnd;
    return { start, end, quoteStyle: firstChar };
  }

  return { start: rawStart + valOffset, end: rawEnd, quoteStyle: "unquoted" };
}

function htmlRouteFromFile(frontendRelativeHtmlPath: string): string {
  const posix = frontendRelativeHtmlPath.replace(/\\/g, "/");
  if (posix === "index.html") return "/";
  if (posix.endsWith("/index.html")) {
    return `/${posix.slice(0, -"/index.html".length)}`;
  }
  if (posix.endsWith(".html")) {
    return `/${posix.slice(0, -".html".length)}`;
  }
  return `/${posix}`;
}

export function analyzeHtmlFile(
  repoRoot: string,
  repoRelativeFilePath: string,
  route: string
): PageNode {
  const cleanRelPath = normalizeRepoRelativePath(repoRelativeFilePath);
  const absPath = path.join(repoRoot, cleanRelPath);
  const rawContent = fs.readFileSync(absPath, "utf8");
  const { normalized, hasBom, lineEnding } = normalizeLineEndingsAndBom(rawContent);

  const doc = parse(normalized, { sourceCodeLocationInfo: true }) as Document;
  const elements: EditableElement[] = [];

  const visitElement = (el: Element, astPath: string) => {
    const tag = el.tagName.toLowerCase();
    if (SKIP_SUBTREE_TAGS.has(tag)) return;

    const loc = el.sourceCodeLocation;
    const startTag = loc?.startTag;

    if (tag === "img" && loc && startTag) {
      const srcAttrLoc = loc.attrs?.["src"];
      const srcAttr = el.attrs.find((a) => a.name === "src");
      const altAttr = el.attrs.find((a) => a.name === "alt");
      const altAttrLoc = loc.attrs?.["alt"];

      if (srcAttrLoc && srcAttr) {
        const srcSpan = parseAttrValueSpan(normalized, srcAttrLoc.startOffset, srcAttrLoc.endOffset);
        const attributeSpans: Record<string, { start: number; end: number; quoteStyle: QuoteStyle; rawStart: number; rawEnd: number }> = {
          src: {
            ...srcSpan,
            rawStart: srcAttrLoc.startOffset,
            rawEnd: srcAttrLoc.endOffset
          }
        };

        if (altAttrLoc) {
          const altSpan = parseAttrValueSpan(normalized, altAttrLoc.startOffset, altAttrLoc.endOffset);
          attributeSpans["alt"] = {
            ...altSpan,
            rawStart: altAttrLoc.startOffset,
            rawEnd: altAttrLoc.endOffset
          };
        }

        const wpNodeId = computeWpNodeId({ filePath: cleanRelPath, astPath, tagName: tag });
        const openTagInsertOffset = startTag.startOffset + 1 + el.tagName.length;
        const attributeInsertOffset =
          normalized[startTag.endOffset - 2] === "/" ? startTag.endOffset - 2 : startTag.endOffset - 1;

        elements.push({
          elementId: wpNodeId,
          wpNodeId,
          type: "image",
          tagName: tag,
          segmentMode: "attribute",
          currentValue: {
            src: srcAttr.value,
            alt: altAttr?.value ?? ""
          },
          editability: {
            status: "editable",
            blastRadius: "single_page",
            sharedRouteCount: 1
          },
          sourceBinding: {
            strategy: "html_attribute",
            filePath: cleanRelPath,
            parser: "parse5-html",
            tagName: tag,
            astPath,
            start: srcSpan.start,
            end: srcSpan.end,
            openTagInsertOffset,
            attributeInsertOffset,
            hasBom,
            lineEnding,
            line: startTag.startLine,
            column: startTag.startCol - 1,
            attributeSpans
          }
        });
      }
      return;
    }

    if (EDITABLE_TEXT_TAGS.has(tag) && loc && startTag) {
      const childElements = el.childNodes.filter(isElement);
      const childTexts = el.childNodes.filter(isTextNode);
      const nonEmptyTexts = childTexts.filter((t) => t.value.trim().length > 0 && t.sourceCodeLocation);

      const openTagInsertOffset = startTag.startOffset + 1 + el.tagName.length;

      if (childElements.length === 0 && nonEmptyTexts.length === 1) {
        const textNode = nonEmptyTexts[0]!;
        const textLoc = textNode.sourceCodeLocation!;
        const rawText = normalized.slice(textLoc.startOffset, textLoc.endOffset);
        const leadingWs = rawText.search(/\S/);
        const trimmedEnd = rawText.trimEnd().length;
        const start = textLoc.startOffset + leadingWs;
        const end = textLoc.startOffset + trimmedEnd;
        const currentValue = normalized.slice(start, end);

        const wpNodeId = computeWpNodeId({ filePath: cleanRelPath, astPath, tagName: tag });
        elements.push({
          elementId: wpNodeId,
          wpNodeId,
          type: "text",
          tagName: tag,
          segmentMode: "single_text",
          currentValue,
          editability: {
            status: "editable",
            blastRadius: "single_page",
            sharedRouteCount: 1
          },
          sourceBinding: {
            strategy: "html_span",
            filePath: cleanRelPath,
            parser: "parse5-html",
            tagName: tag,
            astPath,
            start,
            end,
            openTagInsertOffset,
            hasBom,
            lineEnding,
            line: textLoc.startLine,
            column: textLoc.startCol - 1
          }
        });
        return;
      }

      if (childElements.length > 0 && nonEmptyTexts.length > 0) {
        nonEmptyTexts.forEach((textNode, segmentIdx) => {
          const textLoc = textNode.sourceCodeLocation!;
          const rawText = normalized.slice(textLoc.startOffset, textLoc.endOffset);
          const leadingWs = rawText.search(/\S/);
          const trimmedEnd = rawText.trimEnd().length;
          const start = textLoc.startOffset + leadingWs;
          const end = textLoc.startOffset + trimmedEnd;
          const currentValue = normalized.slice(start, end);

          const segAstPath = `${astPath}#seg[${segmentIdx}]`;
          const wpNodeId = computeWpNodeId({ filePath: cleanRelPath, astPath: segAstPath, tagName: tag });

          elements.push({
            elementId: wpNodeId,
            wpNodeId,
            type: "text",
            tagName: tag,
            segmentMode: "text_segment",
            currentValue,
            editability: {
              status: "editable",
              blastRadius: "single_page",
              sharedRouteCount: 1
            },
            sourceBinding: {
              strategy: "html_segment_span",
              filePath: cleanRelPath,
              parser: "parse5-html",
              tagName: tag,
              astPath: segAstPath,
              start,
              end,
              openTagInsertOffset,
              segmentIndex: segmentIdx,
              hasBom,
              lineEnding,
              line: textLoc.startLine,
              column: textLoc.startCol - 1
            }
          });
        });
      }
    }

    const tagCounts = new Map<string, number>();
    for (const child of el.childNodes) {
      if (!isElement(child)) continue;
      const childTag = child.tagName.toLowerCase();
      const idx = tagCounts.get(childTag) ?? 0;
      tagCounts.set(childTag, idx + 1);
      visitElement(child, `${astPath}/${childTag}[${idx}]`);
    }
  };

  const rootTagCounts = new Map<string, number>();
  for (const child of doc.childNodes) {
    if (!isElement(child)) continue;
    const childTag = child.tagName.toLowerCase();
    const idx = rootTagCounts.get(childTag) ?? 0;
    rootTagCounts.set(childTag, idx + 1);
    visitElement(child, `${childTag}[${idx}]`);
  }

  return {
    pageId: `page_${computeWpNodeId({ filePath: cleanRelPath, astPath: "document", tagName: "html" })}`,
    route,
    title: extractTitle(doc, route),
    entryFile: cleanRelPath,
    sections: [
      {
        sectionId: `sec_${cleanRelPath.replace(/[^a-zA-Z0-9]/g, "_")}`,
        name: "Document",
        componentFile: cleanRelPath,
        elements
      }
    ]
  };
}

export function discoverStaticHtmlPages(
  repoRoot: string,
  frontendDir: string
): Array<{ repoRelativeFilePath: string; route: string }> {
  const absFrontend = frontendDir === "." ? repoRoot : path.join(repoRoot, frontendDir);
  const skipDirs = new Set(["node_modules", ".git", "dist", "build", "out", ".next", "webpilot-assets"]);
  const results: Array<{ repoRelativeFilePath: string; route: string }> = [];

  const walk = (absDir: string, relToFrontend: string) => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name) || entry.name.startsWith(".")) continue;
        walk(
          path.join(absDir, entry.name),
          relToFrontend === "." ? entry.name : `${relToFrontend}/${entry.name}`
        );
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith(".html")) {
        const frontendRel = relToFrontend === "." ? entry.name : `${relToFrontend}/${entry.name}`;
        const repoRel = frontendDir === "." ? frontendRel : `${frontendDir}/${frontendRel}`;
        results.push({
          repoRelativeFilePath: normalizeRepoRelativePath(repoRel),
          route: htmlRouteFromFile(frontendRel)
        });
      }
    }
  };

  walk(absFrontend, ".");
  results.sort((a, b) => (a.route === "/" ? -1 : b.route === "/" ? 1 : a.route.localeCompare(b.route)));
  return results;
}
