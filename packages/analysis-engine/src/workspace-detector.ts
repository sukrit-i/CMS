import fs from "node:fs";
import path from "node:path";
import { normalizeRepoRelativePath, type WorkspaceCandidate } from "@webpilot/wpr-schema";

export class UnsupportedPackageManagerError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsupportedPackageManagerError";
  }
}

export interface WorkspaceDetectionResult {
  selected: WorkspaceCandidate | null;
  ambiguous: boolean;
  candidates: WorkspaceCandidate[];
}

const BUILD_OUTPUT_DIRS = new Set([
  "dist",
  "build",
  "out",
  ".next",
  ".nuxt",
  ".svelte-kit",
  ".vercel",
  ".netlify",
  "node_modules",
  ".git"
]);

const NON_SITE_DIRS = new Set([
  "examples",
  "example",
  "fixtures",
  "fixture",
  "templates",
  "template",
  "test",
  "tests",
  "__tests__",
  ".storybook",
  "stories"
]);

const TIE_BREAKER_NAMES = new Set(["frontend", "web", "site", "client", "website", "marketing"]);

interface PackageJsonShape {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  workspaces?: string[] | { packages?: string[] };
}

function readJsonSafe<T>(filePath: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

function readTextSafe(filePath: string): string | null {
  try {
    return fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
}

function isSubpath(candidate: string, parentDir: string): boolean {
  if (parentDir === ".") return true;
  return candidate === parentDir || candidate.startsWith(`${parentDir}/`);
}

function collectGeneratedDocsAndOutputs(repoRoot: string): Set<string> {
  const excluded = new Set<string>();

  const rootPkg = readJsonSafe<PackageJsonShape>(path.join(repoRoot, "package.json"));
  const scriptsText = Object.values(rootPkg?.scripts ?? {}).join(" \n ");
  if (
    /(?:^|\s)(--outDir|-o|--output|--out-dir)\s+[./]*docs\b/.test(scriptsText) ||
    /\bmkdocs\b|\btypedoc\b.*docs/.test(scriptsText)
  ) {
    excluded.add("docs");
  }

  const netlifyToml = readTextSafe(path.join(repoRoot, "netlify.toml"));
  if (netlifyToml) {
    const publishMatch = netlifyToml.match(/^\s*publish\s*=\s*["']([^"']+)["']/m);
    if (publishMatch?.[1]) {
      const pubDir = normalizeRepoRelativePath(publishMatch[1]);
      if (pubDir !== ".") excluded.add(pubDir);
    }
  }

  const vercelJson = readJsonSafe<{ outputDirectory?: string }>(path.join(repoRoot, "vercel.json"));
  if (vercelJson?.outputDirectory) {
    const outDir = normalizeRepoRelativePath(vercelJson.outputDirectory);
    if (outDir !== ".") excluded.add(outDir);
  }

  const workflowsDir = path.join(repoRoot, ".github/workflows");
  if (fs.existsSync(workflowsDir)) {
    for (const file of fs.readdirSync(workflowsDir)) {
      if (!file.endsWith(".yml") && !file.endsWith(".yaml")) continue;
      const content = readTextSafe(path.join(workflowsDir, file)) ?? "";
      const hasBuildStep = /\b(npm|pnpm|yarn)\s+(run\s+)?build\b/.test(content);
      const docsMatch = content.match(/\b(?:path|publish_dir)\s*:\s*['"]?([./\w-]+)['"]?/);
      if (hasBuildStep && docsMatch?.[1]) {
        const cleanDir = normalizeRepoRelativePath(docsMatch[1]);
        if (cleanDir === "docs" || cleanDir.startsWith("docs/")) {
          excluded.add("docs");
        }
      }
    }
  }

  return excluded;
}

function extractDeployConfigHints(repoRoot: string): Map<string, string> {
  const hints = new Map<string, string>();

  const netlifyToml = readTextSafe(path.join(repoRoot, "netlify.toml"));
  if (netlifyToml) {
    const baseMatch = netlifyToml.match(/^\s*base\s*=\s*["']([^"']+)["']/m);
    if (baseMatch?.[1]) {
      hints.set(normalizeRepoRelativePath(baseMatch[1]), "netlify.toml [build].base");
    }
  }

  const vercelJson = readJsonSafe<{ rootDirectory?: string }>(path.join(repoRoot, "vercel.json"));
  if (vercelJson?.rootDirectory) {
    hints.set(normalizeRepoRelativePath(vercelJson.rootDirectory), "vercel.json rootDirectory");
  }

  const wranglerToml = readTextSafe(path.join(repoRoot, "wrangler.toml"));
  if (wranglerToml) {
    const bucketMatch = wranglerToml.match(/^\s*(?:bucket|directory)\s*=\s*["']([^"']+)["']/m);
    if (bucketMatch?.[1]) {
      const clean = normalizeRepoRelativePath(bucketMatch[1]);
      if (!BUILD_OUTPUT_DIRS.has(clean.split("/")[0] ?? "")) {
        hints.set(clean, "wrangler.toml assets/site directory");
      }
    }
  }

  const workflowsDir = path.join(repoRoot, ".github/workflows");
  if (fs.existsSync(workflowsDir)) {
    for (const file of fs.readdirSync(workflowsDir)) {
      if (!file.endsWith(".yml") && !file.endsWith(".yaml")) continue;
      const content = readTextSafe(path.join(workflowsDir, file)) ?? "";
      const wdMatch = content.match(/working-directory\s*:\s*['"]?([./\w-]+)['"]?/);
      if (wdMatch?.[1]) {
        hints.set(normalizeRepoRelativePath(wdMatch[1]), `.github/workflows/${file} working-directory`);
      }
      const pagesMatch = content.match(/upload-pages-artifact[\s\S]{0,300}?path\s*:\s*['"]?([./\w-]+)['"]?/);
      if (pagesMatch?.[1]) {
        const clean = normalizeRepoRelativePath(pagesMatch[1]);
        if (!BUILD_OUTPUT_DIRS.has(clean.split("/")[0] ?? "")) {
          hints.set(clean, `.github/workflows/${file} pages path`);
        }
      }
    }
  }

  return hints;
}

function detectPackageManagerAndInstallDir(
  repoRoot: string,
  frontendDir: string,
  isStaticOnly: boolean
): { installDir: string; packageManager: WorkspaceCandidate["packageManager"] } {
  let current = frontendDir;
  while (true) {
    const absDir = current === "." ? repoRoot : path.join(repoRoot, current);

    if (fs.existsSync(path.join(absDir, ".pnp.cjs")) || fs.existsSync(path.join(absDir, ".pnp.loader.mjs"))) {
      throw new UnsupportedPackageManagerError(
        `Yarn PnP detected in "${current}". Yarn PnP is not currently supported.`
      );
    }
    const yarnRc = readTextSafe(path.join(absDir, ".yarnrc.yml"));
    if (yarnRc && /nodeLinker\s*:\s*pnp\b/.test(yarnRc)) {
      throw new UnsupportedPackageManagerError(
        `Yarn PnP (.yarnrc.yml nodeLinker: pnp) detected in "${current}". Yarn PnP is not currently supported.`
      );
    }
    if (fs.existsSync(path.join(absDir, "bun.lockb")) || fs.existsSync(path.join(absDir, "bun.lock"))) {
      throw new UnsupportedPackageManagerError(
        `Bun lockfile detected in "${current}". bun.lockb / bun.lock is not currently supported.`
      );
    }
    if (fs.existsSync(path.join(absDir, "pnpm-lock.yaml"))) {
      return { installDir: current, packageManager: "pnpm" };
    }
    if (fs.existsSync(path.join(absDir, "package-lock.json"))) {
      return { installDir: current, packageManager: "npm" };
    }
    if (fs.existsSync(path.join(absDir, "yarn.lock"))) {
      return { installDir: current, packageManager: "yarn" };
    }

    if (current === ".") break;
    const parent = path.posix.dirname(current);
    current = parent === "." ? "." : parent;
  }

  if (isStaticOnly) {
    return { installDir: frontendDir, packageManager: "static" };
  }

  const rootPkgExists = fs.existsSync(path.join(repoRoot, "package.json"));
  const hasRootWorkspaces =
    fs.existsSync(path.join(repoRoot, "pnpm-workspace.yaml")) ||
    Boolean(readJsonSafe<PackageJsonShape>(path.join(repoRoot, "package.json"))?.workspaces);

  return {
    installDir: hasRootWorkspaces && rootPkgExists ? "." : frontendDir,
    packageManager: fs.existsSync(path.join(repoRoot, "pnpm-workspace.yaml")) ? "pnpm" : "npm"
  };
}

function classifyDirectory(
  repoRoot: string,
  relDir: string,
  deployHints: Map<string, string>
): WorkspaceCandidate | null {
  const absDir = relDir === "." ? repoRoot : path.join(repoRoot, relDir);
  if (!fs.existsSync(absDir) || !fs.statSync(absDir).isDirectory()) return null;

  const pkg = readJsonSafe<PackageJsonShape>(path.join(absDir, "package.json"));
  const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) };
  const hasIndexHtml = fs.existsSync(path.join(absDir, "index.html"));
  const deployHint = deployHints.get(relDir);

  let framework: WorkspaceCandidate["framework"] | null = null;
  if (deps["next"]) {
    framework = "nextjs-app";
  } else if (deps["astro"]) {
    framework = "astro";
  } else if (deps["vite"] || (deps["react"] && deps["react-scripts"])) {
    framework = "vite-react";
  } else if (hasIndexHtml) {
    framework = "static-html";
  }

  if (!framework) return null;

  const isStaticOnly = framework === "static-html" && !pkg;
  const { installDir, packageManager } = detectPackageManagerAndInstallDir(repoRoot, relDir, isStaticOnly);

  const folderBase = relDir === "." ? "." : path.posix.basename(relDir).toLowerCase();
  const tieBonus = TIE_BREAKER_NAMES.has(folderBase) ? 0.05 : 0;
  const rootBonus = relDir === "." ? 0.04 : 0;

  let detectedBy: WorkspaceCandidate["detectedBy"] = "dependency";
  let confidence = 0.78 + tieBonus + rootBonus;
  let reason = `Detected ${framework} via package.json dependencies`;

  if (deployHint) {
    detectedBy = "deploy_config";
    confidence = Math.min(0.99, 0.95 + tieBonus);
    reason = `Matched ${deployHint} (${framework})`;
  } else if (framework === "static-html") {
    detectedBy = "html_root";
    confidence = 0.74 + tieBonus + rootBonus;
    reason = `Detected source index.html in "${relDir}"`;
  }

  return {
    frontendDir: relDir,
    installDir,
    framework,
    packageManager,
    packageName: pkg?.name ?? null,
    detectedBy,
    confidence: Number(confidence.toFixed(2)),
    reason
  };
}

function collectCandidateDirs(repoRoot: string, excludedOutputs: Set<string>): string[] {
  const dirs = new Set<string>(["."]);

  const walk = (absCurrent: string, relCurrent: string, depth: number) => {
    if (depth > 3) return;
    for (const entry of fs.readdirSync(absCurrent, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith(".") && entry.name !== ".storybook") continue;
      if (BUILD_OUTPUT_DIRS.has(entry.name) || NON_SITE_DIRS.has(entry.name)) continue;

      const relChild = relCurrent === "." ? entry.name : `${relCurrent}/${entry.name}`;
      let isExcluded = false;
      for (const ex of excludedOutputs) {
        if (isSubpath(relChild, ex)) {
          isExcluded = true;
          break;
        }
      }
      if (isExcluded) continue;

      dirs.add(relChild);
      walk(path.join(absCurrent, entry.name), relChild, depth + 1);
    }
  };

  walk(repoRoot, ".", 1);
  return Array.from(dirs);
}

/**
 * Auto-detects frontendDir and installDir using deploy configs first, then framework
 * dependencies and source HTML files while excluding build outputs and non-site directories.
 */
export function detectWorkspaces(repoRoot: string): WorkspaceDetectionResult {
  const excludedOutputs = collectGeneratedDocsAndOutputs(repoRoot);
  const deployHints = extractDeployConfigHints(repoRoot);
  const candidateDirs = collectCandidateDirs(repoRoot, excludedOutputs);

  for (const hintedDir of deployHints.keys()) {
    const firstSeg = hintedDir.split("/")[0] ?? "";
    if (!BUILD_OUTPUT_DIRS.has(firstSeg) && !excludedOutputs.has(hintedDir)) {
      candidateDirs.unshift(hintedDir);
    }
  }

  const seenDirs = new Set<string>();
  const candidates: WorkspaceCandidate[] = [];

  for (const dir of candidateDirs) {
    if (seenDirs.has(dir)) continue;
    seenDirs.add(dir);
    const candidate = classifyDirectory(repoRoot, dir, deployHints);
    if (candidate) candidates.push(candidate);
  }

  candidates.sort((a, b) => b.confidence - a.confidence);

  // If a deploy config matched cleanly, treat it as authoritative unless multiple deploy configs exist.
  const deployMatches = candidates.filter((c) => c.detectedBy === "deploy_config");
  if (deployMatches.length === 1) {
    return {
      selected: deployMatches[0] ?? null,
      ambiguous: false,
      candidates
    };
  }

  if (candidates.length === 0) {
    return { selected: null, ambiguous: false, candidates: [] };
  }

  if (candidates.length === 1) {
    return { selected: candidates[0] ?? null, ambiguous: false, candidates };
  }

  return {
    selected: null,
    ambiguous: true,
    candidates
  };
}
