import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseDiscoveryLenient } from "../runner/qa/discovery-parse.js";
import { describeDiscovery, explainCliFailure } from "../runner/qa/discover.js";
import { generateTestPlanWithRules } from "../runner/ai/rules.js";
import { ddevProjectMissing } from "../runner/config.js";
import { installExtension } from "../runner/install-extension.js";

test("lenient discovery parse accepts null strings, numeric strings and odd shapes", () => {
  const { discovery, warnings } = parseDiscoveryLenient({
    typo3Version: "14.3.14",
    majorVersion: "14",
    extensions: [
      { key: "ns_license_hook", composerName: "nitsan/ns-license-hook", title: null, version: null, isCore: false },
      "broken",
    ],
    contentElements: [
      { ctype: "text", label: null, group: null, fields: [{ name: "header", label: 5, type: "input", eval: "trim,required", items: [["One", 1]] }] },
      { label: "no ctype" },
    ],
    plugins: { a: { identifier: "news_pi1", registrationType: "weird", label: null } },
    recordTables: [{ table: "tx_demo", title: null, ctrl: null, storage: "elsewhere" }],
    modules: [{ identifier: "dashboard", title: null, parent: null }],
    sites: [{ identifier: "main", rootPageId: "15" }],
  });
  assert.equal(discovery.majorVersion, 14);
  assert.equal(discovery.extensions.length, 1);
  assert.equal(discovery.extensions[0].title, "ns_license_hook");
  assert.equal(discovery.extensions[0].version, "");
  assert.equal(discovery.contentElements.length, 1);
  assert.equal(discovery.contentElements[0].label, "text");
  assert.deepEqual(discovery.contentElements[0].fields[0].eval, ["trim", "required"]);
  assert.equal(discovery.contentElements[0].fields[0].items[0].value, "1");
  assert.equal(discovery.plugins[0].registrationType, "ctype");
  assert.equal(discovery.recordTables[0].title, "tx_demo");
  assert.equal(discovery.recordTables[0].storage, "sysfolder");
  assert.equal(discovery.modules[0].title, "dashboard");
  assert.equal(discovery.sites[0].rootPageId, 15);
  assert.ok(warnings.length >= 5);
  assert.throws(() => parseDiscoveryLenient([1, 2]), /not a JSON object/);
});

const realDiscovery = "/workspace/v14compo-discovery.json";
test("real v14compo discovery parses fully", { skip: !existsSync(realDiscovery) }, () => {
  const { discovery } = parseDiscoveryLenient(JSON.parse(readFileSync(realDiscovery, "utf8")));
  assert.equal(discovery.typo3Version, "14.3.14");
  assert.equal(discovery.contentElements.length, 85);
  assert.equal(discovery.plugins.length, 24);
  assert.equal(discovery.recordTables.length, 19);
  assert.equal(discovery.extensions.length, 52);
});

test("whole testing plan on real discovery is capped and includes custom elements", { skip: !existsSync(realDiscovery) }, () => {
  const { discovery } = parseDiscoveryLenient(JSON.parse(readFileSync(realDiscovery, "utf8")));
  const plan = generateTestPlanWithRules(discovery, "Test everything (whole testing)", { wholeTesting: true });
  assert.ok(plan.testCases.length <= 40);
  const types = new Set(plan.testCases.map((c) => c.targetType));
  for (const t of ["content_element", "plugin", "record", "module"]) assert.ok(types.has(t as never), t);
  assert.ok(plan.testCases.some((c) => c.ctype.startsWith("camino_")));
  assert.ok(!plan.testCases.some((c) => c.ctype === "div"));
  assert.ok(!plan.testCases.some((c) => /oauth|bulk/.test(c.table ?? "")));
  const previous = process.env.QA_MAX_CASES;
  process.env.QA_MAX_CASES = "12";
  try {
    const small = generateTestPlanWithRules(discovery, "Test everything (whole testing)", { wholeTesting: true });
    assert.ok(small.testCases.length <= 12);
    assert.ok(small.testCases.some((c) => c.targetType === "content_element"));
  } finally {
    if (previous === undefined) delete process.env.QA_MAX_CASES;
    else process.env.QA_MAX_CASES = previous;
  }
});

test("describeDiscovery reports unknown instead of zero for undetected inventories", () => {
  const { discovery } = parseDiscoveryLenient({
    typo3Version: "unknown",
    majorVersion: 0,
    source: "ui-fallback",
    undetected: ["contentElements", "plugins"],
    modules: [{ identifier: "dashboard" }],
  });
  assert.equal(describeDiscovery(discovery), "TYPO3 unknown (ui-fallback) | unknown CEs, unknown plugins, 0 record tables, 1 modules");
});

test("CLI failure hints explain missing DDEV project and missing extension", () => {
  assert.match(explainCliFailure("Failed to exec command: could not find a project in /x", "ddev exec vendor/bin/typo3"), /QA_PROJECT_DIR/);
  assert.match(explainCliFailure('Command "qa:discover" is not defined.', "vendor/bin/typo3"), /install-extension/);
});

test("ddevProjectMissing detects running outside a DDEV project", () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-ddev-"));
  const previous = process.env.QA_PROJECT_DIR;
  try {
    delete process.env.QA_PROJECT_DIR;
    assert.equal(ddevProjectMissing("ddev exec vendor/bin/typo3", dir), true);
    assert.equal(ddevProjectMissing("vendor/bin/typo3", dir), false);
    mkdirSync(join(dir, ".ddev"));
    writeFileSync(join(dir, ".ddev", "config.yaml"), "name: x\n");
    assert.equal(ddevProjectMissing("ddev exec vendor/bin/typo3", dir), false);
  } finally {
    if (previous === undefined) delete process.env.QA_PROJECT_DIR;
    else process.env.QA_PROJECT_DIR = previous;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("install-extension copies the companion extension into packages/qa_agent", () => {
  const dir = mkdtempSync(join(tmpdir(), "qa-install-"));
  try {
    writeFileSync(join(dir, "composer.json"), "{}");
    const { target } = installExtension({ projectDir: dir, copyOnly: true, log: () => {} });
    assert.equal(target, join(dir, "packages", "qa_agent"));
    assert.ok(existsSync(join(target, "composer.json")));
    assert.ok(existsSync(join(target, "Classes", "Command", "DiscoverCommand.php")));
    installExtension({ projectDir: dir, copyOnly: true, log: () => {} });
    assert.throws(() => installExtension({ projectDir: join(dir, "missing"), copyOnly: true }), /composer\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
