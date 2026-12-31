import type { Discovery, TestPlan } from "./types.js";

export interface CoverageGroup {
  group: string;
  tested: number;
  possible: number;
}

export interface Coverage {
  tested: number;
  possible: number;
  limit: number;
  limited: boolean;
  groups: CoverageGroup[];
  message: string;
}

const SKIP_CTYPES = new Set(["list", "shortcut", "div", "html"]);

export function computeCoverage(discovery: Discovery, plan: TestPlan, limit: number): Coverage {
  const count = (type: string) => plan.testCases.filter((c) => c.targetType === type).length;
  const groups: CoverageGroup[] = [
    { group: "Content elements", tested: count("content_element"), possible: discovery.contentElements.filter((c) => !SKIP_CTYPES.has(c.ctype)).length },
    { group: "Plugins", tested: count("plugin"), possible: discovery.plugins.length },
    { group: "Record tables", tested: count("record"), possible: discovery.recordTables.length },
    { group: "Backend modules", tested: count("module"), possible: discovery.modules.length },
  ];
  for (const g of groups) g.possible = Math.max(g.possible, g.tested);
  const tested = groups.reduce((n, g) => n + g.tested, 0);
  const possible = groups.reduce((n, g) => n + g.possible, 0);
  const limited = Boolean(plan.wholeTesting) && tested < possible && plan.testCases.length >= limit;
  const message = limited
    ? `Tested ${tested} of ${possible} possible cases — not full coverage; raise the limit or run by group`
    : `Tested ${tested} of ${possible} possible cases`;
  return { tested, possible, limit, limited, groups, message };
}

export function coverageLimit(maxCases?: number, wholeTesting?: boolean): number {
  if (maxCases && maxCases > 0) return maxCases;
  const envCap = Number(process.env.QA_MAX_CASES);
  if (Number.isFinite(envCap) && envCap > 0) return Math.floor(envCap);
  return wholeTesting ? 40 : 10;
}

export function coverageBannerHtml(c: Coverage | undefined): string {
  if (!c) return "";
  const rows = c.groups.map((g) => `<li>${g.group}: ${g.tested}/${g.possible}</li>`).join("");
  const style = c.limited
    ? "background:#fff3cd;border:1px solid #e0b400;color:#5c4400"
    : "background:#f4f4f4;border:1px solid #ddd;color:#333";
  return `<div class="coverage-banner" style="${style};padding:10px 14px;border-radius:6px;margin:12px 0"><strong>${c.message}</strong><ul style="margin:6px 0 0 18px">${rows}</ul></div>`;
}
