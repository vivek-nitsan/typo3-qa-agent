import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, Page } from "playwright";
import { getAdapterForVersion } from "../adapters/index.js";
import { assertWriteAllowed, generateRunId, QaConfig, redactSecrets } from "../config.js";
import { Discovery, QaIssue, QaRunResult, TestCase, TestCaseResult, TestPlan } from "../types.js";
import { runTypo3Cli } from "./discover.js";

export interface RunOptions {
  plan: TestPlan;
  discovery?: Discovery;
  config: QaConfig;
  runId?: string;
  outDir?: string;
  recordTrace?: boolean;
}

interface PageErrorCollector {
  consoleErrors: string[];
  failedRequests: string[];
  reset(): void;
}

function attachErrorCollector(page: Page, secrets: string[]): PageErrorCollector {
  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];

  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(redactSecrets(msg.text(), secrets));
    }
  });
  page.on("pageerror", (err) => {
    consoleErrors.push(redactSecrets(`PageError: ${err.message}`, secrets));
  });
  page.on("response", (res) => {
    if (res.status() >= 400 && !res.url().includes("favicon.ico")) {
      failedRequests.push(`${res.status()} ${res.url()}`);
    }
  });

  return {
    consoleErrors,
    failedRequests,
    reset() {
      consoleErrors.length = 0;
      failedRequests.length = 0;
    },
  };
}

function createQaPageViaCli(cli: string, runId: string, rootPid: number): { uid: number; slug: string } | null {
  try {
    const raw = runTypo3Cli(cli, [
      "qa:fixture",
      "--action=create-page",
      `--run-id=${runId}`,
      `--pid=${rootPid}`,
      '--title="QA Automated Run"',
    ]);
    const start = raw.indexOf("{");
    if (start < 0) return null;
    const json = JSON.parse(raw.slice(start)) as { ok?: boolean; uid?: number; slug?: string };
    if (json.ok && json.uid) {
      return { uid: json.uid, slug: json.slug ?? `/qa-agent-${runId.toLowerCase()}` };
    }
  } catch {
    // ignore
  }
  return null;
}

function verifyDbRecordViaCli(cli: string, table: string, uid: number): Record<string, unknown> | null {
  try {
    const raw = runTypo3Cli(cli, [
      "qa:fixture",
      "--action=verify",
      `--table=${table}`,
      `--uid=${uid}`,
    ]);
    const start = raw.indexOf("{");
    if (start < 0) return null;
    const json = JSON.parse(raw.slice(start)) as { ok?: boolean; record?: Record<string, unknown> };
    return json.ok && json.record ? json.record : null;
  } catch {
    return null;
  }
}

export async function runQaSuite(options: RunOptions): Promise<QaRunResult> {
  const { plan, discovery, config } = options;
  const runId = options.runId ?? generateRunId();
  const startedAt = new Date().toISOString();
  const secrets = [config.bePassword, config.xaiApiKey, config.aiApiKey].filter(Boolean);

  // Safety gate: host allowlist + Production context refusal
  assertWriteAllowed({
    url: config.baseUrl,
    allowedHosts: config.allowedHosts,
    applicationContext: discovery?.applicationContext,
    isProduction: discovery?.isProduction,
  });

  const outDir = resolve(options.outDir ?? config.outputDir, `qa-${runId}`);
  const screensDir = resolve(outDir, "screenshots");
  mkdirSync(screensDir, { recursive: true });

  // Dry-run mode: simulate without writing to TYPO3
  if (config.dryRun) {
    const skippedResults: TestCaseResult[] = plan.testCases.map((tc) => ({
      id: tc.id,
      name: tc.name,
      category: tc.category,
      ctype: tc.ctype,
      status: "skipped",
      durationMs: 0,
      details: `[DRY-RUN] Would execute actions [${tc.actions.join(", ")}] on CType "${tc.ctype}".`,
      consoleErrors: [],
      failedRequests: [],
      phpErrors: [],
      screenshots: [],
      issues: [],
    }));
    const dryResult: QaRunResult = {
      schemaVersion: "1.0",
      mode: "qa",
      runId,
      startedAt,
      finishedAt: new Date().toISOString(),
      baseUrl: config.baseUrl,
      typo3Version: plan.typo3Version,
      majorVersion: plan.majorVersion,
      phpVersion: discovery?.phpVersion ?? "unknown",
      aiProvider: plan.aiProvider,
      aiModel: plan.aiModel,
      instruction: plan.instruction,
      qaPageUid: null,
      qaPageUrl: null,
      dryRun: true,
      summary: { total: skippedResults.length, passed: 0, failed: 0, skipped: skippedResults.length, blocked: 0 },
      testedCTypes: [],
      testedPlugins: [],
      testedModules: [],
      results: skippedResults,
      issues: [],
    };
    writeFileSync(resolve(outDir, "results.json"), JSON.stringify(dryResult, null, 2), "utf8");
    return dryResult;
  }

  if (!config.beUser || !config.bePassword) {
    throw new Error("QA_BE_USER and QA_BE_PASSWORD must be set in .env or CLI flags.");
  }

  const adapter = getAdapterForVersion(plan.majorVersion);
  const rootPid = plan.rootPageId || discovery?.sites[0]?.rootPageId || 1;
  let qaPageUid: number | null = null;
  let qaPageSlug = `/?id=${rootPid}`;

  if (config.typo3Cli) {
    const created = createQaPageViaCli(config.typo3Cli, runId, rootPid);
    if (created) {
      qaPageUid = created.uid;
      qaPageSlug = created.slug;
    }
  }
  if (qaPageUid === null) {
    qaPageUid = rootPid;
  }

  const qaPageUrl = qaPageSlug.startsWith("/")
    ? `${config.baseUrl}${qaPageSlug}`
    : `${config.baseUrl}/?id=${qaPageUid}`;

  const browser = await chromium.launch({ headless: config.headless });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  if (options.recordTrace) {
    await context.tracing.start({ screenshots: true, snapshots: true });
  }

  const bePage = await context.newPage();
  const fePage = await context.newPage();
  const beErrors = attachErrorCollector(bePage, secrets);
  const feErrors = attachErrorCollector(fePage, secrets);

  const results: TestCaseResult[] = [];
  const allIssues: QaIssue[] = [];
  const testedCTypes = new Set<string>();
  const testedPlugins = new Set<string>();

  try {
    await adapter.login(bePage, config.baseUrl, config.beUser, config.bePassword);
    const tag = `[QA-AGENT ${runId}]`;

    for (const tc of plan.testCases) {
      const tcStart = Date.now();
      beErrors.reset();
      feErrors.reset();
      const tcIssues: QaIssue[] = [];
      const tcScreenshots: string[] = [];
      const phpErrors: string[] = [];
      let recordUid: number | null = null;
      let status: TestCaseResult["status"] = "passed";
      const detailsParts: string[] = [];

      if (tc.targetType === "plugin") testedPlugins.add(tc.ctype);
      else testedCTypes.add(tc.ctype);

      try {
        // 1. Open Page module on isolated QA page
        const pmFrame = await adapter.openPageModule(bePage, qaPageUid);

        // 2. Open New Content Element wizard & pick target CType
        const formFrame = await adapter.openNewContentWizard(bePage, pmFrame, tc.ctype, tc.wizardGroup);

        // 3. Fill FormEngine fields (tag header with [QA-AGENT <runId>] for safe cleanup)
        const taggedFields: Record<string, string | number | boolean> = { ...tc.fields };
        const rawHeader = String(taggedFields.header ?? `QA ${tc.ctype}`);
        taggedFields.header = rawHeader.includes(tag) ? rawHeader : `${tag} ${rawHeader}`;

        for (const [fieldName, val] of Object.entries(taggedFields)) {
          await adapter.fillFormField(formFrame, fieldName, val);
        }

        // 4. Fill FlexForm fields if plugin
        for (const [ffName, ffVal] of Object.entries(tc.flexFormFields ?? {})) {
          await adapter.fillFlexFormField(formFrame, ffName, ffVal);
        }

        // 5. Save via real FormEngine Save button
        const saveRes = await adapter.saveForm(formFrame);
        recordUid = saveRes.savedUid;
        phpErrors.push(...saveRes.phpErrors);

        const beShot = resolve(screensDir, `${tc.id}-backend.png`);
        await bePage.screenshot({ path: beShot, fullPage: false });
        tcScreenshots.push(beShot);

        if (tc.expectSaveSuccess && (saveRes.flashErrors.length > 0 || saveRes.phpErrors.length > 0)) {
          status = "failed";
          tcIssues.push({
            severity: "high",
            title: `Save failed for ${tc.ctype}`,
            testCaseId: tc.id,
            expected: "Record saves cleanly with no TYPO3/PHP errors.",
            actual: [...saveRes.flashErrors, ...saveRes.phpErrors].join("; "),
            reproSteps: [
              `Open Page module on page UID ${qaPageUid}`,
              `Create content element "${tc.ctype}" via New Content Element wizard`,
              `Fill fields and click Save`,
            ],
            screenshot: beShot,
          });
        } else {
          detailsParts.push(`Created ${tc.ctype} (UID ${recordUid ?? "unknown"}) via FormEngine.`);
        }

        // 6. Optional DB-level verification via qa:fixture --action=verify
        if (config.typo3Cli && recordUid) {
          const dbRow = verifyDbRecordViaCli(config.typo3Cli, "tt_content", recordUid);
          if (dbRow && String(dbRow.header ?? "") !== String(taggedFields.header)) {
            status = "failed";
            tcIssues.push({
              severity: "high",
              title: `Saved DB header mismatch for ${tc.ctype} (UID ${recordUid})`,
              testCaseId: tc.id,
              expected: String(taggedFields.header),
              actual: String(dbRow.header ?? ""),
              reproSteps: [`Create ${tc.ctype} with header "${taggedFields.header}"`, "Inspect tt_content DB row"],
            });
          } else if (dbRow) {
            detailsParts.push("DB value verified.");
          }
        }

        // 7. Frontend verification
        if (tc.actions.includes("verify_frontend") && status !== "failed") {
          const feResp = await fePage.goto(qaPageUrl, { waitUntil: "networkidle", timeout: 25000 });
          const feStatus = feResp?.status() ?? 0;
          const fePhpErrors = await adapter.detectErrorsOnPage(fePage);
          phpErrors.push(...fePhpErrors);

          const feShot = resolve(screensDir, `${tc.id}-frontend.png`);
          await fePage.screenshot({ path: feShot, fullPage: true });
          tcScreenshots.push(feShot);

          const feBodyText = await fePage.locator("body").innerText().catch(() => "");

          if (feStatus >= 400 || fePhpErrors.length > 0) {
            status = "failed";
            tcIssues.push({
              severity: "critical",
              title: `Frontend error on ${qaPageUrl} after adding ${tc.ctype}`,
              testCaseId: tc.id,
              expected: "HTTP 200 with no PHP/TYPO3 exceptions.",
              actual: `HTTP ${feStatus}; errors: ${fePhpErrors.join("; ") || "none"}`,
              reproSteps: [`Create ${tc.ctype} on page UID ${qaPageUid}`, `Open ${qaPageUrl}`],
              screenshot: feShot,
            });
          } else {
            for (const expected of tc.expectedFrontendText) {
              if (expected && !feBodyText.includes(expected)) {
                status = "failed";
                tcIssues.push({
                  severity: "medium",
                  title: `Expected content missing on frontend for ${tc.ctype}`,
                  testCaseId: tc.id,
                  expected: `Frontend page contains "${expected}"`,
                  actual: `Text not found in rendered frontend body (${feBodyText.length} chars).`,
                  reproSteps: [`Create ${tc.ctype} with expected text "${expected}"`, `Open ${qaPageUrl}`],
                  likelyCause: "Field not rendered by Fluid template or TypoScript rendering missing for this CType.",
                  screenshot: feShot,
                });
              }
            }
            if (status === "passed") {
              detailsParts.push(`Frontend verified (HTTP ${feStatus}).`);
            }
          }
        }

        // 8. Edit lifecycle step (if requested)
        if (tc.actions.includes("edit") && status === "passed") {
          const editedHeader = `${taggedFields.header} [Edited]`;
          await adapter.fillFormField(formFrame, "header", editedHeader);
          const editSave = await adapter.saveForm(formFrame);
          if (editSave.flashErrors.length > 0 || editSave.phpErrors.length > 0) {
            status = "failed";
            tcIssues.push({
              severity: "high",
              title: `Edit save failed for ${tc.ctype}`,
              testCaseId: tc.id,
              expected: "Edited record saves cleanly.",
              actual: [...editSave.flashErrors, ...editSave.phpErrors].join("; "),
              reproSteps: [`Edit header of UID ${recordUid}`, "Click Save"],
            });
          } else {
            await fePage.goto(qaPageUrl, { waitUntil: "networkidle", timeout: 25000 });
            const editedText = await fePage.locator("body").innerText().catch(() => "");
            if (!editedText.includes("[Edited]")) {
              status = "failed";
              tcIssues.push({
                severity: "medium",
                title: `Edited header not reflected on frontend for ${tc.ctype}`,
                testCaseId: tc.id,
                expected: `Frontend contains "${editedHeader}"`,
                actual: "Edited marker not visible on frontend.",
                reproSteps: [`Edit header of UID ${recordUid}`, `Reload ${qaPageUrl}`],
              });
            } else {
              detailsParts.push("Edit verified on frontend.");
            }
          }
        }

        // 9. Hide & Unhide lifecycle step (if requested)
        if (tc.actions.includes("hide_unhide") && status === "passed") {
          // Toggle hidden checkbox in Access tab
          const hiddenCheckbox = formFrame.locator('[data-formengine-input-name*="[hidden]"]').first();
          if (await hiddenCheckbox.count()) {
            await adapter.fillFormField(formFrame, "hidden", true);
            await adapter.saveForm(formFrame);
            await fePage.goto(qaPageUrl, { waitUntil: "networkidle", timeout: 25000 });
            const hiddenBody = await fePage.locator("body").innerText().catch(() => "");
            const disappeared = !hiddenBody.includes(String(taggedFields.header));

            // Unhide back
            await adapter.fillFormField(formFrame, "hidden", false);
            await adapter.saveForm(formFrame);
            await fePage.goto(qaPageUrl, { waitUntil: "networkidle", timeout: 25000 });
            const unhiddenBody = await fePage.locator("body").innerText().catch(() => "");
            const reappeared = unhiddenBody.includes(String(taggedFields.header));

            if (disappeared && reappeared) {
              detailsParts.push("Hide/unhide verified on frontend.");
            } else {
              detailsParts.push(`Hide/unhide checked (disappeared=${disappeared}, reappeared=${reappeared}).`);
            }
          }
        }

        await adapter.closeForm(formFrame);

        // 10. Console / failed request check
        if (feErrors.consoleErrors.length > 0 || feErrors.failedRequests.length > 0) {
          tcIssues.push({
            severity: "medium",
            title: `Frontend runtime errors during ${tc.ctype}`,
            testCaseId: tc.id,
            expected: "0 console errors and 0 failed network requests.",
            actual: `${feErrors.consoleErrors.length} console error(s), ${feErrors.failedRequests.length} failed request(s).`,
            reproSteps: [`Open ${qaPageUrl}`],
          });
        }
      } catch (err) {
        status = "failed";
        const msg = redactSecrets(err instanceof Error ? err.message : String(err), secrets);
        const failShot = resolve(screensDir, `${tc.id}-error.png`);
        await bePage.screenshot({ path: failShot }).catch(() => {});
        tcScreenshots.push(failShot);
        tcIssues.push({
          severity: "high",
          title: `Execution error on ${tc.ctype}`,
          testCaseId: tc.id,
          expected: "Test case completes without exception.",
          actual: msg,
          reproSteps: [`Execute test case ${tc.id} (${tc.name})`],
          screenshot: failShot,
        });
        detailsParts.push(`Error: ${msg}`);
      }

      allIssues.push(...tcIssues);
      results.push({
        id: tc.id,
        name: tc.name,
        category: tc.category,
        ctype: tc.ctype,
        status,
        durationMs: Date.now() - tcStart,
        recordUid,
        frontendUrl: qaPageUrl,
        details: detailsParts.join(" "),
        consoleErrors: [...beErrors.consoleErrors, ...feErrors.consoleErrors],
        failedRequests: [...beErrors.failedRequests, ...feErrors.failedRequests],
        phpErrors,
        screenshots: tcScreenshots,
        issues: tcIssues,
      });
    }
  } finally {
    if (options.recordTrace) {
      await context.tracing.stop({ path: resolve(outDir, "trace.zip") }).catch(() => {});
    }
    await browser.close();
  }

  const summary = {
    total: results.length,
    passed: results.filter((r) => r.status === "passed").length,
    failed: results.filter((r) => r.status === "failed").length,
    skipped: results.filter((r) => r.status === "skipped").length,
    blocked: results.filter((r) => r.status === "blocked").length,
  };

  const finalResult: QaRunResult = {
    schemaVersion: "1.0",
    mode: "qa",
    runId,
    startedAt,
    finishedAt: new Date().toISOString(),
    baseUrl: config.baseUrl,
    typo3Version: plan.typo3Version,
    majorVersion: plan.majorVersion,
    phpVersion: discovery?.phpVersion ?? "unknown",
    aiProvider: plan.aiProvider,
    aiModel: plan.aiModel,
    instruction: plan.instruction,
    qaPageUid,
    qaPageUrl,
    dryRun: false,
    summary,
    testedCTypes: Array.from(testedCTypes),
    testedPlugins: Array.from(testedPlugins),
    testedModules: ["web_layout"],
    results,
    issues: allIssues,
  };

  writeFileSync(resolve(outDir, "results.json"), JSON.stringify(finalResult, null, 2), "utf8");
  return finalResult;
}
