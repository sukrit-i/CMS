import { defineConfig } from "vitest/config";
import path from "node:path";
import { fileURLToPath } from "node:url";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@webpilot/wpr-schema": path.resolve(rootDir, "packages/wpr-schema/src/index.ts"),
      "@webpilot/analysis-engine": path.resolve(rootDir, "packages/analysis-engine/src/index.ts"),
      "@webpilot/preview-runtime": path.resolve(rootDir, "packages/preview-runtime/src/index.ts"),
      "@webpilot/patch-engine": path.resolve(rootDir, "packages/patch-engine/src/index.ts"),
      "@webpilot/ai-assistant": path.resolve(rootDir, "packages/ai-assistant/src/index.ts"),
      "@webpilot/domain-crawler": path.resolve(rootDir, "packages/domain-crawler/src/index.ts")
    }
  },
  test: {
    include: ["packages/*/src/**/*.test.ts", "apps/*/src/**/*.test.ts"]
  }
});
