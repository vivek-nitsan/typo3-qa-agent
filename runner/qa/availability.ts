import { Discovery, TestCase, TestPlan } from "../types.js";
import { isWholeTestingInstruction } from "../ai/rules.js";

export const UNAVAILABLE_REASON = "not available on this page (hidden by TSconfig/site set)";

export interface UnavailableItem {
  type: "content_element" | "plugin" | "record";
  name: string;
  reason: string;
}

function contains(instruction: string, name: string): boolean {
  const lower = instruction.toLowerCase();
  const n = name.toLowerCase();
  if (!n) return false;
  let from = 0;
  while (from <= lower.length) {
    const i = lower.indexOf(n, from);
    if (i < 0) return false;
    const before = i > 0 ? lower[i - 1] : "";
    const after = lower[i + n.length] ?? "";
    const word = (c: string) => /[a-z0-9_]/i.test(c);
    if (!word(before) && !word(after)) return true;
    from = i + 1;
  }
  return false;
}

function available(item: { availableInWizard?: boolean; allowedOnPage?: boolean }, forceHidden: boolean): boolean {
  if (item.allowedOnPage === false) return false;
  return item.availableInWizard !== false || forceHidden;
}

/** Remove unavailable items before planning, while keeping items the user named explicitly. */
export function discoveryForPlanning(discovery: Discovery, instruction: string, whole: boolean, forceHidden: boolean): Discovery {
  const explicit = !whole && !isWholeTestingInstruction(instruction) && !/(^|\s)all(\s|$)/i.test(instruction);
  const named = (name: string) => explicit && contains(instruction, name);
  return {
    ...discovery,
    contentElements: discovery.contentElements.filter((c) => available(c, forceHidden) || named(c.ctype)),
    plugins: discovery.plugins.filter((p) => available(p, forceHidden) || named(p.identifier)),
    recordTables: discovery.recordTables.filter((t) => {
      const ok = discovery.source === "ui-fallback" ? (t.allowedOnPage ?? true) : (t.allowedOnFolder ?? true);
      return ok || named(t.table);
    }),
  };
}

export function checkCase(tc: TestCase, discovery?: Discovery, useCli = true): { allowed: boolean; hidden: boolean; reason: string } {
  const ok = { allowed: true, hidden: false, reason: "" };
  if (tc.skipReason) return { allowed: false, hidden: false, reason: tc.skipReason };
  if (!discovery) return ok;

  if (tc.targetType === "record" && tc.table) {
    const t = discovery.recordTables.find((x) => x.table === tc.table);
    if (!t) return ok;
    const allowed = useCli ? (t.allowedOnFolder ?? true) : (t.allowedOnPage ?? true);
    return allowed ? ok : { allowed: false, hidden: false, reason: UNAVAILABLE_REASON + "; table " + t.table + " is not allowed on " + (useCli ? "the QA sysfolder" : "the QA page") };
  }
  if (tc.targetType !== "content_element" && tc.targetType !== "plugin") return ok;

  const plugin = tc.targetType === "plugin" || tc.listType
    ? discovery.plugins.find((p) => tc.listType ? p.listType === tc.listType : (p.identifier === tc.ctype || p.ctype === tc.ctype))
    : undefined;
  const item = plugin ?? discovery.contentElements.find((c) => c.ctype === tc.ctype);
  if (!item) return ok;
  const reason = item.unavailableReason || UNAVAILABLE_REASON;
  if (item.allowedOnPage === false) return { allowed: false, hidden: true, reason };
  return { allowed: true, hidden: item.availableInWizard === false, reason };
}

export function applyAvailabilityToPlan(
  plan: TestPlan,
  discovery: Discovery,
  original: Discovery,
  options: { explicitPlan?: boolean; useCli?: boolean } = {},
): TestPlan {
  const useCli = options.useCli ?? discovery.source !== "ui-fallback";
  let cases = plan.testCases.map((tc) => ({ ...tc }));
  const whole = plan.wholeTesting || isWholeTestingInstruction(plan.instruction) || /(^|\s)all(\s|$)/i.test(plan.instruction);
  const filterGenerated = !options.explicitPlan;

  cases = cases.flatMap((tc, i, all) => {
    const check = checkCase(tc, original, true);
    const actual = checkCase(tc, original, useCli);
    if (!actual.allowed) {
      if (filterGenerated && whole && all.some((other, j) => j !== i && checkCase(other, original, useCli).allowed)) return [];
      return [{ ...tc, skipReason: actual.reason || check.reason }];
    }
    if (actual.hidden && filterGenerated && !options.explicitPlan) {
      const name = tc.listType || (tc.targetType === "plugin" ? (original.plugins.find((p) => p.ctype === tc.ctype)?.identifier ?? tc.ctype) : tc.ctype);
      const isNamed = !whole && (contains(plan.instruction, name) || contains(plan.instruction, tc.ctype));
      if (!isNamed && !plan.forceHidden) {
        if (all.some((other, j) => j !== i && !checkCase(other, original, useCli).hidden)) return [];
        return [{ ...tc, skipReason: actual.reason }];
      }
      return [{ ...tc, useEditForm: true }];
    }
    return [tc];
  });

  return { ...plan, testCases: cases };
}

export function unavailableItems(discovery?: Discovery, useCli = true): UnavailableItem[] {
  if (!discovery) return [];
  const out: UnavailableItem[] = [];
  const pluginTypes = new Set(discovery.plugins.filter((p) => !p.listType).map((p) => p.ctype));
  for (const c of discovery.contentElements) {
    if (c.ctype === "div" || pluginTypes.has(c.ctype)) continue;
    if (c.availableInWizard === false || c.allowedOnPage === false) {
      out.push({ type: "content_element", name: c.ctype, reason: c.unavailableReason || UNAVAILABLE_REASON });
    }
  }
  for (const p of discovery.plugins) {
    if (p.availableInWizard === false || p.allowedOnPage === false) {
      out.push({ type: "plugin", name: p.identifier, reason: p.unavailableReason || UNAVAILABLE_REASON });
    }
  }
  for (const t of discovery.recordTables) {
    const allowed = useCli ? t.allowedOnFolder : t.allowedOnPage;
    if (allowed === false) {
      out.push({ type: "record", name: t.table, reason: UNAVAILABLE_REASON + "; table is not allowed on " + (useCli ? "the QA sysfolder" : "the QA page") });
    }
  }
  return out;
}
