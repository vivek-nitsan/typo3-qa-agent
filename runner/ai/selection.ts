import type { Discovery, TestCase } from "../types.js";

export type Source = "core" | "third-party" | "custom";
export type Scope = "content_elements" | "plugins" | "records";
export interface SelectionEntry { scope: Scope; id: string; }
export interface Selection {
  scope?: Scope;
  items?: string[];
  entries?: SelectionEntry[];
}

export function selectionEntries(selection: Selection): SelectionEntry[] {
  if (Array.isArray(selection.entries) && selection.entries.length) {
    return selection.entries.filter((e) => e && e.scope && e.id);
  }
  if (selection.scope && Array.isArray(selection.items)) {
    return [...new Set(selection.items)].map((id) => ({ scope: selection.scope!, id }));
  }
  return [];
}

type Item = { extension?: string; source?: string; isCustom?: boolean; ctype?: string; identifier?: string; table?: string; listType?: string | null };

export function originOf(item: Item | undefined): { extension: string; source: string } {
  if (!item) return { extension: "unknown", source: "unknown" };
  return { extension: item.extension || "unknown", source: item.source || (item.isCustom === false ? "core" : "unknown") };
}

export function caseOrigin(tc: Pick<TestCase, "targetType" | "ctype" | "listType" | "table" | "moduleIdentifier">, d: Discovery): { extension: string; source: string } {
  if (tc.targetType === "record") return originOf(d.recordTables.find((t) => t.table === tc.table));
  if (tc.targetType === "plugin") return originOf(d.plugins.find((p) => tc.listType ? p.listType === tc.listType : (p.identifier === tc.ctype || p.ctype === tc.ctype)));
  if (tc.targetType === "content_element") return originOf(d.contentElements.find((c) => c.ctype === tc.ctype));
  if (tc.targetType === "module") {
    const m = d.modules.find((x) => x.identifier === tc.moduleIdentifier);
    const ext = m?.path?.match(/^EXT:([^/]+)/)?.[1];
    if (ext) {
      const e = d.extensions.find((x) => x.key === ext);
      return { extension: ext, source: e?.source || (e?.isCore ? "core" : "unknown") };
    }
    return { extension: "backend modules", source: "unknown" };
  }
  return { extension: "other", source: "unknown" };
}

export interface InstructionFilter {
  scopes: Scope[];
  sources: Source[];
  extensions: string[];
}


function has(text: string, word: string): boolean {
  const safe = word.replace(/[^a-zA-Z0-9_ -]/g, "");
  if (!safe) return false;
  return new RegExp("(^|[^a-z0-9_])" + safe + "([^a-z0-9_]|$)", "i").test(text);
}

/** Recognise source and extension filters such as "test only custom plugins" or "test news plugin". */
export function parseInstructionFilter(d: Discovery, instruction: string): InstructionFilter | undefined {
  const lower = instruction.toLowerCase();
  const sources: Source[] = [];
  if (/\bcore\b|\btypo3 core\b/.test(lower)) sources.push("core");
  if (/\bthird[- ]party\b|\bter\b/.test(lower)) sources.push("third-party");
  if (/\bcustom\b/.test(lower)) sources.push("custom");

  const scopes: Scope[] = [];
  if (/\bcontent elements?\b|\bces?\b/.test(lower)) scopes.push("content_elements");
  if (/\bplugins?\b/.test(lower)) scopes.push("plugins");
  if (/\brecords?\b|\brecord tables?\b/.test(lower)) scopes.push("records");
  if (/\bmodules?\b/.test(lower) && scopes.length === 0) return undefined;

  const keys = new Set<string>();
  for (const e of d.extensions ?? []) keys.add(e.key.toLowerCase());
  for (const x of [...d.contentElements, ...d.plugins, ...d.recordTables]) if (x.extension && x.extension !== "unknown") keys.add(x.extension.toLowerCase());

  const extensions: string[] = [];
  for (const key of keys) {
    if (!has(lower, key)) continue;
    if (key === "core") continue;
    const k = key;
    const noun = "(?:extension|extensions|plugins?|content elements?|ces?|records?|record tables?)";
    const before = new RegExp("(^|[^a-z0-9_])" + k + "\\s+" + noun + "([^a-z0-9_]|$)");
    const after = new RegExp("(^|[^a-z0-9_])(?:extension|ext|from|of)\\s+" + k + "([^a-z0-9_]|$)");
    const only = new RegExp("^\\s*(?:please\\s+)?(?:test|check)?\\s*(?:only\\s+|all\\s+)*" + k + "\\s*$");
    if (before.test(lower) || after.test(lower) || only.test(lower)) extensions.push(key);
  }

  // "test form plugin": form is a real system extension, so the extension filter is intended.
  if (!sources.length && !extensions.length) return undefined;

  // A specific identifier takes precedence over a broader extension/source filter.
  const specific = d.plugins.some((p) => p.identifier.includes("_") && has(lower, p.identifier.toLowerCase()))
    || d.recordTables.some((t) => t.table.includes("_") && has(lower, t.table.toLowerCase()));
  if (specific) return undefined;

  // Keep discovery links such as "test header content element" unchanged unless a filter is present.
  if (!scopes.length) {
    scopes.push("content_elements", "plugins", "records");
  }
  return { scopes, sources, extensions };
}

export function matchesFilter(item: Item, f: InstructionFilter): boolean {
  const o = originOf(item);
  if (f.sources.length && !f.sources.includes(o.source as Source)) return false;
  if (f.extensions.length && !f.extensions.includes(o.extension.toLowerCase())) return false;
  return true;
}

export function itemId(scope: Scope, item: Item): string {
  return scope === "plugins" ? String(item.identifier ?? "") : scope === "records" ? String(item.table ?? "") : String(item.ctype ?? "");
}

export function contentElementsOnly(d: Discovery): Discovery["contentElements"] {
  const pluginTypes = new Set(d.plugins.filter((p) => !p.listType).map((p) => p.ctype));
  return d.contentElements.filter((c) => c.ctype !== "div" && !pluginTypes.has(c.ctype));
}
