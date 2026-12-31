import { runPhpHelperOrThrow } from "../php-helper.js";
import { newQaContext } from "../http-auth.js";
import { execSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { chromium, Frame, Page } from "playwright";
import { getAdapterForVersion } from "../adapters/index.js";
import { QaConfig, typo3CliCwd } from "../config.js";
import { Discovery } from "../types.js";
import { readSitesFromBackend, selectTargetSite } from "./site.js";
import { logDiscoveryWarnings, parseDiscoveryLenient } from "./discovery-parse.js";

export interface DiscoverOptions {
  config: QaConfig;
  beUserForPerms?: string;
  outFile?: string;
  forceUiFallback?: boolean;
}

export function runTypo3Cli(cliPrefix: string, args: string[]): string {
  if (args[0] && args[0].startsWith("qa:")) {
    return runPhpHelperOrThrow(cliPrefix, args);
  }
  const cmd = `${cliPrefix} ${args.join(" ")}`;
  return execSync(cmd, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
    cwd: typo3CliCwd(),
  });
}

/** Explain common CLI failures and how to fix them. */
export function explainCliFailure(message: string, cliPrefix: string): string {
  const hints: string[] = [];
  if (/could not find a project/i.test(message)) {
    hints.push('DDEV could not find a project in the current directory. Run qa-agent from the DDEV project folder, or set QA_PROJECT_DIR=/path/to/typo3-project in .env.');
  }
  if (/not defined|is not defined|There are no commands defined/i.test(message) && /qa:/.test(message)) {
    hints.push("The PHP helper could not run this TYPO3 command. Check QA_TYPO3_CLI and QA_PROJECT_DIR, or leave QA_TYPO3_CLI empty to use the backend UI.");
  }
  if (/command not found|not recognized/i.test(message) && /ddev/.test(cliPrefix)) {
    hints.push("The ddev binary was not found. Install DDEV or adjust QA_TYPO3_CLI.");
  }
  return hints.length ? message + "\n" + hints.map((h) => "  Hint: " + h).join("\n") : message;
}

const EXCLUDED_UI_TABLES = new Set([
  "pages", "tt_content", "sys_template", "sys_file_collection", "sys_note",
  "be_users", "be_groups", "fe_users", "fe_groups",
]);

type WizardEntry = { ctype: string; label: string; group: string; description: string };

/**
 * Read every content element / plugin offered by the New Content Element wizard.
 * TYPO3 v13/v14 render the wizard with <typo3-backend-new-record-wizard categories="{...}">, which
 * contains all categories and items regardless of the active tab or lazy rendering.
 */
async function readWizardCatalog(page: Page): Promise<WizardEntry[] | null> {
  for (const scope of [page, ...page.frames()]) {
    const raw = await scope
      .evaluate(() => {
        const found: string[] = [];
        const walk = (root: Document | ShadowRoot | Element) => {
          for (const el of Array.from(root.querySelectorAll("*"))) {
            if (el.hasAttribute("categories") && /wizard/i.test(el.tagName)) found.push(el.getAttribute("categories") ?? "");
            if (el.shadowRoot) walk(el.shadowRoot);
          }
        };
        walk(document);
        return found;
      })
      .catch(() => [] as string[]);
    for (const json of raw) {
      try {
        const cats = JSON.parse(json) as Record<string, { identifier?: string; items?: Array<Record<string, unknown>> }>;
        const entries: WizardEntry[] = [];
        for (const [key, cat] of Object.entries(cats ?? {})) {
          const group = String(cat?.identifier ?? key);
          for (const item of cat?.items ?? []) {
            const defaults = (item.defaultValues ?? {}) as Record<string, unknown>;
            const identifier = String(item.identifier ?? "");
            let ctype = typeof defaults.CType === "string" ? defaults.CType : "";
            const listType = typeof defaults.list_type === "string" ? defaults.list_type : "";
            if (!ctype && listType) ctype = "list";
            if (!ctype && identifier.startsWith(group + "_")) ctype = identifier.slice(group.length + 1);
            if (!ctype) ctype = identifier;
            if (!ctype || ctype === "list" && !listType) continue;
            entries.push({
              ctype: ctype === "list" && listType ? listType : ctype,
              label: String(item.label ?? ctype),
              group,
              description: String(item.description ?? ""),
            });
          }
        }
        if (entries.length > 0) return entries;
      } catch {
        // Try the next wizard element.
      }
    }
  }
  return null;
}

async function detectVersionFromBackend(page: Page): Promise<{ version: string; major: number } | null> {
  const candidates = await page
    .evaluate(() => [
      document.querySelector(".topbar-site-version")?.textContent ?? "",
      document.title,
      document.querySelector(".topbar-site")?.getAttribute("title") ?? "",
      document.querySelector('[sitename]')?.getAttribute("sitename") ?? "",
    ])
    .catch(() => [] as string[]);
  for (const text of candidates) {
    const m = text.match(/\b(\d{1,2})\.(\d+)\.(\d+)\b/);
    if (m && Number(m[1]) >= 8 && Number(m[1]) <= 30) {
      return { version: m[0], major: Number(m[1]) };
    }
  }
  return null;
}

/** Page ids that may hold content: the page tree plus the currently opened page. */
async function candidatePageIds(page: Page, frame: Frame | null): Promise<number[]> {
  const ids = new Set<number>();
  const current = frame?.url().match(/[?&]id=(\d+)/);
  if (current) ids.add(Number(current[1]));
  const treeIds = await page
    .evaluate(() => {
      const out: number[] = [];
      const walk = (root: Document | ShadowRoot) => {
        for (const el of Array.from(root.querySelectorAll("[data-id], [data-uid], [data-state-id]"))) {
          const v = el.getAttribute("data-id") ?? el.getAttribute("data-uid") ?? el.getAttribute("data-state-id") ?? "";
          if (/^\d+$/.test(v) && Number(v) > 0) out.push(Number(v));
        }
        for (const el of Array.from(root.querySelectorAll("*"))) if (el.shadowRoot) walk(el.shadowRoot);
      };
      walk(document);
      return out;
    })
    .catch(() => [] as number[]);
  for (const id of treeIds) ids.add(id);
  return Array.from(ids).slice(0, 12);
}

/**
 * Backend UI discovery fallback for cloud agents or staging environments
 * without the companion TYPO3 extension installed.
 * Discovers: TYPO3 version, backend modules, CEs, plugins, and TCA record tables.
 * Anything that cannot be read is listed in "undetected" instead of being reported as empty.
 */
export async function discoverViaUiFallback(config: QaConfig): Promise<Discovery> {
  if (!config.beUser || !config.bePassword) {
    throw new Error("UI fallback discovery requires QA_BE_USER and QA_BE_PASSWORD.");
  }

  const browser = await chromium.launch({ headless: config.headless });
  try {
    const context = await newQaContext(browser, { viewport: { width: 1440, height: 900 }, ignoreHTTPSErrors: true });
    const page = await context.newPage();
    const adapter = getAdapterForVersion(14);
    await adapter.login(page, config.baseUrl, config.beUser, config.bePassword);

    const detected = (await detectVersionFromBackend(page)) ?? (await adapter.detectBackendVersion(page));
    const undetected: string[] = [];
    if (!detected) undetected.push("typo3Version");

    const modules = await page.evaluate(() =>
      Array.from(document.querySelectorAll("[data-modulemenu-identifier]"))
        .map((el) => ({
          identifier: el.getAttribute("data-modulemenu-identifier") ?? "",
          parent: "",
          title: (el.textContent ?? "").trim(),
          path: "",
          standalone: false,
        }))
        .filter((m) => m.identifier !== ""),
    );
    if (modules.length === 0) undetected.push("modules");

    const sites = await readSitesFromBackend(page);
    if (sites.length === 0) undetected.push("sites");
    let targetPid = 0;
    try {
      targetPid = selectTargetSite(config, { sites, source: "ui-fallback" }).parentPid;
    } catch (err) {
      if (config.site || config.parentPid) throw err;
      console.warn("[discover] UI fallback: " + (err instanceof Error ? err.message : String(err)));
    }

    // 1. Content Elements & Plugins from New Content Element Wizard
    const contentElements: Array<Record<string, unknown>> = [];
    const plugins: Array<Record<string, unknown>> = [];
    let wizardFound = false;
    try {
      let frame: Frame | null = targetPid ? await adapter.openPageModule(page, targetPid).catch((err) => {
        console.warn("[discover] " + (err instanceof Error ? err.message.split("\n")[0] : String(err)));
        return null;
      }) : null;
      const discoveredIds = await candidatePageIds(page, frame);
      const pageIds = Array.from(new Set([...(targetPid ? [targetPid] : []), ...discoveredIds])).filter((id) => id > 0).slice(0, 12);
      for (const pid of pageIds) {
        frame = await adapter.openPageModule(page, pid).catch(() => null);
        if (!frame) continue;
        const newBtn = frame.locator(adapter.selectors.newContentButton).first();
        try {
          await newBtn.waitFor({ state: "attached", timeout: 4000 });
        } catch {
          continue; // folder, spacer, or a page without content: try the next page
        }
        await newBtn.click({ timeout: 8000 });
        await page
          .locator("typo3-backend-new-record-wizard, " + adapter.selectors.wizardItem)
          .first()
          .waitFor({ state: "attached", timeout: 15000 })
          .catch(() => {});
        await page.waitForTimeout(500);

        const catalog = await readWizardCatalog(page);
        const seen = new Set<string>();
        const add = (ctype: string, label: string, group: string, description: string) => {
          if (!ctype || seen.has(ctype)) return;
          seen.add(ctype);
          const isPlugin = group === "plugins" || group === "news" || group === "forms" || ctype.startsWith("news_") || ctype.includes("_pi");
          contentElements.push({
            ctype,
            label,
            group,
            description,
            isCustom: !["default", "lists", "menu", "special"].includes(group),
            hasFlexForm: isPlugin,
            // The wizard does not expose TCA fields. Only assume a bodytext field for types known to render one,
            // otherwise frontend checks would look for text the element never shows (e.g. "header").
            fields: [
              { name: "header", label: "Header", type: "input", required: false, eval: [], enableRichtext: false, items: [] },
              ...(["text", "textpic", "textmedia", "bullets", "table"].includes(ctype)
                ? [{ name: "bodytext", label: "Text", type: "text", required: false, eval: [], enableRichtext: true, items: [] }]
                : []),
            ],
          });
          if (isPlugin) {
            plugins.push({ registrationType: "ctype", identifier: ctype, ctype, listType: null, label, flexFormFields: [] });
          }
        };

        if (catalog) {
          for (const e of catalog) add(e.ctype, e.label, e.group, e.description);
        } else {
          // Older markup: click each tab and read the rendered items.
          const collectCurrent = async (group: string) => {
            const items = page.locator(adapter.selectors.wizardItem);
            const count = await items.count();
            for (let i = 0; i < count; i++) {
              const id = (await items.nth(i).getAttribute("data-identifier")) ?? "";
              const label = ((await items.nth(i).textContent()) ?? id).trim().split("\n")[0].trim();
              const ctype = id.startsWith(group + "_") ? id.slice(group.length + 1) : id.includes("_") ? id.slice(id.indexOf("_") + 1) : id;
              add(ctype, label, group, "");
            }
          };
          const tabs = page.locator(adapter.selectors.wizardTab);
          const tabCount = await tabs.count();
          if (tabCount > 0) {
            for (let t = 0; t < tabCount; t++) {
              const group = (await tabs.nth(t).getAttribute("data-identifier")) ?? "default";
              await tabs.nth(t).click().catch(() => {});
              await page.waitForTimeout(300);
              await collectCurrent(group);
            }
          } else {
            await collectCurrent("default");
          }
        }

        await page.keyboard.press("Escape").catch(() => {});
        await page.waitForTimeout(300);
        if (contentElements.length > 0) {
          wizardFound = true;
          break;
        }
      }
    } catch (err) {
      console.warn("[discover] UI fallback could not read the New Content Element wizard: " + (err instanceof Error ? err.message.split("\n")[0] : String(err)));
    }
    if (!wizardFound) {
      undetected.push("contentElements", "plugins");
      console.warn("[discover] UI fallback could not open the New Content Element wizard on any page; content elements and plugins are marked unknown.");
    }

    // 2. Discover Record Tables via List/Records module -> Create new record page
    const recordTables: Array<Record<string, unknown>> = [];
    let recordsChecked = false;
    try {
      if (!targetPid) throw new Error("No site root page detected.");
      const listFrame = await adapter.openListModule(page, targetPid);
      const createBtn = listFrame
        .locator('a[href*="/record/new"], a[title*="Create new record"], button[title*="Create new record"]')
        .first();
      if (await createBtn.count()) {
        await createBtn.click();
        await listFrame.waitForLoadState("networkidle").catch(() => {});
        await page.waitForTimeout(400);
        recordsChecked = true;

        const discovered = await listFrame.evaluate(() => {
          const links = Array.from(document.querySelectorAll('a[href*="edit"]'));
          const found: Array<{ table: string; title: string }> = [];
          for (const a of links) {
            const href = decodeURIComponent(a.getAttribute("href") ?? "");
            const m = href.match(/edit\[([a-zA-Z0-9_]+)\]\[\d+\]=new/);
            if (m) {
              found.push({ table: m[1], title: (a.textContent ?? m[1]).trim() });
            }
          }
          return found;
        });

        const seenTbl = new Set<string>();
        for (const item of discovered) {
          if (EXCLUDED_UI_TABLES.has(item.table) || seenTbl.has(item.table)) continue;
          if (item.table.startsWith("sys_") && item.table !== "sys_category") continue;
          seenTbl.add(item.table);
          const guessLabel = item.table === "tt_address" ? "name" : "title";
          recordTables.push({
            table: item.table,
            title: item.title || item.table,
            isCustom: item.table.startsWith("tx_") || item.table === "tt_address",
            ctrl: {
              label: guessLabel,
              labelAlt: null,
              type: null,
              hiddenField: "hidden",
              deleteField: "deleted",
              sortby: null,
              rootLevel: 0,
              hideTable: false,
              ignorePageTypeRestriction: true,
            },
            storage: "any_page_or_folder",
            typeKeys: ["0"],
            fields: [
              { name: guessLabel, label: guessLabel, type: "input", required: true, eval: ["trim"], enableRichtext: false, items: [] },
            ],
          });
        }
      }
    } catch {
      // handled below
    }
    if (!recordsChecked) {
      undetected.push("recordTables");
      console.warn("[discover] UI fallback could not open the New Record page; record tables are marked unknown.");
    }

    const { discovery, warnings } = parseDiscoveryLenient({
      schemaVersion: "1.1",
      discoveredAt: new Date().toISOString(),
      source: "ui-fallback",
      typo3Version: detected?.version ?? "unknown",
      majorVersion: detected?.major ?? 0,
      phpVersion: "unknown",
      applicationContext: "Development",
      isProduction: false,
      sites,
      contentElements,
      plugins,
      recordTables,
      extensions: [],
      modules,
      userPermissions: null,
      undetected,
    });
    logDiscoveryWarnings(warnings, "[discover] UI fallback:");
    return discovery;
  } finally {
    await browser.close();
  }
}

export function describeDiscovery(discovery: Discovery): string {
  const unknown = new Set(discovery.undetected ?? []);
  const count = (key: string, n: number) => (unknown.has(key) ? "unknown" : String(n));
  return (
    "TYPO3 " + (discovery.typo3Version || "unknown") + " (" + (discovery.source ?? "cli") + ") | " +
    count("contentElements", discovery.contentElements.length) + " CEs, " +
    count("plugins", discovery.plugins.length) + " plugins, " +
    count("recordTables", discovery.recordTables.length) + " record tables, " +
    count("modules", discovery.modules.length) + " modules"
  );
}

const DISCOVERY_MAX_AGE_MS = 10 * 60 * 1000;

export function discoveryCacheFile(config: QaConfig): string {
  const dir = (config.projectDir || process.cwd()).trim() || process.cwd();
  return join(dir, ".qa-agent", "discovery.json");
}

export function readFreshDiscoveryCache(config: QaConfig, maxAgeMs = DISCOVERY_MAX_AGE_MS): Discovery | null {
  const file = discoveryCacheFile(config);
  if (!existsSync(file)) return null;
  try {
    if (Date.now() - statSync(file).mtimeMs > maxAgeMs) return null;
    const parsed = parseDiscoveryLenient(JSON.parse(readFileSync(file, "utf8")));
    if (!parsed.discovery.contentElements.length && !parsed.discovery.plugins.length) return null;
    return parsed.discovery;
  } catch {
    return null;
  }
}

export function writeDiscoveryCache(config: QaConfig, discovery: Discovery): void {
  const file = discoveryCacheFile(config);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(discovery, null, 2), "utf8");
}

export async function runDiscover(options: DiscoverOptions & { reuseCache?: boolean }): Promise<Discovery> {
  if (options.reuseCache) {
    const cached = readFreshDiscoveryCache(options.config);
    if (cached) {
      console.log("[discover] Reusing discovery.json (under 10 minutes old).");
      if (options.outFile) {
        mkdirSync(dirname(options.outFile), { recursive: true });
        writeFileSync(options.outFile, JSON.stringify(cached, null, 2), "utf8");
      }
      return cached;
    }
  }
  const { config, beUserForPerms, outFile, forceUiFallback } = options;
  let discovery: Discovery | null = null;

  if (!forceUiFallback && config.typo3Cli) {
    let raw: string | null = null;
    try {
      const args = ["qa:discover", "--json"];
      const user = beUserForPerms || config.beUser;
      if (user) {
        args.push("--user=" + user);
      }
      const requestedPid = (config.parentPid ?? "").trim();
      if (requestedPid && Number(requestedPid) > 0 && Number.isInteger(Number(requestedPid))) {
        args.push("--pid=" + requestedPid);
      }
      try {
        raw = runTypo3Cli(config.typo3Cli, args);
      } catch (err) {
        const e = err as { stderr?: string | Buffer; stdout?: string | Buffer; message?: string };
        const detail = [e.stderr, e.stdout, e.message].map((x) => x ? String(x) : "").join(" ");
        if (args.some((arg) => arg.startsWith("--pid=")) && /option.*--pid.*does not exist/i.test(detail)) {
          console.warn("[discover] This TYPO3 CLI does not support --pid. Retrying discovery without --pid.");
          raw = runTypo3Cli(config.typo3Cli, args.filter((arg) => !arg.startsWith("--pid=")));
        } else {
          throw err;
        }
      }
    } catch (err) {
      const e = err as { message?: string; stdout?: string | Buffer; stderr?: string | Buffer };
      const detail = [e.stderr?.toString(), e.stdout?.toString(), e.message ?? String(err)].filter(Boolean).join("\n");
      console.warn("[discover] CLI discovery command failed:\n" + explainCliFailure(detail.trim().slice(0, 1200), config.typo3Cli));
      console.warn("[discover] Falling back to backend UI discovery because the CLI command itself failed.");
    }

    if (raw !== null) {
      // The CLI ran. Never switch to UI discovery because of output/schema problems.
      const start = raw.indexOf("{");
      if (start < 0) {
        throw new Error("[discover] qa:discover ran but did not return JSON. Output starts with: " + raw.trim().slice(0, 300));
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw.slice(start));
      } catch (err) {
        throw new Error("[discover] qa:discover returned invalid JSON: " + (err instanceof Error ? err.message : String(err)));
      }
      const result = parseDiscoveryLenient({ ...(parsed as Record<string, unknown>), source: "cli" });
      logDiscoveryWarnings(result.warnings);
      discovery = result.discovery;
      if (discovery.availability) {
        let selected = 0;
        selected = selectTargetSite(config, discovery).parentPid;
        if (selected && selected !== discovery.availability.pid) {
          const args = ["qa:discover", "--json", "--pid=" + selected];
          const user = beUserForPerms || config.beUser;
          if (user) args.push("--user=" + user);
          const again = runTypo3Cli(config.typo3Cli, args);
          const startAgain = again.indexOf("{");
          if (startAgain < 0) throw new Error("[discover] qa:discover --pid=" + selected + " did not return JSON.");
          discovery = parseDiscoveryLenient({ ...JSON.parse(again.slice(startAgain)), source: "cli" }).discovery;
        }
        if (discovery.availability?.warning) console.warn("[discover] " + discovery.availability.warning);
      }
      console.log("[discover] CLI discovery succeeded.");
    }
  } else if (!forceUiFallback) {
    console.log("[discover] No TYPO3 CLI configured; using backend UI discovery.");
  }

  if (!discovery) {
    discovery = await discoverViaUiFallback(config);
  }

  if (outFile) {
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, JSON.stringify(discovery, null, 2), "utf8");
  }
  writeDiscoveryCache(options.config, discovery);

  return discovery;
}
