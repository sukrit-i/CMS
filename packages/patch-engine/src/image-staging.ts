import { createHash } from "node:crypto";
import path from "node:path";
import { normalizeRepoRelativePath } from "@webpilot/wpr-schema";

const ALLOWED_IMAGE_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".avif"]);

export interface StagedImagePlan {
  targetRepoAssetPath: string;
  srcForPage: string;
  filename: string;
}

export function computeStagedImageTarget(options: {
  frontendDir: string;
  pageFilePath: string;
  originalFilename: string;
  buffer: Buffer;
}): StagedImagePlan {
  const ext = path.extname(options.originalFilename).toLowerCase();
  if (!ALLOWED_IMAGE_EXTS.has(ext)) {
    throw new Error(`Unsupported image extension "${ext}". Allowed: ${Array.from(ALLOWED_IMAGE_EXTS).join(", ")}`);
  }

  const baseName = path
    .basename(options.originalFilename, ext)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40) || "image";

  const hash = createHash("sha256").update(options.buffer).digest("hex").slice(0, 8);
  const filename = `${baseName}-${hash}${ext}`;

  const cleanFrontend = normalizeRepoRelativePath(options.frontendDir);
  const targetRepoAssetPath = normalizeRepoRelativePath(
    cleanFrontend === "." ? `webpilot-assets/${filename}` : `${cleanFrontend}/webpilot-assets/${filename}`
  );

  const pageDir = path.posix.dirname(normalizeRepoRelativePath(options.pageFilePath));
  const relSrc = path.posix.relative(pageDir === "." ? "" : pageDir, targetRepoAssetPath);

  return {
    targetRepoAssetPath,
    srcForPage: relSrc.startsWith(".") ? relSrc : `./${relSrc}`,
    filename
  };
}
