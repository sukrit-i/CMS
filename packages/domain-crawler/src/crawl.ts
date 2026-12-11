export interface FrontendProfile {
  mode: "domain_only_best_effort";
  domain: string;
  fetchedAt: string;
  pages: Array<{
    url: string;
    title: string | null;
    textSamples: string[];
    imageUrls: string[];
  }>;
  headers: Record<string, string>;
  robotsTxt: string | null;
  sitemapUrls: string[];
  frameworkHints: string[];
  disclaimer: string;
}

function extractTitle(html: string): string | null {
  const m = html.match(/<title[^>]*>([^<]*)<\/title>/i);
  return m?.[1]?.trim() || null;
}

function extractTexts(html: string): string[] {
  const texts: string[] = [];
  const re = /<(h1|h2|h3|p|button|a)[^>]*>([^<]{2,120})<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    const value = match[2]?.trim();
    if (value) texts.push(value);
    if (texts.length >= 20) break;
  }
  return texts;
}

function extractImages(html: string): string[] {
  const urls: string[] = [];
  const re = /<img[^>]+src=["']([^"']+)["']/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(html)) !== null) {
    if (match[1]) urls.push(match[1]);
    if (urls.length >= 20) break;
  }
  return urls;
}

function frameworkHintsFromHtml(html: string, headers: Record<string, string>): string[] {
  const hints: string[] = [];
  if (/__NEXT_DATA__|\/_next\//i.test(html)) hints.push("nextjs");
  if (/data-reactroot|react/i.test(html)) hints.push("react");
  if (/vite|@vite/i.test(html)) hints.push("vite");
  if (/astro/i.test(html)) hints.push("astro");
  const powered = headers["x-powered-by"] ?? headers["X-Powered-By"];
  if (powered) hints.push(`header:${powered}`);
  return [...new Set(hints)];
}

/**
 * Best-effort domain crawler (no login bypass). Uses fetch only — Playwright can replace this later.
 * Never claims to recover server-side source.
 */
export async function crawlDomainFrontendProfile(domainInput: string): Promise<FrontendProfile> {
  const domain = domainInput.replace(/\/$/, "");
  const origin = domain.startsWith("http") ? domain : `https://${domain}`;
  const disclaimer =
    "Domain-only mode is best-effort. It captures rendered/public frontend signals only — not the original codebase, database, or private APIs. Provide a GitHub repo for full WebPilot editing.";

  const pageRes = await fetch(origin, { redirect: "follow" });
  const html = await pageRes.text();
  const headers: Record<string, string> = {};
  pageRes.headers.forEach((value, key) => {
    headers[key] = value;
  });

  let robotsTxt: string | null = null;
  try {
    const robotsRes = await fetch(new URL("/robots.txt", origin));
    if (robotsRes.ok) robotsTxt = await robotsRes.text();
  } catch {
    robotsTxt = null;
  }

  const sitemapUrls: string[] = [];
  try {
    const smRes = await fetch(new URL("/sitemap.xml", origin));
    if (smRes.ok) {
      const sm = await smRes.text();
      const locRe = /<loc>([^<]+)<\/loc>/gi;
      let m: RegExpExecArray | null;
      while ((m = locRe.exec(sm)) !== null) {
        if (m[1]) sitemapUrls.push(m[1]);
        if (sitemapUrls.length >= 50) break;
      }
    }
  } catch {
    // ignore
  }

  return {
    mode: "domain_only_best_effort",
    domain: origin,
    fetchedAt: new Date().toISOString(),
    pages: [
      {
        url: origin,
        title: extractTitle(html),
        textSamples: extractTexts(html),
        imageUrls: extractImages(html)
      }
    ],
    headers,
    robotsTxt,
    sitemapUrls,
    frameworkHints: frameworkHintsFromHtml(html, headers),
    disclaimer
  };
}
