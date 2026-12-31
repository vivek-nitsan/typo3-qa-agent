import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { validateSteps } from "../runner/qa/steps.js";
import { parseTestPlan } from "../runner/types.js";

test("steps validation accepts valid steps and applies defaults", () => {
  const plan = parseTestPlan({
    testCases: [
      { id: "tc-001", name: "Editor", targetType: "steps", steps: [
        { action: "login", as: "editor" },
        { action: "gotoUrl", path: "/" },
        { action: "expectHidden", text: "Info" },
      ] },
    ],
  });
  assert.equal(plan.testCases[0].steps?.[1].action, "gotoUrl");
  const goto = plan.testCases[0].steps?.[1];
  assert.ok(goto && goto.action === "gotoUrl" && goto.area === "frontend");
  assert.equal(plan.aiProvider, "Host Agent");
});

test("steps validation explains unknown actions and missing fields", () => {
  const errors = validateSteps([
    { action: "hover", text: "x" },
    { action: "expectVisible" },
    { action: "fill", value: "x" },
    { action: "login", as: "root" },
  ], "tc-001");
  assert.match(errors.join("\n"), /unknown action "hover"/);
  assert.match(errors.join("\n"), /expectVisible\): add "text" or "selector"/);
  assert.match(errors.join("\n"), /fill\): add "label", "fieldName" or "selector"/);
  assert.match(errors.join("\n"), /login/);
  assert.throws(() => parseTestPlan({ testCases: [{ id: "tc-009", name: "Bad", targetType: "steps", steps: [{ action: "nope" }] }] }), /unknown action "nope"[\s\S]*plan-schema\.md/);
});

test("built-in case types still parse", () => {
  const plan = parseTestPlan({
    generatedAt: "2026-01-01T00:00:00Z",
    instruction: "text",
    aiProvider: "Host Agent",
    typo3Version: "14.3.14",
    majorVersion: 14,
    testCases: [{ id: "tc-001", name: "Text", category: "positive", targetType: "content_element", ctype: "text", description: "d" }],
  });
  assert.equal(plan.testCases[0].targetType, "content_element");
});

test("documented example plans are valid", () => {
  const md = readFileSync(new URL("../skills/typo3-qa/references/examples.md", import.meta.url), "utf8");
  const blocks = [...md.matchAll(/\`\`\`json\n([\s\S]*?)\`\`\`/g)].map((m) => m[1]);
  assert.ok(blocks.length >= 6, "expected at least 6 examples");
  for (const block of blocks) parseTestPlan(JSON.parse(block));
  assert.ok(readdirSync(new URL("../skills/typo3-qa/references/", import.meta.url)).includes("plan-schema.md"));
});
