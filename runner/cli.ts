import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Command } from "commander";
import { loadConfig } from "./config.js";
import { runCompare } from "./compare/compare.js";
import { runCleanup } from "./qa/cleanup.js";
import { runDiscover } from "./qa/discover.js";
import { runPlan } from "./qa/plan.js";
import { runQaSuite } from "./qa/run.js";
import { writeHtmlReport } from "./report/html.js";
import { DiscoverySchema, TestPlanSchema } from "./types.js";

const program = new Command();

program
  .name("qa-agent")
  .description("Autonomous TYPO3 Backend QA/QC Agent & Upgrade Comparison Runner (Grok + Cursor + Playwright)")
  .version("1.0.0");

program
  .command("discover")
  .description("Discover TYPO3 version, sites, CTypes, plugins, FlexForms, extensions, modules, and permissions")
  .option("-u, --url <url>", "Target TYPO3 base URL")
  .option("--cli <cmd>", "TYPO3 CLI command prefix (e.g. 'ddev exec vendor/bin/typo3')")
  .option("--be-user <user>", "Backend username for permissions inspection / UI fallback")
  .option("--ui-fallback", "Force Playwright backend UI discovery instead of CLI")
  .option("-o, --out <file>", "Output JSON path", "qa-reports/discovery.json")
  .action(async (opts) => {
    const config = loadConfig({
      ...(opts.url ? { baseUrl: opts.url } : {}),
      ...(opts.cli ? { typo3Cli: opts.cli } : {}),
      ...(opts.beUser ? { beUser: opts.beUser } : {}),
    });
    const outFile = resolve(opts.out);
    const discovery = await runDiscover({
      config,
      beUserForPerms: opts.beUser,
      outFile,
      forceUiFallback: Boolean(opts.uiFallback),
    });
    console.log(
      `[discover] TYPO3 ${discovery.typo3Version} (PHP ${discovery.phpVersion}) | ${discovery.contentElements.length} CEs, ${discovery.plugins.length} plugins, ${discovery.modules.length} modules -> ${outFile}`,
    );
  });

program
  .command("plan")
  .description("Generate a structured QA TestPlan JSON using Grok, Cursor CLI, Cursor IDE (--from-file), or rule-based planner")
  .option("-d, --discover <file>", "Discovery JSON path", "qa-reports/discovery.json")
  .option("-i, --instruction <text>", "Natural-language testing instruction", "Test standard content elements and plugins")
  .option("--provider <mode>", "AI provider override: auto | grok | cursor | rules")
  .option("--from-file <file>", "Load and validate a TestPlan JSON written by Cursor IDE or a human")
  .option("--max-cases <n>", "Maximum test cases for rule-based planner", "8")
  .option("-o, --out <file>", "Output TestPlan JSON path", "qa-reports/plan.json")
  .action(async (opts) => {
    const config = loadConfig({
      ...(opts.provider ? { aiProvider: opts.provider } : {}),
    });
    const discovery = opts.fromFile
      ? undefined
      : DiscoverySchema.parse(JSON.parse(readFileSync(resolve(opts.discover), "utf8")));

    const outFile = resolve(opts.out);
    const plan = await runPlan({
      discovery,
      instruction: opts.instruction,
      config,
      fromFile: opts.fromFile ? resolve(opts.fromFile) : undefined,
      outFile,
      maxCases: Number(opts.maxCases) || 8,
    });
    console.log(
      `[plan] Generated ${plan.testCases.length} test case(s) via ${plan.aiProvider}${plan.aiModel ? ` (${plan.aiModel})` : ""} -> ${outFile}`,
    );
  });

program
  .command("run")
  .description("Execute a TestPlan in the real TYPO3 backend & frontend via Playwright")
  .option("-p, --plan <file>", "TestPlan JSON path", "qa-reports/plan.json")
  .option("-d, --discover <file>", "Optional Discovery JSON path for context/safety metadata")
  .option("-u, --url <url>", "Target TYPO3 base URL")
  .option("--cli <cmd>", "TYPO3 CLI command prefix")
  .option("--run-id <id>", "Explicit run ID tag")
  .option("--dry-run", "Simulate without writing any records to TYPO3")
  .option("--trace", "Record Playwright trace.zip")
  .option("-o, --out-dir <dir>", "Output directory")
  .action(async (opts) => {
    const config = loadConfig({
      ...(opts.url ? { baseUrl: opts.url } : {}),
      ...(opts.cli ? { typo3Cli: opts.cli } : {}),
      ...(opts.dryRun ? { dryRun: true } : {}),
      ...(opts.outDir ? { outputDir: opts.outDir } : {}),
    });
    const plan = TestPlanSchema.parse(JSON.parse(readFileSync(resolve(opts.plan), "utf8")));
    const discovery = opts.discover
      ? DiscoverySchema.parse(JSON.parse(readFileSync(resolve(opts.discover), "utf8")))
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
    console.log(
      `[run] Run ${result.runId} finished: ${result.summary.passed}/${result.summary.total} passed, ${result.summary.failed} failed, ${result.summary.skipped} skipped.`,
    );
    console.log(`[run] Results JSON: ${resolve(outBase, "results.json")}`);
    console.log(`[run] HTML Report:  ${htmlPath}`);
    if (result.summary.failed > 0) {
      process.exitCode = 1;
    }
  });

program
  .command("compare")
  .description("Compare ANY two TYPO3 versions (baseline read-only vs candidate) with visual, text, error, and inventory diffs")
  .requiredOption("--baseline <url>", "Baseline TYPO3 URL (treated as read-only)")
  .requiredOption("--candidate <url>", "Candidate TYPO3 URL")
  .option("--baseline-discover <file>", "Baseline discovery JSON path")
  .option("--candidate-discover <file>", "Candidate discovery JSON path")
  .option("--slugs <list>", "Comma-separated slugs to compare instead of crawling (e.g. '/,/about,/services')")
  .option("--max-pages <n>", "Max pages to crawl on baseline", "10")
  .option("--mask <selectors>", "Comma-separated CSS selectors to mask in screenshots")
  .option("--provider <mode>", "AI provider override: auto | grok | cursor | rules")
  .option("--verdict-from-file <file>", "Load CompareVerdict JSON written by Cursor IDE or a human")
  .option("--run-id <id>", "Explicit run ID")
  .option("-o, --out-dir <dir>", "Output directory")
  .action(async (opts) => {
    const config = loadConfig({
      ...(opts.provider ? { aiProvider: opts.provider } : {}),
      ...(opts.outDir ? { outputDir: opts.outDir } : {}),
    });

    const result = await runCompare({
      baselineUrl: opts.baseline,
      candidateUrl: opts.candidate,
      config,
      baselineDiscoverFile: opts.baselineDiscover ? resolve(opts.baselineDiscover) : undefined,
      candidateDiscoverFile: opts.candidateDiscover ? resolve(opts.candidateDiscover) : undefined,
      verdictFromFile: opts.verdictFromFile ? resolve(opts.verdictFromFile) : undefined,
      slugs: opts.slugs ? String(opts.slugs).split(",").map((s) => s.trim()).filter(Boolean) : undefined,
      maxPages: Number(opts.maxPages) || 10,
      maskSelectors: opts.mask ? String(opts.mask).split(",").map((s) => s.trim()).filter(Boolean) : [],
      outDir: opts.outDir,
      runId: opts.runId,
    });

    const outBase = resolve(opts.outDir ?? config.outputDir, `compare-${result.runId}`);
    const htmlPath = writeHtmlReport(resolve(outBase, "compare-results.json"), resolve(outBase, "report.html"));
    console.log(
      `[compare] Verdict: ${result.verdict.verdict.toUpperCase()} (${result.verdict.parityScore}% parity) | AI: ${result.aiProvider}`,
    );
    console.log(`[compare] Results JSON: ${resolve(outBase, "compare-results.json")}`);
    console.log(`[compare] HTML Report:  ${htmlPath}`);
  });

program
  .command("report")
  .description("Render a self-contained HTML report from a QA results.json or compare-results.json")
  .requiredOption("-i, --input <file>", "Input results JSON path")
  .option("-o, --out <file>", "Output HTML path", "qa-reports/report.html")
  .action((opts) => {
    const htmlPath = writeHtmlReport(resolve(opts.input), resolve(opts.out));
    console.log(`[report] Self-contained HTML report written to ${htmlPath}`);
  });

program
  .command("cleanup")
  .description("Delete ONLY TYPO3 records tagged with [QA-AGENT <runId>]")
  .requiredOption("--run-id <id>", "Run ID tag to clean up")
  .option("-u, --url <url>", "Target TYPO3 base URL (for safety host check)")
  .option("--cli <cmd>", "TYPO3 CLI command prefix")
  .option("--dry-run", "List tagged records without deleting")
  .option("--hard", "Hard-delete rows after DataHandler soft-delete")
  .action(async (opts) => {
    const config = loadConfig({
      ...(opts.url ? { baseUrl: opts.url } : {}),
      ...(opts.cli ? { typo3Cli: opts.cli } : {}),
      ...(opts.dryRun ? { dryRun: true } : {}),
    });
    const res = await runCleanup({
      runId: opts.runId,
      config,
      dryRun: Boolean(opts.dryRun),
      hard: Boolean(opts.hard),
    });
    console.log(`[cleanup] ${res.details}`);
  });

program.parseAsync(process.argv).catch((err) => {
  console.error(`[qa-agent] Error: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
