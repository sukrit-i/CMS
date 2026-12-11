import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeRepo } from "@webpilot/analysis-engine";
import { applyPatchOperations, computeStagedImageTarget, PatchDriftError } from "../index.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("surgical-patcher", () => {
  it("produces a 1-line surgical diff preserving CRLF, BOM, and UTF-16 emoji/Hindi offsets", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "wp-patch-"));
    tempDirs.push(repo);

    const original =
      "\uFEFF<!doctype html>\r\n" +
      "<html><body>\r\n" +
      "  <h1>₹1,999 🚀 नमस्ते</h1>\r\n" +
      "  <p>Unchanged line</p>\r\n" +
      "</body></html>\r\n";
    fs.writeFileSync(path.join(repo, "index.html"), original, "utf8");

    const { wpr } = analyzeRepo({ projectId: "p1", repoRoot: repo });
    const h1 = wpr!.pages[0]!.sections[0]!.elements.find((e) => e.tagName === "h1")!;

    const result = applyPatchOperations({
      repoCleanDir: repo,
      operations: [
        {
          opId: "op_1",
          wpNodeId: h1.wpNodeId,
          elementId: h1.elementId,
          type: "update_text",
          filePath: h1.sourceBinding.filePath,
          tagName: h1.tagName,
          start: h1.sourceBinding.start,
          end: h1.sourceBinding.end,
          oldValue: "₹1,999 🚀 नमस्ते",
          newValue: "Save <50% & more>"
        }
      ]
    });

    expect(result.remappedCount).toBe(0);
    const updated = fs.readFileSync(path.join(repo, "index.html"), "utf8");
    expect(updated).toBe(
      "\uFEFF<!doctype html>\r\n" +
        "<html><body>\r\n" +
        "  <h1>Save &lt;50% &amp; more&gt;</h1>\r\n" +
        "  <p>Unchanged line</p>\r\n" +
        "</body></html>\r\n"
    );
  });

  it("remaps drifted offsets when a sibling element is inserted above (wpNodeId miss -> fallback)", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "wp-drift-"));
    tempDirs.push(repo);

    fs.writeFileSync(
      path.join(repo, "index.html"),
      "<html><body><h1>Hero Title</h1></body></html>",
      "utf8"
    );

    const { wpr } = analyzeRepo({ projectId: "p1", repoRoot: repo });
    const h1 = wpr!.pages[0]!.sections[0]!.elements.find((e) => e.tagName === "h1")!;

    // Simulate upstream branch drift inserting another <h1> above the target <h1>, shifting both offsets and AST path!
    fs.writeFileSync(
      path.join(repo, "index.html"),
      "<html><body><h1>Banner</h1><h1>Hero Title</h1></body></html>",
      "utf8"
    );

    const res = applyPatchOperations({
      repoCleanDir: repo,
      operations: [
        {
          opId: "op_drift",
          wpNodeId: h1.wpNodeId,
          elementId: h1.elementId,
          type: "update_text",
          filePath: h1.sourceBinding.filePath,
          tagName: h1.tagName,
          start: h1.sourceBinding.start,
          end: h1.sourceBinding.end,
          oldValue: "Hero Title",
          newValue: "Updated Hero"
        }
      ]
    });

    expect(res.remappedCount).toBe(1);
    expect(fs.readFileSync(path.join(repo, "index.html"), "utf8")).toBe(
      "<html><body><h1>Banner</h1><h1>Updated Hero</h1></body></html>"
    );
  });

  it("throws PatchDriftError when oldValue no longer exists anywhere safely", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "wp-drift-err-"));
    tempDirs.push(repo);

    fs.writeFileSync(path.join(repo, "index.html"), "<html><body><h1>Original</h1></body></html>", "utf8");
    const { wpr } = analyzeRepo({ projectId: "p1", repoRoot: repo });
    const h1 = wpr!.pages[0]!.sections[0]!.elements.find((e) => e.tagName === "h1")!;

    fs.writeFileSync(path.join(repo, "index.html"), "<html><body><h1>Completely Different</h1></body></html>", "utf8");

    expect(() =>
      applyPatchOperations({
        repoCleanDir: repo,
        operations: [
          {
            opId: "op_fail",
            wpNodeId: h1.wpNodeId,
            elementId: h1.elementId,
            type: "update_text",
            filePath: h1.sourceBinding.filePath,
            tagName: h1.tagName,
            start: h1.sourceBinding.start,
            end: h1.sourceBinding.end,
            oldValue: "Original",
            newValue: "New"
          }
        ]
      })
    ).toThrow(PatchDriftError);
  });

  it("stages replacement image binary and inserts missing alt attribute cleanly", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "wp-img-"));
    const uploads = fs.mkdtempSync(path.join(os.tmpdir(), "wp-up-"));
    tempDirs.push(repo, uploads);

    fs.mkdirSync(path.join(repo, "site"), { recursive: true });
    fs.writeFileSync(path.join(repo, "site/index.html"), `<html><body><img src="./old.png"></body></html>`, "utf8");

    const imgBuf = Buffer.from("fake-webp-bytes");
    fs.writeFileSync(path.join(uploads, "upload_1.webp"), imgBuf);

    const { wpr } = analyzeRepo({ projectId: "p1", repoRoot: repo });
    const imgEl = wpr!.pages[0]!.sections[0]!.elements.find((e) => e.tagName === "img")!;

    const stagedPlan = computeStagedImageTarget({
      frontendDir: wpr!.analysisMeta.frontendDir,
      pageFilePath: imgEl.sourceBinding.filePath,
      originalFilename: "Banner Photo.webp",
      buffer: imgBuf
    });

    applyPatchOperations({
      repoCleanDir: repo,
      uploadsDir: uploads,
      operations: [
        {
          opId: "op_img",
          wpNodeId: imgEl.wpNodeId,
          elementId: imgEl.elementId,
          type: "replace_image",
          filePath: imgEl.sourceBinding.filePath,
          tagName: "img",
          srcStart: imgEl.sourceBinding.start,
          srcEnd: imgEl.sourceBinding.end,
          oldSrc: "./old.png",
          newSrc: stagedPlan.srcForPage,
          altInsertOffset: imgEl.sourceBinding.attributeInsertOffset,
          newAlt: 'Updated "Hero"',
          localUploadId: "upload_1.webp",
          targetRepoAssetPath: stagedPlan.targetRepoAssetPath
        }
      ]
    });

    expect(fs.existsSync(path.join(repo, stagedPlan.targetRepoAssetPath))).toBe(true);
    const updatedHtml = fs.readFileSync(path.join(repo, "site/index.html"), "utf8");
    expect(updatedHtml).toContain(`src="${stagedPlan.srcForPage}"`);
    expect(updatedHtml).toContain(`alt="Updated &quot;Hero&quot;"`);
  });
});
