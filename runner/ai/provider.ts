import { QaConfig } from "../config.js";
import { CompareVerdict, Discovery, InventoryDiff, PageCompare, TestPlan } from "../types.js";
import { classifyCompareWithCursorCli, generateTestPlanWithCursorCli, isCursorCliAvailable } from "./cursor-cli.js";
import { classifyCompareWithGrok, generateTestPlanWithGrok } from "./grok.js";
import { classifyCompareWithRules, generateTestPlanWithRules } from "./rules.js";

export interface ResolvedProvider {
  kind: "grok" | "cursor" | "rules";
  displayName: string;
  model?: string;
}

export function resolveAiProvider(config: QaConfig): ResolvedProvider {
  if (config.aiProvider === "grok") {
    if (!config.aiApiKey) {
      throw new Error("QA_AI_PROVIDER=grok requires XAI_API_KEY (or QA_AI_API_KEY) to be set.");
    }
    const isXai = config.aiBaseUrl.includes("api.x.ai");
    return {
      kind: "grok",
      displayName: isXai ? `Grok ${config.aiModel}` : `OpenAI-Compatible (${config.aiModel})`,
      model: config.aiModel,
    };
  }

  if (config.aiProvider === "cursor") {
    if (!isCursorCliAvailable(config.cursorCliBin)) {
      throw new Error(`QA_AI_PROVIDER=cursor requested, but Cursor CLI ("${config.cursorCliBin}") was not found in PATH.`);
    }
    return { kind: "cursor", displayName: "Cursor CLI" };
  }

  if (config.aiProvider === "rules") {
    return { kind: "rules", displayName: "Rule-based" };
  }

  // auto mode: Grok if key is set -> Cursor CLI if available -> Rules
  if (config.aiApiKey) {
    const isXai = config.aiBaseUrl.includes("api.x.ai");
    return {
      kind: "grok",
      displayName: isXai ? `Grok ${config.aiModel}` : `OpenAI-Compatible (${config.aiModel})`,
      model: config.aiModel,
    };
  }

  if (isCursorCliAvailable(config.cursorCliBin)) {
    return { kind: "cursor", displayName: "Cursor CLI" };
  }

  return { kind: "rules", displayName: "Rule-based" };
}

export async function buildTestPlan(
  discovery: Discovery,
  instruction: string,
  config: QaConfig,
  options: { maxCases?: number; wholeTesting?: boolean } = {},
): Promise<TestPlan> {
  let resolved: ResolvedProvider;
  try {
    resolved = resolveAiProvider(config);
  } catch (err) {
    console.warn("[plan] AI provider unavailable (" + (err instanceof Error ? err.message : String(err)) + "). Falling back to built-in rules.");
    return generateTestPlanWithRules(discovery, instruction, options);
  }

  try {
    if (resolved.kind === "grok") {
      return await generateTestPlanWithGrok(discovery, instruction, {
        apiKey: config.aiApiKey,
        baseUrl: config.aiBaseUrl,
        model: config.aiModel,
      });
    }

    if (resolved.kind === "cursor") {
      return generateTestPlanWithCursorCli(discovery, instruction, {
        bin: config.cursorCliBin,
        apiKey: config.cursorApiKey,
      });
    }
  } catch (err) {
    console.warn("[plan] " + resolved.displayName + " failed (" + (err instanceof Error ? err.message : String(err)) + "). Falling back to built-in rules.");
  }

  return generateTestPlanWithRules(discovery, instruction, options);
}

export async function buildCompareVerdict(
  input: {
    baselineVersion: string;
    candidateVersion: string;
    changelogNotes: string[];
    inventoryDiff?: InventoryDiff;
    pages: PageCompare[];
  },
  config: QaConfig,
): Promise<{ verdict: CompareVerdict; providerLabel: string; model?: string }> {
  const resolved = resolveAiProvider(config);

  if (resolved.kind === "grok") {
    const verdict = await classifyCompareWithGrok(input, {
      apiKey: config.aiApiKey,
      baseUrl: config.aiBaseUrl,
      model: config.aiModel,
    });
    return { verdict, providerLabel: resolved.displayName, model: resolved.model };
  }

  if (resolved.kind === "cursor") {
    const verdict = classifyCompareWithCursorCli(input, { bin: config.cursorCliBin, apiKey: config.cursorApiKey });
    return { verdict, providerLabel: resolved.displayName };
  }

  const verdict = classifyCompareWithRules(input);
  return { verdict, providerLabel: resolved.displayName };
}
