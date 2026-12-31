import { readCreatedQaUsers } from "./user.js";
import { runPhpHelperOrThrow } from "../php-helper.js";
import { newQaContext } from "../http-auth.js";
import { execSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { BrowserContext, chromium } from "playwright";
import { runAxeAudit } from "../a11y/axe.js";
import { detectPhpOrTypo3ErrorsInHtml, SkipCaseError, WizardItemMissingError } from "../adapters/base.js";
import { checkCase, UNAVAILABLE_REASON, unavailableItems } from "./availability.js";
import type { Frame } from "playwright";
import { getAdapterForVersion } from "../adapters/index.js";
import { assertWriteAllowed, QaConfig, redactSecrets, typo3CliCwd } from "../config.js";
import { runStepsCase } from "./steps.js";
import { runDiscover } from "./discover.js";
import { frontendBaseForSite, joinUrl, selectTargetSite, Site, TargetSite } from "./site.js";
import { formatSiteError, parseSiteError, SiteError, watchSiteErrors } from "./errors.js";
import {
  A11yResult,
  Discovery,
  QaIssue,
  QaRunResult,
  QaRunResultSchema,
  TestCaseResult,
  TestPlan,
} from "../types.js";

export interface RunOptions {
  config: QaConfig;
  discovery?: Discovery;
  plan: TestPlan;
  runId: string;
  outDir: string;
  recordTrace?: boolean;
  a11yStrict?: boolean;
  worker?: {
    browser: Awaited<ReturnType<typeof chromium.launch>>;
    storageState: Awaited<ReturnType<BrowserContext["storageState"]>>;
    qaPageUid: number;
    qaPageSlug: string;
    qaFolderUid: number;
    parentPid: number;
    frontendBase: string;
    skipA11y?: boolean;
    workerIndex?: number;
  };
}

export interface QaManifest {
  runId: string;
  baseUrl: string;
  createdAt: string;
  qaPageUid?: number;
  qaFolderUid?: number;
  records: { table: string; uid: number; pid: number }[];
  createdUsers?: { uid?: number; username: string; role: string; groupUid?: number }[];
}

function splitArgs(text: string): string[] {
  const out: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) out.push(m[1] !== undefined ? m[1] : m[2] !== undefined ? m[2] : m[3]);
  return out;
}

function createFixtureViaCli(
  cli: string,
  action: "create-page" | "create-folder" | "create-ce",
  runId: string,
  extraArgs = "",
): { uid: number; slug?: string; site?: Site | null } {
  const raw = runPhpHelperOrThrow(cli, ["qa:fixture", `--action=${action}`, `--run-id=${runId}`, ...splitArgs(extraArgs)]);
  return JSON.parse(raw.slice(raw.indexOf("{"))) as { uid: number; slug?: string; site?: Site | null };
}

function verifyDbRow(cli: string, table: string, uid: number, runId: string): Record<string, unknown> | null {
  try {
    const raw = runPhpHelperOrThrow(cli, ["qa:fixture", "--action=verify", `--run-id=${runId}`, `--table=${table}`, `--uid=${uid}`]);
    const parsed = JSON.parse(raw.slice(raw.indexOf("{"))) as { record?: Record<string, unknown> | null; row?: Record<string, unknown> | null };
    return parsed.record ?? parsed.row ?? null;
  } catch {
    return null;
  }
}

function recreatePageArgs(parentPid: number, slug?: string): string {
  if (!slug) return "--pid=" + parentPid;
  return `--pid=${parentPid} --fields={"slug":"${slug}"}`;
}

function pageIsAlive(cli: string, uid: number, runId: string): boolean {
  const row = verifyDbRow(cli, "pages", uid, runId);
  if (!row) return false;
  return Number(row.deleted ?? 0) !== 1;
}

function sampleRequiredValue(name: string, type: string, suffix: string): string {
  if (/e-?mail/i.test(name) || type === "email") return `qa-${suffix.replace(/[^a-z0-9]/gi, "").toLowerCase() || "field"}@example.local`;
  return `QA ${name} ${suffix}`;
}

function failureAdvice(details: string, tcName: string): { likelyCause: string; suggestedFix: string } {
  const text = details.toLowerCase();
  if (/not found in typo3 v\d+ new content element wizard/.test(text)) {
    return {
      likelyCause: "The wizard item id did not match the CType, or the DCE category tab was not opened.",
      suggestedFix: "Confirm the element is in the New Content Element wizard, then re-run. Hidden but allowed items use the record edit form.",
    };
  }
  if (/direct edit form did not save|ctype/.test(text) && /formengine|save/.test(text)) {
    return {
      likelyCause: "FormEngine rejected the save or stored a different CType than requested.",
      suggestedFix: "Open the failed screenshot, fill required fields, and check TCEFORM/CType restrictions for this element.",
    };
  }
  if (/required|is invalid|personne de contact|e-mail/.test(text)) {
    return {
      likelyCause: "A required field was empty, so TYPO3 refused to save the record.",
      suggestedFix: "Fill every required field on the form (including DCE FlexForm fields) and save again.",
    };
  }
  if (/timeout/.test(text)) {
    return {
      likelyCause: "The backend UI did not reach the expected control in time. A leftover modal or a missing QA page can block the next case.",
      suggestedFix: "Check whether the QA page still exists, dismiss unsaved-form dialogs, and re-run the failed case.",
    };
  }
  if (/expected text missing|text not found/.test(text)) {
    return {
      likelyCause: "The element saved, but the frontend template did not render the expected text.",
      suggestedFix: "Compare the DCE/plugin template with the fields filled by the test. Header text is optional when the template does not print it.",
    };
  }
  if (/http 40[0-9]|http 5[0-9][0-9]|uncaught typo3|php/.test(text)) {
    return {
      likelyCause: "The frontend or backend returned an HTTP or PHP error while rendering " + tcName + ".",
      suggestedFix: "Open the TYPO3 log for the exception file and line, then fix the extension or template.",
    };
  }
  return {
    likelyCause: "The test case did not complete as expected.",
    suggestedFix: "Read the case details and screenshot, then re-run after fixing the reported backend or frontend error.",
  };
}

/** Append one finished case to progress.jsonl (used by the dashboard live progress). */
function appendProgress(outDir: string, result: TestCaseResult): void {
  try {
    appendFileSync(
      join(outDir, "progress.jsonl"),
      JSON.stringify({ id: result.id, name: result.name, status: result.status, durationMs: result.durationMs, screenshots: result.screenshots ?? [], details: result.details }) + "\n",
      "utf8",
    );
  } catch {
    // progress is optional
  }
}

export async function runQaSuite(options: RunOptions): Promise<QaRunResult> {
  const { config, plan, runId } = options;
  let discovery = options.discovery;
  const majorVersion = discovery?.majorVersion ?? plan.majorVersion ?? 13;
  const typo3Version = discovery?.typo3Version ?? plan.typo3Version ?? String(majorVersion);
  const phpVersion = discovery?.phpVersion ?? "unknown";
  const startedAt = new Date().toISOString();

  if (!config.dryRun) {
    assertWriteAllowed({ url: config.baseUrl, allowedHosts: config.allowedHosts, applicationContext: discovery?.applicationContext, isProduction: discovery?.isProduction });
  }

  if (!options.worker && !config.dryRun && config.typo3Cli && config.workers > 1 && plan.testCases.length > 1) {
    return runQaSuiteParallel(options);
  }

  const outDir = resolve(options.outDir || config.outputDir || "qa-reports", `qa-${runId}`);
  const shotsDir = join(outDir, "screenshots");
  mkdirSync(shotsDir, { recursive: true });

  const manifest: QaManifest = {
    runId,
    baseUrl: config.baseUrl,
    createdAt: startedAt,
    records: [],
  };

  if (config.dryRun) {
    const skippedResults: TestCaseResult[] = plan.testCases.map((tc) => ({
      id: tc.id,
      name: tc.name,
      category: tc.category,
      targetType: tc.targetType,
      ctype: tc.ctype,
      table: tc.table,
      moduleIdentifier: tc.moduleIdentifier,
      status: "skipped",
      durationMs: 0,
      details: tc.skipReason ? "Skipped: " + tc.skipReason : "Dry-run mode: no writes performed.",
      consoleErrors: [],
      failedRequests: [],
      phpErrors: [],
      screenshots: [],
      issues: [],
    }));
    const dryRes: QaRunResult = {
      schemaVersion: "1.0",
      unavailable: unavailableItems(discovery, Boolean(config.typo3Cli)),
      mode: "qa",
      runId,
      startedAt,
      finishedAt: new Date().toISOString(),
      baseUrl: config.baseUrl,
      typo3Version,
      majorVersion,
      phpVersion,
      aiProvider: plan.aiProvider,
      aiModel: plan.aiModel,
      instruction: plan.instruction,
      wholeTesting: plan.wholeTesting,
      dryRun: true,
      qaPageUid: null,
      qaPageUrl: null,
      testedCTypes: [],
      testedPlugins: [],
      testedTables: [],
      testedModules: [],
      summary: { total: skippedResults.length, passed: 0, failed: 0, skipped: skippedResults.length, blocked: 0 },
      results: skippedResults,
      issues: [],
    };
    writeFileSync(join(outDir, "results.json"), JSON.stringify(dryRes, null, 2), "utf8");
    return QaRunResultSchema.parse(dryRes);
  }

  const hasCeOrPluginTests = plan.testCases.some(
    (tc) => tc.targetType === "content_element" || tc.targetType === "plugin",
  );
  const hasRecordTests = plan.testCases.some((tc) => tc.targetType === "record");

  let target: TargetSite | undefined;
  const needsTarget = hasCeOrPluginTests || hasRecordTests || plan.testCases.some((tc) =>
    tc.targetType === "steps" && (tc.steps ?? []).some((step) =>
      (step.action === "createRecord" && step.pid === undefined) ||
      (step.action === "gotoUrl" && step.area !== "backend") ||
      step.action === "gotoModule"));
  if (needsTarget || discovery) {
    if (!discovery && needsTarget) {
      // Agent-written plans run with only --plan; read the current sites automatically.
      discovery = await runDiscover({ config, reuseCache: true });
    }
    if (needsTarget) {
      target = selectTargetSite(config, discovery);
      console.log("[run] QA parent page: " + target.parentPid + (target.site ? " (site " + target.site.identifier + ")" : ""));
      if (config.typo3Cli && discovery?.availability && discovery.availability.pid !== target.parentPid) {
        discovery = await runDiscover({ config, reuseCache: true });
      }
    }
  }

  let qaPageUid = target?.parentPid ?? 0;
  let qaPageSlug = "/";
  let qaFolderUid = target?.parentPid ?? 0;
  let frontendBase = target?.frontendBase ?? config.baseUrl;
  const parentPid = options.worker?.parentPid ?? target?.parentPid ?? 0;

  if (options.worker) {
    qaPageUid = options.worker.qaPageUid;
    qaPageSlug = options.worker.qaPageSlug;
    qaFolderUid = options.worker.qaFolderUid;
    frontendBase = options.worker.frontendBase;
    manifest.qaPageUid = qaPageUid;
    manifest.qaFolderUid = qaFolderUid;
  } else if (config.typo3Cli) {
    if (hasCeOrPluginTests) {
      const pageRes = createFixtureViaCli(config.typo3Cli, "create-page", runId, "--pid=" + parentPid);
      qaPageUid = pageRes.uid;
      qaPageSlug = pageRes.slug || "/qa-agent-" + runId;
      manifest.qaPageUid = qaPageUid;
      manifest.records.push({ table: "pages", uid: qaPageUid, pid: parentPid });
      // An explicit parent page may belong to a different site than the first one.
      if (pageRes.site) {
        frontendBase = frontendBaseForSite(config, pageRes.site, discovery?.sites ?? []);
        if (target) target = { ...target, site: pageRes.site, frontendBase };
      }
    }
    if (hasRecordTests) {
      const folderRes = createFixtureViaCli(config.typo3Cli, "create-folder", runId, "--pid=" + parentPid);
      qaFolderUid = folderRes.uid;
      manifest.qaFolderUid = qaFolderUid;
      manifest.records.push({ table: "pages", uid: qaFolderUid, pid: parentPid });
    }
  }

  let qaPageUrl = joinUrl(frontendBase, qaPageSlug);
  const refreshQaPageUrl = () => {
    qaPageUrl = joinUrl(frontendBase, qaPageSlug);
  };
  const adapter = getAdapterForVersion(majorVersion);
  const secrets = [config.bePassword, config.xaiApiKey, config.cursorApiKey].filter((s): s is string => Boolean(s));

  const ownsBrowser = !options.worker;
  const browser = options.worker?.browser ?? await chromium.launch({ headless: config.headless });
  const context = await newQaContext(browser, {
    viewport: { width: 1440, height: 900 },
    ...(options.worker?.storageState ? { storageState: options.worker.storageState } : {}),
  });
  if (options.recordTrace) {
    await context.tracing.start({ screenshots: true, snapshots: true });
  }

  const bePage = await context.newPage();
  const fePage = await context.newPage();

  const results: TestCaseResult[] = [];
  const allIssues: QaIssue[] = [];
  const testedCTypes = new Set<string>();
  const testedPlugins = new Set<string>();
  const testedTables = new Set<string>();
  const testedModules = new Set<string>();
  const a11yResults: A11yResult[] = [];

  try {
    if (!options.worker) {
      await adapter.login(bePage, config.baseUrl, config.beUser, config.bePassword);
    } else {
      await bePage.goto(config.baseUrl.replace(/\/+$/, "") + "/typo3", { waitUntil: "domcontentloaded", timeout: 30000 });
      await bePage.locator(adapter.selectors.contentIframe).first().waitFor({ state: "attached", timeout: 20000 });
    }

    for (const tc of plan.testCases) {
      let configRaceAttempt = 0;
      retryCase: while (true) {
      configRaceAttempt++;
      const tcStart = Date.now();
      const consoleErrors: string[] = [];
      const failedRequests: string[] = [];
      const tcScreenshots: string[] = [];
      const tcIssues: QaIssue[] = [];

      const onConsole = (msg: { type: () => string; text: () => string }) => {
        if (msg.type() === "error") consoleErrors.push(redactSecrets(msg.text(), secrets));
      };
      // Do not carry an error page from the previous test into this one.
      if (parseSiteError(await fePage.content().catch(() => ""))) await fePage.goto("about:blank").catch(() => {});
      for (const frame of bePage.frames()) {
        if (frame !== bePage.mainFrame() && parseSiteError(await frame.content().catch(() => ""))) {
          await frame.goto("about:blank").catch(() => {});
        }
      }
      const watcher = watchSiteErrors([bePage, fePage]);
      let siteError: { error: SiteError; area: string } | null = null;

      const onResponse = (res: { status: () => number; url: () => string }) => {
        if (res.status() >= 400 && !res.url().includes("favicon.ico")) {
          failedRequests.push(`HTTP ${res.status()} ${res.url()}`);
        }
      };

      bePage.on("console", onConsole);
      bePage.on("response", onResponse);
      fePage.on("console", onConsole);
      fePage.on("response", onResponse);

      let status: TestCaseResult["status"] = "passed";
      let details = "";
      const availability = checkCase(tc, discovery, Boolean(config.typo3Cli));
      let phpErrors: string[] = [];

      try {
        if (!availability.allowed) throw new SkipCaseError(availability.reason);
        // ============================================================
        // BRANCH 1: BACKEND MODULE SMOKE CHECK
        // ============================================================
        if (tc.targetType === "steps") {
          const outcome = await runStepsCase(tc.steps ?? [], {
            config,
            context,
            adapter,
            runId,
            shotsDir,
            manifestRecords: manifest.records,
            parentPid: target?.parentPid,
            frontendBase,
          }, tc.id);
          if (outcome.siteError) siteError = outcome.siteError;
          status = outcome.passed ? "passed" : "failed";
          details = [...outcome.log, ...outcome.failures].join(" | ");
          tcScreenshots.push(...outcome.screenshots);
          phpErrors.push(...outcome.phpErrors);
          for (const f of outcome.failures) {
            tcIssues.push({
              severity: "high",
              title: tc.name + ": " + f.split(":")[0],
              testCaseId: tc.id,
              expected: "All steps succeed",
              actual: f,
              reproSteps: outcome.log,
              screenshot: outcome.screenshots[outcome.screenshots.length - 1],
            });
          }
        }
        // ============================================================
        // BRANCH 1: BACKEND MODULE SMOKE CHECK
        // ============================================================
        else if (tc.targetType === "module" && tc.moduleIdentifier) {
          testedModules.add(tc.moduleIdentifier);
          await adapter.dismissUnsavedModalIfPresent(bePage);
          const modRes = await adapter.openBackendModule(bePage, tc.moduleIdentifier);
          phpErrors = modRes.phpErrors;

          // Accessibility audit of key backend modules (non-blocking).
          if (modRes.opened && ["dashboard", "web_layout", "web_list", "records"].includes(tc.moduleIdentifier)) {
            try {
              const audit = await runAxeAudit(bePage, `${config.baseUrl}/typo3 (module ${tc.moduleIdentifier})`);
              a11yResults.push(audit);
            } catch {
              // Non-blocking
            }
          }

          if (!modRes.opened || phpErrors.length > 0) {
            status = "failed";
            const shot = join(shotsDir, `${tc.id}-module-fail.png`);
            await bePage.screenshot({ path: shot, fullPage: true });
            tcScreenshots.push(shot);
            tcIssues.push({
              severity: "critical",
              title: `Backend module "${tc.moduleIdentifier}" failed or rendered an exception`,
              testCaseId: tc.id,
              expected: "Module opens without PHP/TYPO3 exceptions.",
              actual: phpErrors.join(" | ") || "Module could not be opened",
              reproSteps: [`Log into ${config.baseUrl}/typo3`, `Click module "${tc.moduleIdentifier}"`],
              screenshot: shot,
            });
          } else {
            details = `Backend module "${tc.moduleIdentifier}" opened cleanly without PHP/TYPO3 exceptions.`;
          }
        }
        // ============================================================
        // BRANCH 2: GENERIC TCA RECORD TABLE TEST (News, tt_address, tx_*)
        // ============================================================
        else if (tc.targetType === "record" && tc.table) {
          testedTables.add(tc.table);
          const labelField = tc.labelField || "title";
          const taggedFields: Record<string, string | boolean | number> = { ...tc.fields };
          const tag = `[QA-AGENT ${runId}]`;
          if (typeof taggedFields[labelField] === "string" && !String(taggedFields[labelField]).includes(tag)) {
            taggedFields[labelField] = `${taggedFields[labelField]} ${tag}`;
          } else if (taggedFields[labelField] === undefined) {
            taggedFields[labelField] = `QA ${tc.table} ${tag}`;
          }

          await adapter.dismissUnsavedModalIfPresent(bePage);
          const formFrame = await adapter.openNewRecordForm(bePage, tc.table, qaFolderUid);
          for (const [fieldName, value] of Object.entries(taggedFields)) {
            await adapter.fillFormField(formFrame, fieldName, value, tc.table);
          }
          const saveRes = await adapter.saveForm(formFrame, tc.table);
          const createdUid = saveRes.savedUid;
          phpErrors = [...saveRes.phpErrors];
          if (createdUid) {
            manifest.records.push({ table: tc.table, uid: createdUid, pid: qaFolderUid });
          }

          if (saveRes.flashErrors.length > 0 || phpErrors.length > 0 || (!createdUid && config.typo3Cli)) {
            status = "failed";
            const shot = join(shotsDir, `${tc.id}-record-fail.png`);
            await bePage.screenshot({ path: shot, fullPage: true });
            tcScreenshots.push(shot);
            tcIssues.push({
              severity: "high",
              title: `Failed to save ${tc.table} record`,
              testCaseId: tc.id,
              expected: `Record in ${tc.table} saves without errors`,
              actual: [...saveRes.flashErrors, ...phpErrors].join("; ") || "Form did not persist",
              reproSteps: [
                `Open List/Records module on folder PID ${qaFolderUid}`,
                `Create new record in table ${tc.table}`,
                `Fill fields and click Save`,
              ],
              screenshot: shot,
            });
          } else {
            details = `Created ${tc.table} record${createdUid ? ` (UID ${createdUid})` : ""} via FormEngine.`;

            if (createdUid && config.typo3Cli) {
              const row = verifyDbRow(config.typo3Cli, tc.table, createdUid, runId);
              if (!row) {
                status = "failed";
                tcIssues.push({
                  severity: "high",
                  title: `Saved ${tc.table} UID ${createdUid} not found in DB`,
                  testCaseId: tc.id,
                  expected: `Row ${createdUid} exists in ${tc.table}`,
                  actual: "Row not found",
                  reproSteps: [`Inspect ${tc.table} UID ${createdUid}`],
                });
              } else {
                details += " DB row verified.";
              }
            }

            // Edit pass: append "(edited)" to label field and save again
            if (status === "passed" && typeof taggedFields[labelField] === "string") {
              const editedLabel = `${taggedFields[labelField]} (edited)`;
              await adapter.fillFormField(formFrame, labelField, editedLabel, tc.table);
              const editSave = await adapter.saveForm(formFrame, tc.table);
              if (editSave.flashErrors.length === 0 && editSave.phpErrors.length === 0) {
                details += " Edit verified.";
              } else {
                status = "failed";
                tcIssues.push({
                  severity: "medium",
                  title: `Failed to edit ${tc.table} UID ${createdUid ?? "?"}`,
                  testCaseId: tc.id,
                  expected: "Edited label saves cleanly",
                  actual: [...editSave.flashErrors, ...editSave.phpErrors].join("; "),
                  reproSteps: [`Edit ${labelField} on ${tc.table} UID ${createdUid ?? "?"} and Save`],
                });
              }
            }

            await adapter.closeForm(formFrame);

            if (status === "passed" && tc.verifyWithPluginCtype && config.typo3Cli) {
              try {
                const feResp = await fePage.goto(qaPageUrl, { waitUntil: "networkidle", timeout: 15000 });
                const feStatus = feResp?.status() ?? 0;
                if (feStatus < 400) details += ` Frontend checked (HTTP ${feStatus}).`;
              } catch {
                // Non-fatal
              }
            }
          }
        }
        // ============================================================
        // BRANCH 3: CONTENT ELEMENT OR PLUGIN TEST (tt_content)
        // ============================================================
        else if (tc.ctype) {
          const tag = `[QA-AGENT ${runId}]`;
          const taggedFields: Record<string, string | boolean | number> = { ...tc.fields };
          if (typeof taggedFields.header === "string" && !String(taggedFields.header).includes(tag)) {
            taggedFields.header = `${taggedFields.header} ${tag}`;
          } else if (taggedFields.header === undefined) {
            taggedFields.header = `QA ${tc.ctype} ${tag}`;
          }

          if (config.typo3Cli && qaPageUid && !pageIsAlive(config.typo3Cli, qaPageUid, runId)) {
            console.log("[run] QA page " + qaPageUid + " is missing. Recreating it.");
            const pageRes = createFixtureViaCli(config.typo3Cli, "create-page", runId, recreatePageArgs(parentPid, options.worker?.qaPageSlug));
            qaPageUid = pageRes.uid;
            qaPageSlug = pageRes.slug || options.worker?.qaPageSlug || "/qa-agent-" + runId;
            refreshQaPageUrl();
            manifest.qaPageUid = qaPageUid;
            manifest.records.push({ table: "pages", uid: qaPageUid, pid: parentPid });
          }
          await adapter.dismissUnsavedModalIfPresent(bePage);
          let pageFrame: Frame;
          try {
            pageFrame = await adapter.openPageModule(bePage, qaPageUid);
          } catch (err) {
            if (!config.typo3Cli) throw err;
            console.log("[run] Could not open QA page " + qaPageUid + ". Recreating it.");
            const pageRes = createFixtureViaCli(config.typo3Cli, "create-page", runId, recreatePageArgs(parentPid, options.worker?.qaPageSlug));
            qaPageUid = pageRes.uid;
            qaPageSlug = pageRes.slug || options.worker?.qaPageSlug || "/qa-agent-" + runId;
            refreshQaPageUrl();
            manifest.qaPageUid = qaPageUid;
            manifest.records.push({ table: "pages", uid: qaPageUid, pid: parentPid });
            pageFrame = await adapter.openPageModule(bePage, qaPageUid);
          }
          const itemLabel = discovery?.plugins.find((p) => p.ctype === tc.ctype || p.identifier === tc.ctype)?.label
            || discovery?.contentElements.find((c) => c.ctype === tc.ctype)?.label;
          let formFrame: Frame;
          let usedEditForm = false;
          if (config.forceHidden && (tc.useEditForm || availability.hidden)) {
            formFrame = await adapter.openNewContentEditForm(bePage, pageFrame, qaPageUid, tc.ctype, tc.listType);
            usedEditForm = true;
          } else {
            try {
              formFrame = await adapter.openNewContentWizard(bePage, pageFrame, tc.ctype, tc.wizardGroup, itemLabel);
            } catch (err) {
              if (!(err instanceof WizardItemMissingError)) throw err;
              if (!availability.allowed) throw new SkipCaseError(availability.reason || UNAVAILABLE_REASON);
              console.log("[run] " + err.message + " Opening the record edit form directly.");
              formFrame = await adapter.openNewContentEditForm(bePage, pageFrame, qaPageUid, tc.ctype, tc.listType);
              usedEditForm = true;
            }
          }
          await adapter.ensureFormCType(formFrame, tc.ctype);
          if (tc.targetType === "plugin") testedPlugins.add(tc.ctype);
          else testedCTypes.add(tc.ctype);

          for (const [fieldName, value] of Object.entries(taggedFields)) {
            await adapter.fillFormField(formFrame, fieldName, value, "tt_content");
          }
          const pluginDef = discovery?.plugins.find((p) => p.ctype === tc.ctype || p.identifier === tc.ctype);
          const flexValues = { ...(tc.flexFormFields || {}) };
          for (const field of pluginDef?.flexFormFields ?? []) {
            if (!field.required || field.name in flexValues) continue;
            if (field.foreignTable || field.type === "file" || field.type === "group" || field.type === "inline") continue;
            flexValues[field.name] = sampleRequiredValue(field.name, field.type, tc.id);
          }
          const ceDef = discovery?.contentElements.find((c) => c.ctype === tc.ctype);
          for (const field of ceDef?.fields ?? []) {
            if (!field.required || field.name in taggedFields || field.name === "CType") continue;
            if (field.foreignTable || field.type === "file" || field.type === "group" || field.type === "inline") continue;
            taggedFields[field.name] = sampleRequiredValue(field.name, field.type, tc.id);
            await adapter.fillFormField(formFrame, field.name, taggedFields[field.name], "tt_content");
          }
          for (const [ffKey, ffVal] of Object.entries(flexValues)) {
            await adapter.fillFlexFormField(formFrame, ffKey, ffVal);
          }

          const selectedCType = await adapter.readFormCType(formFrame);
          if (selectedCType && selectedCType !== tc.ctype) {
            throw new Error("The form selected CType " + selectedCType + " instead of " + tc.ctype + ".");
          }

          const saveRes = await adapter.saveForm(formFrame, "tt_content");
          const createdUid = saveRes.savedUid;
          phpErrors = [...saveRes.phpErrors];
          if (createdUid) {
            manifest.records.push({ table: "tt_content", uid: createdUid, pid: qaPageUid });
          }

          if (saveRes.flashErrors.length > 0 || phpErrors.length > 0) {
            status = "failed";
            const shot = join(shotsDir, `${tc.id}-be-fail.png`);
            await bePage.screenshot({ path: shot, fullPage: true });
            tcScreenshots.push(shot);
            tcIssues.push({
              severity: "high",
              title: `Backend save failed for ${tc.ctype}`,
              testCaseId: tc.id,
              expected: `Content element ${tc.ctype} saves cleanly via FormEngine`,
              actual: [...saveRes.flashErrors, ...phpErrors].join("; ") || "Form did not persist",
              reproSteps: [
                `Open Page module on PID ${qaPageUid}`,
                `Create new ${tc.ctype}`,
                `Fill fields and click Save`,
              ],
              screenshot: shot,
            });
          } else {
            details = `Created ${tc.ctype}${createdUid ? ` (UID ${createdUid})` : ""} via FormEngine.`;
            if (usedEditForm) details += " Used the direct record edit form fallback (defVals) because the element is hidden from the wizard.";

            if (createdUid && config.typo3Cli) {
              const row = verifyDbRow(config.typo3Cli, "tt_content", createdUid, runId);
              if (row && String(row.CType) === tc.ctype) {
                details += " DB value verified.";
              } else {
                const formErrors = await adapter.collectFormEngineErrors(formFrame).catch(() => [] as string[]);
                const actualType = row ? String(row.CType ?? "") : "";
                throw new Error(
                  (usedEditForm ? "The direct edit form" : "The content form") +
                    " did not save the requested CType " + tc.ctype +
                    (actualType ? " (saved CType " + actualType + ")" : " (record missing after save)") +
                    (formErrors.length ? ". FormEngine: " + formErrors.join("; ") : saveRes.flashErrors.length ? ". FormEngine: " + saveRes.flashErrors.join("; ") : "."),
                );
              }
            }

            await adapter.closeForm(formFrame);

            // Frontend verification
            const feResp = await fePage.goto(qaPageUrl, { waitUntil: "networkidle", timeout: 20000 });
            const feStatus = feResp?.status() ?? 0;
            const feHtml = await fePage.content();
            const feBodyText = await fePage.locator("body").innerText().catch(() => "");
            const fePhpErrors = detectPhpOrTypo3ErrorsInHtml(feHtml, feBodyText);
            phpErrors.push(...fePhpErrors);

            if (feStatus >= 400 || fePhpErrors.length > 0) {
              status = "failed";
              const shot = join(shotsDir, `${tc.id}-fe-fail.png`);
              await fePage.screenshot({ path: shot, fullPage: true });
              tcScreenshots.push(shot);
              tcIssues.push({
                severity: "critical",
                title: `Frontend error on ${qaPageUrl} after adding ${tc.ctype}`,
                testCaseId: tc.id,
                expected: "HTTP 200 with no PHP/TYPO3 exceptions",
                actual: `HTTP ${feStatus}; errors: ${fePhpErrors.join("; ") || "none"}`,
                reproSteps: [`Open ${qaPageUrl}`],
                screenshot: shot,
              });
            } else if (tc.expectedFrontendText && tc.expectedFrontendText.length > 0) {
              const missing = tc.expectedFrontendText.filter((txt) => !feBodyText.includes(txt));
              if (missing.length > 0 && tc.ctype.startsWith("dce_") && feStatus < 400 && fePhpErrors.length === 0) {
                details += ` Frontend rendered cleanly (HTTP ${feStatus}); the DCE template did not print the header.`;
              } else if (missing.length > 0) {
                status = "failed";
                const shot = join(shotsDir, `${tc.id}-fe-missing.png`);
                await fePage.screenshot({ path: shot, fullPage: true });
                tcScreenshots.push(shot);
                tcIssues.push({
                  severity: "medium",
                  title: `Expected text missing on frontend for ${tc.ctype}`,
                  testCaseId: tc.id,
                  expected: `Frontend page contains "${missing.join(", ")}"`,
                  actual: "Text not found in rendered frontend body",
                  reproSteps: [`Open ${qaPageUrl}`, `Search for "${missing[0]}"`],
                  screenshot: shot,
                });
              } else {
                details += ` Frontend rendered "${tc.expectedFrontendText[0]}" (HTTP ${feStatus}).`;
              }
            } else {
              details += ` Frontend rendered cleanly (HTTP ${feStatus}).`;
            }
          }
        }
      } catch (err) {
        if (err instanceof SkipCaseError) {
          status = "skipped";
          details = "Skipped: " + err.message;
          console.log("[run] " + tc.id + " skipped: " + err.message);
        } else {
        siteError = await watcher.check(true);
        await adapter.dismissUnsavedModalIfPresent(bePage).catch(() => {});
        // Leave any half-filled form so the next test case starts from a clean module view.
        try {
          const fr = bePage.frames().find((f) => f !== bePage.mainFrame());
          if (fr) await adapter.closeForm(fr);
          await adapter.dismissUnsavedModalIfPresent(bePage).catch(() => {});
        } catch {
          // best effort
        }
        status = "failed";
        const msg = err instanceof Error ? err.message : String(err);
        details = `Error: ${msg}`;
        const shot = join(shotsDir, `${tc.id}-error.png`);
        await bePage.screenshot({ path: shot, fullPage: true }).catch(() => {});
        tcScreenshots.push(shot);
        tcIssues.push({
          severity: "high",
          title: `Execution error on ${tc.table || tc.ctype || tc.moduleIdentifier || tc.id}`,
          testCaseId: tc.id,
          expected: "Test case executes without uncaught automation error",
          actual: msg,
          reproSteps: [`Run test case ${tc.id} (${tc.name})`],
          screenshot: shot,
        });
        }
      } finally {
        if (!siteError) {
          if (status === "failed") siteError = await watcher.check(true);
          else siteError = await watcher.check(false);
        }
        watcher.stop();
        bePage.off("console", onConsole);
        bePage.off("response", onResponse);
        fePage.off("console", onConsole);
        fePage.off("response", onResponse);
      }

      if (siteError) {
        const found = siteError as { error: SiteError; area: string };
        const message = redactSecrets(formatSiteError(found.error, found.area), secrets);
        status = "failed";
        let shot = tcScreenshots[tcScreenshots.length - 1];
        if (!shot) {
          shot = join(shotsDir, tc.id + "-site-error.png");
          await (found.area === "Frontend" ? fePage : bePage).screenshot({ path: shot, fullPage: true }).catch(() => {});
          tcScreenshots.push(shot);
        }
        const previous = tc.targetType === "steps" ? details.split(" | ").filter((d) => !d.includes(message)) : [];
        details = message + (previous.length ? " | " + previous.join(" | ") : "");
        phpErrors = [message, ...phpErrors.filter((e) => e !== message)];
        const issue: QaIssue = {
          severity: "critical",
          title: found.error.classification
            ? found.error.classification + (found.error.extension ? ": " + found.error.extension : "")
            : found.area + " error on " + (tc.table || tc.ctype || tc.moduleIdentifier || tc.id),
          testCaseId: tc.id,
          expected: "The page opens without HTTP 500 or TYPO3 exceptions.",
          actual: message,
          reproSteps: ["Log into " + config.baseUrl + "/typo3", "Run test case " + tc.id + " (" + tc.name + ")"],
          screenshot: shot,
          ...(found.error.file ? { likelyCause: (found.error.extension ? "Extension " + found.error.extension + ": " : "") + found.error.file + ":" + (found.error.line ?? "") } : {}),
        };
        if (/NullSite|No site configuration found/i.test(found.error.message)) {
          issue.suggestedFix = "The page is not inside a TYPO3 site. Set QA_SITE to the site identifier or QA_PARENT_PID to a page inside that site.";
        }
        // Keep other assertion errors, but remove duplicates and generic automation-timeout issues.
        for (let i = tcIssues.length - 1; i >= 0; i--) {
          if (tcIssues[i].title.startsWith("Execution error on ") || tcIssues[i].actual.includes(message)) tcIssues.splice(i, 1);
        }
        tcIssues.unshift(issue);
      }

      if (status === "failed") {
        const advice = failureAdvice(details + " " + tcIssues.map((i) => i.actual).join(" "), tc.name);
        for (const issue of tcIssues) {
          if (!issue.likelyCause) issue.likelyCause = advice.likelyCause;
          if (!issue.suggestedFix) issue.suggestedFix = advice.suggestedFix;
        }
        if (!tcIssues.length) {
          tcIssues.push({
            severity: "high",
            title: tc.name + " failed",
            testCaseId: tc.id,
            expected: "The case passes",
            actual: details,
            reproSteps: ["Run test case " + tc.id],
            likelyCause: advice.likelyCause,
            suggestedFix: advice.suggestedFix,
          });
        }
        details = details + " Likely cause: " + advice.likelyCause + " Fix: " + advice.suggestedFix;
      }

      if (
        status === "failed" &&
        configRaceAttempt < 2 &&
        /getLocalConfiguration\(\): Return value must be of type array, int returned/.test(details + " " + phpErrors.join(" "))
      ) {
        console.log("[run] TYPO3 configuration file read raced. Retrying " + tc.id + ".");
        continue retryCase;
      }

      if (tcIssues.length > 0) allIssues.push(...tcIssues);
      results.push({
        id: tc.id,
        name: tc.name,
        category: tc.category,
        targetType: tc.targetType,
        ctype: tc.ctype,
        table: tc.table,
        moduleIdentifier: tc.moduleIdentifier,
        status,
        durationMs: Date.now() - tcStart,
        frontendUrl: tc.targetType === "content_element" || tc.targetType === "plugin" ? qaPageUrl : undefined,
        details,
        consoleErrors,
        failedRequests,
        phpErrors,
        screenshots: tcScreenshots,
        issues: tcIssues,
      });
      appendProgress(outDir, results[results.length - 1]);
      break;
      }
    }

    // Run axe-core accessibility audit on the frontend QA page (non-blocking unless --a11y-strict)
    if (hasCeOrPluginTests && !options.worker?.skipA11y) {
      try {
        await fePage.goto(qaPageUrl, { waitUntil: "networkidle", timeout: 20000 });
        const audit = await runAxeAudit(fePage, qaPageUrl);
        a11yResults.push(audit);
        const severe = a11yResults.reduce((n, a) => n + a.byImpact.critical + a.byImpact.serious, 0);
        if (severe > 0) {
          allIssues.push({
            severity: options.a11yStrict ? "high" : "low",
            title: `Accessibility (axe-core): ${a11yResults.reduce((n, a) => n + a.byImpact.critical, 0)} critical, ${a11yResults.reduce((n, a) => n + a.byImpact.serious, 0)} serious violation(s) across ${a11yResults.length} audited page(s)`,
            expected: "0 critical/serious axe-core accessibility violations.",
            actual: audit.violations
              .filter((v) => v.impact === "critical" || v.impact === "serious")
              .slice(0, 5)
              .map((v) => `[${v.impact}] ${v.id}: ${v.description}`)
              .join("; "),
            reproSteps: [`Open ${qaPageUrl} and run axe-core`],
          });
          if (options.a11yStrict) {
            results.push({
              id: "a11y-strict",
              name: "Frontend Accessibility Gate (axe-core --a11y-strict)",
              category: "positive",
              targetType: "content_element",
              ctype: "a11y",
              status: "failed",
              durationMs: 0,
              frontendUrl: qaPageUrl,
              details: `${severe} critical/serious axe-core violation(s) found.`,
              consoleErrors: [],
              failedRequests: [],
              phpErrors: [],
              screenshots: [],
              issues: [],
            });
          }
        }
      } catch {
        // Non-blocking
      }
    }
  } finally {
    if (options.recordTrace) {
      await context.tracing.stop({ path: join(outDir, "trace.zip") }).catch(() => {});
    }
    if (ownsBrowser) await browser.close();
  }

  const manifestPath = join(outDir, options.worker ? "qa-manifest-w" + (options.worker.workerIndex ?? options.worker.qaPageUid) + ".json" : "qa-manifest.json");
  manifest.createdUsers = readCreatedQaUsers();
  writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), "utf8");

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
    typo3Version,
    majorVersion,
    phpVersion,
    aiProvider: plan.aiProvider,
    aiModel: plan.aiModel,
    instruction: plan.instruction,
    wholeTesting: plan.wholeTesting,
    dryRun: false,
    qaPageUid: hasCeOrPluginTests ? qaPageUid : null,
    qaPageUrl: hasCeOrPluginTests ? qaPageUrl : null,
    qaFolderUid: hasRecordTests ? qaFolderUid : null,
    manifestPath,
    testedCTypes: Array.from(testedCTypes),
    testedPlugins: Array.from(testedPlugins),
    testedTables: Array.from(testedTables),
    testedModules: Array.from(testedModules),
    unavailable: [
      ...unavailableItems(discovery, Boolean(config.typo3Cli)),
      ...plan.testCases.flatMap((tc) => {
        const r = results.find((x) => x.id === tc.id);
        if (!r || r.status !== "skipped" || !r.details?.startsWith("Skipped: ")) return [];
        const name = tc.listType || tc.ctype || tc.table || tc.id;
        const type: "content_element" | "plugin" | "record" = tc.targetType === "plugin" ? "plugin" : tc.targetType === "record" ? "record" : "content_element";
        if (unavailableItems(discovery, Boolean(config.typo3Cli)).some((u) => u.name === name)) return [];
        return [{ type, name, reason: r.details.slice("Skipped: ".length) }];
      }).filter((u, i, all) => all.findIndex((x) => x.type === u.type && x.name === u.name) === i),
    ],
    summary,
    results,
    issues: allIssues,
    a11y: a11yResults,
  };

  if (!options.worker) writeFileSync(join(outDir, "results.json"), JSON.stringify(finalResult, null, 2), "utf8");
  return QaRunResultSchema.parse(finalResult);
}

async function runQaSuiteParallel(options: RunOptions): Promise<QaRunResult> {
  const { config, plan, runId } = options;
  let discovery = options.discovery;
  if (!discovery) discovery = await runDiscover({ config, reuseCache: true });
  const target = selectTargetSite(config, discovery);
  const parentPid = target.parentPid;
  const startedAt = new Date().toISOString();
  const outDir = resolve(options.outDir || config.outputDir || "qa-reports", `qa-${runId}`);
  mkdirSync(join(outDir, "screenshots"), { recursive: true });

  const pageRes = createFixtureViaCli(config.typo3Cli, "create-page", runId, "--pid=" + parentPid);
  let frontendBase = target.frontendBase;
  if (pageRes.site) frontendBase = frontendBaseForSite(config, pageRes.site, discovery.sites ?? []);
  const parentPageUid = pageRes.uid;
  const parentSlug = pageRes.slug || "/qa-agent-" + runId;

  let folderUid = parentPid;
  const hasRecordTests = plan.testCases.some((tc) => tc.targetType === "record");
  if (hasRecordTests) {
    folderUid = createFixtureViaCli(config.typo3Cli, "create-folder", runId, "--pid=" + parentPid).uid;
  }

  const workerCount = Math.min(config.workers, plan.testCases.length);
  const workerPages: { uid: number; slug: string }[] = [];
  for (let i = 0; i < workerCount; i++) {
    const slug = "/qa-agent-" + runId.toLowerCase().replace(/[^a-z0-9-]+/g, "-") + "-w" + (i + 1);
    const child = createFixtureViaCli(
      config.typo3Cli,
      "create-page",
      runId,
      `--pid=${parentPageUid} --title=QA-worker-${i + 1} --fields={"slug":"${slug}"}`,
    );
    workerPages.push({ uid: child.uid, slug: child.slug || slug });
  }

  const adapter = getAdapterForVersion(discovery.majorVersion ?? plan.majorVersion ?? 14);
  const browser = await chromium.launch({ headless: config.headless });
  const loginContext = await newQaContext(browser, { viewport: { width: 1440, height: 900 } });
  const loginPage = await loginContext.newPage();
  await adapter.login(loginPage, config.baseUrl, config.beUser, config.bePassword);
  const storageState = await loginContext.storageState();
  await loginContext.close();

  const shards: TestPlan["testCases"][] = Array.from({ length: workerCount }, () => []);
  plan.testCases.forEach((tc, i) => shards[i % workerCount].push(tc));
  console.log("[run] Using " + workerCount + " worker(s), each on its own QA sub-page.");

  try {
    const workerResults = await Promise.all(shards.map((cases, i) => runQaSuite({
      ...options,
      discovery,
      plan: { ...plan, testCases: cases },
      worker: {
        browser,
        storageState,
        qaPageUid: workerPages[i].uid,
        qaPageSlug: workerPages[i].slug,
        qaFolderUid: folderUid,
        parentPid: parentPageUid,
        frontendBase,
        skipA11y: true,
        workerIndex: i + 1,
      },
    })));

    const results = plan.testCases.map((tc) => workerResults.flatMap((r) => r.results).find((r) => r.id === tc.id)!).filter(Boolean);
    const issues = workerResults.flatMap((r) => r.issues);
    const mergedManifest: QaManifest = {
      runId,
      baseUrl: config.baseUrl,
      createdAt: startedAt,
      qaPageUid: parentPageUid,
      qaFolderUid: hasRecordTests ? folderUid : undefined,
      records: [
        { table: "pages", uid: parentPageUid, pid: parentPid },
        ...workerPages.map((p) => ({ table: "pages", uid: p.uid, pid: parentPageUid })),
        ...(hasRecordTests ? [{ table: "pages", uid: folderUid, pid: parentPid }] : []),
        ...workerResults.flatMap((r) => {
          try {
            return r.manifestPath ? (JSON.parse(readFileSync(r.manifestPath, "utf8")) as QaManifest).records.filter((x) => x.table !== "pages") : [];
          } catch {
            return [];
          }
        }),
      ],
      createdUsers: readCreatedQaUsers(),
    };
    const manifestPath = join(outDir, "qa-manifest.json");
    writeFileSync(manifestPath, JSON.stringify(mergedManifest, null, 2), "utf8");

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
      typo3Version: discovery.typo3Version,
      majorVersion: discovery.majorVersion,
      phpVersion: discovery.phpVersion,
      aiProvider: plan.aiProvider,
      aiModel: plan.aiModel,
      instruction: plan.instruction,
      wholeTesting: plan.wholeTesting,
      dryRun: false,
      qaPageUid: parentPageUid,
      qaPageUrl: joinUrl(frontendBase, parentSlug),
      qaFolderUid: hasRecordTests ? folderUid : null,
      manifestPath,
      testedCTypes: Array.from(new Set(workerResults.flatMap((r) => r.testedCTypes))),
      testedPlugins: Array.from(new Set(workerResults.flatMap((r) => r.testedPlugins))),
      testedTables: Array.from(new Set(workerResults.flatMap((r) => r.testedTables))),
      testedModules: Array.from(new Set(workerResults.flatMap((r) => r.testedModules))),
      unavailable: workerResults[0]?.unavailable ?? [],
      summary,
      results,
      issues,
      a11y: [],
    };
    writeFileSync(join(outDir, "results.json"), JSON.stringify(finalResult, null, 2), "utf8");
    return QaRunResultSchema.parse(finalResult);
  } finally {
    await browser.close();
  }
}
