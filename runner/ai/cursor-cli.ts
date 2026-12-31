import { spawnSync } from "node:child_process";
import {
  CompareVerdict,
  CompareVerdictSchema,
  Discovery,
  InventoryDiff,
  PageCompare,
  TestPlan,
  TestPlanSchema,
} from "../types.js";

export interface CursorCliOptions {
  bin?: string;
  model?: string;
  timeoutMs?: number;
}

export function resolveCursorCliBin(preferred?: string): string | null {
  const candidates = preferred ? [preferred] : ["cursor-agent", "agent"];
  for (const bin of candidates) {
    // Allow direct executable paths or PATH lookup
    const check = spawnSync("which", [bin], { encoding: "utf8" });
    if (check.status === 0 && check.stdout.trim()) {
      return check.stdout.trim();
    }
    const direct = spawnSync(bin, ["--version"], { encoding: "utf8", timeout: 3000 });
    if (!direct.error && direct.status === 0) {
      return bin;
    }
  }
  return null;
}

export function isCursorCliAvailable(preferred?: string): boolean {
  return resolveCursorCliBin(preferred) !== null;
}

function parseCursorJsonOutput(stdout: string): unknown {
  const trimmed = stdout.trim();
  const parsed = JSON.parse(trimmed) as Record<string, unknown>;
  // Cursor CLI --output-format json may wrap text in { result: "..." } or { text: "..." }
  const inner =
    typeof parsed.result === "string"
      ? parsed.result
      : typeof parsed.text === "string"
        ? parsed.text
        : null;
  if (inner !== null) {
    const fenced = inner.trim().match(/```(?:json)?\s*([\s\S]*?)```/i);
    return JSON.parse(fenced ? fenced[1].trim() : inner.trim());
  }
  return parsed;
}

function runCursorPrompt(prompt: string, opts: CursorCliOptions): unknown {
  const bin = resolveCursorCliBin(opts.bin);
  if (!bin) {
    throw new Error(
      `Cursor CLI not found (tried "${opts.bin ?? "cursor-agent"}"). Install it or use QA_AI_PROVIDER=grok|rules, or run inside Cursor IDE with SKILL.md.`,
    );
  }

  const args = ["-p", prompt, "--output-format", "json"];
  if (opts.model) {
    args.push("--model", opts.model);
  }

  const result = spawnSync(bin, args, {
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 120_000,
    maxBuffer: 10 * 1024 * 1024,
  });

  if (result.error) {
    throw new Error(`Failed to execute Cursor CLI (${bin}): ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `Cursor CLI exited with code ${result.status}: ${(result.stderr || result.stdout).slice(0, 400)}`,
    );
  }

  return parseCursorJsonOutput(result.stdout);
}

export function generateTestPlanWithCursorCli(
  discovery: Discovery,
  instruction: string,
  opts: CursorCliOptions = {},
): TestPlan {
  const compact = {
    typo3Version: discovery.typo3Version,
    majorVersion: discovery.majorVersion,
    rootPageId: discovery.sites[0]?.rootPageId ?? 0,
    contentElements: discovery.contentElements.map((c) => ({
      ctype: c.ctype,
      label: c.label,
      group: c.group,
      isCustom: c.isCustom,
    })),
    plugins: discovery.plugins.map((p) => ({
      identifier: p.identifier,
      ctype: p.ctype,
      listType: p.listType,
      label: p.label,
      flexFormFields: p.flexFormFields.slice(0, 8).map((f) => f.name),
    })),
  };

  const prompt = `Return ONLY a valid JSON TYPO3 QA TestPlan (schemaVersion "1.0", testCases array with id, name, category, targetType, ctype, description, fields, flexFormFields, actions, expectSaveSuccess, expectedFrontendText) for instruction: "${instruction}". Discovery: ${JSON.stringify(compact)}`;

  const parsed = runCursorPrompt(prompt, opts) as Record<string, unknown>;
  return TestPlanSchema.parse({
    ...parsed,
    schemaVersion: "1.0",
    generatedAt: (parsed.generatedAt as string) ?? new Date().toISOString(),
    instruction,
    aiProvider: "Cursor CLI",
    aiModel: opts.model ?? "default",
    typo3Version: discovery.typo3Version,
    majorVersion: discovery.majorVersion,
    rootPageId: discovery.sites[0]?.rootPageId ?? 0,
  });
}

export function classifyCompareWithCursorCli(
  input: {
    baselineVersion: string;
    candidateVersion: string;
    changelogNotes: string[];
    inventoryDiff?: InventoryDiff;
    pages: PageCompare[];
  },
  opts: CursorCliOptions = {},
): CompareVerdict {
  const prompt = `Return ONLY a valid JSON CompareVerdict with keys: verdict ("matches"|"matches with minor differences"|"regressions found"), parityScore (0-100), summary, fixList ([{priority, area, classification, description, likelyCause, suggestedFix}]). Data: ${JSON.stringify(input)}`;
  const parsed = runCursorPrompt(prompt, opts);
  return CompareVerdictSchema.parse(parsed);
}
