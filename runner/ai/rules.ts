import { caseOrigin, contentElementsOnly, itemId, matchesFilter, parseInstructionFilter, selectionEntries, type Scope, type Selection } from "./selection.js";
import {
  CompareVerdict,
  ContentElementDef,
  Discovery,
  FieldDef,
  InventoryDiff,
  PageCompare,
  PluginDef,
  RecordTableDef,
  TestCase,
  TestPlan,
} from "../types.js";

function sampleValueForField(
  field: FieldDef,
  mode: "positive" | "edge",
  suffix: string,
): string | number | boolean | undefined {
  if (field.name === "header" || field.name === "title" || field.name === "name") {
    return mode === "edge"
      ? `QA Edge Ümläut & "Quotes" ${suffix}`
      : `QA Test ${field.name} ${suffix}`;
  }
  if (field.name === "first_name") return "QA";
  if (field.name === "last_name") return `Tester ${suffix}`;
  if (field.name === "email" || field.type === "email") return `qa-${suffix.replace(/[^a-z0-9]/gi, "").toLowerCase()}@example.local`;
  if (field.name === "city") return "Ahmedabad";
  if (field.name === "subheader" || field.name === "teaser") {
    return mode === "edge" ? `Teaser — 100% / edge ${suffix}` : `QA Teaser ${suffix}`;
  }
  if (field.name === "bodytext" || field.name === "description") {
    if (field.enableRichtext) {
      return mode === "edge"
        ? `QA edge paragraph with special chars &amp; unicode café ${suffix}`
        : `QA automated body content for verification ${suffix}`;
    }
    return mode === "edge"
      ? `Item A | Item B\nSpecial & Café ${suffix}`
      : `QA content line 1\nQA content line 2 ${suffix}`;
  }
  if (field.type === "select" && field.items.length > 0 && !field.foreignTable) {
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
  for (const fname of ["header", "subheader", "bodytext"]) {
    const def = ce.fields.find((f) => f.name === fname);
    if (def) {
      const val = sampleValueForField(def, "positive", suffix);
      if (val !== undefined) fields[fname] = val;
    }
  }
  if (!fields.header) fields.header = `QA ${ce.ctype} ${suffix}`;
  for (const f of ce.fields) {
    if (!f.required || f.name in fields) continue;
    if (f.foreignTable || f.type === "inline" || f.type === "file" || f.type === "group") continue;
    const val = sampleForNamedField(f, suffix);
    if (val !== undefined) fields[f.name] = val;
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

function buildRecordFields(table: RecordTableDef, suffix: string): Record<string, string | number | boolean> {
  const fields: Record<string, string | number | boolean> = {};
  const labelField = table.ctrl.label || "title";
  const skip = new Set(["pid", "uid", "hidden", "deleted", "sys_language_uid", "l10n_parent", "starttime", "endtime", "fe_group", "slug", "path_segment", "datetime"]);
  // Never change the record type field: it opens a "Refresh required" modal and changes the available fields.
  if (table.ctrl.type) skip.add(table.ctrl.type);

  // Always fill label field first
  const labelDef = table.fields.find((f) => f.name === labelField);
  if (labelDef) {
    const val = sampleValueForField(labelDef, "positive", suffix);
    fields[labelField] = val !== undefined ? val : `QA ${table.table} ${suffix}`;
  } else {
    fields[labelField] = `QA ${table.table} ${suffix}`;
  }

  // Fill required fields & up to 4 representative editable fields
  let extras = 0;
  for (const f of table.fields) {
    if (skip.has(f.name) || f.name in fields) continue;
    if (f.foreignTable || f.type === "inline" || f.type === "file" || f.type === "group" || f.type === "category" || f.type === "slug" || f.type === "datetime" || f.type === "passthrough") {
      continue;
    }
    if (f.required || extras < 4) {
      const val = sampleValueForField(f, "positive", suffix);
      if (val !== undefined) {
        fields[f.name] = val;
        if (!f.required) extras++;
      }
    }
  }
  return fields;
}

function sampleForNamedField(field: FieldDef, suffix: string): string | number | boolean | undefined {
  if (/e-?mail/i.test(field.name) || field.type === "email") {
    return `qa-${suffix.replace(/[^a-z0-9]/gi, "").toLowerCase() || "dce"}@example.local`;
  }
  return sampleValueForField(field, "positive", suffix);
}

function buildFlexFormValues(plugin: PluginDef, suffix: string): Record<string, string | number | boolean> {
  const values: Record<string, string | number | boolean> = {};
  const fill = (field: FieldDef) => {
    if (field.name in values) return;
    if (field.foreignTable || field.type === "inline" || field.type === "file" || field.type === "group" || field.type === "category") return;
    if (field.type === "select" && field.items.length > 0) {
      const chosen = field.items.find((i) => i.value !== "") ?? field.items[0];
      values[field.name] = chosen.value;
    } else if (field.type === "input" || field.type === "number" || field.type === "text" || field.type === "email") {
      const val = sampleForNamedField(field, suffix);
      if (val !== undefined) values[field.name] = val;
    }
  };
  for (const field of plugin.flexFormFields) {
    if (field.required) fill(field);
  }
  let extras = 0;
  for (const field of plugin.flexFormFields) {
    if (field.required || extras >= 4) continue;
    const before = Object.keys(values).length;
    fill(field);
    if (Object.keys(values).length > before) extras++;
  }
  return values;
}

function containsKey(instruction: string, name: string): boolean {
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

/** Exact CType / list_type / identifier / table keys named in the instruction. Longer keys win. */
export function namedExactItems(discovery: Discovery, instruction: string): { scope: Scope; id: string }[] {
  const hits: { scope: Scope; id: string; len: number }[] = [];
  const seen = new Set<string>();
  const add = (scope: Scope, id: string) => {
    const key = scope + ":" + id;
    if (!id || seen.has(key) || !containsKey(instruction, id)) return;
    seen.add(key);
    hits.push({ scope, id, len: id.length });
  };
  for (const p of discovery.plugins) {
    add("plugins", p.identifier);
    if (p.listType) add("plugins", p.listType);
    if (p.ctype && p.ctype !== "list") add("plugins", p.ctype);
  }
  for (const c of discovery.contentElements) {
    if (discovery.plugins.some((p) => p.ctype === c.ctype || p.identifier === c.ctype)) continue;
    add("content_elements", c.ctype);
  }
  for (const t of discovery.recordTables) add("records", t.table);
  hits.sort((a, b) => b.len - a.len);
  const taken = new Set<string>();
  const out: { scope: Scope; id: string }[] = [];
  for (const hit of hits) {
    if ([...taken].some((k) => k.includes(hit.id) && k !== hit.id)) continue;
    taken.add(hit.id);
    const plugin = hit.scope === "plugins"
      ? discovery.plugins.find((p) => p.identifier === hit.id || p.listType === hit.id || p.ctype === hit.id)
      : undefined;
    out.push({ scope: hit.scope, id: plugin ? plugin.identifier : hit.id });
  }
  const uniq: { scope: Scope; id: string }[] = [];
  for (const e of out) {
    if (!uniq.some((x) => x.scope === e.scope && x.id === e.id)) uniq.push(e);
  }
  return uniq;
}

/** Label / spaced-name matches after exact keys miss. */
export function namedFuzzyItems(discovery: Discovery, instruction: string): { scope: Scope; id: string }[] {
  const hits: { scope: Scope; id: string }[] = [];
  const consider = (scope: Scope, id: string, label: string) => {
    if (!id) return;
    const spaced = id.replace(/[_-]+/g, " ");
    if ((label && label.length >= 4 && containsKey(instruction, label)) || (spaced !== id && containsKey(instruction, spaced))) {
      if (!hits.some((h) => h.scope === scope && h.id === id)) hits.push({ scope, id });
    }
  };
  for (const p of discovery.plugins) consider("plugins", p.identifier, p.label);
  for (const c of discovery.contentElements) {
    if (discovery.plugins.some((p) => p.ctype === c.ctype || p.identifier === c.ctype)) continue;
    consider("content_elements", c.ctype, c.label);
  }
  for (const t of discovery.recordTables) consider("records", t.table, t.title);
  return hits;
}

function wizardGroupFor(discovery: Discovery, ctype: string, fallback: string): string {
  return discovery.contentElements.find((c) => c.ctype === ctype)?.group || fallback;
}

function expectedFrontendFor(ctype: string, header: string): string[] {
  return ctype.startsWith("dce_") ? [] : [header];
}

export function isWholeTestingInstruction(instruction: string): boolean {
  const lower = instruction.toLowerCase();
  return (
    lower.includes("test everything") ||
    lower.includes("whole testing") ||
    lower.includes("full test") ||
    lower.includes("full qa") ||
    lower.trim() === "all" ||
    lower.trim() === "--all"
  );
}

const SKIP_CTYPES = new Set(["div"]);
const SKIP_PLUGINS = new Set(["news_newsdetail", "news_newsselectedlist"]);

/** Content types that usually come from extensions: ns_t3*, nst3*, tonictypes, content blocks (vendor_name). */
function isExtensionCtype(ctype: string): boolean {
  return /^(ns_?t3|nst3|tonic|tx_|dce_)/i.test(ctype);
}

function isUntestableTable(table: RecordTableDef): boolean {
  const name = table.table.toLowerCase();
  return /(oauth|bulk|queue|scheduler|cache|session|token|job|task_group|domain_model_dce$)/.test(name);
}

function pickSmokeModules(discovery: Discovery): string[] {
  const preferredModules = ["dashboard", "web_layout", "records", "web_list", "site_configuration", "media_management", "web_newsAdministration", "recycler"];
  return preferredModules.filter((id) => discovery.modules.some((m) => m.identifier === id));
}

function generateBasePlan(
  discovery: Discovery,
  instruction: string,
  options: { maxCases?: number; wholeTesting?: boolean; picked?: { scope: Scope; id: string } } = {},
): TestPlan {
  const lower = instruction.toLowerCase();
  const wholeTesting = Boolean(options.wholeTesting) || isWholeTestingInstruction(instruction);
  const envCap = Number(process.env.QA_MAX_CASES);
  const maxCases =
    options.maxCases ??
    (Number.isFinite(envCap) && envCap > 0 ? Math.floor(envCap) : wholeTesting || /\ball\b/.test(instruction.toLowerCase()) ? 40 : 10);
  const cases: TestCase[] = [];
  let idx = 1;
  const nextId = () => `tc-${String(idx++).padStart(3, "0")}`;

  // Detect whether the user explicitly asked for record tables
  const namedTables = discovery.recordTables.filter(
    (t) =>
      lower.includes(t.table.toLowerCase()) ||
      (t.table === "tt_address" && lower.includes("address")) ||
      (t.table === "tx_news_domain_model_news" && (lower.includes("news record") || lower.includes("news table"))) ||
      (t.table === "tx_news_domain_model_tag" && lower.includes("news tag")),
  );
  const asksAllRecords =
    wholeTesting ||
    lower.includes("all record") ||
    lower.includes("custom tca") ||
    lower.includes("record table") ||
    /\b(records|tables)\b/.test(lower);

  const selectedTables: RecordTableDef[] = [];
  if (namedTables.length > 0 && !wholeTesting && !lower.includes("all record")) {
    selectedTables.push(...namedTables);
  } else if (asksAllRecords) {
    // Prefer custom extension tables + tt_address + news records; skip root-only form_definition or backend_layout unless named
    for (const t of discovery.recordTables) {
      if (t.storage === "root" && !lower.includes(t.table.toLowerCase())) continue;
      if (t.table === "backend_layout" && !lower.includes("backend_layout")) continue;
      selectedTables.push(t);
    }
  } else if (namedTables.length > 0) {
    selectedTables.push(...namedTables);
  }

  // Detect if user ONLY asked for record tables (e.g. "test tt_address" or "test table tx_myext_item" or "test news records")
  const asksCEsExplicitly =
    wholeTesting ||
    lower.includes("content element") ||
    /\bce(s)?\b/.test(lower) ||
    /\b(text|header|bullets|table|html|textmedia|textpic)\b/.test(lower.replace(/table\s+[a-z0-9_]+/g, ""));
  const asksPluginsExplicitly =
    wholeTesting || lower.includes("plugin") || (lower.includes("news") && !lower.includes("news record") && !lower.includes("news table"));
  const recordsOnly = selectedTables.length > 0 && !asksCEsExplicitly && !asksPluginsExplicitly;

  // 1. Content Elements
  const wantsCustomOnly = lower.includes("custom") && !wholeTesting && !asksAllRecords;
  let selectedCEs: ContentElementDef[] = [];
  if (!recordsOnly && (!asksPluginsExplicitly || asksCEsExplicitly || !lower.includes("plugin"))) {
    if (wantsCustomOnly) {
      selectedCEs = discovery.contentElements.filter((c) => c.isCustom);
    } else if (wholeTesting || /\ball\b/.test(lower)) {
      const corePreferred = ["header", "text", "bullets", "html", "table", "textmedia"];
      for (const ct of corePreferred) {
        const found = discovery.contentElements.find((c) => c.ctype === ct);
        if (found) selectedCEs.push(found);
      }
      // Include custom content elements from extensions (ns_t3*, tonictypes, content blocks, themes, ...).
      // Elements that are also registered as plugins are covered by the plugin cases below.
      for (const ce of discovery.contentElements) {
        if (SKIP_CTYPES.has(ce.ctype)) continue;
        const isPlugin = discovery.plugins.some((p) => p.ctype === ce.ctype);
        if ((ce.isCustom || isExtensionCtype(ce.ctype)) && !isPlugin && !selectedCEs.some((s) => s.ctype === ce.ctype)) {
          selectedCEs.push(ce);
        }
      }
    } else {
      const namedCEs = discovery.contentElements.filter(
        (c) =>
          (lower.includes(` ${c.ctype.toLowerCase()}`) || lower.startsWith(c.ctype.toLowerCase())) &&
          c.ctype !== "table" // avoid matching "test table tx_..."
      );
      if (namedCEs.length > 0) {
        selectedCEs = namedCEs;
      } else if (!lower.includes("news") || asksCEsExplicitly) {
        for (const ct of ["header", "text", "bullets", "html"]) {
          const found = discovery.contentElements.find((c) => c.ctype === ct);
          if (found) selectedCEs.push(found);
        }
      }
    }
  }

  if (options.picked) selectedCEs = options.picked.scope === "content_elements" ? discovery.contentElements.filter((c) => c.ctype === options.picked!.id) : [];
  else selectedCEs = selectedCEs.filter((ce) => !SKIP_CTYPES.has(ce.ctype));
  const skipped: string[] = [];
  // Whole testing shares the cap between categories so plugins, records and modules are not starved by many CEs.
  const moduleCandidates = wholeTesting ? pickSmokeModules(discovery) : [];
  const reserveModules = Math.min(moduleCandidates.length, 6, Math.max(1, Math.floor(maxCases * 0.15)));
  const ceBudget = wholeTesting
    ? Math.max(1, maxCases - reserveModules - Math.min(8, Math.floor(maxCases * 0.25), discovery.plugins.length) - Math.min(6, Math.floor(maxCases * 0.2), selectedTables.length))
    : maxCases;

  for (const ce of selectedCEs) {
    if (cases.length >= Math.min(maxCases, ceBudget)) {
      skipped.push("CE " + ce.ctype);
      continue;
    }
    const suffix = `${ce.ctype}-${idx}`;
    const fields = buildPositiveFields(ce, suffix);
    const expectedText = ce.ctype.startsWith("dce_") ? [] : ce.ctype === "html" ? [`QA HTML Block ${suffix}`] : [String(fields.header)];
    if (typeof fields.bodytext === "string" && ce.ctype !== "html" && ce.ctype !== "table") {
      expectedText.push(fields.bodytext.split("\n")[0].slice(0, 40));
    }
    const isFirst = cases.length === 0;
    cases.push({
      id: nextId(),
      name: isFirst
        ? `${ce.label} (${ce.ctype}) — Full CRUD Lifecycle`
        : `${ce.label} (${ce.ctype}) — Create & Frontend Verify`,
      category: isFirst ? "lifecycle" : "positive",
      targetType: "content_element",
      ctype: ce.ctype,
      listType: null,
      wizardGroup: ce.group,
      description: isFirst
        ? `Create ${ce.ctype}, verify on frontend, edit header, hide & unhide.`
        : `Create ${ce.ctype} with valid field values and verify frontend rendering.`,
      fields,
      flexFormFields: {},
      actions: isFirst ? ["create", "verify_frontend", "edit", "hide_unhide"] : ["create", "verify_frontend"],
      expectSaveSuccess: true,
      expectedFrontendText: expectedText,
    });
  }

  // 2. Plugins
  if (options.picked ? options.picked.scope === "plugins" : !recordsOnly) {
    const matchedPlugins = discovery.plugins.filter((p) => {
      if (wholeTesting) return (p.identifier !== "form_formframework" || lower.includes("form")) && p.identifier !== "news_newsdetail" && p.identifier !== "news_newsselectedlist";
      if (lower.includes("news")) return p.identifier.toLowerCase().includes("news");
      if (lower.includes("plugin")) return true;
      // Default instructions such as "test all content elements" cover CEs and plugins (never record tables).
      if (lower.includes("content element") || /\ball\b/.test(lower)) {
        return (p.identifier !== "form_formframework" || lower.includes("form")) && p.identifier !== "news_newsdetail" && p.identifier !== "news_newsselectedlist";
      }
      return lower.includes(p.identifier.toLowerCase());
    });
    const pluginsToTest = options.picked
      ? discovery.plugins.filter((p) => p.identifier === options.picked!.id)
      : wholeTesting ? matchedPlugins : matchedPlugins.slice(0, 2);
    const pluginBudget = wholeTesting
      ? Math.max(cases.length, maxCases - reserveModules - Math.min(6, Math.floor(maxCases * 0.2), selectedTables.length))
      : maxCases;

    for (const plugin of pluginsToTest) {
      if (!options.picked && SKIP_PLUGINS.has(plugin.identifier)) {
        skipped.push("plugin " + plugin.identifier + " (needs existing records)");
        continue;
      }
      if (cases.length >= pluginBudget) {
        skipped.push("plugin " + plugin.identifier);
        continue;
      }
      const suffix = `plugin-${idx}`;
      const headerVal = `QA Plugin ${plugin.identifier} ${suffix}`;
      cases.push({
        id: nextId(),
        name: `Plugin ${plugin.label} (${plugin.identifier}) — Configure & Verify`,
        category: "plugin",
        targetType: "plugin",
        ctype: plugin.ctype,
        listType: plugin.listType ?? null,
        wizardGroup: wizardGroupFor(discovery, plugin.ctype, plugin.identifier.startsWith("news_") ? "news" : "plugins"),
      description: `Create plugin ${plugin.identifier}, configure FlexForm (${plugin.flexFormFields.length} fields), save, and verify frontend.`,
      fields: { header: headerVal },
      flexFormFields: buildFlexFormValues(plugin, suffix),
      actions: ["create", "verify_frontend"],
      expectSaveSuccess: true,
      expectedFrontendText: expectedFrontendFor(plugin.ctype, headerVal),
      });
    }
  }

  // 3. Record Tables (ONLY when explicitly asked or wholeTesting/--all)
  const hasNewsPlugin = discovery.plugins.some((p) => p.ctype === "news_pi1" || p.identifier === "news_pi1");
  if (options.picked) {
    selectedTables.splice(0, selectedTables.length, ...(options.picked.scope === "records" ? discovery.recordTables.filter((t) => t.table === options.picked!.id) : []));
  }
  for (const tbl of selectedTables) {
    if (wholeTesting && !namedTables.includes(tbl) && isUntestableTable(tbl)) {
      skipped.push("table " + tbl.table + " (internal/queue/configuration table)");
      continue;
    }
    if (cases.length >= maxCases - (wholeTesting ? Math.min(reserveModules, Math.max(0, maxCases - cases.length)) : 0)) {
      skipped.push("table " + tbl.table);
      continue;
    }
    const suffix = `rec-${idx}`;
    const fields = buildRecordFields(tbl, suffix);
    const labelField = tbl.ctrl.label || "title";
    const actions: TestCase["actions"] = ["create", "edit"];
    if (tbl.ctrl.hiddenField) actions.push("hide_unhide");

    cases.push({
      id: nextId(),
      name: `Record Table ${tbl.title} (${tbl.table}) — Create, Edit & Verify`,
      category: "record",
      targetType: "record",
      ctype: "",
      table: tbl.table,
      labelField,
      hiddenField: tbl.ctrl.hiddenField ?? null,
      description: `Create a ${tbl.table} record via FormEngine in QA folder, verify DB save, edit ${labelField}, and test hide/unhide.`,
      fields,
      flexFormFields: {},
      actions,
      expectSaveSuccess: true,
      expectedFrontendText: [],
      ...(tbl.table === "tx_news_domain_model_news" && hasNewsPlugin ? { verifyWithPluginCtype: "news_pi1" } : {}),
    });
  }

  // 4. Backend Module Smoke Checks (ONLY in wholeTesting / --all)
  if (wholeTesting && discovery.modules.length > 0) {
    const smokeModules = moduleCandidates;
    for (const modId of smokeModules.slice(0, 6)) {
      if (cases.length >= maxCases) break;
      const mod = discovery.modules.find((m) => m.identifier === modId);
      cases.push({
        id: nextId(),
        name: `Backend Module Smoke Check — ${mod?.title || modId} (${modId})`,
        category: "module",
        targetType: "module",
        ctype: "",
        moduleIdentifier: modId,
        description: `Open backend module "${modId}" and confirm it renders without TYPO3/PHP exceptions.`,
        fields: {},
        flexFormFields: {},
        actions: ["smoke_module"],
        expectSaveSuccess: true,
        expectedFrontendText: [],
      });
    }
  }

  if (skipped.length > 0) {
    console.warn(
      "[plan] " + skipped.length + " candidate(s) skipped or over the QA_MAX_CASES cap (" + maxCases + "): " +
        skipped.slice(0, 25).join(", ") + (skipped.length > 25 ? ", ..." : ""),
    );
  }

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
    schemaVersion: "1.1",
    generatedAt: new Date().toISOString(),
    instruction,
    wholeTesting,
    aiProvider: "Rule-based",
    typo3Version: discovery.typo3Version,
    majorVersion: discovery.majorVersion,
    rootPageId: discovery.sites[0]?.rootPageId ?? 0,
    testCases: cases,
  };
}

type PlanOptions2 = { maxCases?: number; wholeTesting?: boolean; selection?: Selection };

/** Plans exactly the items chosen in the dashboard picker. */
function planItems(
  discovery: Discovery,
  instruction: string,
  entries: { scope: Scope; id: string }[],
  options: PlanOptions2,
  wholeTesting = false,
): TestPlan {
  const envCap = Number(process.env.QA_MAX_CASES);
  const limit = options.maxCases ?? (Number.isFinite(envCap) && envCap > 0 ? Math.floor(envCap) : Math.max(40, entries.length));
  const cases: TestCase[] = [];
  let template: TestPlan | undefined;
  const warn = console.warn;
  try {
    console.warn = () => undefined;
    for (const entry of entries) {
      if (cases.length >= limit) break;
      const generated = generateBasePlan(discovery, instruction, { maxCases: 1, picked: entry });
      template ??= generated;
      const tc = generated.testCases.find((c) =>
        entry.scope === "records" ? c.targetType === "record" && c.table === entry.id :
        entry.scope === "plugins" ? c.targetType === "plugin" && (c.listType || discovery.plugins.find((p) => p.ctype === c.ctype && p.identifier === entry.id)?.identifier || c.ctype) === entry.id :
        c.targetType === "content_element" && c.ctype === entry.id,
      );
      if (tc) cases.push({ ...tc, id: "tc-" + String(cases.length + 1).padStart(3, "0"), ...caseOrigin(tc, discovery) });
    }
  } finally {
    console.warn = warn;
  }
  if (!cases.length) throw new Error("No available items match: " + instruction);
  if (entries.length > cases.length) console.warn("[plan] " + (entries.length - cases.length) + " candidate(s) skipped or over the QA_MAX_CASES cap (" + limit + ")");
  return { ...template!, instruction, wholeTesting, testCases: cases };
}

export function generateTestPlanWithRules(discovery: Discovery, instruction: string, options: PlanOptions2 = {}): TestPlan {
  if (options.selection) {
    return planItems(discovery, instruction, selectionEntries(options.selection), options);
  }
  const whole = Boolean(options.wholeTesting) || isWholeTestingInstruction(instruction);
  if (!whole) {
    const named = namedExactItems(discovery, instruction);
    if (named.length > 0) {
      return planItems(discovery, instruction, named, { ...options, maxCases: options.maxCases ?? named.length });
    }
    const fuzzy = namedFuzzyItems(discovery, instruction);
    if (fuzzy.length > 0) {
      return planItems(discovery, instruction, fuzzy, { ...options, maxCases: options.maxCases ?? fuzzy.length });
    }
  }
  const filter = whole ? undefined : parseInstructionFilter(discovery, instruction);
  if (filter) {
    const entries: { scope: Scope; id: string }[] = [];
    for (const scope of filter.scopes) {
      const list: { extension?: string; source?: string; isCustom?: boolean; ctype?: string; identifier?: string; table?: string; storage?: string }[] =
        scope === "content_elements" ? contentElementsOnly(discovery) : scope === "plugins" ? discovery.plugins : discovery.recordTables;
      for (const item of list) {
        if (!matchesFilter(item, filter)) continue;
        const id = itemId(scope, item);
        if (scope === "plugins" && (SKIP_PLUGINS.has(id) || (id === "form_formframework" && !filter.extensions.includes("form")))) continue;
        if (scope === "records" && (item.storage === "root" || id === "backend_layout" || isUntestableTable(item as RecordTableDef))) continue;
        entries.push({ scope, id });
      }
    }
    return planItems(discovery, instruction, entries, options);
  }
  const plan = generateBasePlan(discovery, instruction, options);
  return { ...plan, testCases: plan.testCases.map((tc) => ({ ...tc, ...caseOrigin(tc, discovery) })) };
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
