import { describe, expect, it } from "vitest";
import { crawlDomainFrontendProfile } from "../crawl.js";

describe("domain-crawler", () => {
  it("builds a frontend profile from a public page (mocked fetch)", async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/robots.txt")) {
        return new Response("User-agent: *\nAllow: /\n", { status: 200 });
      }
      if (url.endsWith("/sitemap.xml")) {
        return new Response("<urlset><url><loc>https://example.com/about</loc></url></urlset>", {
          status: 200
        });
      }
      return new Response(
        `<!doctype html><html><head><title>Demo</title></head><body><h1>Hello</h1><img src="/logo.png" /></body></html>`,
        { status: 200, headers: { "x-powered-by": "Next.js" } }
      );
    }) as typeof fetch;

    try {
      const profile = await crawlDomainFrontendProfile("https://example.com");
      expect(profile.mode).toBe("domain_only_best_effort");
      expect(profile.pages[0]?.title).toBe("Demo");
      expect(profile.pages[0]?.textSamples).toContain("Hello");
      expect(profile.sitemapUrls).toContain("https://example.com/about");
      expect(profile.disclaimer).toMatch(/best-effort/i);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
