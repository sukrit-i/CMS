import fs from "node:fs";
import path from "node:path";
import {
  normalizeLineEndingsAndBom,
  normalizeRepoRelativePath,
  WebsiteProjectRepresentationSchema,
  type AssetDescriptor,
  type PageNode,
  type WebsiteProjectRepresentation
} from "@webpilot/wpr-schema";
import { detectWorkspaces, type WorkspaceDetectionResult } from "./workspace-detector.js";
import { analyzeHtmlFile, discoverStaticHtmlPages } from "./html-analyzer.js";
import { analyzeJsxFile, discoverJsxPages } from "./jsx-analyzer.js";
import { scanEnvRequirements } from "./env-scanner.js";
import { applyBlastRadius } from "./blast-radius.js";
import { resolveLiteralPropsAndMaps } from "./prop-resolver.js";

const IMAGE_EXTENSIONS = new Map<string, string>([
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".svg", "image/svg+xml"],
  [".avif", "image/avif"]
]);

function collectLocalAssets(repoRoot: string, frontendDir: string): AssetDescriptor[] {
  const absFrontend = frontendDir === "." ? repoRoot : path.join(repoRoot, frontendDir);
  const skipDirs = new Set(["node_modules", ".git", "dist", "build", "out", ".next"]);
  const assets: AssetDescriptor[] = [];

  const walk = (absDir: string, relToFrontend: string) => {
    for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (skipDirs.has(entry.name) || entry.name.startsWith(".")) continue;
        walk(
          path.join(absDir, entry.name),
          relToFrontend === "." ? entry.name : `${relToFrontend}/${entry.name}`
        );
      } else if (entry.isFile()) {
        const ext = path.extname(entry.name).toLowerCase();
        const mimeType = IMAGE_EXTENSIONS.get(ext);
        if (!mimeType) continue;
        const frontendRel = relToFrontend === "." ? entry.name : `${relToFrontend}/${entry.name}`;
        const repoRel = normalizeRepoRelativePath(
          frontendDir === "." ? frontendRel : `${frontendDir}/${frontendRel}`
        );
        assets.push({
          assetId: `asset_${assets.length + 1}`,
          kind: "local_static",
          repoPath: repoRel,
          publicUrl: `/${frontendRel}`,
          mimeType
        });
      }
    }
  };

  if (fs.existsSync(absFrontend)) {
    walk(absFrontend, ".");
  }
  return assets;
}

function mapFrameworkName(
  framework: string
): "static-html" | "vite-react" | "nextjs-app" {
  if (framework === "nextjs-app") return "nextjs-app";
  if (framework === "vite-react" || framework === "astro") return "vite-react";
  return "static-html";
}

export interface AnalyzeStaticRepoOptions {
  projectId: string;
  repoRoot: string;
  commitSha?: string;
  overrideFrontendDir?: string;
}

export interface AnalyzeRepoOutcome {
  detection: WorkspaceDetectionResult;
  wpr: WebsiteProjectRepresentation | null;
}

export function analyzeRepo(options: AnalyzeStaticRepoOptions): AnalyzeRepoOutcome {
  const detection = detectWorkspaces(options.repoRoot);

  const selectedCandidate = options.overrideFrontendDir
    ? detection.candidates.find(
        (c) => c.frontendDir === normalizeRepoRelativePath(options.overrideFrontendDir!)
      ) ?? {
        frontendDir: normalizeRepoRelativePath(options.overrideFrontendDir),
        installDir: normalizeRepoRelativePath(options.overrideFrontendDir),
        framework: "static-html" as const,
        packageManager: "static" as const,
        packageName: null,
        detectedBy: "manual" as const,
        confidence: 1,
        reason: "User selected frontendDir"
      }
    : detection.selected;

  if (!selectedCandidate) {
    return { detection, wpr: null };
  }

  const frameworkName = mapFrameworkName(selectedCandidate.framework);
  let pages: PageNode[] = [];

  if (frameworkName === "static-html") {
    pages = discoverStaticHtmlPages(options.repoRoot, selectedCandidate.frontendDir).map((p) =>
      analyzeHtmlFile(options.repoRoot, p.repoRelativeFilePath, p.route)
    );
  } else {
    const jsxPages = discoverJsxPages(
      options.repoRoot,
      selectedCandidate.frontendDir,
      frameworkName
    );
    pages = jsxPages.map((p) => {
      const page = analyzeJsxFile(options.repoRoot, p.repoRelativeFilePath, p.route);
      const abs = path.join(options.repoRoot, p.repoRelativeFilePath);
      const raw = fs.readFileSync(abs, "utf8");
      const { hasBom, lineEnding } = normalizeLineEndingsAndBom(raw);
      const extra = resolveLiteralPropsAndMaps(p.repoRelativeFilePath, raw, hasBom, lineEnding);
      if (extra.length === 0) return page;
      return {
        ...page,
        sections: page.sections.map((sec, idx) =>
          idx === 0 ? { ...sec, elements: [...sec.elements, ...extra] } : sec
        )
      };
    });

    // Also include any static HTML still present (hybrid sites)
    const htmlPages = discoverStaticHtmlPages(options.repoRoot, selectedCandidate.frontendDir).map(
      (p) => analyzeHtmlFile(options.repoRoot, p.repoRelativeFilePath, p.route)
    );
    pages = [...pages, ...htmlPages];
  }

  pages = applyBlastRadius(pages);
  const assets = collectLocalAssets(options.repoRoot, selectedCandidate.frontendDir);
  const envRequirements = scanEnvRequirements(options.repoRoot, selectedCandidate.frontendDir);

  const wpr = WebsiteProjectRepresentationSchema.parse({
    schemaVersion: "1.0.0",
    projectId: options.projectId,
    analysisMeta: {
      analyzedAt: new Date().toISOString(),
      commitSha: options.commitSha,
      frontendDir: selectedCandidate.frontendDir,
      installDir: selectedCandidate.installDir,
      detectedBy: selectedCandidate.detectedBy,
      candidates: detection.candidates
    },
    framework: {
      name: frameworkName,
      packageManager: selectedCandidate.packageManager,
      packageName: selectedCandidate.packageName,
      publicDir: selectedCandidate.frontendDir
    },
    envRequirements,
    assets,
    pages
  });

  return { detection, wpr };
}
