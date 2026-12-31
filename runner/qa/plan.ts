import { generateTestPlanWithRules } from "../ai/rules.js";
import { caseOrigin, type Selection } from "../ai/selection.js";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { buildTestPlan } from "../ai/provider.js";
import { QaConfig } from "../config.js";
import { Discovery, parseTestPlan, TestPlan } from "../types.js";
import { applyAvailabilityToPlan, discoveryForPlanning } from "./availability.js";

export interface PlanOptions {
  discovery?: Discovery;
  instruction: string;
  config: QaConfig;
  fromFile?: string;
  outFile?: string;
  maxCases?: number;
  wholeTesting?: boolean;
  selection?: Selection;
}

export async function runPlan(options: PlanOptions): Promise<TestPlan> {
  let plan: TestPlan;

  if (options.fromFile) {
    const raw = JSON.parse(readFileSync(options.fromFile, "utf8")) as Record<string, unknown>;
    plan = parseTestPlan({
      ...raw,
      aiProvider: (raw.aiProvider as string) || "Host Agent",
      generatedAt: (raw.generatedAt as string) || new Date().toISOString(),
    });
  } else {
    if (!options.discovery) {
      throw new Error("Discovery JSON is required when --from-file is not provided.");
    }
    const forceHidden = Boolean(options.config.forceHidden);
    const filtered = discoveryForPlanning(options.discovery, options.instruction, Boolean(options.wholeTesting), forceHidden);
    const generated = options.selection
      ? generateTestPlanWithRules(filtered, options.instruction, { maxCases: options.maxCases, selection: options.selection })
      : await buildTestPlan(filtered, options.instruction, options.config, {
      maxCases: options.maxCases,
      wholeTesting: options.wholeTesting,
    });
    plan = applyAvailabilityToPlan(
      { ...generated, ...(forceHidden ? { forceHidden: true } : {}) },
      filtered,
      options.discovery,
      { useCli: Boolean(options.config.typo3Cli) },
    );
  }

  if (options.discovery) {
    const original = options.discovery;
    plan = { ...plan, testCases: plan.testCases.map((tc) => tc.extension ? tc : { ...tc, ...caseOrigin(tc, original) }) };
  }
  if (options.outFile) {
    mkdirSync(dirname(options.outFile), { recursive: true });
    writeFileSync(options.outFile, JSON.stringify(plan, null, 2), "utf8");
  }

  return plan;
}
