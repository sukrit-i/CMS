import path from "node:path";
import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { AppDatabase } from "./db.js";
import { PreviewManager } from "./services/preview-manager.js";
import { registerProjectRoutes } from "./routes/projects.js";

export interface BuildAppOptions {
  dataDir?: string;
  allowedEditorOrigin?: string;
}

export async function buildApp(options: BuildAppOptions = {}) {
  const dataDir = options.dataDir ?? path.resolve(process.cwd(), ".webpilot-data");
  const allowedEditorOrigin = options.allowedEditorOrigin ?? process.env["EDITOR_ORIGIN"] ?? "http://localhost:3000";

  const app = Fastify({ logger: false });
  await app.register(cors, { origin: allowedEditorOrigin });
  await app.register(multipart, { limits: { fileSize: 10 * 1024 * 1024 } });

  const db = new AppDatabase(path.join(dataDir, "webpilot.db"));
  const previewManager = new PreviewManager();
  const sessionTokens = new Map<string, string>();

  app.get("/health", async () => ({ ok: true }));

  app.setErrorHandler((error, _request, reply) => {
    const err = error as Error & { statusCode?: number; validation?: unknown };
    const statusCode = err.statusCode && err.statusCode >= 400 ? err.statusCode : 500;
    const message = err.message || "Internal Server Error";
    // Surface git/clone/zod failures to the Studio instead of a blank 500.
    if (statusCode >= 500) {
      app.log.error(err);
    }
    return reply.status(statusCode >= 400 ? statusCode : 500).send({
      error: message,
      name: err.name
    });
  });

  registerProjectRoutes(app, {
    db,
    previewManager,
    dataDir,
    allowedEditorOrigin,
    sessionTokens
  });

  app.addHook("onClose", async () => {
    await previewManager.stopAll();
    db.close();
  });

  return app;
}
