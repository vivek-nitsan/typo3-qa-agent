import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyCompareWithGrok, generateTestPlanWithGrok } from "../runner/ai/grok.js";
import { classifyCompareWithCursorCli, generateTestPlanWithCursorCli } from "../runner/ai/cursor-cli.js";
import { generateTestPlanWithRules } from "../runner/ai/rules.js";
import { resolveAiProvider } from "../runner/ai/provider.js";
import { loadConfig } from "../runner/config.js";
import { Discovery } from "../runner/types.js";

const sampleDiscovery: Discovery = {
  schemaVersion: "1.0",
  discoveredAt: "2026-12-31T00:00:00.000Z",
  typo3Version: "14.3.14",
  majorVersion: 14,
  phpVersion: "8.4.29",
  applicationContext: "Development",
  isProduction: false,
  sites: [{ identifier: "main", base: "http://127.0.0.1:8114/", rootPageId: 1, languages: [] }],
  contentElements: [
    {
      ctype: "text",
      label: "Regular Text Element",
      group: "default",
      description: "",
      isCustom: false,
      hasFlexForm: false,
      fields: [
        { name: "header", label: "Header", type: "input", required: false, eval: [], enableRichtext: false, items: [] },
        { name: "bodytext", label: "Text", type: "text", required: false, eval: [], enableRichtext: true, items: [] },
      ],
    },
  ],
  plugins: [
    {
      registrationType: "ctype",
      identifier: "news_pi1",
      ctype: "news_pi1",
      listType: null,
      label: "News list",
      flexFormFields: [
        { name: "settings.limit", label: "Limit", type: "input", required: false, eval: [], enableRichtext: false, items: [], sheet: "sDEF" },
      ],
    },
  ],
  recordTables: [],
  extensions: [],
  modules: [],
  userPermissions: null,
};

test("Grok provider calls xAI OpenAI-compatible API and validates TestPlan", async () => {
  let capturedUrl = "";
  let capturedAuth = "";
  let capturedModel = "";

  const mockFetch: typeof fetch = async (input, init) => {
    capturedUrl = String(input);
    capturedAuth = (init?.headers as Record<string, string>)?.Authorization ?? "";
    const reqBody = JSON.parse(String(init?.body ?? "{}"));
    capturedModel = reqBody.model;

    const fakePlan = {
      testCases: [
        {
          id: "tc-grok-1",
          name: "Grok Text CE Test",
          category: "positive",
          targetType: "content_element",
          ctype: "text",
          description: "Verify text CE via Grok plan",
          fields: { header: "Grok Header", bodytext: "Grok Body" },
          flexFormFields: {},
          actions: ["create", "verify_frontend"],
          expectSaveSuccess: true,
          expectedFrontendText: ["Grok Header"],
        },
      ],
    };

    return new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify(fakePlan) } }] }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );
  };

  const plan = await generateTestPlanWithGrok(sampleDiscovery, "Test text element", {
    apiKey: "xai-test-key-123",
    baseUrl: "https://api.x.ai/v1",
    model: "grok-4.7",
    fetchFn: mockFetch,
  });

  assert.equal(capturedUrl, "https://api.x.ai/v1/chat/completions");
  assert.equal(capturedAuth, "Bearer xai-test-key-123");
  assert.equal(capturedModel, "grok-4.7");
  assert.equal(plan.aiProvider, "Grok");
  assert.equal(plan.aiModel, "grok-4.7");
  assert.equal(plan.testCases.length, 1);
  assert.equal(plan.testCases[0].ctype, "text");
});

test("Grok provider classifies upgrade comparison with mocked HTTP response", async () => {
  const mockFetch: typeof fetch = async () =>
    new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                verdict: "matches with minor differences",
                parityScore: 96,
                summary: "v14 matches v13 with minor styling changes.",
                fixList: [
                  {
                    priority: "P2",
                    area: "/about",
                    classification: "cosmetic",
                    description: "Small heading spacing change",
                    suggestedFix: "Review CSS margin",
                  },
                ],
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "Content-Type": "application/json" } },
    );

  const verdict = await classifyCompareWithGrok(
    { baselineVersion: "13.4.42", candidateVersion: "14.3.14", changelogNotes: [], pages: [] },
    { apiKey: "xai-test-key", fetchFn: mockFetch },
  );

  assert.equal(verdict.verdict, "matches with minor differences");
  assert.equal(verdict.parityScore, 96);
  assert.equal(verdict.fixList.length, 1);
});

test("Cursor CLI provider falls back is handled by buildTestPlan", async () => {
  const { buildTestPlan } = await import("../runner/ai/provider.js");
  const plan = await buildTestPlan(sampleDiscovery, "Test text element", loadConfig({
    aiProvider: "cursor",
    cursorCliBin: "nonexistent-cursor-agent-xyz",
  }));
  assert.equal(plan.aiProvider, "Rule-based");
  assert.ok(plan.testCases.some((tc) => tc.ctype === "text"));
});

test("Cursor CLI provider works with stubbed cursor-agent executable", () => {
  const tmpDir = mkdtempSync(join(tmpdir(), "qa-cursor-stub-"));
  const stubPath = join(tmpDir, "cursor-agent");
  try {
    writeFileSync(
      stubPath,
      `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args.includes("--version")) { console.log("cursor-agent 1.0.0-stub"); process.exit(0); }
const promptIdx = args.indexOf("-p");
const prompt = promptIdx >= 0 ? args[promptIdx + 1] : "";
if (prompt.includes("CompareVerdict")) {
  console.log(JSON.stringify({ result: JSON.stringify({ verdict: "matches", parityScore: 100, summary: "Cursor CLI confirmed parity.", fixList: [] }) }));
} else {
  console.log(JSON.stringify({ result: JSON.stringify({ testCases: [{ id: "tc-cur-1", name: "Cursor CLI Test", category: "positive", targetType: "content_element", ctype: "text", description: "Planned by Cursor CLI", fields: { header: "Cursor Test" }, flexFormFields: {}, actions: ["create", "verify_frontend"], expectSaveSuccess: true, expectedFrontendText: ["Cursor Test"] }] }) }));
}
`,
      "utf8",
    );
    chmodSync(stubPath, 0o755);

    const plan = generateTestPlanWithCursorCli(sampleDiscovery, "Test text", { bin: stubPath });
    assert.equal(plan.aiProvider, "Cursor CLI");
    assert.equal(plan.testCases[0].id, "tc-cur-1");

    const verdict = classifyCompareWithCursorCli(
      { baselineVersion: "13.4.42", candidateVersion: "14.3.14", changelogNotes: [], pages: [] },
      { bin: stubPath },
    );
    assert.equal(verdict.verdict, "matches");
    assert.equal(verdict.parityScore, 100);
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("resolveAiProvider auto mode selects Grok when key set, else rules when cursor-agent absent", () => {
  const withGrok = loadConfig({ aiProvider: "auto", xaiApiKey: "xai-abc", aiApiKey: "xai-abc", aiModel: "grok-4.7" });
  const r1 = resolveAiProvider(withGrok);
  assert.equal(r1.kind, "grok");
  assert.equal(r1.displayName, "Grok grok-4.7");

  const withoutKeys = loadConfig({
    aiProvider: "auto",
    xaiApiKey: "",
    aiApiKey: "",
    cursorCliBin: "nonexistent-cursor-agent-xyz",
  });
  const r2 = resolveAiProvider(withoutKeys);
  assert.equal(r2.kind, "rules");
  assert.equal(r2.displayName, "Rule-based");
});

test("Rule-based planner targets news plugins when instructed", () => {
  const plan = generateTestPlanWithRules(sampleDiscovery, "Test the News extension");
  assert.equal(plan.aiProvider, "Rule-based");
  assert.ok(plan.testCases.some((tc) => tc.ctype === "news_pi1"));
});
