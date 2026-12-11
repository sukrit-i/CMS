import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "../server.js";

const execFileAsync = promisify(execFile);
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch {
      // Windows may keep SQLite handles briefly; ignore cleanup races in tests.
    }
  }
});

async function setupBareRemoteWithSite(): Promise<{ bareDir: string; seedDir: string }> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "wp-e2e-git-"));
  const bareDir = path.join(root, "remote.git");
  const seedDir = path.join(root, "seed");
  tempDirs.push(root);

  await execFileAsync("git", ["init", "--bare", "--initial-branch=main", bareDir]);
  await execFileAsync("git", ["clone", bareDir, seedDir]);
  await execFileAsync("git", ["-C", seedDir, "config", "user.name", "Test User"]);
  await execFileAsync("git", ["-C", seedDir, "config", "user.email", "test@example.com"]);

  fs.mkdirSync(path.join(seedDir, "site"), { recursive: true });
  fs.writeFileSync(
    path.join(seedDir, "site/index.html"),
    `<!doctype html>\n<html><body>\n  <h1>Welcome ₹100</h1>\n  <img src="./hero.png" alt="Old Hero">\n</body></html>\n`,
    "utf8"
  );
  fs.writeFileSync(path.join(seedDir, "site/hero.png"), "old-png", "utf8");

  await execFileAsync("git", ["-C", seedDir, "add", "-A"]);
  await execFileAsync("git", ["-C", seedDir, "commit", "-m", "Initial site"]);
  await execFileAsync("git", ["-C", seedDir, "push", "-u", "origin", "main"]);

  return { bareDir, seedDir };
}

describe("Slice 1 End-to-End Pipeline", () => {
  it(
    "analyzes, previews on separate origin, saves drafts, remaps on upstream drift, and pushes clean PR branch",
    async () => {
    const { bareDir, seedDir } = await setupBareRemoteWithSite();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-api-data-"));
    tempDirs.push(dataDir);

    const app = await buildApp({
      dataDir,
      allowedEditorOrigin: "http://localhost:3000"
    });

    try {
      // 1. Connect & analyze local git remote
      const createRes = await app.inject({
        method: "POST",
        url: "/api/projects",
        payload: { repoSource: bareDir, branch: "main" }
      });
      expect(createRes.statusCode).toBe(201);
      const created = createRes.json();
      expect(created.status).toBe("ready");
      expect(created.wpr.analysisMeta.frontendDir).toBe("site");

      const projectId = created.project.id as string;
      const elements = created.wpr.pages[0].sections[0].elements;
      const h1 = elements.find((e: { tagName: string }) => e.tagName === "h1");
      const img = elements.find((e: { tagName: string }) => e.tagName === "img");

      // 2. Start separate-origin preview
      const previewRes = await app.inject({
        method: "POST",
        url: `/api/projects/${projectId}/preview/start`
      });
      expect(previewRes.statusCode).toBe(200);
      const { previewOrigin } = previewRes.json();
      expect(previewOrigin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

      const previewHtml = await (await fetch(`${previewOrigin}/`)).text();
      expect(previewHtml).toContain(`data-wp-id="${h1.wpNodeId}"`);

      // 3. Stage replacement image upload
      const boundary = "----WebPilotBoundary123";
      const imgBytes = Buffer.from("new-webp-binary");
      const multipartBody = Buffer.concat([
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="pageFilePath"\r\n\r\nsite/index.html\r\n` +
            `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="New Hero.webp"\r\nContent-Type: image/webp\r\n\r\n`
        ),
        imgBytes,
        Buffer.from(`\r\n--${boundary}--\r\n`)
      ]);

      const uploadRes = await app.inject({
        method: "POST",
        url: `/api/projects/${projectId}/uploads`,
        headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
        payload: multipartBody
      });
      expect(uploadRes.statusCode).toBe(200);
      const uploaded = uploadRes.json();

      // 4. Save text + image drafts
      await app.inject({
        method: "POST",
        url: `/api/projects/${projectId}/drafts`,
        payload: {
          opId: "op_text",
          wpNodeId: h1.wpNodeId,
          elementId: h1.elementId,
          type: "update_text",
          filePath: h1.sourceBinding.filePath,
          tagName: "h1",
          start: h1.sourceBinding.start,
          end: h1.sourceBinding.end,
          oldValue: "Welcome ₹100",
          newValue: "Launch Fast 🚀"
        }
      });

      await app.inject({
        method: "POST",
        url: `/api/projects/${projectId}/drafts`,
        payload: {
          opId: "op_img",
          wpNodeId: img.wpNodeId,
          elementId: img.elementId,
          type: "replace_image",
          filePath: img.sourceBinding.filePath,
          tagName: "img",
          srcStart: img.sourceBinding.start,
          srcEnd: img.sourceBinding.end,
          oldSrc: "./hero.png",
          newSrc: uploaded.srcForPage,
          altStart: img.sourceBinding.attributeSpans.alt.start,
          altEnd: img.sourceBinding.attributeSpans.alt.end,
          oldAlt: "Old Hero",
          newAlt: "Updated Hero Alt",
          localUploadId: uploaded.uploadId,
          targetRepoAssetPath: uploaded.targetRepoAssetPath
        }
      });

      // 5. Simulate upstream branch drift on remote main (insert sibling <h1> above)
      fs.writeFileSync(
        path.join(seedDir, "site/index.html"),
        `<!doctype html>\n<html><body>\n  <h1>Upstream Announcement</h1>\n  <h1>Welcome ₹100</h1>\n  <img src="./hero.png" alt="Old Hero">\n</body></html>\n`,
        "utf8"
      );
      await execFileAsync("git", ["-C", seedDir, "add", "-A"]);
      await execFileAsync("git", ["-C", seedDir, "commit", "-m", "Upstream banner"]);
      await execFileAsync("git", ["-C", seedDir, "push", "origin", "main"]);

      // 6. Publish -> remaps drifted offsets, verifies oldValue, commits clean diff to new branch
      const pubRes = await app.inject({
        method: "POST",
        url: `/api/projects/${projectId}/publish`,
        payload: { title: "Update hero copy and image" }
      });
      expect(pubRes.statusCode).toBe(200);
      const published = pubRes.json();
      expect(published.remappedCount).toBe(2);
      expect(published.branchName).toMatch(/^webpilot\/update-/);

      // 7. Verify pushed branch contents directly from bare remote
      const verifyDir = fs.mkdtempSync(path.join(os.tmpdir(), "wp-verify-"));
      tempDirs.push(verifyDir);
      await execFileAsync("git", ["clone", "--branch", published.branchName, bareDir, verifyDir]);

      const pushedHtml = fs.readFileSync(path.join(verifyDir, "site/index.html"), "utf8");
      expect(pushedHtml).toContain("<h1>Upstream Announcement</h1>");
      expect(pushedHtml).toContain("<h1>Launch Fast 🚀</h1>");
      expect(pushedHtml).toContain(`src="${uploaded.srcForPage}"`);
      expect(pushedHtml).toContain(`alt="Updated Hero Alt"`);
      expect(pushedHtml).not.toContain("data-wp-id");
      expect(pushedHtml).not.toContain("wp-seg");
      expect(pushedHtml).not.toContain("inspector.js");
      expect(fs.existsSync(path.join(verifyDir, uploaded.targetRepoAssetPath))).toBe(true);
    } finally {
      await app.close();
    }
  },
  60_000
  );
});
