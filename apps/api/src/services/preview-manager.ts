import fs from "node:fs";
import path from "node:path";
import { analyzeRepo } from "@webpilot/analysis-engine";
import { applyPatchOperations } from "@webpilot/patch-engine";
import {
  prepareStaticPreviewWorkspace,
  prepareJsxPreviewWorkspace,
  startStaticPreviewServer,
  LocalDockerSandboxProvider,
  type StaticPreviewServerHandle,
  type DockerSandboxHandle
} from "@webpilot/preview-runtime";
import type { WebsiteProjectRepresentation, WprPatchOperation } from "@webpilot/wpr-schema";

function copyTreeClean(srcDir: string, destDir: string): void {
  fs.mkdirSync(destDir, { recursive: true });
  for (const entry of fs.readdirSync(srcDir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const srcPath = path.join(srcDir, entry.name);
    const destPath = path.join(destDir, entry.name);
    if (entry.isDirectory()) {
      copyTreeClean(srcPath, destPath);
    } else if (entry.isFile()) {
      fs.copyFileSync(srcPath, destPath);
    }
  }
}

export class PreviewManager {
  private readonly servers = new Map<string, StaticPreviewServerHandle>();
  private readonly dockerSandboxes = new Map<string, DockerSandboxHandle>();
  private readonly dockerProvider = new LocalDockerSandboxProvider();

  syncPreviewFiles(options: {
    projectId: string;
    repoCleanDir: string;
    repoPreviewDir: string;
    uploadsDir: string;
    wpr: WebsiteProjectRepresentation;
    draftOps: WprPatchOperation[];
  }): void {
    const prepare = (cleanDir: string, wpr: WebsiteProjectRepresentation) => {
      prepareStaticPreviewWorkspace({
        repoCleanDir: cleanDir,
        repoPreviewDir: options.repoPreviewDir,
        wpr
      });
      if (wpr.framework.name !== "static-html") {
        prepareJsxPreviewWorkspace({
          repoCleanDir: cleanDir,
          repoPreviewDir: options.repoPreviewDir,
          wpr
        });
      }
    };

    if (options.draftOps.length > 0) {
      const stagedSourceDir = `${options.repoPreviewDir}-staged`;
      fs.rmSync(stagedSourceDir, { recursive: true, force: true });
      copyTreeClean(options.repoCleanDir, stagedSourceDir);

      applyPatchOperations({
        repoCleanDir: stagedSourceDir,
        uploadsDir: options.uploadsDir,
        operations: options.draftOps,
        writeToDisk: true,
        overrideFrontendDir: options.wpr.analysisMeta.frontendDir
      });

      const stagedAnalysis = analyzeRepo({
        projectId: options.projectId,
        repoRoot: stagedSourceDir,
        overrideFrontendDir: options.wpr.analysisMeta.frontendDir
      });

      prepare(stagedSourceDir, stagedAnalysis.wpr ?? options.wpr);
      fs.rmSync(stagedSourceDir, { recursive: true, force: true });
    } else {
      prepare(options.repoCleanDir, options.wpr);
    }
  }

  async ensureStaticPreview(options: {
    projectId: string;
    repoCleanDir: string;
    repoPreviewDir: string;
    uploadsDir: string;
    wpr: WebsiteProjectRepresentation;
    draftOps: WprPatchOperation[];
    allowedEditorOrigin: string;
    envFileContent?: string;
  }): Promise<{ origin: string; port: number; mode: "static" | "docker" }> {
    const existing = this.servers.get(options.projectId);
    if (existing) {
      await existing.stop();
      this.servers.delete(options.projectId);
    }
    const existingDocker = this.dockerSandboxes.get(options.projectId);
    if (existingDocker) {
      await existingDocker.stop();
      this.dockerSandboxes.delete(options.projectId);
    }

    this.syncPreviewFiles(options);

    // Static HTML keeps the zero-Docker fast path.
    if (options.wpr.framework.name === "static-html") {
      const handle = await startStaticPreviewServer({
        repoPreviewDir: options.repoPreviewDir,
        frontendDir: options.wpr.analysisMeta.frontendDir,
        allowedEditorOrigin: options.allowedEditorOrigin,
        uploadsDir: options.uploadsDir
      });
      this.servers.set(options.projectId, handle);
      return { origin: handle.origin, port: handle.port, mode: "static" };
    }

    // Vite / Next: container-only install + separate-origin proxy (requires Docker image).
    try {
      const handle = await this.dockerProvider.start({
        projectId: options.projectId,
        repoPreviewDir: options.repoPreviewDir,
        installDir: options.wpr.analysisMeta.installDir,
        frontendDir: options.wpr.analysisMeta.frontendDir,
        packageManager:
          options.wpr.framework.packageManager === "pnpm" ||
          options.wpr.framework.packageManager === "yarn" ||
          options.wpr.framework.packageManager === "npm"
            ? options.wpr.framework.packageManager
            : "npm",
        packageName: options.wpr.framework.packageName,
        allowedEditorOrigin: options.allowedEditorOrigin,
        envFileContent: options.envFileContent,
        preferRunsc: true
      });
      this.dockerSandboxes.set(options.projectId, handle);
      return { origin: handle.origin, port: handle.port, mode: "docker" };
    } catch {
      // Dev fallback when Docker is unavailable: still serve instrumented sources statically.
      const handle = await startStaticPreviewServer({
        repoPreviewDir: options.repoPreviewDir,
        frontendDir: options.wpr.analysisMeta.frontendDir,
        allowedEditorOrigin: options.allowedEditorOrigin,
        uploadsDir: options.uploadsDir
      });
      this.servers.set(options.projectId, handle);
      return { origin: handle.origin, port: handle.port, mode: "static" };
    }
  }

  hasActivePreview(projectId: string): boolean {
    return this.servers.has(projectId) || this.dockerSandboxes.has(projectId);
  }

  async stopAll(): Promise<void> {
    for (const srv of this.servers.values()) {
      await srv.stop();
    }
    this.servers.clear();
    await this.dockerProvider.stopAll();
    this.dockerSandboxes.clear();
  }
}

export function previewPathsForProject(dataDir: string, projectId: string) {
  const base = path.resolve(dataDir, "projects", projectId);
  return {
    base,
    repoCleanDir: path.join(base, "repo-clean"),
    repoPreviewDir: path.join(base, "repo-preview"),
    uploadsDir: path.join(base, "uploads")
  };
}
