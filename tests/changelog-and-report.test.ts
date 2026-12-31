import test from "node:test";
import assert from "node:assert/strict";
import { getChangelogChain } from "../runner/changelog/index.js";
import { renderCompareHtmlReport, renderQaHtmlReport } from "../runner/report/html.js";

test("getChangelogChain chains 12 -> 14 knowledge files", () => {
  const chain = getChangelogChain(12, 14);
  assert.ok(chain.notes.some((n) => n.includes("list_type")));
  assert.ok(chain.expectedRemovals.includes("list"));

  const same = getChangelogChain(13, 13);
  assert.ok(same.notes[0].includes("Same-version"));
});

test("HTML reports include AI provider & model badge for Grok and Compare verdict", () => {
  const qaHtml = renderQaHtmlReport({
    schemaVersion: "1.0",
    mode: "qa",
    runId: "unit01",
    startedAt: "2026-12-31T00:00:00Z",
    finishedAt: "2026-12-31T00:01:00Z",
    baseUrl: "http://127.0.0.1:8114",
    typo3Version: "14.3.14",
    majorVersion: 14,
    phpVersion: "8.4.29",
    aiProvider: "Grok",
    aiModel: "grok-4.7",
    instruction: "Test all CEs",
    wholeTesting: false,
    qaPageUid: 4,
    qaPageUrl: "http://127.0.0.1:8114/qa-agent-unit01",
    dryRun: false,
    summary: { total: 1, passed: 1, failed: 0, skipped: 0, blocked: 0 },
    testedCTypes: ["text"],
    testedPlugins: [],
    testedTables: [],
    testedModules: ["web_layout"],
    results: [],
    issues: [],
  });
  assert.ok(qaHtml.includes("AI: Grok grok-4.7"));

  const cmpHtml = renderCompareHtmlReport({
    schemaVersion: "1.0",
    mode: "compare",
    runId: "cmp01",
    startedAt: "2026-12-31T00:00:00Z",
    finishedAt: "2026-12-31T00:01:00Z",
    aiProvider: "Cursor IDE",
    baseline: { url: "http://127.0.0.1:8113", typo3Version: "13.4.42", majorVersion: 13, phpVersion: "8.4.29" },
    candidate: { url: "http://127.0.0.1:8114", typo3Version: "14.3.14", majorVersion: 14, phpVersion: "8.4.29" },
    changelogNotes: ["list removed in v14"],
    pages: [],
    verdict: { verdict: "matches", parityScore: 100, summary: "All good", fixList: [] },
  });
  assert.ok(cmpHtml.includes("AI: Cursor IDE"));
  assert.ok(cmpHtml.includes("100% Parity"));
});
