import { newQaContext } from "../http-auth.js";
import { blockWrites, findBrokenLinks, mainText } from "./readonly.js";
import { parseDiscoveryLenient } from "../qa/discovery-parse.js";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, Page } from "playwright";
import { runAxeAudit } from "../a11y/axe.js";
import { buildCompareVerdict } from "../ai/provider.js";
import { getChangelogChain } from "../changelog/index.js";
import { generateRunId, QaConfig } from "../config.js";
import {
  CompareResult,
  CompareVerdictSchema,
  Discovery,
  InventoryDiff,
  PageCompare,
} from "../types.js";
import { discoverSlugs } from "./crawl.js";
import { diffDiscoveries, diffScreenshots, diffTextContent } from "./diff.js";

export interface CompareOptions {
  baselineUrl: string;
  candidateUrl: string;
  config: QaConfig;
  baselineDiscoverFile?: string;
  candidateDiscoverFile?: string;
  verdictFromFile?: string;
  slugs?: string[];
  maxPages?: number;
  maskSelectors?: string[];
  pixelThreshold?: number;
  outDir?: string;
  runId?: string;
  /** Staging vs live comparison: both sites are only read. */
  stagingLive?: boolean;
}

async function capturePage(
  page: Page,
  url: string,
  screenshotPath: string,
  maskSelectors: string[],
): Promise<{
  status: number;
  title: string;
  brokenLinks: string[];
  text: string;
  consoleErrors: string[];
  failedRequests: string[];
}> {
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];

  const onConsole = (msg: { type: () => string; text: () => string }) => {
    if (msg.type() === "error") consoleErrors.push(msg.text());
  };
  const onPageError = (err: Error) => consoleErrors.push(`PageError: ${err.message}`);
  const onResponse = (res: { status: () => number; url: () => string }) => {
    if (res.status() >= 400 && !res.url().includes("favicon.ico")) {
      failedRequests.push(`${res.status()} ${res.url()}`);
    }
  };

  page.on("console", onConsole);
  page.on("pageerror", onPageError);
  page.on("response", onResponse);

  let status = 0;
  let title = "";
  let brokenLinks: string[] = [];
  let text = "";
  try {
    const resp = await page.goto(url, { waitUntil: "networkidle", timeout: 25000 });
    status = resp?.status() ?? 0;
    await page.waitForTimeout(300);

    // Optionally mask dynamic regions before screenshotting
    const maskLocators = maskSelectors.map((sel) => page.locator(sel));
    await page.screenshot({
      path: screenshotPath,
      fullPage: true,
      mask: maskLocators,
    });

    text = await mainText(page);
    title = await page.title().catch(() => "");
    brokenLinks = await findBrokenLinks(page, url);
  } catch (err) {
    consoleErrors.push(`Navigation error: ${err instanceof Error ? err.message : String(err)}`);
  } finally {
    page.off("console", onConsole);
    page.off("pageerror", onPageError);
    page.off("response", onResponse);
  }

  return { status, title, brokenLinks, text, consoleErrors, failedRequests };
}

export async function runCompare(options: CompareOptions): Promise<CompareResult> {
  const baselineUrl = options.baselineUrl.replace(/\/+$/, "");
  const candidateUrl = options.candidateUrl.replace(/\/+$/, "");
  const runId = options.runId ?? generateRunId();
  const startedAt = new Date().toISOString();

  const outDir = resolve(options.outDir ?? options.config.outputDir, `compare-${runId}`);
  const screensDir = resolve(outDir, "screenshots");
  mkdirSync(screensDir, { recursive: true });

  // Load optional discovery files for inventory diff & version metadata
  let baselineDiscovery: Discovery | undefined;
  let candidateDiscovery: Discovery | undefined;
  let inventoryDiff: InventoryDiff | undefined;

  if (options.baselineDiscoverFile) {
    baselineDiscovery = parseDiscoveryLenient(JSON.parse(readFileSync(options.baselineDiscoverFile, "utf8"))).discovery;
  }
  if (options.candidateDiscoverFile) {
    candidateDiscovery = parseDiscoveryLenient(JSON.parse(readFileSync(options.candidateDiscoverFile, "utf8"))).discovery;
  }
  if (baselineDiscovery && candidateDiscovery) {
    inventoryDiff = diffDiscoveries(baselineDiscovery, candidateDiscovery);
  }

  const baseVersion = baselineDiscovery?.typo3Version ?? "unknown";
  const baseMajor = baselineDiscovery?.majorVersion ?? 13;
  const candVersion = candidateDiscovery?.typo3Version ?? "unknown";
  const candMajor = candidateDiscovery?.majorVersion ?? 14;

  const changelog = getChangelogChain(baseMajor, candMajor);

  const browser = await chromium.launch({ headless: options.config.headless });
  const context = await newQaContext(browser, { viewport: { width: 1440, height: 900 } });
  const blockedWrites: string[] = [];
  // Compare never writes: live/old (baseline) and staging/new (candidate) are only read.
  await blockWrites(context, blockedWrites);
  const basePage = await context.newPage();
  const candPage = await context.newPage();

  const pageResults: PageCompare[] = [];
  const a11yResults: import("../types.js").A11yResult[] = [];

  try {
    // Baseline is strictly READ-ONLY: crawl slugs from baseline
    const slugs =
      options.slugs && options.slugs.length > 0
        ? options.slugs
        : await discoverSlugs(basePage, baselineUrl, options.maxPages ?? 10);

    const masks = options.maskSelectors ?? [];
    const threshold = options.pixelThreshold ?? 0.15;

    for (let i = 0; i < slugs.length; i++) {
      const slug = slugs[i].startsWith("/") ? slugs[i] : `/${slugs[i]}`;
      const safeName = `page-${String(i + 1).padStart(2, "0")}-${slug.replace(/[^a-zA-Z0-9]+/g, "_").replace(/^_|_$/g, "") || "home"}`;
      const baseShot = resolve(screensDir, `${safeName}-baseline.png`);
      const candShot = resolve(screensDir, `${safeName}-candidate.png`);
      const diffShot = resolve(screensDir, `${safeName}-diff.png`);

      const [baseCap, candCap] = await Promise.all([
        capturePage(basePage, `${baselineUrl}${slug}`, baseShot, masks),
        capturePage(candPage, `${candidateUrl}${slug}`, candShot, masks),
      ]);

      let pixelDiffPixels = 0;
      let totalPixels = 0;
      let pixelDiffRatio = 0;
      try {
        const px = diffScreenshots(baseShot, candShot, diffShot, threshold);
        pixelDiffPixels = px.diffPixels;
        totalPixels = px.totalPixels;
        pixelDiffRatio = px.diffRatio;
      } catch {
        // screenshot may not exist if page failed to load
      }

      const textDiff = diffTextContent(baseCap.text, candCap.text);
      const newConsole = candCap.consoleErrors.filter((e) => !baseCap.consoleErrors.includes(e));
      const newNet = candCap.failedRequests.filter((e) => !baseCap.failedRequests.includes(e));
      const newBroken = candCap.brokenLinks.filter((e) => !baseCap.brokenLinks.includes(e));
      const titleDiffers = baseCap.status < 400 && candCap.status < 400 && baseCap.title.trim() !== candCap.title.trim();

      let classification: PageCompare["classification"] = "expected";
      let reason = "Page matches baseline.";
      if ((baseCap.status < 400 && candCap.status >= 400) || newConsole.length > 0 || newNet.length > 0 || newBroken.length > 0 || textDiff.similarity < 0.85) {
        classification = "regression";
        reason =
          candCap.status >= 400
            ? `HTTP status regressed (${baseCap.status} -> ${candCap.status}).`
            : newConsole.length > 0 || newNet.length > 0
              ? `New runtime errors (${newConsole.length} console, ${newNet.length} network).`
              : newBroken.length > 0
                ? `New broken links on the candidate (${newBroken.length}).`
                : `Major text divergence (similarity ${Math.round(textDiff.similarity * 100)}%).`;
      } else if (pixelDiffRatio > 0.05 || textDiff.similarity < 0.98 || titleDiffers) {
        classification = "cosmetic";
        reason = `${titleDiffers ? `Title differs ("${baseCap.title}" vs "${candCap.title}"). ` : ""}Minor visual/text difference (pixel diff ${(pixelDiffRatio * 100).toFixed(1)}%, text similarity ${Math.round(textDiff.similarity * 100)}%).`;
      }

      if (candCap.status < 400) {
        a11yResults.push(await runAxeAudit(candPage, `${candidateUrl}${slug}`));
      }
      pageResults.push({
        slug,
        baselineUrl: `${baselineUrl}${slug}`,
        candidateUrl: `${candidateUrl}${slug}`,
        baselineStatus: baseCap.status,
        candidateStatus: candCap.status,
        baselineTitle: baseCap.title,
        candidateTitle: candCap.title,
        baselineBrokenLinks: baseCap.brokenLinks,
        candidateBrokenLinks: candCap.brokenLinks,
        pixelDiffRatio,
        pixelDiffPixels,
        totalPixels,
        textSimilarity: textDiff.similarity,
        addedLines: textDiff.addedLines,
        removedLines: textDiff.removedLines,
        baselineConsoleErrors: baseCap.consoleErrors,
        candidateConsoleErrors: candCap.consoleErrors,
        baselineFailedRequests: baseCap.failedRequests,
        candidateFailedRequests: candCap.failedRequests,
        baselineScreenshot: baseShot,
        candidateScreenshot: candShot,
        diffScreenshot: diffShot,
        classification,
        reason,
      });
    }
  } finally {
    await browser.close();
  }
  if (blockedWrites.length > 0) {
    console.log(`[compare] Blocked ${blockedWrites.length} write request(s) during read-only compare.`);
  }
  if (options.stagingLive) {
    console.log("[compare] Staging vs live: both sites were only read (no backend writes, no form submits).");
  }

  let verdict;
  let aiProvider = "Rule-based";
  let aiModel: string | undefined;

  if (options.verdictFromFile) {
    const rawVerdict = JSON.parse(readFileSync(options.verdictFromFile, "utf8"));
    verdict = CompareVerdictSchema.parse(rawVerdict);
    aiProvider = "Cursor IDE";
  } else {
    const built = await buildCompareVerdict(
      {
        baselineVersion: baseVersion,
        candidateVersion: candVersion,
        changelogNotes: changelog.notes,
        inventoryDiff,
        pages: pageResults,
      },
      options.config,
    );
    verdict = built.verdict;
    aiProvider = built.providerLabel;
    aiModel = built.model;
  }

  const result: CompareResult = {
    schemaVersion: "1.0",
    mode: "compare",
    runId,
    startedAt,
    finishedAt: new Date().toISOString(),
    aiProvider,
    aiModel,
    baseline: {
      url: baselineUrl,
      typo3Version: baseVersion,
      majorVersion: baseMajor,
      phpVersion: baselineDiscovery?.phpVersion ?? "unknown",
    },
    candidate: {
      url: candidateUrl,
      typo3Version: candVersion,
      majorVersion: candMajor,
      phpVersion: candidateDiscovery?.phpVersion ?? "unknown",
    },
    changelogNotes: changelog.notes,
    inventoryDiff,
    pages: pageResults,
    a11y: a11yResults,
    verdict,
  };

  writeFileSync(resolve(outDir, "compare-results.json"), JSON.stringify(result, null, 2), "utf8");
  return result;
}
