import { startUiServer } from "./ui/server.js";
import { findProjectDir } from "./project.js";
import { runBackendComparison } from "./compare/backend.js";
import { inspectProject } from "./project.js";
import { qaFetch } from "./http-auth.js";
import { computeCoverage, coverageLimit } from "./coverage.js";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { Command } from "commander";
import { generateRunId, loadConfig } from "./config.js";
import { detectPhpCoverageDriver, runCodeCheck } from "./code/check.js";
import { runCompare } from "./compare/compare.js";
import { keepQaUser, removeQaUsersAndFiles, runCleanup } from "./qa/cleanup.js";
import { describeDiscovery, runDiscover } from "./qa/discover.js";
import { logDiscoveryWarnings, parseDiscoveryLenient } from "./qa/discovery-parse.js";
import { installExtension } from "./install-extension.js";
import { ddevProjectMissing, typo3CliCwd } from "./config.js";
import { runPlan } from "./qa/plan.js";
import { runQaSuite } from "./qa/run.js";
import { applyEditorCredentials, ensureBackendUser, parseRole } from "./qa/user.js";
import { writeHtmlReport } from "./report/html.js";
import { Discovery, parseTestPlan } from "./types.js";
import { runSetupCommand } from "./setup/command.js";
import { buildRetestPlan, selectFailedCases } from "./report/retest.js";
import { writeClientSummary } from "./report/summary.js";
import { join } from "node:path";

const program = new Command();
program.option("--env-file <file>", "Read settings from this env file instead of ./.env (or set QA_ENV_FILE)");

program
  .name("qa-agent")
  .description("Autonomous TYPO3 Backend QA/QC Agent & Upgrade Comparison Runner")
  .version("2.3.0");

// ====================================================
// MAIN COMMAND 1: test (one-shot discover -> plan -> run -> report -> cleanup)
// ====================================================
program
  .command("test [instruction]")
  .description("One-shot QA run: discover, plan, run, HTML report, and cleanup (use --all for whole testing)")
  .option("--all", "Whole testing: all CEs, plugins, record tables, backend modules, and frontend checks")
  .option("--code <extPath>", "Also run optional code quality check (PHPStan, PHPUnit, Infection) on an extension")
  .option("--keep", "Skip cleanup after the run so you can inspect created QA records")
  .option("--keep-user", "Keep the QA backend user and group after the run (default: remove them)")
  .option("--max-cases <n>", "Maximum test cases (QA_MAX_CASES)")
  .option("--a11y-strict", "Fail the run if serious or critical axe-core accessibility violations are found")
  .option("-u, --url <url>", "Target TYPO3 base URL")
  .option("--cli <cmd>", "TYPO3 CLI command prefix (leave empty for UI-only cloud mode)")
  .option("--ui-fallback", "Force backend UI discovery and UI cleanup")
  .option("--provider <mode>", "Optional AI provider override: rules | auto | grok | cursor")
  .option("--plan <file>", "Run a TestPlan JSON written by the host agent (see skills/typo3-qa/references/plan-schema.md)")
  .option("--run-id <id>", "Explicit run ID tag")
  .option("--dry-run", "Preview without writing to TYPO3")
  .option("--role <role>", "Backend role to test with: admin (QA_BE_*) | editor (QA_EDITOR_*)", "admin")
  .option("--create-user", "If login fails, create the QA backend user non-interactively (approved hosts with CLI only)")
  .option("--force-hidden", "Create hidden but allowed content elements through the record edit form")
  .option("-o, --out-dir <dir>", "Output directory")
  .action(async (instructionArg: string | undefined, opts) => {
    const wholeTesting = Boolean(opts.all);
    const instruction =
      instructionArg ||
      (wholeTesting ? "Test everything (whole testing)" : "Test standard content elements");

    const config = loadConfig({
      ...(opts.forceHidden ? { forceHidden: true } : {}),
      ...(opts.url ? { baseUrl: opts.url } : {}),
      ...(opts.cli !== undefined ? { typo3Cli: opts.cli } : {}),
      ...(opts.uiFallback ? { typo3Cli: "" } : {}),
      ...(opts.provider ? { aiProvider: opts.provider } : {}),
      ...(opts.dryRun ? { dryRun: true } : {}),
      ...(opts.outDir ? { outputDir: opts.outDir } : {}),
    });

    const role = parseRole(opts.role);
    if (role === "editor") applyEditorCredentials(config);
    if (!config.dryRun) {
      const ok = await ensureBackendUser(config, { role, create: Boolean(opts.createUser) });
      if (!ok) {
        throw new Error("Backend login check failed. Stopping before creating QA data.");
      }
    }

    const runId = opts.runId ?? generateRunId();
    const outBase = resolve(opts.outDir ?? config.outputDir, `qa-${runId}`);
    mkdirSync(outBase, { recursive: true });

    console.log(`[qa-agent] Starting ${wholeTesting ? "WHOLE TESTING" : "QA test"} (runId=${runId}) on ${config.baseUrl}`);

    // 1. Discover
    const discoveryPath = resolve(outBase, "discovery.json");
    const discovery = await runDiscover({
      config,
      outFile: discoveryPath,
      forceUiFallback: Boolean(opts.uiFallback),
      reuseCache: !opts.uiFallback,
    });
    console.log(
      `[1/4 discover] ${describeDiscovery(discovery)}`,
    );

    // 2. Plan
    const planPath = resolve(outBase, "plan.json");
    const plan = await runPlan({
      discovery,
      instruction,
      config,
      fromFile: opts.plan ? resolve(opts.plan) : undefined,
      outFile: planPath,
      wholeTesting,
      maxCases: opts.maxCases ? Number(opts.maxCases) : undefined,
    });
    console.log(`[2/4 plan]     ${plan.testCases.length} test case(s) via ${plan.aiProvider}${plan.aiModel ? ` (${plan.aiModel})` : ""}`);
    const coverage = computeCoverage(discovery, plan, coverageLimit(opts.maxCases ? Number(opts.maxCases) : undefined, wholeTesting));
    writeFileSync(resolve(outBase, "coverage.json"), JSON.stringify(coverage, null, 2), "utf8");
    const covered = (plan.instruction || instruction).toLowerCase();
    const groupRun = wholeTesting || plan.wholeTesting || /\b(all|every|everything|content elements|plugins|records|record tables|modules)\b/.test(covered);
    if (groupRun || coverage.limited) console.log(`[2/4 plan]     Coverage: ${coverage.groups.map((g) => g.group + " " + g.tested + "/" + g.possible).join(", ")}`);
    if (coverage.limited) console.warn(`[2/4 plan]     WARNING: ${coverage.message}`);

    // 3. Run
    const result = await runQaSuite({
      plan,
      discovery,
      config,
      runId,
      outDir: opts.outDir,
      a11yStrict: Boolean(opts.a11yStrict),
    });

    // Optional code quality check when --code <extPath> is passed
    if (opts.code) {
      console.log(`[code]         Running PHPStan/PHPUnit/Infection on ${opts.code}...`);
      result.codeCheck = runCodeCheck({ extensionPath: String(opts.code), runId });
      writeFileSync(resolve(outBase, "results.json"), JSON.stringify(result, null, 2), "utf8");
    }

    const htmlPath = writeHtmlReport(resolve(outBase, "results.json"), resolve(outBase, "report.html"));
    console.log(
      `[3/4 run]      ${result.summary.passed}/${result.summary.total} passed, ${result.summary.failed} failed, ${result.summary.skipped} skipped`,
    );

    // 4. Cleanup (unless --keep or --dry-run)
    if (!opts.keep && !config.dryRun) {
      const clean = await runCleanup({
        runId,
        config,
        manifestPath: result.manifestPath ?? undefined,
        hard: Boolean(config.typo3Cli),
        applicationContext: discovery.applicationContext,
      });
      console.log(`[4/4 cleanup]  ${clean.details}`);
    } else {
      console.log(`[4/4 cleanup]  Skipped (${config.dryRun ? "dry-run" : "--keep"}).`);
    }
    if (!config.dryRun) {
      if (keepQaUser(opts.keepUser)) {
        console.log("[4/4 cleanup]  QA user kept (--keep-user or QA_KEEP_USER).");
      } else {
        const note = removeQaUsersAndFiles(config);
        if (note) console.log(`[4/4 cleanup]  ${note}`);
      }
    }

    console.log(`\nReport: ${htmlPath}`);
    if (result.summary.failed > 0) {
      process.exitCode = 1;
    }
  });

// ====================================================
// MAIN COMMAND 2: compare <baselineUrl> <candidateUrl>
// ====================================================
program
  .command("compare [baselineUrl] [candidateUrl]")
  .description("Compare ANY two TYPO3 versions (baseline read-only vs candidate)")
  .option("--baseline <url>", "Baseline TYPO3 URL (alternative to positional arg)")
  .option("--candidate <url>", "Candidate TYPO3 URL (alternative to positional arg)")
  .option("--baseline-discover <file>", "Baseline discovery JSON path")
  .option("--candidate-discover <file>", "Candidate discovery JSON path")
  .option("--slugs <list>", "Comma-separated slugs to compare instead of crawling")
  .option("--max-pages <n>", "Max pages to crawl on baseline (default 10, or 30 for staging vs live)")
  .option("--mask <selectors>", "Comma-separated CSS selectors to mask in screenshots")
  .option("--provider <mode>", "Optional AI provider override: rules | auto | grok | cursor")
  .option("--verdict-from-file <file>", "Load CompareVerdict JSON written by host agent or human")
  .option("--run-id <id>", "Explicit run ID")
  .option("-o, --out-dir <dir>", "Output directory")
  .option("--old-project <dir>", "Old/live TYPO3 project folder for the backend comparison (QA_OLD_PROJECT_DIR)")
  .option("--new-project <dir>", "New/staging TYPO3 project folder for the backend comparison (QA_NEW_PROJECT_DIR)")
  .option("--no-backend", "Skip the backend comparison")
  .action(async (posBase: string | undefined, posCand: string | undefined, opts) => {
    const mode = (process.env.QA_MODE ?? "").trim();
    let baselineUrl = posBase || opts.baseline;
    let candidateUrl = posCand || opts.candidate;
    let stagingLive = false;
    if (!baselineUrl && !candidateUrl && mode === "upgrade") {
      baselineUrl = process.env.QA_OLD_URL;
      candidateUrl = process.env.QA_NEW_URL;
      if (baselineUrl && candidateUrl) console.log(`[compare] Upgrade ${process.env.QA_SOURCE_VERSION ?? "?"} -> ${process.env.QA_TARGET_VERSION ?? "?"}: ${baselineUrl} (old) vs ${candidateUrl} (new)`);
    } else if (!baselineUrl && !candidateUrl && mode === "staging-live") {
      baselineUrl = process.env.QA_LIVE_URL;
      candidateUrl = process.env.QA_STAGING_URL;
      stagingLive = true;
      if (baselineUrl && candidateUrl) console.log(`[compare] Staging vs live: ${candidateUrl} (staging) vs ${baselineUrl} (live, read-only)`);
    }
    if (!baselineUrl || !candidateUrl) {
      throw new Error("Provide baseline and candidate URLs: qa-agent compare <baselineUrl> <candidateUrl> (or run setup with mode upgrade / staging-live)");
    }
    const maxPagesDefault = stagingLive || mode === "staging-live" ? Number(process.env.QA_COMPARE_MAX_PAGES) || 30 : 10;

    const config = loadConfig({
      ...(opts.provider ? { aiProvider: opts.provider } : {}),
      ...(opts.outDir ? { outputDir: opts.outDir } : {}),
    });

    const result = await runCompare({
      baselineUrl,
      candidateUrl,
      config,
      baselineDiscoverFile: opts.baselineDiscover ? resolve(opts.baselineDiscover) : undefined,
      candidateDiscoverFile: opts.candidateDiscover ? resolve(opts.candidateDiscover) : undefined,
      verdictFromFile: opts.verdictFromFile ? resolve(opts.verdictFromFile) : undefined,
      slugs: opts.slugs ? String(opts.slugs).split(",").map((s) => s.trim()).filter(Boolean) : undefined,
      maxPages: opts.maxPages !== undefined ? Number(opts.maxPages) || maxPagesDefault : maxPagesDefault,
      stagingLive,
      maskSelectors: opts.mask ? String(opts.mask).split(",").map((s) => s.trim()).filter(Boolean) : [],
      outDir: opts.outDir,
      runId: opts.runId,
    });

    const outBase = resolve(opts.outDir ?? config.outputDir, `compare-${result.runId}`);
    if (opts.backend !== false) {
      const side = (dir: string | undefined) => {
        if (!dir || !existsSync(dir)) return undefined;
        const info = inspectProject(dir);
        return info ? { cli: info.typo3Cli, dir: info.projectDir } : undefined;
      };
      const oldDir = opts.oldProject ?? process.env.QA_OLD_PROJECT_DIR;
      const newDir = opts.newProject ?? process.env.QA_NEW_PROJECT_DIR ?? (mode !== "staging-live" && mode !== "upgrade" ? process.env.QA_PROJECT_DIR : undefined);
      const backend = runBackendComparison(side(oldDir), side(newDir));
      if (backend.gridCheck?.pages?.length && backend.gridCheck.applicable) {
        const bad: string[] = [];
        for (const pid of backend.gridCheck.pages.slice(0, 20)) {
          const u = candidateUrl.replace(/\/$/, "") + "/index.php?id=" + pid;
          try {
            const res = await qaFetch(u, { method: "GET" });
            if (res.status >= 400) bad.push(pid + " (HTTP " + res.status + ")");
          } catch {
            bad.push(pid + " (no response)");
          }
        }
        backend.differences.push(bad.length
          ? { area: "Grid to container", severity: "high", message: "Pages with containers that do not render: " + bad.join(", ") }
          : { area: "Grid to container", severity: "info", message: "All " + Math.min(backend.gridCheck.pages.length, 20) + " page(s) with grids/containers render on the new site." });
      }
      const file = resolve(outBase, "compare-results.json");
      const data = JSON.parse(readFileSync(file, "utf8"));
      data.backend = backend;
      const serious = backend.differences.filter((x) => x.severity === "high");
      if (serious.length && data.verdict) {
        data.verdict.backendDifferences = serious.length;
        if (/match|pass|ok/i.test(String(data.verdict.verdict))) data.verdict.verdict = "differences found";
        data.verdict.summary = String(data.verdict.summary ?? "") + " Backend comparison found " + serious.length + " high-severity difference(s).";
        result.verdict.verdict = data.verdict.verdict;
      }
      writeFileSync(file, JSON.stringify(data, null, 2), "utf8");
      if (!backend.available) console.log("[compare] Backend: " + backend.note);
      else {
        console.log("[compare] Backend: " + backend.differences.length + " difference(s), " + serious.length + " high");
        for (const x of backend.differences) console.log("  [" + x.severity + "] " + x.area + ": " + x.message);
      }
    }
    const htmlPath = writeHtmlReport(resolve(outBase, "compare-results.json"), resolve(outBase, "report.html"));
    console.log(
      `[compare] Verdict: ${result.verdict.verdict.toUpperCase()} (${result.verdict.parityScore}% parity) | AI: ${result.aiProvider}`,
    );
    console.log(`Report: ${htmlPath}`);
  });

// ====================================================
// MAIN COMMAND 3: doctor (environment check & seamless setup)
// ====================================================
program
  .command("doctor")
  .description("Check Node, Playwright, DDEV/TYPO3 CLI, .env, and optional code tools (pass --fix to auto-setup)")
  .option("--fix", "Install Playwright Chromium and create .env from .env.example if missing")
  .option("--with-code-tools", "Also check/hint PHPStan, PHPUnit, Infection, and PHP coverage driver")
  .option("--with-testing-skill", "Install companion lufox-digital/typo3-testing-skill into .agents/skills/typo3-testing")
  .option("-u, --url <url>", "Target TYPO3 base URL")
  .option("--cli <cmd>", "TYPO3 CLI command prefix (leave empty for UI-only cloud mode)")
  .option("--create-user", "If login fails, create the QA backend user non-interactively and save credentials to .env")
  .option("--role <role>", "Role to check or create: admin | editor", "admin")
  .option("--username <name>", "Username for the QA user to create (default: qa_bot, or qa_editor for editors)")
  .option("--reset-password", "With --create-user: reset the password of an existing user previously created by qa:user")
  .action(async (opts) => {
    const role = parseRole(opts.role);
    const nodeMajor = Number(process.versions.node.split(".")[0]);
    console.log(`Node.js:          v${process.versions.node} ${nodeMajor >= 20 ? "✓" : "✗ (need >= 20)"}`);

    const hasDdev = spawnSync("which", ["ddev"], { encoding: "utf8" }).status === 0;
    const hasLocalTypo3 = existsSync(resolve("vendor/bin/typo3"));
    const detectedCli = hasDdev
      ? "ddev exec vendor/bin/typo3"
      : hasLocalTypo3
        ? "vendor/bin/typo3"
        : "(none — will use backend UI fallback)";
    const configuredCli = opts.cli !== undefined ? String(opts.cli) : (process.env.QA_TYPO3_CLI ?? "");
    console.log(`TYPO3 CLI:        ${configuredCli || detectedCli}`);
    if (configuredCli) {
      const cliCwd = (process.env.QA_PROJECT_DIR ?? "").trim();
      console.log(`CLI working dir:  ${cliCwd || process.cwd()}${cliCwd ? " (QA_PROJECT_DIR)" : ""}`);
      if (ddevProjectMissing(configuredCli)) {
        console.log("DDEV project:     Not found here. DDEV commands fail with \"could not find a project\".");
        console.log("                  Fix: set QA_PROJECT_DIR=/path/to/typo3-project in .env (the folder containing .ddev), or run qa-agent from that folder.");
      }
      try {
        typo3CliCwd();
      } catch (err) {
        console.log(`QA_PROJECT_DIR:   ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    const hasEnv = existsSync(resolve(".env"));
    if (!hasEnv && opts.fix && existsSync(resolve(".env.example"))) {
      copyFileSync(resolve(".env.example"), resolve(".env"));
      console.log(".env:             Created from .env.example ✓");
    } else {
      console.log(`.env:             ${hasEnv ? "Present ✓" : "Missing (run with --fix or copy .env.example)"}`);
    }

    if (opts.fix) {
      console.log("Playwright:       Installing Chromium browser...");
      const args = ["playwright", "install", "chromium"];
      if (process.platform === "linux") args.push("--with-deps");
      spawnSync("npx", args, { stdio: "inherit" });
    } else {
      console.log("Playwright:       Run 'npx qa-agent doctor --fix' to ensure Chromium is installed.");
    }

    if (opts.withTestingSkill) {
      console.log("Testing Skill:    Installing lufox-digital/typo3-testing-skill...");
      const addRes = spawnSync(
        "npx",
        ["-y", "skills", "add", "https://github.com/lufox-digital/typo3-testing-skill", "--skill", "typo3-testing", "-y"],
        { stdio: "inherit" },
      );
      if (addRes.status !== 0 && !existsSync(resolve(".agents/skills/typo3-testing"))) {
        mkdirSync(resolve(".agents/skills"), { recursive: true });
        spawnSync("git", ["clone", "--depth", "1", "https://github.com/lufox-digital/typo3-testing-skill.git", resolve(".agents/skills/typo3-testing")], { stdio: "inherit" });
      }
    }
    if (opts.withCodeTools) {
      const driver = detectPhpCoverageDriver();
      console.log(`PHP Coverage:     ${driver ? `${driver} ✓` : "Not found (install php-pcov or xdebug for Infection)"}`);
      console.log("Code tools hint:  composer require --dev phpstan/phpstan saschaegerer/phpstan-typo3 phpunit/phpunit infection/infection");
    }

    const urlConfigured = Boolean(opts.url || process.env.QA_BASE_URL);
    if (opts.resetPassword && !opts.createUser) {
      throw new Error("--reset-password requires --create-user.");
    }
    if (!urlConfigured) {
      console.log("Backend login:    Skipped (set QA_BASE_URL in .env or pass --url).");
      if (opts.createUser) process.exitCode = 1;
      return;
    }
    const config = loadConfig({
      ...(opts.url ? { baseUrl: opts.url } : {}),
      ...(opts.cli !== undefined ? { typo3Cli: String(opts.cli) } : {}),
    });
    // Use the local TYPO3 CLI only when it exists here and the user did not explicitly disable it.
    if (!config.typo3Cli && opts.cli === undefined && process.env.QA_TYPO3_CLI === undefined) {
      if (hasLocalTypo3) {
        config.typo3Cli = process.env.DDEV_SESSION_ID || !existsSync(resolve(".ddev")) ? "vendor/bin/typo3" : "ddev exec vendor/bin/typo3";
      }
    }
    const ok = await ensureBackendUser(config, {
      role,
      create: Boolean(opts.createUser),
      resetPassword: Boolean(opts.createUser && opts.resetPassword),
      username: opts.username ? String(opts.username) : undefined,
    });
    if (!ok && opts.createUser) process.exitCode = 1;
  });

// ====================================================
// OPTIONAL COMMAND: code <path-to-extension>
// ====================================================
program
  .command("code <extensionPath>")
  .description("Run optional code quality checks (PHPStan, PHPUnit, Infection) on a TYPO3 extension")
  .option("--max-escaped <n>", "Max escaped mutants to show in report", "10")
  .option("--bootstrap-tests", "Invoke installed typo3-testing skill setup-testing.sh on the extension before checking (off by default)")
  .option("--run-id <id>", "Explicit run ID")
  .option("-o, --out-dir <dir>", "Output directory", "qa-reports")
  .action((extensionPath: string, opts) => {
    const runId = opts.runId ?? generateRunId();
    const res = runCodeCheck({
      extensionPath,
      runId,
      maxEscaped: Number(opts.maxEscaped) || 10,
      bootstrapTests: Boolean(opts.bootstrapTests),
    });
    const outBase = resolve(opts.outDir, `code-${runId}`);
    mkdirSync(outBase, { recursive: true });
    const jsonPath = resolve(outBase, "code-results.json");
    writeFileSync(jsonPath, JSON.stringify(res, null, 2), "utf8");
    const htmlPath = writeHtmlReport(jsonPath, resolve(outBase, "report.html"));

    console.log(`[code] PHPStan:   ${res.phpstan.status} (${res.phpstan.errorCount} errors)${res.phpstan.reason ? ` — ${res.phpstan.reason}` : ""}`);
    console.log(`[code] PHPUnit:   ${res.phpunit.status} (${res.phpunit.tests} tests, ${res.phpunit.failures} failures)${res.phpunit.reason ? ` — ${res.phpunit.reason}` : ""}`);
    console.log(
      `[code] Infection: ${res.infection.status}${res.infection.msi !== null && res.infection.msi !== undefined ? ` (MSI ${res.infection.msi}%, Covered MSI ${res.infection.coveredMsi ?? "n/a"}%, escaped ${res.infection.escaped})` : ""}${res.infection.reason ? ` — ${res.infection.reason}` : ""}`,
    );
    console.log(`Report: ${htmlPath}`);
    if (res.phpstan.status === "failed" || res.phpunit.status === "failed") {
      process.exitCode = 1;
    }
  });

// ====================================================
// ADVANCED / LOWER-LEVEL COMMANDS
// ====================================================
program
  .command("discover")
  .description("[Advanced] Discover TYPO3 version, sites, CEs, plugins, record tables, extensions, and modules")
  .option("-u, --url <url>", "Target TYPO3 base URL")
  .option("--cli <cmd>", "TYPO3 CLI command prefix")
  .option("--be-user <user>", "Backend username for permissions / UI fallback")
  .option("--pid <pid>", "QA parent page UID used to resolve page TSconfig")
  .option("--ui-fallback", "Force Playwright backend UI discovery")
  .option("-o, --out <file>", "Output JSON path", "qa-reports/discovery.json")
  .action(async (opts) => {
    const config = loadConfig({
      ...(opts.url ? { baseUrl: opts.url } : {}),
      ...(opts.cli !== undefined ? { typo3Cli: opts.cli } : {}),
      ...(opts.beUser ? { beUser: opts.beUser } : {}),
      ...(opts.pid ? { parentPid: String(opts.pid) } : {}),
    });
    const outFile = resolve(opts.out);
    const discovery = await runDiscover({
      config,
      beUserForPerms: opts.beUser,
      outFile,
      forceUiFallback: Boolean(opts.uiFallback),
    });
    console.log(
      `[discover] ${describeDiscovery(discovery)} -> ${outFile}`,
    );
  });

program
  .command("plan")
  .description("[Advanced] Generate or validate (--from-file) a QA TestPlan JSON")
  .option("-d, --discover <file>", "Discovery JSON path", "qa-reports/discovery.json")
  .option("-i, --instruction <text>", "Natural-language testing instruction", "Test standard content elements")
  .option("--all", "Whole testing plan (CEs + plugins + record tables + modules)")
  .option("--provider <mode>", "Optional AI provider override: rules | auto | grok | cursor")
  .option("--from-file <file>", "Load and validate a TestPlan JSON written by host agent or human")
  .option("--force-hidden", "Plan hidden but allowed content elements through the record edit form")
  .option("--max-cases <n>", "Maximum test cases for rule-based planner")
  .option("--selection <file>", "JSON file with the dashboard selection: { scope, items }")
  .option("-o, --out <file>", "Output TestPlan JSON path", "qa-reports/plan.json")
  .action(async (opts) => {
    const config = loadConfig({ ...(opts.provider ? { aiProvider: opts.provider } : {}), ...(opts.forceHidden ? { forceHidden: true } : {}) });
    const discovery = opts.fromFile
      ? undefined
      : ((): Discovery => { const r = parseDiscoveryLenient(JSON.parse(readFileSync(resolve(opts.discover), "utf8"))); logDiscoveryWarnings(r.warnings); return r.discovery; })();
    const outFile = resolve(opts.out);
    const plan = await runPlan({
      selection: opts.selection ? JSON.parse(readFileSync(resolve(opts.selection), "utf8")) : undefined,
      discovery,
      instruction: opts.instruction,
      config,
      fromFile: opts.fromFile ? resolve(opts.fromFile) : undefined,
      outFile,
      maxCases: opts.maxCases ? Number(opts.maxCases) : undefined,
      wholeTesting: Boolean(opts.all),
    });
    console.log(`[plan] Generated ${plan.testCases.length} test case(s) via ${plan.aiProvider} -> ${outFile}`);
  });

program
  .command("run")
  .description("[Advanced] Execute a TestPlan JSON via Playwright")
  .option("-p, --plan <file>", "TestPlan JSON path", "qa-reports/plan.json")
  .option("-d, --discover <file>", "Optional Discovery JSON path")
  .option("-u, --url <url>", "Target TYPO3 base URL")
  .option("--cli <cmd>", "TYPO3 CLI command prefix")
  .option("--run-id <id>", "Explicit run ID tag")
  .option("--dry-run", "Simulate without writing to TYPO3")
  .option("--force-hidden", "Create hidden but allowed content elements through the record edit form")
  .option("--trace", "Record Playwright trace.zip")
  .option("-o, --out-dir <dir>", "Output directory")
  .action(async (opts) => {
    const config = loadConfig({
      ...(opts.forceHidden ? { forceHidden: true } : {}),
      ...(opts.url ? { baseUrl: opts.url } : {}),
      ...(opts.cli !== undefined ? { typo3Cli: opts.cli } : {}),
      ...(opts.dryRun ? { dryRun: true } : {}),
      ...(opts.outDir ? { outputDir: opts.outDir } : {}),
    });
    const plan = parseTestPlan(JSON.parse(readFileSync(resolve(opts.plan), "utf8")));
    const discovery = opts.discover
      ? ((): Discovery => { const r = parseDiscoveryLenient(JSON.parse(readFileSync(resolve(opts.discover), "utf8"))); logDiscoveryWarnings(r.warnings); return r.discovery; })()
      : undefined;

    const result = await runQaSuite({
      plan,
      discovery,
      config,
      runId: opts.runId,
      outDir: opts.outDir,
      recordTrace: Boolean(opts.trace),
    });

    const outBase = resolve(opts.outDir ?? config.outputDir, `qa-${result.runId}`);
    const htmlPath = writeHtmlReport(resolve(outBase, "results.json"), resolve(outBase, "report.html"));
    console.log(`[run] Run ${result.runId}: ${result.summary.passed}/${result.summary.total} passed, ${result.summary.failed} failed.`);
    console.log(`Results: ${resolve(outBase, "results.json")}`);
    console.log(`Report: ${htmlPath}`);
    if (result.manifestPath) console.log(`Cleanup: npx qa-agent cleanup --run-id ${result.runId} --manifest ${result.manifestPath}`);
    if (result.summary.failed > 0) process.exitCode = 1;
  });

program
  .command("report")
  .description("[Advanced] Render a self-contained HTML report from QA, Compare, or Code results JSON")
  .requiredOption("-i, --input <file>", "Input results JSON path")
  .option("-o, --out <file>", "Output HTML path", "qa-reports/report.html")
  .action((opts) => {
    const htmlPath = writeHtmlReport(resolve(opts.input), resolve(opts.out));
    console.log(`[report] Self-contained HTML report written to ${htmlPath}`);
  });

program
  .command("cleanup")
  .description("[Advanced] Delete ONLY TYPO3 records tagged [QA-AGENT <runId>] or listed in qa-manifest.json")
  .requiredOption("--run-id <id>", "Run ID tag to clean up")
  .option("-u, --url <url>", "Target TYPO3 base URL")
  .option("--cli <cmd>", "TYPO3 CLI command prefix")
  .option("--manifest <file>", "Path to qa-manifest.json (required for UI cleanup when CLI is absent)")
  .option("--dry-run", "List matching records without deleting")
  .option("--hard", "Hard-delete rows after DataHandler soft-delete")
  .option("--keep-user", "Keep the QA backend user and group")
  .action(async (opts) => {
    const config = loadConfig({
      ...(opts.url ? { baseUrl: opts.url } : {}),
      ...(opts.cli !== undefined ? { typo3Cli: opts.cli } : {}),
      ...(opts.dryRun ? { dryRun: true } : {}),
    });
    const res = await runCleanup({
      runId: opts.runId,
      config,
      manifestPath: opts.manifest ? resolve(opts.manifest) : undefined,
      dryRun: Boolean(opts.dryRun),
      hard: Boolean(opts.hard),
    });
    console.log(`[cleanup] ${res.details}`);
    if (!keepQaUser(opts.keepUser)) {
      const note = removeQaUsersAndFiles(config, Boolean(opts.dryRun));
      if (note) console.log(`[cleanup] ${note}`);
    }
  });

// ====================================================
// SETUP: browser page (default), --cli questions, or flags for headless use
// ====================================================
program
  .command("ui")
  .description("Open the local QA dashboard (projects, settings, run, progress, reports, discovery)")
  .option("--project <dir>", "TYPO3 project folder (default: detected from the current folder)")
  .option("--port <n>", "Port (default 4322, or a free port)")
  .option("--no-open", "Do not open the browser, only print the dashboard URL")
  .action(async (opts) => {
    const dir = opts.project ? resolve(opts.project) : findProjectDir(process.cwd());
    await startUiServer({ projectDir: dir, port: opts.port ? Number(opts.port) : undefined, open: opts.open !== false });
    await new Promise(() => undefined);
  });

program
  .command("setup")
  .description("Open the setup page in the browser (or use --cli / flags) and save <project>/.qa-agent/.env")
  .option("--project <dir>", "TYPO3 project folder (default: detected from the current folder)")
  .option("--cli", "Ask the setup questions in the terminal instead of the browser")
  .option("--no-open", "Do not open the browser, only print the setup URL")
  .option("--port <n>", "Port for the setup page (default 4321, or a free port)")
  .option("--non-interactive", "Save the given flags without questions or browser")
  .option("--print", "Show the saved settings (passwords shown only as set/not set)")
  .option("--test", "Run the connection checks after saving (non-interactive or --cli)")
  .option("--install-type <type>", "composer | classic")
  .option("--typo3-cli <cmd>", "TYPO3 CLI command")
  .option("--mode <mode>", "local | staging-live | upgrade")
  .option("--url <url>", "Local / test site URL")
  .option("--be-login <mode>", "auto (create qa_bot) | existing")
  .option("--be-user <name>", "Existing backend username")
  .option("--be-password <password>", "Existing backend password")
  .option("--staging-url <url>", "Staging URL")
  .option("--live-url <url>", "Live URL (read-only)")
  .option("--old-url <url>", "Old site URL (upgrade, read-only)")
  .option("--new-url <url>", "New site URL (upgrade)")
  .option("--source-version <major>", "Upgrade source version: 11 | 12 | 13 | 14")
  .option("--target-version <major>", "Upgrade target version: 11 | 12 | 13 | 14")
  .option("--local-http-user <user>", "Basic auth user for the local site")
  .option("--local-http-password <password>", "Basic auth password for the local site")
  .option("--staging-http-user <user>", "Basic auth user for staging")
  .option("--staging-http-password <password>", "Basic auth password for staging")
  .option("--live-http-user <user>", "Basic auth user for live")
  .option("--live-http-password <password>", "Basic auth password for live")
  .option("--old-http-user <user>", "Basic auth user for the old site")
  .option("--old-http-password <password>", "Basic auth password for the old site")
  .option("--new-http-user <user>", "Basic auth user for the new site")
  .option("--new-http-password <password>", "Basic auth password for the new site")
  .option("--live-be-user <user>", "Optional read-only backend user on live")
  .option("--live-be-password <password>", "Optional read-only backend password on live")
  .option("--old-be-user <user>", "Optional read-only backend user on the old site")
  .option("--old-be-password <password>", "Optional read-only backend password on the old site")
  .option("--confirm-not-production", "Confirm the staging/new host is not production (adds it to QA_ALLOWED_HOSTS)")
  .option("--max-pages <n>", "Max pages for staging vs live / compare")
  .action(async (opts) => {
    await runSetupCommand(opts);
  });

// ====================================================
// RETEST: rerun only the failed cases of an earlier run
// ====================================================
program
  .command("retest <reportDir>")
  .description("Rerun only the failed test cases of an earlier run (report folder or results.json)")
  .option("--keep", "Skip cleanup after the run")
  .option("-o, --out-dir <dir>", "Output directory")
  .action(async (reportDir: string, opts) => {
    const sel = selectFailedCases(reportDir);
    if (sel.failedIds.length === 0) {
      console.log("[retest] No failed cases in " + sel.reportDir + ". Nothing to retest.");
      return;
    }
    const plan = buildRetestPlan(sel);
    console.log("[retest] Retesting " + plan.testCases.length + " failed case(s): " + sel.failedNames.join(", "));
    const config = loadConfig({ ...(opts.outDir ? { outputDir: opts.outDir } : {}) });
    const ok = await ensureBackendUser(config, { role: "admin", create: false });
    if (!ok) throw new Error("Backend login check failed. Stopping before creating QA data.");
    const runId = generateRunId();
    const outBase = resolve(opts.outDir ?? config.outputDir, "qa-" + runId);
    mkdirSync(outBase, { recursive: true });
    writeFileSync(resolve(outBase, "plan.json"), JSON.stringify(plan, null, 2), "utf8");
    const discoveryFile = join(sel.reportDir, "discovery.json");
    const discovery = existsSync(discoveryFile)
      ? parseDiscoveryLenient(JSON.parse(readFileSync(discoveryFile, "utf8"))).discovery
      : await runDiscover({ config, outFile: resolve(outBase, "discovery.json") });
    if (existsSync(discoveryFile)) copyFileSync(discoveryFile, resolve(outBase, "discovery.json"));
    const result = await runQaSuite({ plan, discovery, config, runId, outDir: opts.outDir });
    const htmlPath = writeHtmlReport(resolve(outBase, "results.json"), resolve(outBase, "report.html"));
    console.log("[retest] " + result.summary.passed + "/" + result.summary.total + " passed, " + result.summary.failed + " failed.");
    if (!opts.keep) {
      const clean = await runCleanup({ runId, config, manifestPath: result.manifestPath ?? undefined, hard: Boolean(config.typo3Cli), applicationContext: discovery.applicationContext });
      console.log("[retest] Cleanup: " + clean.details);
    }
    if (!opts.keep && !keepQaUser(false)) {
      const note = removeQaUsersAndFiles(config);
      if (note) console.log("[retest] " + note);
    }
    console.log("\nReport: " + htmlPath);
    if (result.summary.failed > 0) process.exitCode = 1;
  });

// ====================================================
// SUMMARY: plain-language client summary (HTML + PDF)
// ====================================================
program
  .command("summary <reportDir>")
  .description("Write a plain-language client summary (client-summary.html and client-summary.pdf) for a report folder")
  .option("--client <name>", "Client name")
  .option("--language <lang>", "en | de")
  .option("--no-pdf", "Only write the HTML summary")
  .action(async (reportDir: string, opts) => {
    const out = await writeClientSummary({ reportDir, clientName: opts.client, language: opts.language, pdf: opts.pdf !== false });
    console.log("[summary] " + out.html);
    if (out.pdf) console.log("[summary] " + out.pdf);
  });

program
  .command("install-extension <projectDir>")

  .description("Copy the companion extension into <projectDir>/packages/qa_agent and install it (ddev composer require, extension:setup, cache:flush)")
  .option("--copy-only", "Only copy the extension into packages/qa_agent")
  .action((projectDir: string, opts) => {
    installExtension({ projectDir, copyOnly: Boolean(opts.copyOnly) });
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(`[qa-agent] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});

