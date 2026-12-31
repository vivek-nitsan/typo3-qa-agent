import { execSync } from "node:child_process";
import { writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { chromium } from "playwright";
import { getAdapterForVersion } from "../adapters/index.js";
import { QaConfig } from "../config.js";
import { Discovery, DiscoverySchema } from "../types.js";

export interface DiscoverOptions {
  config: QaConfig;
  beUserForPerms?: string;
  outFile?: string;
  forceUiFallback?: boolean;
}

export function runTypo3Cli(cliPrefix: string, args: string[]): string {
  const cmd = `${cliPrefix} ${args.join(" ")}`;
  return execSync(cmd, {
    encoding: "utf8",
    maxBuffer: 20 * 1024 * 1024,
    env: process.env,
    stdio: ["ignore", "pipe", "pipe"],
  });
}

export async function discoverViaUiFallback(config: QaConfig): Promise<Discovery> {
  if (!config.beUser || !config.bePassword) {
    throw new Error("UI fallback discovery requires QA_BE_USER and QA_BE_PASSWORD.");
  }

  const browser = await chromium.launch({ headless: config.headless });
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const adapter = getAdapterForVersion(14);
    await adapter.login(page, config.baseUrl, config.beUser, config.bePassword);

    const detected = await adapter.detectBackendVersion(page);
    const major = detected?.major ?? 14;
    const version = detected?.version ?? `${major}.0.0`;

    const modules = await page.evaluate(() =>
      Array.from(document.querySelectorAll("[data-modulemenu-identifier]")).map((el) => ({
        identifier: el.getAttribute("data-modulemenu-identifier") ?? "",
        parent: "",
        title: (el.textContent ?? "").trim(),
        path: "",
        standalone: false,
      })).filter((m) => m.identifier !== ""),
    );

    const frame = await adapter.openPageModule(page, 1);
    const newBtn = frame.locator(adapter.selectors.newContentButton).first();
    const contentElements: Discovery["contentElements"] = [];

    if (await newBtn.count()) {
      await newBtn.click();
      await page.waitForTimeout(1000);
      const tabs = page.locator(adapter.selectors.wizardTab);
      const tabCount = await tabs.count();
      const seen = new Set<string>();

      const collectCurrent = async (group: string) => {
        const items = page.locator(adapter.selectors.wizardItem);
        const count = await items.count();
        for (let i = 0; i < count; i++) {
          const id = (await items.nth(i).getAttribute("data-identifier")) ?? "";
          const label = ((await items.nth(i).textContent()) ?? id).trim().split("\n")[0].trim();
          const ctype = id.includes("_") ? id.slice(id.indexOf("_") + 1) : id;
          if (!ctype || seen.has(ctype)) continue;
          seen.add(ctype);
          contentElements.push({
            ctype,
            label,
            group,
            description: "",
            isCustom: false,
            hasFlexForm: false,
            fields: [
              { name: "header", label: "Header", type: "input", required: false, eval: [], enableRichtext: false, items: [] },
              { name: "bodytext", label: "Text", type: "text", required: false, eval: [], enableRichtext: true, items: [] },
            ],
          });
        }
      };

      if (tabCount > 0) {
        for (let t = 0; t < tabCount; t++) {
          const group = (await tabs.nth(t).getAttribute("data-identifier")) ?? "default";
          await tabs.nth(t).click();
          await page.waitForTimeout(300);
          await collectCurrent(group);
        }
      } else {
        await collectCurrent("default");
      }
    }

    return DiscoverySchema.parse({
      schemaVersion: "1.0",
      discoveredAt: new Date().toISOString(),
      source: "ui-fallback",
      typo3Version: version,
      majorVersion: major,
      phpVersion: "unknown",
      applicationContext: "Development",
      isProduction: false,
      sites: [{ identifier: "default", base: config.baseUrl, rootPageId: 1, languages: [] }],
      contentElements,
      plugins: [],
      extensions: [],
      modules,
      userPermissions: null,
    });
  } finally {
    await browser.close();
  }
}

export async function runDiscover(options: DiscoverOptions): Promise<Discovery> {
  const { config, beUserForPerms, outFile, forceUiFallback } = options;
  let discovery: Discovery | null = null;

  if (!forceUiFallback && config.typo3Cli) {
    try {
      const args = ["qa:discover", "--json"];
      const user = beUserForPerms || config.beUser;
      if (user) {
        args.push(`--user=${user}`);
      }
      const raw = runTypo3Cli(config.typo3Cli, args);
      const start = raw.indexOf("{");
      if (start < 0) throw new Error("qa:discover did not return JSON");
      const parsed = JSON.parse(raw.slice(start));
      discovery = DiscoverySchema.parse({ ...parsed, source: "cli" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[discover] CLI discovery failed (${msg.slice(0, 180)}). Falling back to backend UI discovery...`);
    }
  }

  if (!discovery) {
    discovery = await discoverViaUiFallback(config);
  }

  if (outFile) {
    mkdirSync(dirname(outFile), { recursive: true });
    writeFileSync(outFile, JSON.stringify(discovery, null, 2), "utf8");
  }

  return discovery;
}
