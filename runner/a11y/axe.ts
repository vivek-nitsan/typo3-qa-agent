import AxeBuilder from "@axe-core/playwright";
import { Page } from "playwright";
import { A11yResult } from "../types.js";

export async function runAxeAudit(page: Page, url: string): Promise<A11yResult> {
  try {
    const res = await new AxeBuilder({ page }).analyze();
    const byImpact = { critical: 0, serious: 0, moderate: 0, minor: 0 };
    const violations = res.violations.map((v) => {
      const imp = (v.impact ?? "minor") as keyof typeof byImpact;
      if (imp in byImpact) byImpact[imp]++;
      return {
        id: v.id,
        impact: imp,
        description: v.description,
        helpUrl: v.helpUrl,
        nodes: v.nodes.length,
      };
    });
    return {
      url,
      totalViolations: violations.length,
      byImpact,
      violations,
    };
  } catch (err) {
    return {
      url,
      totalViolations: 0,
      byImpact: { critical: 0, serious: 0, moderate: 0, minor: 0 },
      violations: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
