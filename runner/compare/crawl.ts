import { Page } from "playwright";
import { basicAuthHeaders } from "../http-auth.js";

export async function discoverSlugs(page: Page, baseUrl: string, maxPages = 15): Promise<string[]> {
  const origin = new URL(baseUrl).origin;
  const slugs = new Set<string>(["/"]);

  // 1. Try sitemap.xml first (read-only)
  try {
    const resp = await page.request.get(`${baseUrl}/sitemap.xml`, { timeout: 5000, headers: basicAuthHeaders(`${baseUrl}/sitemap.xml`) });
    if (resp.ok()) {
      const xml = await resp.text();
      const locMatches = xml.matchAll(/<loc>([^<]+)<\/loc>/gi);
      for (const m of locMatches) {
        try {
          const u = new URL(m[1].trim());
          if (u.origin === origin && !u.pathname.startsWith("/typo3")) {
            slugs.add(u.pathname || "/");
          }
        } catch {
          // ignore malformed URL
        }
        if (slugs.size >= maxPages) break;
      }
    }
  } catch {
    // sitemap not available; fall back to internal link crawl
  }

  // 2. Crawl internal links from homepage (BFS up to maxPages)
  const queue = Array.from(slugs);
  const visited = new Set<string>();

  while (queue.length > 0 && slugs.size < maxPages) {
    const slug = queue.shift()!;
    if (visited.has(slug)) continue;
    visited.add(slug);

    try {
      await page.goto(`${baseUrl}${slug}`, { waitUntil: "networkidle", timeout: 15000 });
      const hrefs = await page.evaluate(() =>
        Array.from(document.querySelectorAll("a[href]")).map((a) => a.getAttribute("href") ?? ""),
      );
      for (const rawHref of hrefs) {
        if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("mailto:") || rawHref.startsWith("tel:")) {
          continue;
        }
        try {
          const u = new URL(rawHref, baseUrl);
          if (u.origin !== origin) continue;
          if (u.pathname.startsWith("/typo3") || /\.(pdf|jpg|jpeg|png|gif|svg|css|js|xml|zip)$/i.test(u.pathname)) {
            continue;
          }
          const normalized = u.pathname === "" ? "/" : u.pathname.replace(/\/+$/, "") || "/";
          if (!slugs.has(normalized) && slugs.size < maxPages) {
            slugs.add(normalized);
            queue.push(normalized);
          }
        } catch {
          // ignore
        }
      }
    } catch {
      // ignore unreachable link during crawl
    }
  }

  return Array.from(slugs);
}
