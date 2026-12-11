import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { getInspectorClientScript } from "./inspector-client.js";

const MIME_TYPES = new Map<string, string>([
  [".html", "text/html; charset=utf-8"],
  [".htm", "text/html; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".js", "application/javascript; charset=utf-8"],
  [".mjs", "application/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".png", "image/png"],
  [".jpg", "image/jpeg"],
  [".jpeg", "image/jpeg"],
  [".webp", "image/webp"],
  [".gif", "image/gif"],
  [".svg", "image/svg+xml"],
  [".avif", "image/avif"],
  [".ico", "image/x-icon"],
  [".woff2", "font/woff2"],
  [".woff", "font/woff"],
  [".ttf", "font/ttf"]
]);

export interface StartStaticPreviewServerOptions {
  repoPreviewDir: string;
  frontendDir: string;
  allowedEditorOrigin: string;
  uploadsDir?: string;
  host?: string;
  port?: number;
}

export interface StaticPreviewServerHandle {
  origin: string;
  port: number;
  stop: () => Promise<void>;
}

function resolveSafeFile(baseDir: string, requestPath: string): string | null {
  const cleanPath = decodeURIComponent(requestPath.split("?")[0] ?? "/");
  const normalized = path.posix.normalize(cleanPath).replace(/^(\.\.(\/|\\|$))+/, "");
  const relative = normalized.replace(/^\/+/, "");

  const candidates = relative === ""
    ? ["index.html"]
    : [relative, `${relative}.html`, path.posix.join(relative, "index.html")];

  const resolvedBase = path.resolve(baseDir);
  for (const cand of candidates) {
    const absTarget = path.resolve(resolvedBase, cand);
    if (absTarget !== resolvedBase && !absTarget.startsWith(`${resolvedBase}${path.sep}`)) {
      continue;
    }
    if (fs.existsSync(absTarget) && fs.statSync(absTarget).isFile()) {
      return absTarget;
    }
  }
  return null;
}

/**
 * Serves `repo-preview/` on an isolated origin (`127.0.0.1:<port>`) distinct from the
 * editor origin (`localhost:3000`), preventing preview JS from accessing editor storage/cookies.
 */
export async function startStaticPreviewServer(
  options: StartStaticPreviewServerOptions
): Promise<StaticPreviewServerHandle> {
  const host = options.host ?? "127.0.0.1";
  const requestedPort = options.port ?? 0;
  const frontendAbs =
    options.frontendDir === "."
      ? path.resolve(options.repoPreviewDir)
      : path.resolve(options.repoPreviewDir, options.frontendDir);
  const inspectorJs = getInspectorClientScript(options.allowedEditorOrigin);

  const server = http.createServer((req, res) => {
    const reqUrl = req.url ?? "/";
    const urlPath = reqUrl.split("?")[0] ?? "/";

    res.setHeader("Content-Security-Policy", `frame-ancestors ${options.allowedEditorOrigin}`);
    res.setHeader("Access-Control-Allow-Origin", options.allowedEditorOrigin);

    if (urlPath === "/__webpilot/inspector.js") {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store"
      });
      res.end(inspectorJs);
      return;
    }

    if (urlPath.startsWith("/__webpilot/uploads/") && options.uploadsDir) {
      const uploadName = path.basename(urlPath.slice("/__webpilot/uploads/".length));
      const absUpload = path.resolve(options.uploadsDir, uploadName);
      if (
        absUpload.startsWith(path.resolve(options.uploadsDir) + path.sep) &&
        fs.existsSync(absUpload) &&
        fs.statSync(absUpload).isFile()
      ) {
        const ext = path.extname(absUpload).toLowerCase();
        res.writeHead(200, {
          "Content-Type": MIME_TYPES.get(ext) ?? "application/octet-stream",
          "Cache-Control": "no-store"
        });
        fs.createReadStream(absUpload).pipe(res);
        return;
      }
    }

    const filePath = resolveSafeFile(frontendAbs, urlPath);
    if (!filePath) {
      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not Found");
      return;
    }

    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME_TYPES.get(ext) ?? "application/octet-stream",
      "Cache-Control": "no-store"
    });
    fs.createReadStream(filePath).pipe(res);
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(requestedPort, host, () => resolve());
  });

  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Failed to bind static preview server");
  }

  return {
    origin: `http://${host}:${addr.port}`,
    port: addr.port,
    stop: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      })
  };
}
