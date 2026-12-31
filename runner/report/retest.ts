import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { TestCase, TestPlan } from "../types.js";

export interface RetestSelection {
  reportDir: string;
  resultsFile: string;
  planFile?: string;
  failedIds: string[];
  failedNames: string[];
  /** Cases from the original plan that failed (empty when the plan is missing). */
  cases: TestCase[];
  instruction: string;
  mode: string;
}

/** Locate results.json from a report folder or a results file path. */
export function resolveResultsFile(input: string): string {
  const p = resolve(input);
  if (existsSync(p) && statSync(p).isFile()) return p;
  const candidate = join(p, "results.json");
  if (existsSync(candidate)) return candidate;
  const compare = join(p, "compare-results.json");
  if (existsSync(compare)) return compare;
  throw new Error("No results.json found in " + input);
}

/** Failed (and blocked) cases of an earlier run, matched back to the original plan. */
export function selectFailedCases(input: string): RetestSelection {
  const resultsFile = resolveResultsFile(input);
  const reportDir = resolve(resultsFile, "..");
  const data = JSON.parse(readFileSync(resultsFile, "utf8")) as {
    mode?: string;
    instruction?: string;
    results?: { id: string; name: string; status: string }[];
  };
  const failed = (data.results ?? []).filter((r) => r.status === "failed" || r.status === "blocked");
  const planFile = join(reportDir, "plan.json");
  let cases: TestCase[] = [];
  if (existsSync(planFile)) {
    const plan = JSON.parse(readFileSync(planFile, "utf8")) as TestPlan;
    const ids = new Set(failed.map((f) => f.id));
    cases = (plan.testCases ?? []).filter((tc) => ids.has(tc.id));
  }
  return {
    reportDir,
    resultsFile,
    planFile: existsSync(planFile) ? planFile : undefined,
    failedIds: failed.map((f) => f.id),
    failedNames: failed.map((f) => f.name),
    cases,
    instruction: data.instruction ?? "",
    mode: data.mode ?? "qa",
  };
}

/** Build a plan that contains only the failed cases. */
export function buildRetestPlan(sel: RetestSelection): TestPlan {
  if (!sel.planFile) throw new Error("plan.json is missing in " + sel.reportDir + ", so the failed cases cannot be rerun.");
  const plan = JSON.parse(readFileSync(sel.planFile, "utf8")) as TestPlan;
  return { ...plan, instruction: "Retest failures: " + (sel.instruction || plan.instruction || ""), testCases: sel.cases };
}
