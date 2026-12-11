import { describe, expect, it } from "vitest";
import { buildVitePollingSnippet, detectRunscAvailable } from "../docker-sandbox.js";

describe("docker-sandbox helpers", () => {
  it("emits polling snippet for HMR under bind mounts", () => {
    const snippet = buildVitePollingSnippet();
    expect(snippet).toContain("CHOKIDAR_USEPOLLING");
    expect(snippet).toContain("WATCHPACK_POLLING");
  });

  it("detectRunscAvailable returns a boolean without throwing", async () => {
    const available = await detectRunscAvailable();
    expect(typeof available).toBe("boolean");
  });
});
