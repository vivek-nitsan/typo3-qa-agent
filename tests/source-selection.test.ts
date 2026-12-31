import test from "node:test";
import assert from "node:assert/strict";
import { parseDiscoveryLenient } from "../runner/qa/discovery-parse.js";
import { runPlan } from "../runner/qa/plan.js";
import { loadConfig } from "../runner/config.js";

const discovery = parseDiscoveryLenient({
  source: "cli",
  typo3Version: "14.3.14",
  majorVersion: 14,
  contentElements: [
    { ctype: "header", label: "Header", extension: "frontend", source: "core" },
    { ctype: "site_banner", label: "Banner", extension: "site_package", source: "custom", isCustom: true },
  ],
  plugins: [
    { identifier: "felogin_login", ctype: "felogin_login", registrationType: "ctype", label: "Login", extension: "felogin", source: "core" },
    { identifier: "news_pi1", ctype: "news_pi1", registrationType: "ctype", label: "News", extension: "news", source: "third-party" },
    { identifier: "site_search", ctype: "site_search", registrationType: "ctype", label: "Search", extension: "site_package", source: "custom" },
  ],
  recordTables: [],
  extensions: [
    { key: "news", composerName: "georgringer/news", isCore: false, source: "third-party" },
    { key: "site_package", composerName: "local/site-package", isCore: false, source: "custom" },
  ],
}).discovery;
const config = loadConfig({ aiProvider: "rules", typo3Cli: "vendor/bin/typo3" });

test("discovery preserves extension and source", () => {
  assert.equal(discovery.plugins[1].extension, "news");
  assert.equal(discovery.plugins[1].source, "third-party");
  assert.equal(discovery.contentElements[1].source, "custom");
  assert.equal(discovery.extensions[0].source, "third-party");
});

test("instructions filter by source and extension key", async () => {
  const cases: [string, string[]][] = [
    ["test news plugin", ["news_pi1"]],
    ["test only custom plugins", ["site_search"]],
    ["test core content elements", ["header"]],
    ["test third-party plugins", ["news_pi1"]],
    ["test TER plugins", ["news_pi1"]],
    ["test site_package content elements", ["site_banner"]],
  ];
  for (const [instruction, expected] of cases) {
    const plan = await runPlan({ discovery, instruction, config, maxCases: 20 });
    assert.deepEqual(plan.testCases.map((c) => c.ctype), expected, instruction);
  }
});

test("named DCE keys plan exactly those plugins", async () => {
  const dceDiscovery = parseDiscoveryLenient({
    source: "cli",
    typo3Version: "14.3.12",
    majorVersion: 14,
    contentElements: [
      { ctype: "dce_dceuid18", label: "DCE 18", group: "dce", extension: "dce", source: "third-party" },
      { ctype: "dce_idsforimport", label: "IDs for import", group: "dce", extension: "dce", source: "third-party" },
      { ctype: "dce_dceuid13", label: "DCE 13", group: "dce", extension: "dce", source: "third-party" },
      { ctype: "header", label: "Header", group: "default", extension: "frontend", source: "core" },
    ],
    plugins: [
      { identifier: "dce_dceuid18", ctype: "dce_dceuid18", registrationType: "ctype", label: "DCE 18", extension: "dce", source: "third-party" },
      { identifier: "dce_idsforimport", ctype: "dce_idsforimport", registrationType: "ctype", label: "IDs for import", extension: "dce", source: "third-party" },
      { identifier: "dce_dceuid13", ctype: "dce_dceuid13", registrationType: "ctype", label: "DCE 13", extension: "dce", source: "third-party" },
      { identifier: "form_formframework", ctype: "form_formframework", registrationType: "ctype", label: "Form", extension: "form", source: "core" },
      { identifier: "indexedsearch_pi2", ctype: "indexedsearch_pi2", registrationType: "ctype", label: "Indexed Search", extension: "indexed_search", source: "core" },
    ],
    recordTables: [],
    extensions: [],
  }).discovery;
  const plan = await runPlan({
    discovery: dceDiscovery,
    instruction: "test dce_dceuid18, dce_idsforimport and dce_dceuid13 plugins",
    config,
    maxCases: 20,
  });
  assert.deepEqual(plan.testCases.map((c) => c.ctype).sort(), ["dce_dceuid13", "dce_dceuid18", "dce_idsforimport"]);
});

test("mixed picker selection plans content elements, plugins and records together", async () => {
  const mixedDiscovery = parseDiscoveryLenient({
    ...discovery,
    recordTables: [{ table: "tt_address", title: "Address", extension: "tt_address", source: "third-party", fields: [{ name: "name", label: "Name", type: "input" }] }],
  }).discovery;
  const plan = await runPlan({
    discovery: mixedDiscovery,
    instruction: "Selected 3 item(s)",
    config,
    maxCases: 20,
    selection: { entries: [
      { scope: "content_elements", id: "header" },
      { scope: "plugins", id: "news_pi1" },
      { scope: "records", id: "tt_address" },
    ] },
  });
  assert.deepEqual(plan.testCases.map((c) => c.targetType + ":" + (c.table || c.ctype)), [
    "content_element:header",
    "plugin:news_pi1",
    "record:tt_address",
  ]);
});

test("picker selection plans only the chosen items", async () => {
  const plan = await runPlan({
    discovery,
    instruction: "Plugins: selected 2 item(s)",
    config,
    maxCases: 20,
    selection: { scope: "plugins", items: ["site_search", "felogin_login"] },
  });
  assert.deepEqual(plan.testCases.map((c) => [c.ctype, c.extension, c.source]), [
    ["site_search", "site_package", "custom"],
    ["felogin_login", "felogin", "core"],
  ]);
});
