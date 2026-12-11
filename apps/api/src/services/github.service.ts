import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { Octokit } from "@octokit/rest";
import type { StagedFileChange } from "@webpilot/patch-engine";

const execFileAsync = promisify(execFile);

export interface ParsedGitHubRepo {
  owner: string;
  repo: string;
  cloneUrl: string;
}

export function parseGitHubRepoInput(input: string): ParsedGitHubRepo | null {
  const trimmed = input.trim();
  const httpsMatch = trimmed.match(/^https?:\/\/github\.com\/([^/]+)\/([^/#?]+?)(?:\.git)?\/?$/i);
  if (httpsMatch?.[1] && httpsMatch[2]) {
    return {
      owner: httpsMatch[1],
      repo: httpsMatch[2],
      cloneUrl: `https://github.com/${httpsMatch[1]}/${httpsMatch[2]}.git`
    };
  }

  const slugMatch = trimmed.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/);
  if (slugMatch?.[1] && slugMatch[2]) {
    return {
      owner: slugMatch[1],
      repo: slugMatch[2],
      cloneUrl: `https://github.com/${slugMatch[1]}/${slugMatch[2]}.git`
    };
  }
  return null;
}

function buildGitAuthHeader(token?: string): string[] {
  if (!token) return [];
  const encoded = Buffer.from(`x-access-token:${token}`, "utf8").toString("base64");
  return ["-c", `http.extraHeader=Authorization: Basic ${encoded}`];
}

export async function cloneRepoClean(options: {
  repoSource: string;
  branch: string;
  destDir: string;
  githubToken?: string;
}): Promise<{ commitSha: string }> {
  fs.rmSync(options.destDir, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(options.destDir), { recursive: true });

  const parsed = parseGitHubRepoInput(options.repoSource);
  const cloneTarget = parsed ? parsed.cloneUrl : path.resolve(options.repoSource);
  const authArgs = parsed ? buildGitAuthHeader(options.githubToken) : [];

  await execFileAsync("git", [
    ...authArgs,
    "clone",
    "--depth",
    "1",
    "--branch",
    options.branch,
    cloneTarget,
    options.destDir
  ]);

  const { stdout } = await execFileAsync("git", ["-C", options.destDir, "rev-parse", "HEAD"]);
  return { commitSha: stdout.trim() };
}

export async function syncRepoCleanToLatest(options: {
  repoCleanDir: string;
  branch: string;
  githubToken?: string;
}): Promise<{ commitSha: string; changed: boolean }> {
  const { stdout: beforeSha } = await execFileAsync("git", ["-C", options.repoCleanDir, "rev-parse", "HEAD"]);
  const authArgs = buildGitAuthHeader(options.githubToken);

  await execFileAsync("git", [
    ...authArgs,
    "-C",
    options.repoCleanDir,
    "fetch",
    "--depth",
    "1",
    "origin",
    options.branch
  ]);
  await execFileAsync("git", ["-C", options.repoCleanDir, "reset", "--hard", "FETCH_HEAD"]);

  const { stdout: afterSha } = await execFileAsync("git", ["-C", options.repoCleanDir, "rev-parse", "HEAD"]);
  return {
    commitSha: afterSha.trim(),
    changed: beforeSha.trim() !== afterSha.trim()
  };
}

export interface PublishPrOptions {
  owner: string | null;
  repo: string | null;
  baseBranch: string;
  repoCleanDir: string;
  changes: StagedFileChange[];
  title: string;
  body: string;
  githubToken?: string;
}

export interface PublishPrResult {
  branchName: string;
  prUrl: string;
  prNumber: number | null;
}

/**
 * Publishes staged surgical patches and binary image files to a new branch and Pull Request.
 * Uses Octokit Git Data API for GitHub repos, or commits/pushes to local git remotes in offline tests.
 */
export async function createBranchAndPullRequest(options: PublishPrOptions): Promise<PublishPrResult> {
  const shortStamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const branchName = `webpilot/update-${shortStamp}`;

  if (options.owner && options.repo) {
    if (!options.githubToken) {
      throw new Error("A GitHub token is required to push a branch and open a Pull Request.");
    }

    const octokit = new Octokit({ auth: options.githubToken });
    const { data: branchData } = await octokit.repos.getBranch({
      owner: options.owner,
      repo: options.repo,
      branch: options.baseBranch
    });

    const baseCommitSha = branchData.commit.sha;
    const baseTreeSha = branchData.commit.commit.tree.sha;

    const treeEntries: Array<{
      path: string;
      mode: "100644";
      type: "blob";
      sha: string;
    }> = [];

    for (const change of options.changes) {
      const base64Content =
        change.encoding === "binary"
          ? (change.content as Buffer).toString("base64")
          : Buffer.from(change.content as string, "utf8").toString("base64");

      const { data: blob } = await octokit.git.createBlob({
        owner: options.owner,
        repo: options.repo,
        content: base64Content,
        encoding: "base64"
      });

      treeEntries.push({
        path: change.filePath,
        mode: "100644",
        type: "blob",
        sha: blob.sha
      });
    }

    const { data: newTree } = await octokit.git.createTree({
      owner: options.owner,
      repo: options.repo,
      base_tree: baseTreeSha,
      tree: treeEntries
    });

    const { data: newCommit } = await octokit.git.createCommit({
      owner: options.owner,
      repo: options.repo,
      message: options.title,
      tree: newTree.sha,
      parents: [baseCommitSha]
    });

    await octokit.git.createRef({
      owner: options.owner,
      repo: options.repo,
      ref: `refs/heads/${branchName}`,
      sha: newCommit.sha
    });

    const { data: pr } = await octokit.pulls.create({
      owner: options.owner,
      repo: options.repo,
      title: options.title,
      head: branchName,
      base: options.baseBranch,
      body: options.body
    });

    return {
      branchName,
      prUrl: pr.html_url,
      prNumber: pr.number
    };
  }

  // Local git repository fallback (for end-to-end offline testing without GitHub API)
  await execFileAsync("git", ["-C", options.repoCleanDir, "checkout", "-b", branchName]);
  await execFileAsync("git", ["-C", options.repoCleanDir, "add", "-A"]);
  await execFileAsync("git", [
    "-C",
    options.repoCleanDir,
    "-c",
    "user.name=WebPilot AI",
    "-c",
    "user.email=bot@webpilot.local",
    "commit",
    "-m",
    options.title
  ]);

  const { stdout: remoteUrl } = await execFileAsync("git", ["-C", options.repoCleanDir, "remote", "get-url", "origin"]);
  if (remoteUrl.trim()) {
    await execFileAsync("git", ["-C", options.repoCleanDir, "push", "-u", "origin", branchName]);
  }

  return {
    branchName,
    prUrl: `local-git://${branchName}`,
    prNumber: null
  };
}
