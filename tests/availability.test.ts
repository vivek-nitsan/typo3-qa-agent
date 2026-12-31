import test from "node:test";
import assert from "node:assert/strict";
import { parseDiscoveryLenient } from "../runner/qa/discovery-parse.js";
import { runPlan } from "../runner/qa/plan.js";
import { loadConfig } from "../runner/config.js";
import { checkCase, unavailableItems, UNAVAILABLE_REASON } from "../runner/qa/availability.js";

function fixture() {
  return parseDiscoveryLenient({
    source: "cli",
    typo3Version: "14.3.14",
    majorVersion: 14,
    availability: { pid: 33, source: "typo3-wizard" },
    contentElements: [
      { ctype: "header", label: "Header", availableInWizard: true, allowedOnPage: true },
      { ctype: "text", label: "Text", availableInWizard: false, allowedOnPage: true, unavailableReason: UNAVAILABLE_REASON },
      { ctype: "bullets", label: "Bullets", availableInWizard: false, allowedOnPage: false, unavailableReason: UNAVAILABLE_REASON + "; removed by TCEFORM" },
    ],
    plugins: [{ identifier: "hidden_plugin", ctype: "hidden_plugin", registrationType: "ctype", label: "Hidden", availableInWizard: false, allowedOnPage: true }],
    recordTables: [{ table: "tx_demo", title: "Demo", allowedOnPage: false, allowedOnFolder: true }],
  }).discovery;
}

const config = (forceHidden = false) => loadConfig({ aiProvider: "rules", typo3Cli: "vendor/bin/typo3", forceHidden });

test("general plans only include content elements and plugins available on the QA page", async () => {
  const discovery = fixture();
  assert.equal(discovery.availability?.pid, 33);
  const plan = await runPlan({ discovery, instruction: "Test everything (whole testing)", wholeTesting: true, config: config() });
  const names = plan.testCases.map((c) => c.ctype);
  assert.ok(names.includes("header"));
  for (const n of ["text", "bullets", "hidden_plugin"]) assert.ok(!names.includes(n), n);
  assert.ok(plan.testCases.some((c) => c.table === "tx_demo"));
});

test("explicit requests use the edit form only when the content type is allowed", async () => {
  const discovery = fixture();
  const plan = await runPlan({ discovery, instruction: "test text element", config: config() });
  assert.equal(plan.testCases.length, 1);
  assert.equal(plan.testCases[0].ctype, "text");
  assert.equal(plan.testCases[0].useEditForm, true);
  assert.equal(plan.testCases[0].skipReason, undefined);

  const blocked = await runPlan({ discovery, instruction: "test bullets element", config: config() });
  assert.equal(blocked.testCases.length, 1);
  assert.match(blocked.testCases[0].skipReason ?? "", /not available on this page/);
  assert.equal(checkCase(blocked.testCases[0], discovery).allowed, false);
  assert.deepEqual(unavailableItems(discovery).map((x) => x.name), ["text", "bullets", "hidden_plugin"]);
});

test("force-hidden includes hidden items but not items removed by TCEFORM", async () => {
  const plan = await runPlan({ discovery: fixture(), instruction: "Test everything (whole testing)", wholeTesting: true, config: config(true) });
  assert.equal(plan.testCases.find((c) => c.ctype === "text")?.useEditForm, true);
  assert.ok(!plan.testCases.some((c) => c.ctype === "bullets"));
});
