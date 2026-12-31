import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateTestPlanWithRules } from "../runner/ai/rules.js";
import { parseInfectionJsonLog, runCodeCheck } from "../runner/code/check.js";
import { Discovery } from "../runner/types.js";

const richDiscovery: Discovery = {
  schemaVersion: "1.1",
  discoveredAt: "2026-12-31T00:00:00Z",
  typo3Version: "14.3.14",
  majorVersion: 14,
  phpVersion: "8.4.29",
  applicationContext: "Development",
  isProduction: false,
  sites: [{ identifier: "main", base: "http://127.0.0.1:8114/", rootPageId: 1, languages: [] }],
  contentElements: [
    { ctype: "header", label: "Header Only", group: "default", description: "", isCustom: false, hasFlexForm: false, fields: [] },
    { ctype: "text", label: "Text", group: "default", description: "", isCustom: false, hasFlexForm: false, fields: [] },
  ],
  plugins: [
    { registrationType: "ctype", identifier: "news_pi1", ctype: "news_pi1", listType: null, label: "News list", flexFormFields: [] },
  ],
  recordTables: [
    {
      table: "tx_news_domain_model_news",
      title: "News",
      isCustom: true,
      ctrl: { label: "title", hiddenField: "hidden", rootLevel: 0, hideTable: false, ignorePageTypeRestriction: true },
      storage: "any_page_or_folder",
      typeKeys: ["0"],
      fields: [{ name: "title", label: "Title", type: "input", required: true, eval: ["trim"], enableRichtext: false, items: [] }],
    },
    {
      table: "tt_address",
      title: "Address",
      isCustom: true,
      ctrl: { label: "name", hiddenField: "hidden", rootLevel: 0, hideTable: false, ignorePageTypeRestriction: true },
      storage: "any_page_or_folder",
      typeKeys: ["0"],
      fields: [{ name: "name", label: "Name", type: "input", required: false, eval: [], enableRichtext: false, items: [] }],
    },
    {
      table: "tx_qademoitems_domain_model_item",
      title: "QA Demo Item",
      isCustom: true,
      ctrl: { label: "title", hiddenField: "hidden", rootLevel: 0, hideTable: false, ignorePageTypeRestriction: true },
      storage: "any_page_or_folder",
      typeKeys: ["1"],
      fields: [{ name: "title", label: "Title", type: "input", required: true, eval: ["trim"], enableRichtext: false, items: [] }],
    },
  ],
  extensions: [],
  modules: [
    { identifier: "dashboard", parent: "", title: "Dashboard", path: "", standalone: true },
    { identifier: "web_layout", parent: "content", title: "Page", path: "", standalone: false },
  ],
  userPermissions: null,
};

test("Record tables are NOT tested by default on 'test all content elements'", () => {
  const plan = generateTestPlanWithRules(richDiscovery, "test all content elements");
  assert.equal(plan.testCases.some((tc) => tc.targetType === "record"), false);
  assert.ok(plan.testCases.some((tc) => tc.targetType === "content_element"));
});

test("Record tables ARE tested when specifically requested", () => {
  const pNews = generateTestPlanWithRules(richDiscovery, "test news records");
  assert.ok(pNews.testCases.some((tc) => tc.table === "tx_news_domain_model_news"));
  assert.equal(pNews.testCases.some((tc) => tc.table === "tt_address"), false);

  const pAddr = generateTestPlanWithRules(richDiscovery, "test tt_address");
  assert.ok(pAddr.testCases.some((tc) => tc.table === "tt_address"));

  const pCustom = generateTestPlanWithRules(richDiscovery, "test table tx_qademoitems_domain_model_item");
  assert.ok(pCustom.testCases.some((tc) => tc.table === "tx_qademoitems_domain_model_item"));
});

test("Whole testing (--all / 'test everything') includes CEs, plugins, record tables, and modules", () => {
  const plan = generateTestPlanWithRules(richDiscovery, "test everything", { wholeTesting: true });
  assert.equal(plan.wholeTesting, true);
  assert.ok(plan.testCases.some((tc) => tc.targetType === "content_element"));
  assert.ok(plan.testCases.some((tc) => tc.targetType === "plugin"));
  assert.ok(plan.testCases.some((tc) => tc.targetType === "record" && tc.table === "tx_qademoitems_domain_model_item"));
  assert.ok(plan.testCases.some((tc) => tc.targetType === "module"));
});

test("parseInfectionJsonLog extracts MSI, covered MSI, and top escaped mutants", () => {
  const sample = JSON.stringify({
    stats: { totalMutantsCount: 10, killedCount: 8, escapedCount: 2, timeOutCount: 0, notCoveredCount: 0, msi: 80.0, coveredCodeMsi: 80.0 },
    escaped: [
      { mutator: { originalFilePath: "Classes/Calc.php", originalStartLine: 14, mutatorName: "GreaterThan" }, diff: "- if ($a > 0)\n+ if ($a >= 0)" },
    ],
  });
  const parsed = parseInfectionJsonLog(sample, 5);
  assert.equal(parsed.msi, 80);
  assert.equal(parsed.coveredMsi, 80);
  assert.equal(parsed.escaped, 2);
  assert.equal(parsed.escapedMutants[0].file, "Classes/Calc.php");
  assert.equal(parsed.escapedMutants[0].line, 14);
});

test("runCodeCheck skips cleanly with install hints when tools or Tests/ are missing", () => {
  const tmp = mkdtempSync(join(tmpdir(), "qa-code-skip-"));
  const oldPath = process.env.PATH;
  process.env.PATH = "/usr/bin:/bin";
  try {
    mkdirSync(join(tmp, "Classes"));
    const res = runCodeCheck({ extensionPath: tmp, disableCoverageCheckForTest: true });
    assert.equal(res.phpstan.status, "skipped");
    assert.ok(res.phpstan.installHint?.includes("phpstan"));
    assert.equal(res.phpunit.status, "skipped");
    assert.equal(res.infection.status, "skipped");
  } finally {
    process.env.PATH = oldPath;
    rmSync(tmp, { recursive: true, force: true });
  }
});
