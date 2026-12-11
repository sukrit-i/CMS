import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import type { DatabaseSync as DatabaseSyncType } from "node:sqlite";
import type { WebsiteProjectRepresentation, WprPatchOperation } from "@webpilot/wpr-schema";

const require = createRequire(import.meta.url);
const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");

export interface ProjectRecord {
  id: string;
  name: string;
  repoSource: string;
  owner: string | null;
  repo: string | null;
  branch: string;
  frontendDir: string | null;
  installDir: string | null;
  commitSha: string | null;
  wpr: WebsiteProjectRepresentation | null;
  createdAt: string;
}

export interface PublishRecord {
  id: string;
  projectId: string;
  branchName: string;
  prUrl: string;
  prNumber: number | null;
  remappedCount: number;
  summary: string;
  createdAt: string;
}

export class AppDatabase {
  private readonly db: DatabaseSyncType;

  constructor(dbPath: string) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    this.db = new DatabaseSync(dbPath);
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS projects (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        repo_source TEXT NOT NULL,
        owner TEXT,
        repo TEXT,
        branch TEXT NOT NULL,
        frontend_dir TEXT,
        install_dir TEXT,
        commit_sha TEXT,
        wpr_json TEXT,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS draft_ops (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        element_id TEXT NOT NULL,
        op_json TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(project_id, element_id)
      );

      CREATE TABLE IF NOT EXISTS publish_jobs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        branch_name TEXT NOT NULL,
        pr_url TEXT NOT NULL,
        pr_number INTEGER,
        remapped_count INTEGER NOT NULL DEFAULT 0,
        summary TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
    `);
  }

  upsertProject(project: ProjectRecord): void {
    const stmt = this.db.prepare(`
      INSERT INTO projects (
        id, name, repo_source, owner, repo, branch, frontend_dir, install_dir, commit_sha, wpr_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        branch = excluded.branch,
        frontend_dir = excluded.frontend_dir,
        install_dir = excluded.install_dir,
        commit_sha = excluded.commit_sha,
        wpr_json = excluded.wpr_json
    `);
    stmt.run(
      project.id,
      project.name,
      project.repoSource,
      project.owner,
      project.repo,
      project.branch,
      project.frontendDir,
      project.installDir,
      project.commitSha,
      project.wpr ? JSON.stringify(project.wpr) : null,
      project.createdAt
    );
  }

  getProject(id: string): ProjectRecord | null {
    const row = this.db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return {
      id: String(row["id"]),
      name: String(row["name"]),
      repoSource: String(row["repo_source"]),
      owner: row["owner"] ? String(row["owner"]) : null,
      repo: row["repo"] ? String(row["repo"]) : null,
      branch: String(row["branch"]),
      frontendDir: row["frontend_dir"] ? String(row["frontend_dir"]) : null,
      installDir: row["install_dir"] ? String(row["install_dir"]) : null,
      commitSha: row["commit_sha"] ? String(row["commit_sha"]) : null,
      wpr: row["wpr_json"] ? (JSON.parse(String(row["wpr_json"])) as WebsiteProjectRepresentation) : null,
      createdAt: String(row["created_at"])
    };
  }

  listProjects(): ProjectRecord[] {
    const rows = this.db.prepare(`SELECT id FROM projects ORDER BY created_at DESC`).all() as Array<{ id: string }>;
    return rows.map((r) => this.getProject(r.id)).filter((p): p is ProjectRecord => p !== null);
  }

  upsertDraftOp(projectId: string, op: WprPatchOperation): void {
    const stmt = this.db.prepare(`
      INSERT INTO draft_ops (id, project_id, element_id, op_json, updated_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(project_id, element_id) DO UPDATE SET
        id = excluded.id,
        op_json = excluded.op_json,
        updated_at = excluded.updated_at
    `);
    stmt.run(op.opId, projectId, op.elementId, JSON.stringify(op), new Date().toISOString());
  }

  listDraftOps(projectId: string): WprPatchOperation[] {
    const rows = this.db
      .prepare(`SELECT op_json FROM draft_ops WHERE project_id = ? ORDER BY updated_at ASC`)
      .all(projectId) as Array<{ op_json: string }>;
    return rows.map((r) => JSON.parse(r.op_json) as WprPatchOperation);
  }

  clearDraftOps(projectId: string): void {
    this.db.prepare(`DELETE FROM draft_ops WHERE project_id = ?`).run(projectId);
  }

  recordPublishJob(job: PublishRecord): void {
    this.db
      .prepare(
        `INSERT INTO publish_jobs (id, project_id, branch_name, pr_url, pr_number, remapped_count, summary, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        job.id,
        job.projectId,
        job.branchName,
        job.prUrl,
        job.prNumber,
        job.remappedCount,
        job.summary,
        job.createdAt
      );
  }

  listPublishJobs(projectId: string): PublishRecord[] {
    const rows = this.db
      .prepare(`SELECT * FROM publish_jobs WHERE project_id = ? ORDER BY created_at DESC`)
      .all(projectId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      id: String(r["id"]),
      projectId: String(r["project_id"]),
      branchName: String(r["branch_name"]),
      prUrl: String(r["pr_url"]),
      prNumber: r["pr_number"] !== null ? Number(r["pr_number"]) : null,
      remappedCount: Number(r["remapped_count"]),
      summary: String(r["summary"]),
      createdAt: String(r["created_at"])
    }));
  }

  close(): void {
    this.db.close();
  }
}
