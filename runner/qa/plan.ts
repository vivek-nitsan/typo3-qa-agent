import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { buildTestPlan } from "../ai/provider.js";
import { QaConfig } from "../config.js";
import { Discovery, TestPlan, TestPlanSchema } from "../types.js";

export interface PlanOptions {
  discovery?: Discovery;
  instruction: string;
  config: QaConfig;
  fromFile?: string;
  outFile?: string;
  maxCases?: number;
  wholeTesting?: boolean;
}

export async function runPlan(options: PlanOptions): Promise<TestPlan> {
  let plan: TestPlan;

  if (options.fromFile) {
    const raw = JSON.parse(readFileSync(options.fromFile, "utf8")) as Record<string, unknown>;
    plan = TestPlanSchema.parse({
      ...raw,
      aiProvider: (raw.aiProvider as string) || "Host Agent",
      generatedAt: (raw.generatedAt as string) || new Date().toISOString(),
    });
  } else {
    if (!options.discovery) {
      throw new Error("Discovery JSON is required when --from-file is not provided.");
    }
    plan = await buildTestPlan(options.discovery, options.instruction, options.config, {
      maxCases: options.maxCases,
      wholeTesting: options.wholeTesting,
    });
  }

  if (options.outFile) {
    mkdirSync(dirname(options.outFile), { recursive: true });
    writeFileSync(options.outFile, JSON.stringify(plan, null, 2), "utf8");
  }

  return plan;
}
