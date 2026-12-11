import fs from "node:fs";
import path from "node:path";
import { parse } from "@babel/parser";
import _traverse from "@babel/traverse";
import type { NodePath } from "@babel/traverse";
import * as t from "@babel/types";
import {
  computeWpNodeId,
  normalizeLineEndingsAndBom,
  normalizeRepoRelativePath,
  type EditableElement,
  type PageNode
} from "@webpilot/wpr-schema";

// CJS/ESM interop for @babel/traverse under NodeNext
const traverse = ((_traverse as unknown as { default?: typeof _traverse }).default ??
  _traverse) as typeof _traverse;

const EDITABLE_INTRINSIC_TAGS = new Set([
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
  "label",
  "strong",
  "em",
  "b",
  "i",
  "div",
  "section",
  "header",
  "footer",
  "main",
  "nav",
  "img"
]);

/** Verified forwarding allowlist for Next.js components that pass unknown props to DOM. */
export const FORWARDING_COMPONENT_ALLOWLIST = new Map<string, string>([
  ["Link", "a"],
  ["Image", "img"]
]);

function isIntrinsicOrAllowlisted(name: string): { tagName: string; allowed: boolean } {
  const lower = name.toLowerCase();
  if (EDITABLE_INTRINSIC_TAGS.has(lower) && name === lower) {
    return { tagName: lower, allowed: true };
  }
  const mapped = FORWARDING_COMPONENT_ALLOWLIST.get(name);
  if (mapped) return { tagName: mapped, allowed: true };
  return { tagName: name, allowed: false };
}

function locIndex(code: string, line: number, column: number): number {
  // Babel lines are 1-based; columns are 0-based UTF-16
  let idx = 0;
  let currentLine = 1;
  while (currentLine < line && idx < code.length) {
    if (code[idx] === "\n") currentLine += 1;
    idx += 1;
  }
  return idx + column;
}

function getJsxName(nameNode: t.JSXIdentifier | t.JSXMemberExpression | t.JSXNamespacedName): string | null {
  if (t.isJSXIdentifier(nameNode)) return nameNode.name;
  return null;
}

function collectJsxTextSegments(
  children: t.Node[]
): Array<{ value: string; start: number; end: number }> {
  const segments: Array<{ value: string; start: number; end: number }> = [];
  for (const child of children) {
    if (!t.isJSXText(child) || child.start == null || child.end == null) continue;
    const raw = child.value;
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const leading = raw.indexOf(trimmed);
    segments.push({
      value: trimmed,
      start: child.start + leading,
      end: child.start + leading + trimmed.length
    });
  }
  return segments;
}

function resolveLiteralFromPath(pathNode: NodePath<t.Node>): t.Expression | null {
  if (pathNode.isStringLiteral() || pathNode.isNumericLiteral() || pathNode.isBooleanLiteral()) {
    return pathNode.node;
  }
  if (pathNode.isIdentifier()) {
    const binding = pathNode.scope.getBinding(pathNode.node.name);
    if (!binding || !binding.path.isVariableDeclarator()) return null;
    const init = binding.path.node.init;
    if (!init) return null;
    if (t.isStringLiteral(init) || t.isObjectExpression(init) || t.isArrayExpression(init)) {
      return init;
    }
  }
  if (pathNode.isMemberExpression() && pathNode.get("object").isIdentifier()) {
    const objPath = pathNode.get("object") as NodePath<t.Identifier>;
    const binding = objPath.scope.getBinding(objPath.node.name);
    if (!binding || !binding.path.isVariableDeclarator()) return null;
    const init = binding.path.node.init;
    if (!init || !t.isObjectExpression(init)) return null;
    if (!pathNode.get("property").isIdentifier()) return null;
    const key = (pathNode.get("property") as NodePath<t.Identifier>).node.name;
    for (const prop of init.properties) {
      if (!t.isObjectProperty(prop)) continue;
      const propKey = t.isIdentifier(prop.key)
        ? prop.key.name
        : t.isStringLiteral(prop.key)
          ? prop.key.value
          : null;
      if (propKey === key && t.isStringLiteral(prop.value) && prop.value.start != null && prop.value.end != null) {
        return prop.value;
      }
    }
  }
  return null;
}

export function analyzeJsxFile(
  repoRoot: string,
  repoRelativeFilePath: string,
  route: string
): PageNode {
  const absFile = path.join(repoRoot, repoRelativeFilePath);
  const raw = fs.readFileSync(absFile, "utf8");
  const { normalized, hasBom, lineEnding } = normalizeLineEndingsAndBom(raw);
  const filePath = normalizeRepoRelativePath(repoRelativeFilePath);

  const ast = parse(normalized, {
    sourceType: "module",
    plugins: ["jsx", "typescript"]
  });

  const elements: EditableElement[] = [];
  let elementCounter = 0;

  traverse(ast, {
    JSXElement(jsxPath) {
      const opening = jsxPath.node.openingElement;
      const name = getJsxName(opening.name);
      if (!name) return;
      const { tagName, allowed } = isIntrinsicOrAllowlisted(name);
      if (!allowed) return;

      const astPathParts: string[] = [];
      let cur: NodePath<t.Node> | null = jsxPath;
      while (cur) {
        if (cur.isJSXElement()) {
          const n = getJsxName(cur.node.openingElement.name) ?? "unknown";
          const parent = cur.parentPath;
          let index = 0;
          if (parent && (parent.isJSXElement() || parent.isJSXFragment())) {
            const siblings = parent.isJSXElement()
              ? parent.node.children
              : parent.node.children;
            index = siblings.indexOf(cur.node);
          }
          astPathParts.unshift(`${n.toLowerCase()}[${index}]`);
        }
        cur = cur.parentPath;
      }
      const astPath = astPathParts.join("/") || `${tagName}[0]`;

      const openNameStart = opening.name.start;
      if (openNameStart == null) return;
      const openTagInsertOffset = openNameStart + name.length;

      // Images: <img src="..."> or <Image src="...">
      if (tagName === "img") {
        const srcAttr = opening.attributes.find(
          (a): a is t.JSXAttribute =>
            t.isJSXAttribute(a) && t.isJSXIdentifier(a.name) && a.name.name === "src"
        );
        const altAttr = opening.attributes.find(
          (a): a is t.JSXAttribute =>
            t.isJSXAttribute(a) && t.isJSXIdentifier(a.name) && a.name.name === "alt"
        );

        let srcStart: number | null = null;
        let srcEnd: number | null = null;
        let srcValue = "";
        let staticImportPath: string | undefined;

        if (srcAttr?.value && t.isStringLiteral(srcAttr.value)) {
          srcStart = srcAttr.value.start! + 1;
          srcEnd = srcAttr.value.end! - 1;
          srcValue = srcAttr.value.value;
        } else if (
          srcAttr?.value &&
          t.isJSXExpressionContainer(srcAttr.value) &&
          t.isIdentifier(srcAttr.value.expression)
        ) {
          const binding = jsxPath.scope.getBinding(srcAttr.value.expression.name);
          if (binding?.path.isImportDefaultSpecifier()) {
            const decl = binding.path.parentPath;
            if (decl?.isImportDeclaration() && decl.node.source.start != null && decl.node.source.end != null) {
              srcStart = decl.node.source.start + 1;
              srcEnd = decl.node.source.end - 1;
              srcValue = decl.node.source.value;
              staticImportPath = decl.node.source.value;
            }
          }
        }

        if (srcStart != null && srcEnd != null) {
          elementCounter += 1;
          const wpNodeId = computeWpNodeId({ filePath, astPath, tagName: "img" });
          let alt = "";
          const attributeSpans: EditableElement["sourceBinding"]["attributeSpans"] = {};
          if (altAttr?.value && t.isStringLiteral(altAttr.value)) {
            alt = altAttr.value.value;
            attributeSpans["alt"] = {
              start: altAttr.value.start! + 1,
              end: altAttr.value.end! - 1,
              quoteStyle: '"',
              rawStart: altAttr.start!,
              rawEnd: altAttr.end!
            };
          }
          elements.push({
            elementId: `el_${elementCounter}`,
            wpNodeId,
            type: "image",
            tagName: name === "Image" ? "Image" : "img",
            segmentMode: "attribute",
            currentValue: {
              src: srcValue,
              alt,
              ...(staticImportPath ? {} : {})
            },
            editability: {
              status: "editable",
              blastRadius: "single_page",
              sharedRouteCount: 1,
              lockReason: staticImportPath ? `static_import:${staticImportPath}` : undefined
            },
            sourceBinding: {
              strategy: "ast_span",
              filePath,
              parser: "babel-tsx",
              tagName: name === "Image" ? "Image" : "img",
              astPath,
              start: srcStart,
              end: srcEnd,
              openTagInsertOffset,
              hasBom,
              lineEnding,
              line: opening.loc?.start.line ?? 1,
              column: opening.loc?.start.column ?? 0,
              attributeSpans,
              attributeInsertOffset: opening.end != null ? opening.end - 1 : undefined
            }
          });
        }
        return;
      }

      const textSegments = collectJsxTextSegments(jsxPath.node.children);
      const hasElementChildren = jsxPath.node.children.some((c) => t.isJSXElement(c) || t.isJSXFragment(c));

      if (textSegments.length === 1 && !hasElementChildren) {
        const seg = textSegments[0]!;
        elementCounter += 1;
        const wpNodeId = computeWpNodeId({ filePath, astPath, tagName });
        elements.push({
          elementId: `el_${elementCounter}`,
          wpNodeId,
          type: "text",
          tagName,
          segmentMode: "single_text",
          currentValue: seg.value,
          editability: { status: "editable", blastRadius: "single_page", sharedRouteCount: 1 },
          sourceBinding: {
            strategy: "ast_span",
            filePath,
            parser: "babel-tsx",
            tagName,
            astPath,
            start: seg.start,
            end: seg.end,
            openTagInsertOffset,
            hasBom,
            lineEnding,
            line: opening.loc?.start.line ?? 1,
            column: opening.loc?.start.column ?? 0
          }
        });
      } else if (textSegments.length >= 1) {
        textSegments.forEach((seg, segmentIndex) => {
          elementCounter += 1;
          const segAstPath = `${astPath}#seg[${segmentIndex}]`;
          const wpNodeId = computeWpNodeId({ filePath, astPath: segAstPath, tagName });
          elements.push({
            elementId: `el_${elementCounter}`,
            wpNodeId,
            type: "text",
            tagName,
            segmentMode: "text_segment",
            currentValue: seg.value,
            editability: { status: "editable", blastRadius: "single_page", sharedRouteCount: 1 },
            sourceBinding: {
              strategy: "ast_span",
              filePath,
              parser: "babel-tsx",
              tagName,
              astPath: segAstPath,
              start: seg.start,
              end: seg.end,
              openTagInsertOffset,
              hasBom,
              lineEnding,
              line: opening.loc?.start.line ?? 1,
              column: opening.loc?.start.column ?? 0,
              segmentIndex
            }
          });
        });
      }

      // Call-site literal props on allowlisted / custom components used as intrinsic wrappers
      // e.g. <Hero title="Welcome" /> is handled when Hero is later resolved; here we resolve
      // JSXAttribute string literals on the current element for data-* free text props.
      for (const attr of opening.attributes) {
        if (!t.isJSXAttribute(attr) || !t.isJSXIdentifier(attr.name)) continue;
        if (attr.name.name === "src" || attr.name.name === "alt" || attr.name.name === "className") continue;
        if (attr.value && t.isStringLiteral(attr.value) && attr.value.start != null && attr.value.end != null) {
          // Only expose common content props
          if (!["title", "label", "placeholder", "aria-label", "children"].includes(attr.name.name)) continue;
          elementCounter += 1;
          const propAstPath = `${astPath}@${attr.name.name}`;
          const wpNodeId = computeWpNodeId({ filePath, astPath: propAstPath, tagName });
          elements.push({
            elementId: `el_${elementCounter}`,
            wpNodeId,
            type: "text",
            tagName,
            segmentMode: "single_text",
            currentValue: attr.value.value,
            editability: { status: "editable", blastRadius: "single_page", sharedRouteCount: 1 },
            sourceBinding: {
              strategy: "ast_span",
              filePath,
              parser: "babel-tsx",
              tagName,
              astPath: propAstPath,
              start: attr.value.start + 1,
              end: attr.value.end - 1,
              openTagInsertOffset,
              hasBom,
              lineEnding,
              line: attr.loc?.start.line ?? 1,
              column: attr.loc?.start.column ?? 0
            }
          });
        }
      }
    },

    CallExpression(callPath) {
      // Literal .map((item, idx) => ...) over array literals
      if (
        !callPath.get("callee").isMemberExpression() ||
        !(callPath.get("callee.property") as NodePath<t.Node>).isIdentifier({ name: "map" })
      ) {
        return;
      }
      const objPath = callPath.get("callee.object") as NodePath<t.Node>;
      const resolved = resolveLiteralFromPath(objPath);
      if (!resolved || !t.isArrayExpression(resolved)) {
        // Fetched / non-literal → mark map callback JSX as dynamic_locked later via parent walk
        callPath.node.extra = { ...(callPath.node.extra ?? {}), webpilotDynamicMap: true };
        return;
      }

      // Annotate elements index for instrumentation consumers
      callPath.node.extra = {
        ...(callPath.node.extra ?? {}),
        webpilotLiteralMap: true,
        webpilotArrayElementCount: resolved.elements.length
      };
    }
  });

  // Second pass: if JSX inside a dynamic .map, lock it
  // (simplified: if file contains fetch( mark all map-derived as guarded — full resolution in prop-resolver)
  void locIndex;

  const title =
    elements.find((e) => e.tagName === "h1" && typeof e.currentValue === "string")?.currentValue ??
    path.basename(filePath);

  return {
    pageId: `page_${filePath.replace(/[\\/]/g, "_")}`,
    route,
    title: typeof title === "string" ? title : route,
    entryFile: filePath,
    sections: [
      {
        sectionId: `sec_${filePath.replace(/[\\/]/g, "_")}`,
        name: path.basename(filePath),
        componentFile: filePath,
        elements
      }
    ]
  };
}

export function discoverJsxPages(
  repoRoot: string,
  frontendDir: string,
  framework: "vite-react" | "nextjs-app"
): Array<{ repoRelativeFilePath: string; route: string }> {
  const absFrontend = frontendDir === "." ? repoRoot : path.join(repoRoot, frontendDir);
  const results: Array<{ repoRelativeFilePath: string; route: string }> = [];
  const skip = new Set(["node_modules", "dist", "build", "out", ".next", ".git"]);

  const appDirCandidates =
    framework === "nextjs-app"
      ? ["app", "src/app"]
      : ["src", "src/pages", "pages", "."];

  for (const candidate of appDirCandidates) {
    const abs = path.join(absFrontend, candidate);
    if (!fs.existsSync(abs)) continue;

    const walk = (dir: string, rel: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.isDirectory()) {
          if (skip.has(entry.name) || entry.name.startsWith(".")) continue;
          walk(path.join(dir, entry.name), rel ? `${rel}/${entry.name}` : entry.name);
        } else if (/\.(jsx|tsx)$/.test(entry.name)) {
          if (framework === "nextjs-app" && !/^(page|layout)\.(jsx|tsx)$/.test(entry.name)) {
            // Still index components under app/ for shared blast radius later
            if (!entry.name.endsWith(".tsx") && !entry.name.endsWith(".jsx")) continue;
          }
          const frontendRel = rel ? `${rel}/${entry.name}` : entry.name;
          const withCandidate = candidate === "." ? frontendRel : `${candidate}/${frontendRel}`;
          const repoRel = normalizeRepoRelativePath(
            frontendDir === "." ? withCandidate : `${frontendDir}/${withCandidate}`
          );

          let route = "/";
          if (framework === "nextjs-app") {
            const routePart = withCandidate
              .replace(/^src\//, "")
              .replace(/^app\//, "")
              .replace(/\/?(page|layout)\.(jsx|tsx)$/, "");
            route = routePart ? `/${routePart}` : "/";
          } else if (/main\.(jsx|tsx)$/.test(entry.name) || /App\.(jsx|tsx)$/.test(entry.name)) {
            route = "/";
          } else {
            route = `/${frontendRel.replace(/\.(jsx|tsx)$/, "")}`;
          }

          results.push({ repoRelativeFilePath: repoRel, route });
        }
      }
    };

    walk(abs, "");
    if (results.length > 0 && framework === "nextjs-app") break;
  }

  return results;
}
