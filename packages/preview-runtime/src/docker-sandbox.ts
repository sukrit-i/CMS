import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createServer } from "node:http";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const httpProxy = require("http-proxy") as typeof import("http-proxy");

export interface DockerSandboxOptions {
  projectId: string;
  repoPreviewDir: string;
  installDir: string;
  frontendDir: string;
  packageManager: "pnpm" | "npm" | "yarn";
  packageName: string | null;
  allowedEditorOrigin: string;
  envFileContent?: string;
  /** Prefer gVisor when the daemon supports it. */
  preferRunsc?: boolean;
  cpuLimit?: string;
  memoryLimit?: string;
  idleSleepMs?: number;
  registryProxyUrl?: string;
}

export interface DockerSandboxHandle {
  containerName: string;
  origin: string;
  port: number;
  stop: () => Promise<void>;
}

function buildInstallCommand(packageManager: "pnpm" | "npm" | "yarn"): string {
  if (packageManager === "pnpm") return "pnpm install --frozen-lockfile";
  if (packageManager === "yarn") return "yarn install --frozen-lockfile";
  return "npm ci";
}

function buildDevCommand(
  packageManager: "pnpm" | "npm" | "yarn",
  packageName: string | null,
  frontendDir: string,
  installDir: string
): string {
  const relativeFrontend =
    frontendDir === installDir || installDir === "."
      ? "."
      : path.posix.relative(installDir, frontendDir) || ".";

  if (packageManager === "pnpm" && packageName) {
    return `pnpm --filter ${JSON.stringify(packageName)} dev --host 0.0.0.0 --port 5173`;
  }
  if (packageManager === "pnpm") {
    return `pnpm --dir ${JSON.stringify(relativeFrontend)} dev --host 0.0.0.0 --port 5173`;
  }
  if (packageManager === "yarn") {
    return `yarn --cwd ${JSON.stringify(relativeFrontend)} dev --host 0.0.0.0 --port 5173`;
  }
  return `npm --prefix ${JSON.stringify(relativeFrontend)} run dev -- --host 0.0.0.0 --port 5173`;
}

async function runDocker(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("docker", args, { windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.on("error", (err) => {
      resolve({ code: 1, stdout, stderr: String(err) });
    });
  });
}

export async function detectRunscAvailable(): Promise<boolean> {
  const result = await runDocker(["info", "--format", "{{json .Runtimes}}"]);
  if (result.code !== 0) return false;
  return /runsc/i.test(result.stdout);
}

/**
 * Starts an isolated preview container. Installs dependencies **inside** the container only.
 * Falls back with a clear error when Docker is unavailable (tests can mock this module).
 */
export class LocalDockerSandboxProvider {
  private readonly containers = new Map<string, { name: string; proxy: { close: () => void } }>();

  async start(options: DockerSandboxOptions): Promise<DockerSandboxHandle> {
    const existing = this.containers.get(options.projectId);
    if (existing) {
      await this.stop(options.projectId);
    }

    const useRunsc = options.preferRunsc !== false && (await detectRunscAvailable());
    const containerName = `webpilot-preview-${options.projectId}`.replace(/[^a-zA-Z0-9_.-]/g, "-");
    const absPreview = path.resolve(options.repoPreviewDir);
    const absInstall = path.resolve(options.repoPreviewDir, options.installDir === "." ? "" : options.installDir);

    if (options.envFileContent) {
      fs.writeFileSync(path.join(absInstall, ".env.local"), options.envFileContent, "utf8");
    }

    const installCmd = buildInstallCommand(options.packageManager);
    const devCmd = buildDevCommand(
      options.packageManager,
      options.packageName,
      options.frontendDir,
      options.installDir
    );

    const dockerArgs = [
      "run",
      "-d",
      "--name",
      containerName,
      "--rm",
      ...(useRunsc ? ["--runtime=runsc"] : []),
      `--cpus=${options.cpuLimit ?? "1.0"}`,
      `--memory=${options.memoryLimit ?? "1g"}`,
      "-e",
      "CHOKIDAR_USEPOLLING=true",
      "-e",
      "WATCHPACK_POLLING=true",
      "-e",
      "Vite_SERVER_WATCH_USE_POLLING=true",
      ...(options.registryProxyUrl
        ? ["-e", `HTTP_PROXY=${options.registryProxyUrl}`, "-e", `HTTPS_PROXY=${options.registryProxyUrl}`]
        : []),
      "-v",
      `${absPreview}:/workspace:rw`,
      "-w",
      `/workspace/${options.installDir === "." ? "" : options.installDir}`.replace(/\/$/, "") || "/workspace",
      "-p",
      "0:5173",
      "webpilot-preview-sandbox:local",
      "bash",
      "-lc",
      `${installCmd} && ${devCmd}`
    ];

    const started = await runDocker(dockerArgs);
    if (started.code !== 0) {
      throw new Error(
        `Failed to start Docker preview sandbox for project ${options.projectId}. ` +
          `Ensure Docker is running and image webpilot-preview-sandbox:local is built. ` +
          `stderr: ${started.stderr || started.stdout}`
      );
    }

    const portProbe = await runDocker(["port", containerName, "5173"]);
    const match = portProbe.stdout.match(/:(\d+)\s*$/m);
    const containerHostPort = match ? Number(match[1]) : 5173;

    // Separate-origin Preview Proxy with CORS / frame-ancestors locked to the editor origin.
    const proxy = httpProxy.createProxyServer({
      target: `http://127.0.0.1:${containerHostPort}`,
      ws: true,
      changeOrigin: true
    });

    const server = createServer((req, res) => {
      res.setHeader("Access-Control-Allow-Origin", options.allowedEditorOrigin);
      res.setHeader("Content-Security-Policy", `frame-ancestors ${options.allowedEditorOrigin}`);
      res.setHeader("Cache-Control", "no-store");
      proxy.web(req, res);
    });

    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => resolve());
    });

    const address = server.address();
    if (!address || typeof address === "string") {
      server.close();
      throw new Error("Failed to bind preview proxy");
    }

    server.on("upgrade", (req, socket, head) => {
      proxy.ws(req, socket, head);
    });

    this.containers.set(options.projectId, {
      name: containerName,
      proxy: {
        close: () => {
          server.close();
          proxy.close();
        }
      }
    });

    return {
      containerName,
      origin: `http://127.0.0.1:${address.port}`,
      port: address.port,
      stop: async () => this.stop(options.projectId)
    };
  }

  async stop(projectId: string): Promise<void> {
    const entry = this.containers.get(projectId);
    if (!entry) return;
    entry.proxy.close();
    await runDocker(["rm", "-f", entry.name]);
    this.containers.delete(projectId);
  }

  async stopAll(): Promise<void> {
    for (const projectId of [...this.containers.keys()]) {
      await this.stop(projectId);
    }
  }
}

export function buildVitePollingSnippet(): string {
  return `
// Injected by WebPilot for reliable HMR under bind mounts / gVisor
if (typeof process !== "undefined") {
  process.env.CHOKIDAR_USEPOLLING = "true";
  process.env.WATCHPACK_POLLING = "true";
}
`;
}
