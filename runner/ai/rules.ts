import {
  CompareVerdict,
  ContentElementDef,
  Discovery,
  FieldDef,
  InventoryDiff,
  PageCompare,
  PluginDef,
  TestCase,
  TestPlan,
} from "../types.js";

function sampleValueForField(field: FieldDef, mode: "positive" | "edge", suffix: string): string | number | boolean | undefined {
  if (field.name === "header") {
    return mode === "edge"
      ? `QA Edge Ümläut & "Quotes" <safe> ${suffix}`
      : `QA Test Header ${suffix}`;
  }
  if (field.name === "subheader") {
    return mode === "edge" ? `Subheader — 100% / edge ${suffix}` : `QA Subheader ${suffix}`;
  }
  if (field.name === "bodytext") {
    if (field.enableRichtext) {
      return mode === "edge"
        ? `QA edge paragraph with special chars &amp; unicode café ${suffix}`
        : `QA automated body content for verification ${suffix}`;
    }
    return mode === "edge"
      ? `Item A | Item B\nSpecial & Café ${suffix}`
      : `QA bodytext line 1\nQA bodytext line 2 ${suffix}`;
  }
  if (field.type === "select" && field.items.length > 0) {
    const nonEmpty = field.items.find((i) => i.value !== "" && i.value !== "0");
    return (nonEmpty ?? field.items[0]).value;
  }
  if (field.type === "number") {
    const min = typeof field.min === "number" ? field.min : 1;
    const max = typeof field.max === "number" ? field.max : 100;
    return mode === "edge" ? max : Math.min(max, Math.max(min, 5));
  }
  if (field.type === "check") {
    return true;
  }
  if (field.type === "input" || field.type === "text") {
    return mode === "edge" ? `Edge ${field.name} üñîçødé ${suffix}` : `QA ${field.name} ${suffix}`;
  }
  return undefined;
}

function buildPositiveFields(ce: ContentElementDef, suffix: string): Record<string, string | number | boolean> {
  const fields: Record<string, string | number | boolean> = {};
  const priorityNames = ["header", "subheader", "bodytext"];
  for (const fname of priorityNames) {
    const def = ce.fields.find((f) => f.name === fname);
    if (def) {
      const val = sampleValueForField(def, "positive", suffix);
      if (val !== undefined) fields[fname] = val;
    }
  }
  if (!fields.header) {
    fields.header = `QA ${ce.ctype} ${suffix}`;
  }
  if (ce.ctype === "bullets" && !fields.bodytext) {
    fields.bodytext = `First QA bullet ${suffix}\nSecond QA bullet ${suffix}`;
  }
  if (ce.ctype === "table" && !fields.bodytext) {
    fields.bodytext = `Column A|Column B\nQA Value ${suffix}|OK`;
  }
  if (ce.ctype === "html") {
    fields.bodytext = `<div class="qa-html-block">QA HTML Block ${suffix}</div>`;
  }
  return fields;
}

function buildFlexFormValues(plugin: PluginDef, suffix: string): Record<string, string | number | boolean> {
  const values: Record<string, string | number | boolean> = {};
  for (const field of plugin.flexFormFields.slice(0, 4)) {
    if (field.type === "select" && field.items.length > 0) {
      const chosen = field.items.find((i) => i.value !== "") ?? field.items[0];
      values[field.name] = chosen.value;
    } else if (field.type === "input" || field.type === "number") {
      const val = sampleValueForField(field, "positive", suffix);
      if (val !== undefined) values[field.name] = val;
    }
  }
  return values;
}

export function generateTestPlanWithRules(
  discovery: Discovery,
  instruction: string,
  options: { maxCases?: number } = {},
): TestPlan {
  const lower = instruction.toLowerCase();
  const maxCases = options.maxCases ?? 8;
  const cases: TestCase[] = [];
  let idx = 1;
  const nextId = () => `tc-${String(idx++).padStart(3, "0")}`;

  const wantsCustomOnly = lower.includes("custom");
  const wantsNews = lower.includes("news");
  const wantsPluginsOnly = lower.includes("plugin") && !lower.includes("content element");
  const wantsAll = lower.includes("all");

  // 1. Check if instruction targets specific plugins (e.g. "test the news extension")
  const matchedPlugins = discovery.plugins.filter((p) => {
    if (wantsNews) return p.identifier.toLowerCase().includes("news");
    if (wantsPluginsOnly) return true;
    return lower.includes(p.identifier.toLowerCase()) || lower.includes(p.label.toLowerCase());
  });

  // 2. Select content elements
  let selectedCEs: ContentElementDef[] = [];
  const wantsCEsExplicitly = lower.includes("content element") || lower.includes("ce") || /\b(text|header|bullets|table|html)\b/.test(lower);
  if (!wantsPluginsOnly && (!wantsNews || wantsCEsExplicitly)) {
    if (wantsCustomOnly) {
      selectedCEs = discovery.contentElements.filter((c) => c.isCustom);
    } else {
      // Check if user named specific CTypes
      const named = discovery.contentElements.filter((c) =>
        lower.includes(` ${c.ctype.toLowerCase()}`) || lower.startsWith(c.ctype.toLowerCase()),
      );
      if (named.length > 0) {
        selectedCEs = named;
      } else {
        // Default representative set of core + custom CEs
        const preferredOrder = ["text", "header", "bullets", "table", "html", "textmedia", "textpic"];
        for (const ct of preferredOrder) {
          const found = discovery.contentElements.find((c) => c.ctype === ct);
          if (found) selectedCEs.push(found);
        }
        if (wantsAll) {
          for (const ce of discovery.contentElements) {
            if (!selectedCEs.some((s) => s.ctype === ce.ctype) && ce.ctype !== "div" && ce.ctype !== "shortcut") {
              selectedCEs.push(ce);
            }
          }
        }
      }
    }
  }

  // Generate positive + lifecycle cases for selected CEs
  for (const ce of selectedCEs) {
    if (cases.length >= maxCases - 2) break;
    const suffix = `${ce.ctype}-${idx}`;
    const fields = buildPositiveFields(ce, suffix);
    const expectedText = ce.ctype === "html"
      ? [`QA HTML Block ${suffix}`]
      : [String(fields.header)];
    if (typeof fields.bodytext === "string" && ce.ctype !== "html" && ce.ctype !== "table") {
      expectedText.push(fields.bodytext.split("\n")[0].slice(0, 40));
    }

    const isFirst = cases.length === 0;
    cases.push({
      id: nextId(),
      name: isFirst
        ? `${ce.label} (${ce.ctype}) — Full CRUD Lifecycle`
        : `${ce.label} (${ce.ctype}) — Positive Create & Frontend Verify`,
      category: isFirst ? "lifecycle" : "positive",
      targetType: "content_element",
      ctype: ce.ctype,
      listType: null,
      wizardGroup: ce.group,
      description: isFirst
        ? `Create ${ce.ctype}, verify on frontend, edit header, hide & unhide, and verify saved values.`
        : `Create ${ce.ctype} with valid field values and verify frontend rendering.`,
      fields,
      flexFormFields: {},
      actions: isFirst
        ? ["create", "verify_frontend", "edit", "hide_unhide", "delete"]
        : ["create", "verify_frontend"],
      expectSaveSuccess: true,
      expectedFrontendText: expectedText,
    });
  }

  // Add an edge-case test (Unicode + HTML escaping) on 'text' or first CE
  const edgeTarget =
    selectedCEs.find((c) => c.ctype === "text") ??
    discovery.contentElements.find((c) => c.ctype === "text") ??
    selectedCEs[0];
  if (edgeTarget && cases.length < maxCases && !wantsPluginsOnly && !wantsNews) {
    const suffix = `edge-${idx}`;
    const headerVal = `QA Edge Café & "Quotes" ${suffix}`;
    cases.push({
      id: nextId(),
      name: `${edgeTarget.label} (${edgeTarget.ctype}) — Edge Case Special Chars & Unicode`,
      category: "edge",
      targetType: "content_element",
      ctype: edgeTarget.ctype,
      listType: null,
      wizardGroup: edgeTarget.group,
      description: "Verify Unicode, quotes, and special characters save and render without encoding corruption or XSS.",
      fields: {
        header: headerVal,
        ...(edgeTarget.fields.some((f) => f.name === "bodytext")
          ? { bodytext: `Edge content with ümläuts & symbols ${suffix}` }
          : {}),
      },
      flexFormFields: {},
      actions: ["create", "verify_frontend"],
      expectSaveSuccess: true,
      expectedFrontendText: [`Edge Café`],
    });
  }

  // Add plugin test cases (with FlexForm configuration)
  const pluginsToTest =
    matchedPlugins.length > 0
      ? matchedPlugins.slice(0, Math.max(2, maxCases - cases.length))
      : discovery.plugins.slice(0, 1);

  for (const plugin of pluginsToTest) {
    if (cases.length >= maxCases) break;
    const suffix = `plugin-${idx}`;
    const headerVal = `QA Plugin ${plugin.identifier} ${suffix}`;
    cases.push({
      id: nextId(),
      name: `Plugin ${plugin.label} (${plugin.identifier}) — Configure & Verify`,
      category: "plugin",
      targetType: "plugin",
      ctype: plugin.ctype,
      listType: plugin.listType ?? null,
      wizardGroup: plugin.identifier.startsWith("news_") ? "news" : "plugins",
      description: `Create plugin ${plugin.identifier}, configure FlexForm fields (${plugin.flexFormFields.length} discovered), save, and verify no PHP/TYPO3 exceptions on frontend.`,
      fields: { header: headerVal },
      flexFormFields: buildFlexFormValues(plugin, suffix),
      actions: ["create", "verify_frontend"],
      expectSaveSuccess: true,
      expectedFrontendText: [headerVal],
    });
  }

  // Ensure at least one test case exists
  if (cases.length === 0) {
    cases.push({
      id: nextId(),
      name: "Fallback Text Content Element — Create & Verify",
      category: "positive",
      targetType: "content_element",
      ctype: "text",
      listType: null,
      wizardGroup: "default",
      description: "Create a standard text content element and verify frontend output.",
      fields: { header: "QA Fallback Text", bodytext: "Automated fallback verification content." },
      flexFormFields: {},
      actions: ["create", "verify_frontend"],
      expectSaveSuccess: true,
      expectedFrontendText: ["QA Fallback Text"],
    });
  }

  return {
    schemaVersion: "1.0",
    generatedAt: new Date().toISOString(),
    instruction,
    aiProvider: "Rule-based",
    typo3Version: discovery.typo3Version,
    majorVersion: discovery.majorVersion,
    rootPageId: discovery.sites[0]?.rootPageId ?? 1,
    testCases: cases,
  };
}

export function classifyCompareWithRules(input: {
  baselineVersion: string;
  candidateVersion: string;
  changelogNotes: string[];
  inventoryDiff?: InventoryDiff;
  pages: PageCompare[];
}): CompareVerdict {
  const fixList: CompareVerdict["fixList"] = [];
  let regressions = 0;
  let minorDiffs = 0;

  for (const page of input.pages) {
    const newConsole = page.candidateConsoleErrors.filter((e) => !page.baselineConsoleErrors.includes(e));
    const newNet = page.candidateFailedRequests.filter((e) => !page.baselineFailedRequests.includes(e));

    if (page.baselineStatus < 400 && page.candidateStatus >= 400) {
      regressions++;
      fixList.push({
        priority: "P0",
        area: page.slug,
        classification: "regression",
        description: `HTTP status regressed from ${page.baselineStatus} to ${page.candidateStatus}.`,
        likelyCause: "Broken routing, missing TypoScript/template, or PHP exception on candidate.",
        suggestedFix: `Inspect TYPO3 error logs for ${page.candidateUrl} and fix the failing controller/template.`,
      });
    } else if (newConsole.length > 0 || newNet.length > 0) {
      regressions++;
      fixList.push({
        priority: "P0",
        area: page.slug,
        classification: "regression",
        description: `New runtime errors on candidate: ${newConsole.length} console error(s), ${newNet.length} failed request(s).`,
        likelyCause: "Asset path change, deprecated JS API, or missing static file after upgrade.",
        suggestedFix: `Fix broken assets/scripts: ${[...newConsole, ...newNet].slice(0, 3).join("; ")}`,
      });
    } else if (page.textSimilarity < 0.85) {
      regressions++;
      fixList.push({
        priority: "P1",
        area: page.slug,
        classification: "regression",
        description: `Significant text content change (similarity ${Math.round(page.textSimilarity * 100)}%, pixel diff ${(page.pixelDiffRatio * 100).toFixed(1)}%).`,
        likelyCause: "Missing content element, changed Fluid template, or broken plugin output.",
        suggestedFix: `Compare removed text lines on ${page.slug}: ${page.removedLines.slice(0, 2).join(" | ")}`,
      });
    } else if (page.pixelDiffRatio > 0.05 || page.textSimilarity < 0.98) {
      minorDiffs++;
      fixList.push({
        priority: "P2",
        area: page.slug,
        classification: "cosmetic",
        description: `Minor visual/text difference (pixel diff ${(page.pixelDiffRatio * 100).toFixed(1)}%, text similarity ${Math.round(page.textSimilarity * 100)}%).`,
        likelyCause: "Expected default template/CSS adjustments or minor content change between versions.",
        suggestedFix: "Review side-by-side screenshot diff to confirm the change is acceptable.",
      });
    }
  }

  // Inventory diff checks
  if (input.inventoryDiff) {
    for (const removed of input.inventoryDiff.removedCTypes) {
      const isExpectedListRemoval = removed === "list" && input.candidateVersion.startsWith("14.");
      if (isExpectedListRemoval) {
        fixList.push({
          priority: "P2",
          area: `CType:${removed}`,
          classification: "expected",
          description: "Legacy 'list' CType removed in TYPO3 v14 (replaced by dedicated CType plugins).",
          likelyCause: "TYPO3 v13 -> v14 core breaking change (list_type to CType migration).",
          suggestedFix: "Ensure all custom plugins use CType registration and run the upgrade wizard.",
        });
      } else {
        regressions++;
        fixList.push({
          priority: "P1",
          area: `CType:${removed}`,
          classification: "regression",
          description: `Content element CType "${removed}" exists on baseline but is missing on candidate.`,
          likelyCause: "Extension not installed or TCA registration incompatible with target TYPO3 version.",
          suggestedFix: `Check extension compatibility and TCA registration for CType "${removed}".`,
        });
      }
    }
    for (const removedPlugin of input.inventoryDiff.removedPlugins) {
      regressions++;
      fixList.push({
        priority: "P1",
        area: `Plugin:${removedPlugin}`,
        classification: "regression",
        description: `Plugin "${removedPlugin}" is missing on candidate.`,
        likelyCause: "Plugin extension missing or not yet migrated to target TYPO3 version.",
        suggestedFix: `Restore or migrate plugin "${removedPlugin}" on the candidate instance.`,
      });
    }
  }

  // Calculate parity score (0..100)
  const avgTextSim =
    input.pages.length > 0
      ? input.pages.reduce((sum, p) => sum + p.textSimilarity, 0) / input.pages.length
      : 1;
  const avgPixelMatch =
    input.pages.length > 0
      ? input.pages.reduce((sum, p) => sum + (1 - Math.min(1, p.pixelDiffRatio)), 0) / input.pages.length
      : 1;
  let score = Math.round((avgTextSim * 0.6 + avgPixelMatch * 0.4) * 100) - regressions * 15 - minorDiffs * 2;
  score = Math.max(0, Math.min(100, score));

  let verdict: CompareVerdict["verdict"] = "matches";
  if (regressions > 0) {
    verdict = "regressions found";
  } else if (minorDiffs > 0 || score < 98) {
    verdict = "matches with minor differences";
  }

  const summary =
    verdict === "matches"
      ? `Candidate (${input.candidateVersion}) matches baseline (${input.baselineVersion}) across ${input.pages.length} page(s) with a ${score}% parity score and no regressions.`
      : verdict === "matches with minor differences"
        ? `Candidate (${input.candidateVersion}) matches baseline (${input.baselineVersion}) with ${minorDiffs} minor visual/text difference(s) (parity score: ${score}%).`
        : `Candidate (${input.candidateVersion}) has ${regressions} regression(s) compared to baseline (${input.baselineVersion}) (parity score: ${score}%). Review P0/P1 items before release.`;

  return { verdict, parityScore: score, summary, fixList };
}
