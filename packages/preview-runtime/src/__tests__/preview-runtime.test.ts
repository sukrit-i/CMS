import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { analyzeRepo } from "@webpilot/analysis-engine";
import { prepareStaticPreviewWorkspace, startStaticPreviewServer } from "../index.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const d of tempDirs.splice(0)) {
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe("preview-runtime", () => {
  it("instruments repo-preview/ without mutating repo-clean/ and serves over separate origin", async () => {
    const cleanDir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-clean-"));
    const previewDir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-prev-"));
    tempDirs.push(cleanDir, previewDir);

    const originalHtml = `<!doctype html><html><body><h1>Welcome</h1><p>Hello <b>world</b>!</p><img src="/logo.png" alt="Logo"></body></html>`;
    fs.writeFileSync(path.join(cleanDir, "index.html"), originalHtml, "utf8");
    fs.writeFileSync(path.join(cleanDir, "logo.png"), "png", "utf8");

    const { wpr } = analyzeRepo({ projectId: "p1", repoRoot: cleanDir });
    expect(wpr).not.toBeNull();

    prepareStaticPreviewWorkspace({
      repoCleanDir: cleanDir,
      repoPreviewDir: previewDir,
      wpr: wpr!
    });

    // repo-clean stays pristine
    expect(fs.readFileSync(path.join(cleanDir, "index.html"), "utf8")).toBe(originalHtml);

    // repo-preview contains data-wp-id, wp-seg, and inspector script
    const previewHtml = fs.readFileSync(path.join(previewDir, "index.html"), "utf8");
    expect(previewHtml).toContain("data-wp-id=");
    expect(previewHtml).toContain("<wp-seg ");
    expect(previewHtml).toContain("/__webpilot/inspector.js");

    const srv = await startStaticPreviewServer({
      repoPreviewDir: previewDir,
      frontendDir: ".",
      allowedEditorOrigin: "http://localhost:3000"
    });

    try {
      expect(srv.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
      const htmlRes = await fetch(`${srv.origin}/`);
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("content-security-policy")).toBe("frame-ancestors http://localhost:3000");

      const scriptRes = await fetch(`${srv.origin}/__webpilot/inspector.js`);
      const scriptText = await scriptRes.text();
      expect(scriptText).toContain('ALLOWED_EDITOR_ORIGIN = "http://localhost:3000"');
      expect(scriptText).toContain("event.origin !== ALLOWED_EDITOR_ORIGIN");
      expect(scriptText).toContain("querySelectorAll");
    } finally {
      await srv.stop();
    }
  });
});
