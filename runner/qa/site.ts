import { BrowserContext, Page } from "playwright";
import { isHostAllowed, QaConfig } from "../config.js";
import { z } from "zod";
import { SiteSchema, Discovery } from "../types.js";

export type Site = z.infer<typeof SiteSchema>;

export interface TargetSite {
  parentPid: number;
  site?: Site;
  /** Base URL of the selected site's frontend, without a trailing slash. */
  frontendBase: string;
}

function normalized(value: string, relativeTo: string): URL | null {
  try {
    const u = new URL(value, relativeTo.replace(/\/+$/, "") + "/");
    u.pathname = u.pathname.replace(/\/+$/, "") || "/";
    u.search = "";
    u.hash = "";
    return u;
  } catch {
    return null;
  }
}

/** Site whose base URL best matches the given URL (longest matching path). */
export function matchSiteByUrl(sites: Site[], url: string, baseUrl: string): Site | undefined {
  const target = normalized(url, baseUrl);
  if (!target) return undefined;
  let best: Site | undefined;
  let bestLength = -1;
  for (const s of sites) {
    if (s.rootPageId <= 0 || !s.base) continue;
    const u = normalized(s.base, baseUrl);
    if (!u || u.host.toLowerCase() !== target.host.toLowerCase()) continue;
    const p = u.pathname === "/" ? "" : u.pathname;
    const t = target.pathname === "/" ? "" : target.pathname;
    if (t === p || t.startsWith(p + "/")) {
      if (p.length > bestLength) {
        best = s;
        bestLength = p.length;
      }
    }
  }
  return best;
}

export function frontendBaseForSite(config: QaConfig, site?: Site, sites: Site[] = []): string {
  if (!site || !site.base) return config.baseUrl;
  const base = new URL(config.baseUrl);
  const u = normalized(site.base, config.baseUrl);
  if (!u) return config.baseUrl;
  let origin = base.origin;
  // Sites on different local domains: use the selected domain when the discovered
  // sites correspond to this environment (another site uses QA_BASE_URL's host).
  if (/^https?:\/\//i.test(site.base) && u.host !== base.host && isHostAllowed(u.href, config.allowedHosts)) {
    const environmentMatches = sites.some((other) => {
      const o = other.base ? normalized(other.base, config.baseUrl) : null;
      return /^https?:\/\//i.test(other.base) && o?.host === base.host;
    });
    if (environmentMatches) origin = u.origin;
  }
  const path = u.pathname === "/" ? "" : u.pathname;
  return origin + path;
}

export function joinUrl(base: string, path: string): string {
  return base.replace(/\/+$/, "") + (path === "/" ? "/" : path.startsWith("/") ? path : "/" + path);
}

export function selectTargetSite(config: QaConfig, discovery?: Pick<Discovery, "sites" | "source">): TargetSite {
  const sites = (discovery?.sites ?? []).filter((s) => Number.isInteger(s.rootPageId) && s.rootPageId > 0);
  const parentRaw = config.parentPid ?? process.env.QA_PARENT_PID ?? "";
  const siteRaw = (config.site ?? process.env.QA_SITE ?? "").trim();

  let site: Site | undefined;
  if (siteRaw) {
    site = sites.find((s) => s.identifier === siteRaw);
    if (!site) {
      const wanted = /^(https?:\/\/|\/)/i.test(siteRaw) ? normalized(siteRaw, config.baseUrl) : null;
      if (wanted) {
        site = sites.find((s) => {
          const u = normalized(s.base, config.baseUrl);
          return !!u && u.host === wanted.host && u.pathname === wanted.pathname;
        });
      }
    }
    if (!site) {
      throw new Error(
        'QA_SITE "' + siteRaw + '" was not found. Available sites: ' +
        (sites.map((s) => s.identifier + " (" + s.base + ", root page " + s.rootPageId + ")").join(", ") || "none"),
      );
    }
  }

  if (String(parentRaw).trim() !== "") {
    const raw = String(parentRaw).trim();
    if (!/^\d+$/.test(raw) || Number(raw) <= 0) {
      throw new Error('QA_PARENT_PID must be a positive page UID, got "' + raw + '".');
    }
    const parentPid = Number(raw);
    if (!site) {
      site = sites.find((s) => s.rootPageId === parentPid)
        ?? (discovery?.source === "ui-fallback" ? matchSiteByUrl(sites, config.baseUrl, config.baseUrl) : undefined)
        ?? sites[0];
    }
    return { parentPid, site, frontendBase: frontendBaseForSite(config, site, sites) };
  }

  if (!site && discovery?.source === "ui-fallback") {
    site = matchSiteByUrl(sites, config.baseUrl, config.baseUrl);
  }
  site ??= sites[0];
  if (!site) {
    throw new Error("Could not determine a TYPO3 site for the QA data. Set QA_PARENT_PID to a page inside a site, or run discovery again.");
  }
  return { parentPid: site.rootPageId, site, frontendBase: frontendBaseForSite(config, site, sites) };
}

/** Read configured sites from the backend Sites > Setup module (UI fallback). */
export async function readSitesFromBackend(page: Page): Promise<Site[]> {
  const context: BrowserContext = page.context();
  const nav = page.locator('a[data-modulemenu-identifier="site_configuration"]').first();
  if (await nav.count()) {
    const href = await nav.getAttribute("href");
    if (href) {
      try {
        const response = await context.request.get(new URL(href, page.url()).href);
        if (response.ok()) {
          const html = await response.text();
          const sites = await page.evaluate((source) => {
            const doc = new DOMParser().parseFromString(source, "text/html");
            const out: Array<{ identifier: string; base: string; rootPageId: number; languages: [] }> = [];
            for (const box of Array.from(doc.querySelectorAll(".module-body .card, .module-body tr"))) {
              const marker = box.querySelector('[data-contextmenu-table="pages"][data-contextmenu-uid]');
              const code = box.querySelector(".card-subtitle code, code");
              if (!marker || !code) continue;
              const rootPageId = Number(marker.getAttribute("data-contextmenu-uid"));
              const identifier = (code.textContent ?? "").trim();
              if (!rootPageId || !identifier || out.some((s) => s.identifier === identifier)) continue;
              let base = "";
              if (box.matches(".card")) {
                const item = Array.from(box.querySelectorAll(".list-group-item"))[0];
                const link = item?.querySelector("a[href]");
                base = link?.getAttribute("href") ?? (item?.querySelector("div > div:last-child")?.textContent ?? "").trim();
              } else {
                const cells = Array.from(box.querySelectorAll(":scope > td"));
                const cell = cells[4];
                base = (cell?.querySelector("a[href]")?.getAttribute("href") ?? cell?.textContent ?? "").trim();
              }
              out.push({ identifier, base, rootPageId, languages: [] });
            }
            return out;
          }, html);
          if (sites.length) return sites;
        }
      } catch {
        // The site module may not be available to this user.
      }
    }
  }

  // Editors may not have access to Sites > Setup. Read site roots from the page tree.
  try {
    const pageModule = page.locator('a[data-modulemenu-identifier="web_layout"]').first();
    let tree: Array<{ identifier: string; name?: string; icon?: string }> = [];
    const readTree = async () => {
      const urls = await page.evaluate(() => performance.getEntriesByType("resource").map((e) => e.name));
      return urls.find((u) => u.includes("/ajax/page/tree/fetchData?")) ?? "";
    };
    let url = await readTree();
    if (!url && await pageModule.count()) {
      const responsePromise = page.waitForResponse((r) => r.url().includes("/ajax/page/tree/fetchData?"), { timeout: 5000 }).catch(() => null);
      await pageModule.click({ force: true }).catch(() => {});
      const response = await responsePromise;
      if (response) url = response.url();
      if (!url) url = await readTree();
    }
    if (url) {
      const res = await context.request.get(url);
      const json = await res.json();
      if (Array.isArray(json)) tree = json;
    }
    const roots = tree.filter((n) => Number(n.identifier) > 0 && /page-domain|siteroot|site-root/.test(n.icon ?? ""));
    const sites: Site[] = roots.map((n) => ({ identifier: "page-" + n.identifier, base: "", rootPageId: Number(n.identifier), languages: [] }));

    // Match the frontend home page title to a site root, so UI fallback follows QA_BASE_URL.
    const frontend = await context.request.get(new URL("/", page.url()).href).catch(() => null);
    if (frontend?.ok()) {
      const html = await frontend.text();
      const title = (html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? "").trim();
      const matches = roots.filter((n) => title && n.name === title);
      if (matches.length === 1) {
        const selected = sites.find((site) => site.rootPageId === Number(matches[0].identifier));
        if (selected) selected.base = new URL("/", page.url()).href;
      }
    }
    return sites;
  } catch {
    return [];
  }
}
