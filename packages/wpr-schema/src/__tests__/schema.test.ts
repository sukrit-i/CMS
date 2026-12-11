import { describe, expect, it } from "vitest";
import {
  computeWpNodeId,
  normalizeLineEndingsAndBom,
  normalizeRepoRelativePath,
  restoreLineEndingsAndBom,
  PatchOperationSchema,
  WebsiteProjectRepresentationSchema
} from "../index.js";

describe("normalization & wpNodeId", () => {
  it("strips UTF-8 BOM and preserves CRLF round-trip", () => {
    const raw = "\uFEFF<h1>₹1,999 🚀 नमस्ते</h1>\r\n<p>Line 2</p>\r\n";
    const res = normalizeLineEndingsAndBom(raw);

    expect(res.hasBom).toBe(true);
    expect(res.lineEnding).toBe("\r\n");
    expect(res.normalized).toBe("<h1>₹1,999 🚀 नमस्ते</h1>\n<p>Line 2</p>\n");

    const restored = restoreLineEndingsAndBom(
      res.normalized.replace("₹1,999 🚀 नमस्ते", "₹2,499 🎉"),
      res
    );
    expect(restored).toBe("\uFEFF<h1>₹2,499 🎉</h1>\r\n<p>Line 2</p>\r\n");
  });

  it("produces stable deterministic wpNodeId without redundant index", () => {
    const id1 = computeWpNodeId({
      filePath: "./site/index.html",
      astPath: "html[0]/body[0]/h1[0]",
      tagName: "H1"
    });
    const id2 = computeWpNodeId({
      filePath: "site/index.html",
      astPath: "html[0]/body[0]/h1[0]",
      tagName: "h1"
    });
    expect(id1).toBe(id2);
    expect(id1).toMatch(/^wp_[0-9a-f]{12}$/);
  });

  it("rejects path traversal in repo-relative paths", () => {
    expect(() => normalizeRepoRelativePath("../etc/passwd")).toThrow();
    expect(normalizeRepoRelativePath("/frontend/index.html")).toBe("frontend/index.html");
  });
});

describe("WPR and PatchOperation schemas", () => {
  it("validates a minimal Static HTML WPR document", () => {
    const doc = WebsiteProjectRepresentationSchema.parse({
      schemaVersion: "1.0.0",
      projectId: "proj_123",
      analysisMeta: {
        analyzedAt: new Date().toISOString(),
        frontendDir: ".",
        installDir: ".",
        detectedBy: "html_root",
        candidates: []
      },
      framework: {
        name: "static-html",
        packageManager: "static",
        packageName: null,
        publicDir: "."
      },
      assets: [],
      pages: [
        {
          pageId: "page_home",
          route: "/",
          title: "Home",
          entryFile: "index.html",
          sections: [
            {
              sectionId: "sec_root",
              name: "Document",
              componentFile: "index.html",
              elements: [
                {
                  elementId: "el_1",
                  wpNodeId: "wp_abcdef123456",
                  type: "text",
                  tagName: "h1",
                  segmentMode: "single_text",
                  currentValue: "Hello",
                  editability: { status: "editable", blastRadius: "single_page", sharedRouteCount: 1 },
                  sourceBinding: {
                    strategy: "html_span",
                    filePath: "index.html",
                    parser: "parse5-html",
                    tagName: "h1",
                    astPath: "html[0]/body[0]/h1[0]",
                    start: 4,
                    end: 9,
                    openTagInsertOffset: 3,
                    hasBom: false,
                    lineEnding: "\n",
                    line: 1,
                    column: 4
                  }
                }
              ]
            }
          ]
        }
      ]
    });

    expect(doc.pages[0]?.entryFile).toBe("index.html");
  });

  it("validates update_text patch operation with oldValue", () => {
    const parsed = PatchOperationSchema.parse({
      opId: "op_1",
      wpNodeId: "wp_abcdef123456",
      elementId: "el_1",
      type: "update_text",
      filePath: "index.html",
      tagName: "h1",
      start: 4,
      end: 9,
      oldValue: "Hello",
      newValue: "World"
    });
    expect(parsed.type).toBe("update_text");
  });
});
