import { parse } from "@babel/parser";
import _traverse from "@babel/traverse";
import * as t from "@babel/types";
import {
  computeWpNodeId,
  normalizeLineEndingsAndBom,
  type EditableElement
} from "@webpilot/wpr-schema";

const traverse = ((_traverse as unknown as { default?: typeof _traverse }).default ??
  _traverse) as typeof _traverse;

/**
 * Resolve literal component props at call sites (`<Hero title="Welcome" />`)
 * and literal `.map()` array element fields into editable text spans.
 */
export function resolveLiteralPropsAndMaps(
  filePath: string,
  source: string,
  hasBom: boolean,
  lineEnding: "\n" | "\r\n"
): EditableElement[] {
  const { normalized } = normalizeLineEndingsAndBom(source);
  const ast = parse(normalized, { sourceType: "module", plugins: ["jsx", "typescript"] });
  const elements: EditableElement[] = [];
  let counter = 0;

  // Collect array literal bindings: const features = [{ title: "..." }]
  const arrayBindings = new Map<string, t.ArrayExpression>();

  traverse(ast, {
    VariableDeclarator(p) {
      if (t.isIdentifier(p.node.id) && p.node.init && t.isArrayExpression(p.node.init)) {
        arrayBindings.set(p.node.id.name, p.node.init);
      }
    }
  });

  traverse(ast, {
    CallExpression(callPath) {
      if (
        !callPath.get("callee").isMemberExpression() ||
        !(callPath.node.callee as t.MemberExpression).property ||
        !t.isIdentifier((callPath.node.callee as t.MemberExpression).property, { name: "map" })
      ) {
        return;
      }

      const obj = (callPath.node.callee as t.MemberExpression).object;
      let arrayNode: t.ArrayExpression | null = null;
      if (t.isArrayExpression(obj)) arrayNode = obj;
      else if (t.isIdentifier(obj) && arrayBindings.has(obj.name)) {
        arrayNode = arrayBindings.get(obj.name)!;
      }

      if (!arrayNode) {
        // fetched/CMS dynamic — callers should mark dynamic_locked
        return;
      }

      arrayNode.elements.forEach((el, idx) => {
        if (!el || !t.isObjectExpression(el)) return;
        for (const prop of el.properties) {
          if (!t.isObjectProperty(prop) || !t.isStringLiteral(prop.value)) continue;
          const key = t.isIdentifier(prop.key)
            ? prop.key.name
            : t.isStringLiteral(prop.key)
              ? prop.key.value
              : null;
          if (!key || prop.value.start == null || prop.value.end == null) continue;
          counter += 1;
          const astPath = `array[${idx}].${key}`;
          const wpNodeId = computeWpNodeId({ filePath, astPath, tagName: "map" });
          elements.push({
            elementId: `map_${counter}`,
            wpNodeId,
            type: "text",
            tagName: "span",
            segmentMode: "single_text",
            currentValue: prop.value.value,
            editability: {
              status: "editable",
              blastRadius: "single_page",
              sharedRouteCount: 1,
              lockReason: `map_index:${idx}`
            },
            sourceBinding: {
              strategy: "ast_span",
              filePath,
              parser: "babel-tsx",
              tagName: "span",
              astPath,
              start: prop.value.start + 1,
              end: prop.value.end - 1,
              openTagInsertOffset: prop.value.start,
              hasBom,
              lineEnding,
              line: prop.loc?.start.line ?? 1,
              column: prop.loc?.start.column ?? 0,
              segmentIndex: idx
            }
          });
        }
      });
    },

    JSXElement(jsxPath) {
      const opening = jsxPath.node.openingElement;
      if (!t.isJSXIdentifier(opening.name)) return;
      const componentName = opening.name.name;
      // Skip intrinsics — handled by jsx-analyzer
      if (componentName === componentName.toLowerCase()) return;

      for (const attr of opening.attributes) {
        if (!t.isJSXAttribute(attr) || !t.isJSXIdentifier(attr.name)) continue;
        if (!attr.value || !t.isStringLiteral(attr.value)) continue;
        if (attr.value.start == null || attr.value.end == null) continue;
        counter += 1;
        const astPath = `${componentName}[0]@${attr.name.name}`;
        const wpNodeId = computeWpNodeId({
          filePath,
          astPath,
          tagName: componentName.toLowerCase()
        });
        elements.push({
          elementId: `prop_${counter}`,
          wpNodeId,
          type: "text",
          tagName: componentName,
          segmentMode: "single_text",
          currentValue: attr.value.value,
          editability: { status: "editable", blastRadius: "single_page", sharedRouteCount: 1 },
          sourceBinding: {
            strategy: "ast_span",
            filePath,
            parser: "babel-tsx",
            tagName: componentName,
            astPath,
            start: attr.value.start + 1,
            end: attr.value.end - 1,
            openTagInsertOffset: opening.name.start! + componentName.length,
            hasBom,
            lineEnding,
            line: attr.loc?.start.line ?? 1,
            column: attr.loc?.start.column ?? 0
          }
        });
      }
    }
  });

  return elements;
}
