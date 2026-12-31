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
