import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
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
  apiKey?: string;
}

export function resolveCursorCliBin(preferred?: string): string | null {
  const homeBin = join(homedir(), ".local", "bin", "cursor-agent");
  const candidates = preferred ? [preferred] : ["cursor-agent", homeBin, "agent"];
  for (const bin of candidates) {
    if (bin.includes("/") && existsSync(bin)) return bin;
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

function extractJson(text: string): unknown {
  const trimmed = text.trim();
  try {
    const parsed = JSON.parse(trimmed) as Record<string, unknown>;
    const inner =
      typeof parsed.result === "string"
        ? parsed.result
        : typeof parsed.text === "string"
          ? parsed.text
          : null;
    if (inner !== null) return extractJson(inner);
    return parsed;
  } catch {
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    const candidate = (fenced ? fenced[1] : trimmed).trim();
    const start = candidate.indexOf("{");
    const end = candidate.lastIndexOf("}");
    if (start < 0 || end <= start) throw new Error("Cursor CLI did not return JSON.");
    return JSON.parse(candidate.slice(start, end + 1));
  }
}

function runCursorPrompt(prompt: string, opts: CursorCliOptions): unknown {
  const bin = resolveCursorCliBin(opts.bin);
  if (!bin) {
    throw new Error(
      `Cursor CLI not found (tried "${opts.bin ?? "cursor-agent"}"). Install it or use QA_AI_PROVIDER=grok|rules, or run inside Cursor IDE with SKILL.md.`,
    );
  }

  const args = ["-p", prompt, "--output-format", "text"];
  if (opts.model) {
    args.push("--model", opts.model);
  }

  const env = { ...process.env };
  if (opts.apiKey) env.CURSOR_API_KEY = opts.apiKey;

  const result = spawnSync(bin, args, {
    encoding: "utf8",
    timeout: opts.timeoutMs ?? 120_000,
    maxBuffer: 10 * 1024 * 1024,
    env,
  });

  if (result.error) {
    throw new Error(`Failed to execute Cursor CLI (${bin}): ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(
      `Cursor CLI exited with code ${result.status}: ${(result.stderr || result.stdout).slice(0, 400)}`,
    );
  }

  return extractJson(result.stdout);
}

export function restrictPlanToDiscovery(plan: TestPlan, discovery: Discovery): TestPlan {
  const ctypes = new Set(discovery.contentElements.map((c) => c.ctype));
  const plugins = new Set(discovery.plugins.flatMap((p) => [p.identifier, p.ctype, p.listType].filter(Boolean) as string[]));
  const tables = new Set(discovery.recordTables.map((t) => t.table));
  const modules = new Set(discovery.modules.map((m) => m.identifier));
  const testCases = plan.testCases.filter((tc) => {
    if (tc.targetType === "content_element") return ctypes.has(tc.ctype);
    if (tc.targetType === "plugin") return plugins.has(tc.ctype) || Boolean(tc.listType && plugins.has(tc.listType));
    if (tc.targetType === "record") return Boolean(tc.table && tables.has(tc.table));
    if (tc.targetType === "module") return Boolean(tc.moduleIdentifier && modules.has(tc.moduleIdentifier));
    return tc.targetType === "steps";
  });
  if (!testCases.length) throw new Error("Cursor plan did not match any discovered item.");
  return { ...plan, testCases };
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
    recordTables: discovery.recordTables.map((t) => t.table),
  };

  const prompt = `Return ONLY a valid JSON TYPO3 QA TestPlan (schemaVersion "1.0", testCases array with id, name, category, targetType, ctype, description, fields, flexFormFields, actions, expectSaveSuccess, expectedFrontendText) for instruction: "${instruction}". Use only CTypes, plugin identifiers, tables and modules from this discovery. Do not invent items. Discovery: ${JSON.stringify(compact)}`;

  const parsed = runCursorPrompt(prompt, opts) as Record<string, unknown>;
  const plan = TestPlanSchema.parse({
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
  return restrictPlanToDiscovery(plan, discovery);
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

export function testCursorCli(opts: CursorCliOptions = {}): { ok: boolean; detail: string } {
  try {
    const parsed = runCursorPrompt('Reply with exactly this JSON and nothing else: {"ok":true}', { ...opts, timeoutMs: opts.timeoutMs ?? 60_000 }) as { ok?: boolean };
    return parsed?.ok ? { ok: true, detail: "Cursor CLI answered." } : { ok: false, detail: "Cursor CLI answered, but the reply was not the expected JSON." };
  } catch (err) {
    return { ok: false, detail: err instanceof Error ? err.message : String(err) };
  }
}
