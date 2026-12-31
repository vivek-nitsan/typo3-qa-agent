import { BrowserContext, Page } from "playwright";
import { basicAuthHeaders } from "../http-auth.js";

/** Check internal links on the page with read-only GET requests (max 25). */
export async function findBrokenLinks(page: Page, pageUrl: string): Promise<string[]> {
  const broken: string[] = [];
  try {
    const origin = new URL(pageUrl).origin;
    const hrefs = await page.evaluate(() =>
      Array.from(document.querySelectorAll("a[href]")).map((a) => (a as HTMLAnchorElement).href),
    );
    const links = Array.from(new Set(hrefs.filter((h) => h.startsWith(origin) && !h.includes("/typo3")))).slice(0, 25);
    for (const link of links) {
      try {
        const res = await page.request.get(link, { timeout: 8000, maxRedirects: 5, headers: basicAuthHeaders(link) });
        if (res.status() >= 400) broken.push(res.status() + " " + link);
      } catch {
        broken.push("unreachable " + link);
      }
    }
  } catch {
    // page closed or no links
  }
  return broken;
}

/** Read-only guard: abort form submissions and other writes (POST, PUT, PATCH, DELETE). */
export async function blockWrites(context: BrowserContext, blocked: string[]): Promise<void> {
  await context.route("**/*", async (route) => {
    const req = route.request();
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method())) {
      blocked.push(req.method() + " " + req.url());
      await route.abort();
      return;
    }
    await route.fallback();
  });
}

/** Main content text, falling back to the body text. */
export async function mainText(page: Page): Promise<string> {
  const main = page.locator("main, [role=main], #content, .content").first();
  if ((await main.count().catch(() => 0)) > 0) {
    const text = await main.innerText({ timeout: 2000 }).catch(() => "");
    if (text.trim()) return text;
  }
  return page.locator("body").innerText().catch(() => "");
}
