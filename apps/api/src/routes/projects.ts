import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { analyzeRepo, buildEnvLocalContent } from "@webpilot/analysis-engine";
import { applyPatchOperations, computeStagedImageTarget, PatchDriftError } from "@webpilot/patch-engine";
import { PatchOperationSchema } from "@webpilot/wpr-schema";
import { crawlDomainFrontendProfile } from "@webpilot/domain-crawler";
import { AiAssistant, createAiProviderFromEnv } from "@webpilot/ai-assistant";
import type { AppDatabase } from "../db.js";
import {
  cloneRepoClean,
  createBranchAndPullRequest,
  parseGitHubRepoInput,
  syncRepoCleanToLatest
} from "../services/github.service.js";
import { PreviewManager, previewPathsForProject } from "../services/preview-manager.js";

const CreateProjectBodySchema = z.object({
  repoSource: z.string().min(1),
  branch: z.string().min(1).default("main"),
  githubToken: z.string().optional(),
  frontendDir: z.string().optional()
});

const SelectFrontendBodySchema = z.object({
  frontendDir: z.string().min(1)
});

const PublishBodySchema = z.object({
  title: z.string().min(1).default("Content updates via WebPilot AI"),
  description: z.string().optional(),
  githubToken: z.string().optional()
});

const DomainCrawlBodySchema = z.object({
  domain: z.string().min(1)
});

const EnvBodySchema = z.object({
  values: z.record(z.string()).default({})
});

const AiAssistBodySchema = z.object({
  kind: z.enum(["polish_copy", "alt_text", "pr_summary"]),
  text: z.string().min(1)
});

export function registerProjectRoutes(
  app: FastifyInstance,
  deps: {
    db: AppDatabase;
    previewManager: PreviewManager;
    dataDir: string;
    allowedEditorOrigin: string;
    sessionTokens: Map<string, string>;
  }
): void {
  app.get("/api/projects", async () => {
    return { projects: deps.db.listProjects() };
  });

  app.post("/api/projects", async (request, reply) => {
    const body = CreateProjectBodySchema.parse(request.body);
    const projectId = `proj_${randomUUID().slice(0, 8)}`;
    const parsedGh = parseGitHubRepoInput(body.repoSource);
    const token = body.githubToken || process.env["GITHUB_TOKEN"];
    if (token) {
      deps.sessionTokens.set(projectId, token);
    }

    const { repoCleanDir, uploadsDir } = previewPathsForProject(deps.dataDir, projectId);
    fs.mkdirSync(uploadsDir, { recursive: true });

    let commitSha: string;
    try {
      ({ commitSha } = await cloneRepoClean({
        repoSource: body.repoSource,
        branch: body.branch,
        destDir: repoCleanDir,
        githubToken: token
      }));
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err);
      // Never echo Authorization headers / tokens back to the browser.
      const message = raw
        .replace(/http\.extraHeader=Authorization:\s*Basic\s+\S+/gi, "http.extraHeader=Authorization: Basic [REDACTED]")
        .replace(/github_pat_[A-Za-z0-9_]+/g, "github_pat_[REDACTED]")
        .replace(/ghp_[A-Za-z0-9_]+/g, "ghp_[REDACTED]")
        .replace(/gho_[A-Za-z0-9_]+/g, "gho_[REDACTED]");
      const isForbidden = /403|Write access to repository not granted|Authentication failed|could not read Username/i.test(raw);
      return reply.status(isForbidden ? 403 : 400).send({
        error: isForbidden
          ? `No access to clone "${body.repoSource}". If the repo is private, your token must include that repository (fine-grained: Contents Read on this repo; or ask the owner to add you). For public repos, leave the token blank. Details: ${message}`
          : `Failed to clone "${body.repoSource}" at branch "${body.branch}". ` +
            `Check the repo name and branch (many older repos use "master", not "main"). ` +
            `Details: ${message}`
      });
    }

    const { detection, wpr } = analyzeRepo({
      projectId,
      repoRoot: repoCleanDir,
      commitSha,
      overrideFrontendDir: body.frontendDir
    });

    if (detection.ambiguous && !wpr) {
      const record = {
        id: projectId,
        name: parsedGh ? `${parsedGh.owner}/${parsedGh.repo}` : path.basename(body.repoSource),
        repoSource: body.repoSource,
        owner: parsedGh?.owner ?? null,
        repo: parsedGh?.repo ?? null,
        branch: body.branch,
        frontendDir: null,
        installDir: null,
        commitSha,
        wpr: null,
        createdAt: new Date().toISOString()
      };
      deps.db.upsertProject(record);
      return reply.status(200).send({
        status: "needs_frontend_selection",
        projectId,
        candidates: detection.candidates
      });
    }

    if (!wpr) {
      return reply.status(422).send({
        error: "No supported frontend site or index.html found in repository.",
        candidates: detection.candidates
      });
    }

    const record = {
      id: projectId,
      name: parsedGh ? `${parsedGh.owner}/${parsedGh.repo}` : path.basename(body.repoSource),
      repoSource: body.repoSource,
      owner: parsedGh?.owner ?? null,
      repo: parsedGh?.repo ?? null,
      branch: body.branch,
      frontendDir: wpr.analysisMeta.frontendDir,
      installDir: wpr.analysisMeta.installDir,
      commitSha,
      wpr,
      createdAt: new Date().toISOString()
    };
    deps.db.upsertProject(record);

    return reply.status(201).send({
      status: "ready",
      project: record,
      wpr
    });
  });

  app.post("/api/projects/:id/select-frontend", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = deps.db.getProject(id);
    if (!project) return reply.status(404).send({ error: "Project not found" });

    const { frontendDir } = SelectFrontendBodySchema.parse(request.body);
    const { repoCleanDir } = previewPathsForProject(deps.dataDir, id);
    const { wpr } = analyzeRepo({
      projectId: id,
      repoRoot: repoCleanDir,
      commitSha: project.commitSha ?? undefined,
      overrideFrontendDir: frontendDir
    });
    if (!wpr) {
      return reply.status(422).send({ error: `Could not analyze "${frontendDir}"` });
    }

    const updated = {
      ...project,
      frontendDir: wpr.analysisMeta.frontendDir,
      installDir: wpr.analysisMeta.installDir,
      wpr
    };
    deps.db.upsertProject(updated);
    return { status: "ready", project: updated, wpr };
  });

  app.get("/api/projects/:id", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = deps.db.getProject(id);
    if (!project) return reply.status(404).send({ error: "Project not found" });

    return {
      project,
      draftOps: deps.db.listDraftOps(id),
      publishJobs: deps.db.listPublishJobs(id)
    };
  });

  app.post("/api/projects/:id/preview/start", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = deps.db.getProject(id);
    if (!project || !project.wpr) return reply.status(404).send({ error: "Project WPR not ready" });

    const { repoCleanDir, repoPreviewDir, uploadsDir } = previewPathsForProject(deps.dataDir, id);
    const draftOps = deps.db.listDraftOps(id);

    const preview = await deps.previewManager.ensureStaticPreview({
      projectId: id,
      repoCleanDir,
      repoPreviewDir,
      uploadsDir,
      wpr: project.wpr,
      draftOps,
      allowedEditorOrigin: deps.allowedEditorOrigin
    });

    return {
      previewOrigin: preview.origin,
      previewUrl: `${preview.origin}/`
    };
  });

  app.post("/api/projects/:id/uploads", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = deps.db.getProject(id);
    if (!project || !project.wpr) return reply.status(404).send({ error: "Project not found" });

    const file = await request.file();
    if (!file) return reply.status(400).send({ error: "Missing multipart file" });

    const buffer = await file.toBuffer();
    const pageFilePath = (file.fields["pageFilePath"] as { value?: string } | undefined)?.value ??
      project.wpr.pages[0]?.entryFile ??
      "index.html";

    const stagedPlan = computeStagedImageTarget({
      frontendDir: project.wpr.analysisMeta.frontendDir,
      pageFilePath,
      originalFilename: file.filename,
      buffer
    });

    const { uploadsDir } = previewPathsForProject(deps.dataDir, id);
    fs.mkdirSync(uploadsDir, { recursive: true });
    const uploadId = `${randomUUID().slice(0, 8)}-${stagedPlan.filename}`;
    fs.writeFileSync(path.join(uploadsDir, uploadId), buffer);

    return {
      uploadId,
      previewPath: `/__webpilot/uploads/${uploadId}`,
      targetRepoAssetPath: stagedPlan.targetRepoAssetPath,
      srcForPage: stagedPlan.srcForPage
    };
  });

  app.post("/api/projects/:id/drafts", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = deps.db.getProject(id);
    if (!project) return reply.status(404).send({ error: "Project not found" });

    const op = PatchOperationSchema.parse(request.body);
    deps.db.upsertDraftOp(id, op);
    const draftOps = deps.db.listDraftOps(id);

    if (project.wpr && deps.previewManager.hasActivePreview(id)) {
      const { repoCleanDir, repoPreviewDir, uploadsDir } = previewPathsForProject(deps.dataDir, id);
      deps.previewManager.syncPreviewFiles({
        projectId: id,
        repoCleanDir,
        repoPreviewDir,
        uploadsDir,
        wpr: project.wpr,
        draftOps
      });
    }

    return { draftOps };
  });

  app.delete("/api/projects/:id/drafts", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = deps.db.getProject(id);
    if (!project) return reply.status(404).send({ error: "Project not found" });
    deps.db.clearDraftOps(id);

    if (project.wpr && deps.previewManager.hasActivePreview(id)) {
      const { repoCleanDir, repoPreviewDir, uploadsDir } = previewPathsForProject(deps.dataDir, id);
      deps.previewManager.syncPreviewFiles({
        projectId: id,
        repoCleanDir,
        repoPreviewDir,
        uploadsDir,
        wpr: project.wpr,
        draftOps: []
      });
    }

    return { draftOps: [] };
  });

  app.post("/api/projects/:id/publish", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = deps.db.getProject(id);
    if (!project || !project.wpr) return reply.status(404).send({ error: "Project not found" });

    const body = PublishBodySchema.parse(request.body ?? {});
    const draftOps = deps.db.listDraftOps(id);
    if (draftOps.length === 0) {
      return reply.status(400).send({ error: "No draft changes to publish" });
    }

    const token = body.githubToken || deps.sessionTokens.get(id) || process.env["GITHUB_TOKEN"];
    const { repoCleanDir, uploadsDir } = previewPathsForProject(deps.dataDir, id);

    // Sync to latest remote HEAD before patching so branch drift is caught & remapped cleanly
    const syncRes = await syncRepoCleanToLatest({
      repoCleanDir,
      branch: project.branch,
      githubToken: token
    });

    // Re-check persisted frontendDir on branch drift
    let activeFrontendDir = project.frontendDir ?? undefined;
    if (syncRes.changed) {
      const driftCheck = analyzeRepo({
        projectId: id,
        repoRoot: repoCleanDir,
        commitSha: syncRes.commitSha,
        overrideFrontendDir: activeFrontendDir
      });
      if (!driftCheck.wpr) {
        return reply.status(409).send({
          error: `Frontend directory "${activeFrontendDir}" no longer valid after upstream branch update.`
        });
      }
      activeFrontendDir = driftCheck.wpr.analysisMeta.frontendDir;
    }

    let patchRes;
    try {
      patchRes = applyPatchOperations({
        repoCleanDir,
        uploadsDir,
        operations: draftOps,
        writeToDisk: true,
        overrideFrontendDir: activeFrontendDir
      });
    } catch (err) {
      if (err instanceof PatchDriftError) {
        return reply.status(409).send({ error: err.message, opId: err.opId, filePath: err.filePath });
      }
      throw err;
    }

    const summaryLines = patchRes.changes.map((c) => `- \`${c.filePath}\`: ${c.summary}`);
    const prBody = [
      body.description ?? "Visual website updates created with WebPilot AI.",
      "",
      "### Summary of Changes",
      ...summaryLines,
      patchRes.remappedCount > 0
        ? `\n_Note: ${patchRes.remappedCount} edit(s) automatically re-mapped after upstream branch updates._`
        : ""
    ]
      .filter(Boolean)
      .join("\n");

    const prRes = await createBranchAndPullRequest({
      owner: project.owner,
      repo: project.repo,
      baseBranch: project.branch,
      repoCleanDir,
      changes: patchRes.changes,
      title: body.title,
      body: prBody,
      githubToken: token
    });

    deps.db.clearDraftOps(id);

    // Refresh clean clone back to base branch and re-analyze WPR for subsequent edits
    await syncRepoCleanToLatest({
      repoCleanDir,
      branch: project.branch,
      githubToken: token
    });
    const refreshed = analyzeRepo({
      projectId: id,
      repoRoot: repoCleanDir,
      commitSha: syncRes.commitSha,
      overrideFrontendDir: activeFrontendDir
    });
    const nextWpr = refreshed.wpr ?? project.wpr;
    deps.db.upsertProject({
      ...project,
      commitSha: syncRes.commitSha,
      wpr: nextWpr
    });

    if (deps.previewManager.hasActivePreview(id)) {
      const { repoPreviewDir } = previewPathsForProject(deps.dataDir, id);
      deps.previewManager.syncPreviewFiles({
        projectId: id,
        repoCleanDir,
        repoPreviewDir,
        uploadsDir,
        wpr: nextWpr,
        draftOps: []
      });
    }

    deps.db.recordPublishJob({
      id: `pub_${randomUUID().slice(0, 8)}`,
      projectId: id,
      branchName: prRes.branchName,
      prUrl: prRes.prUrl,
      prNumber: prRes.prNumber,
      remappedCount: patchRes.remappedCount,
      summary: summaryLines.join(" | "),
      createdAt: new Date().toISOString()
    });

    return {
      ...prRes,
      remappedCount: patchRes.remappedCount,
      changes: patchRes.changes.map((c) => ({ filePath: c.filePath, summary: c.summary }))
    };
  });

  app.post("/api/domain/crawl", async (request) => {
    const body = DomainCrawlBodySchema.parse(request.body);
    const profile = await crawlDomainFrontendProfile(body.domain);
    return { profile };
  });

  app.get("/api/projects/:id/env", async (request, reply) => {
    const { id } = request.params as { id: string };
    const project = deps.db.getProject(id);
    if (!project?.wpr) {
      return reply.code(404).send({ error: "Project not found" });
    }
    return { envRequirements: project.wpr.envRequirements };
  });

  app.post("/api/projects/:id/env", async (request, reply) => {
    const { id } = request.params as { id: string };
    const body = EnvBodySchema.parse(request.body);
    const project = deps.db.getProject(id);
    if (!project?.wpr) {
      return reply.code(404).send({ error: "Project not found" });
    }
    const content = buildEnvLocalContent(project.wpr.envRequirements, body.values);
    return { envLocal: content };
  });

  app.post("/api/ai/assist", async (request) => {
    const body = AiAssistBodySchema.parse(request.body);
    const assistant = new AiAssistant(createAiProviderFromEnv());
    if (body.kind === "polish_copy") {
      return { text: await assistant.polishCopy(body.text), meter: assistant.meter };
    }
    if (body.kind === "alt_text") {
      return { text: await assistant.generateAltText(body.text), meter: assistant.meter };
    }
    return { text: await assistant.summarizePr(body.text), meter: assistant.meter };
  });

  app.get("/api/templates", async () => {
    return {
      templates: [
        {
          id: "static-marketing",
          label: "Static Marketing",
          path: "templates/static-marketing",
          framework: "static-html"
        }
      ]
    };
  });
}
