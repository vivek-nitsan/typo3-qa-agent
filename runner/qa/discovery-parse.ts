import { Discovery, DiscoverySchema } from "../types.js";

export interface LenientParseResult {
  discovery: Discovery;
  warnings: string[];
}

type Obj = Record<string, unknown>;

const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);

class Normalizer {
  warnings: string[] = [];
  private shown = 0;

  warn(path: string, message: string): void {
    this.warnings.push(path + ": " + message);
  }

  str(v: unknown, path: string, fallback = ""): string {
    if (typeof v === "string") return v;
    if (v === null || v === undefined) {
      if (v === null) this.warn(path, "was null; using " + JSON.stringify(fallback));
      return fallback;
    }
    if (typeof v === "number" || typeof v === "boolean") {
      this.warn(path, "was " + typeof v + "; converted to string");
      return String(v);
    }
    this.warn(path, "had unexpected shape; using " + JSON.stringify(fallback));
    return fallback;
  }

  optStr(v: unknown, path: string): string | null | undefined {
    if (v === undefined) return undefined;
    if (v === null) return null;
    return this.str(v, path);
  }

  num(v: unknown, path: string, fallback: number): number {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) {
      this.warn(path, "was a numeric string; converted to number");
      return Number(v);
    }
    if (v !== undefined && v !== null) this.warn(path, "was not a number; using " + fallback);
    return fallback;
  }

  bool(v: unknown, path: string, fallback: boolean): boolean {
    if (typeof v === "boolean") return v;
    if (v === null || v === undefined) return fallback;
    if (v === 1 || v === "1" || v === "true") return true;
    if (v === 0 || v === "0" || v === "false" || v === "") return false;
    this.warn(path, "was not a boolean; using " + fallback);
    return fallback;
  }

  arr(v: unknown, path: string): unknown[] {
    if (Array.isArray(v)) return v;
    if (v === null || v === undefined) return [];
    if (isObj(v)) {
      this.warn(path, "was an object; using its values as a list");
      return Object.values(v);
    }
    this.warn(path, "was not a list; using an empty list");
    return [];
  }

  strList(v: unknown, path: string): string[] {
    if (typeof v === "string") return v.split(",").map((s) => s.trim()).filter(Boolean);
    return this.arr(v, path).map((x, i) => this.str(x, path + "[" + i + "]")).filter((s) => s !== "");
  }
}

function normalizeField(n: Normalizer, raw: unknown, path: string): Obj | null {
  if (!isObj(raw)) {
    n.warn(path, "field is not an object; skipped");
    return null;
  }
  const name = n.str(raw.name, path + ".name");
  if (!name) {
    n.warn(path, "field has no name; skipped");
    return null;
  }
  const items: Obj[] = [];
  for (const [i, it] of n.arr(raw.items, path + ".items").entries()) {
    if (Array.isArray(it)) {
      items.push({ label: n.str(it[0], path + ".items[" + i + "][0]"), value: n.str(it[1], path + ".items[" + i + "][1]") });
    } else if (isObj(it)) {
      items.push({ value: n.str(it.value, path + ".items[" + i + "].value"), label: n.str(it.label, path + ".items[" + i + "].label", n.str(it.value, path + ".items[" + i + "].value")) });
    } else if (typeof it === "string" || typeof it === "number") {
      items.push({ value: String(it), label: String(it) });
    }
  }
  const out: Obj = {
    name,
    label: n.str(raw.label, path + ".label", name),
    type: n.str(raw.type, path + ".type", "passthrough"),
    renderType: n.optStr(raw.renderType, path + ".renderType") ?? null,
    required: n.bool(raw.required, path + ".required", false),
    eval: n.strList(raw.eval, path + ".eval"),
    default: raw.default ?? null,
    enableRichtext: n.bool(raw.enableRichtext, path + ".enableRichtext", false),
    foreignTable: n.optStr(raw.foreignTable, path + ".foreignTable") ?? null,
    allowed: n.optStr(raw.allowed, path + ".allowed") ?? null,
    items,
  };
  for (const k of ["min", "max", "minitems", "maxitems"]) {
    const v = raw[k];
    out[k] = v === undefined || v === null ? null : typeof v === "number" || typeof v === "string" ? v : (n.warn(path + "." + k, "had unexpected shape; ignored"), null);
  }
  if (raw.sheet !== undefined && raw.sheet !== null) out.sheet = n.str(raw.sheet, path + ".sheet");
  return out;
}

function normalizeFields(n: Normalizer, raw: unknown, path: string): Obj[] {
  return n.arr(raw, path).map((f, i) => normalizeField(n, f, path + "[" + i + "]")).filter((f): f is Obj => f !== null);
}

function availabilityFields(n: Normalizer, item: Obj, p: string): Obj {
  const out: Obj = {};
  for (const key of ["availableInWizard", "allowedOnPage", "allowedOnFolder"]) {
    if (item[key] !== undefined && item[key] !== null) out[key] = n.bool(item[key], p + "." + key, true);
  }
  for (const key of ["extension", "source"]) {
    if (typeof item[key] === "string" && item[key]) out[key] = item[key];
  }
  if (typeof item.unavailableReason === "string" && item.unavailableReason) out.unavailableReason = item.unavailableReason;
  return out;
}

function list(n: Normalizer, raw: unknown, path: string, fn: (item: Obj, path: string) => Obj | null): Obj[] {
  const out: Obj[] = [];
  n.arr(raw, path).forEach((item, i) => {
    const p = path + "[" + i + "]";
    if (!isObj(item)) {
      n.warn(p, "entry is not an object; skipped");
      return;
    }
    const norm = fn(item, p);
    if (norm) out.push(norm);
  });
  return out;
}

/** Parse discovery JSON leniently: coerce types, fill defaults, skip broken entries, and collect warnings. */
export function parseDiscoveryLenient(input: unknown): LenientParseResult {
  const n = new Normalizer();
  let root: unknown = input;
  if (typeof root === "string") {
    try {
      root = JSON.parse(root);
    } catch {
      throw new Error("Discovery output is not valid JSON.");
    }
  }
  if (!isObj(root)) throw new Error("Discovery output is not a JSON object.");
  const r = root;

  const typo3Version = n.str(r.typo3Version, "typo3Version", "unknown") || "unknown";
  const majorFromVersion = /^(\d+)/.exec(typo3Version);
  const majorVersion = n.num(r.majorVersion, "majorVersion", majorFromVersion ? Number(majorFromVersion[1]) : 0);

  const contentElements = list(n, r.contentElements, "contentElements", (c, p) => {
    const ctype = n.str(c.ctype, p + ".ctype");
    if (!ctype) {
      n.warn(p, "content element has no ctype; skipped");
      return null;
    }
    return {
      ...availabilityFields(n, c, p),
      ctype,
      label: n.str(c.label, p + ".label", ctype) || ctype,
      group: n.str(c.group, p + ".group", "default") || "default",
      description: n.str(c.description, p + ".description"),
      isCustom: n.bool(c.isCustom, p + ".isCustom", false),
      hasFlexForm: n.bool(c.hasFlexForm, p + ".hasFlexForm", false),
      fields: normalizeFields(n, c.fields, p + ".fields"),
    };
  });

  const plugins = list(n, r.plugins, "plugins", (pl, p) => {
    const identifier = n.str(pl.identifier, p + ".identifier") || n.str(pl.ctype, p + ".ctype") || n.str(pl.listType, p + ".listType");
    if (!identifier) {
      n.warn(p, "plugin has no identifier; skipped");
      return null;
    }
    const listType = n.optStr(pl.listType, p + ".listType") ?? null;
    const reg = n.str(pl.registrationType, p + ".registrationType", listType ? "list_type" : "ctype");
    return {
      ...availabilityFields(n, pl, p),
      registrationType: reg === "list_type" ? "list_type" : "ctype",
      identifier,
      ctype: n.str(pl.ctype, p + ".ctype", listType ? "list" : identifier) || identifier,
      listType,
      label: n.str(pl.label, p + ".label", identifier) || identifier,
      flexFormFields: normalizeFields(n, pl.flexFormFields, p + ".flexFormFields"),
    };
  });

  const recordTables = list(n, r.recordTables, "recordTables", (t, p) => {
    const table = n.str(t.table, p + ".table");
    if (!table) {
      n.warn(p, "record table has no table name; skipped");
      return null;
    }
    const ctrl = isObj(t.ctrl) ? t.ctrl : {};
    const storage = n.str(t.storage, p + ".storage", "sysfolder");
    return {
      ...availabilityFields(n, t, p),
      table,
      title: n.str(t.title, p + ".title", table) || table,
      isCustom: n.bool(t.isCustom, p + ".isCustom", table.startsWith("tx_")),
      ctrl: {
        label: n.str(ctrl.label, p + ".ctrl.label", "uid") || "uid",
        labelAlt: n.optStr(ctrl.labelAlt, p + ".ctrl.labelAlt") ?? null,
        type: n.optStr(ctrl.type, p + ".ctrl.type") ?? null,
        hiddenField: n.optStr(ctrl.hiddenField, p + ".ctrl.hiddenField") ?? null,
        deleteField: n.optStr(ctrl.deleteField, p + ".ctrl.deleteField") ?? null,
        sortby: n.optStr(ctrl.sortby, p + ".ctrl.sortby") ?? null,
        rootLevel: n.num(ctrl.rootLevel, p + ".ctrl.rootLevel", 0),
        hideTable: n.bool(ctrl.hideTable, p + ".ctrl.hideTable", false),
        ignorePageTypeRestriction: n.bool(ctrl.ignorePageTypeRestriction, p + ".ctrl.ignorePageTypeRestriction", false),
      },
      storage: ["root", "any_page_or_folder", "sysfolder"].includes(storage) ? storage : "sysfolder",
      typeKeys: n.strList(t.typeKeys, p + ".typeKeys"),
      fields: normalizeFields(n, t.fields, p + ".fields"),
    };
  });

  const extensions = list(n, r.extensions, "extensions", (e, p) => {
    const key = n.str(e.key, p + ".key") || n.str(e.composerName, p + ".composerName");
    if (!key) {
      n.warn(p, "extension has no key; skipped");
      return null;
    }
    const composerName = n.str(e.composerName, p + ".composerName", key) || key;
    return {
      key,
      composerName,
      title: n.str(e.title, p + ".title", key) || key,
      version: n.str(e.version, p + ".version"),
      isCore: n.bool(e.isCore, p + ".isCore", composerName.startsWith("typo3/cms-")),
      ...(typeof e.source === "string" && e.source ? { source: e.source } : {}),
    };
  });

  const modules = list(n, r.modules, "modules", (m, p) => {
    const identifier = n.str(m.identifier, p + ".identifier");
    if (!identifier) {
      n.warn(p, "module has no identifier; skipped");
      return null;
    }
    return {
      identifier,
      parent: n.str(m.parent, p + ".parent"),
      title: n.str(m.title, p + ".title", identifier) || identifier,
      path: n.str(m.path, p + ".path"),
      standalone: n.bool(m.standalone, p + ".standalone", false),
    };
  });

  const sites = list(n, r.sites, "sites", (s, p) => ({
    identifier: n.str(s.identifier, p + ".identifier", "default") || "default",
    base: n.str(s.base, p + ".base"),
    rootPageId: n.num(s.rootPageId, p + ".rootPageId", 0),
    languages: list(n, s.languages, p + ".languages", (l, lp) => ({
      languageId: n.num(l.languageId, lp + ".languageId", 0),
      title: n.str(l.title, lp + ".title"),
      base: n.str(l.base, lp + ".base"),
      locale: n.str(l.locale, lp + ".locale"),
      enabled: n.bool(l.enabled, lp + ".enabled", true),
    })),
  }));

  const source = r.source === "cli" || r.source === "ui-fallback" ? r.source : undefined;
  const candidate: Obj = {
    schemaVersion: n.str(r.schemaVersion, "schemaVersion", "1.1") || "1.1",
    discoveredAt: n.str(r.discoveredAt, "discoveredAt", new Date().toISOString()),
    ...(source ? { source } : {}),
    typo3Version,
    majorVersion,
    phpVersion: n.str(r.phpVersion, "phpVersion", "unknown") || "unknown",
    applicationContext: n.str(r.applicationContext, "applicationContext", "Development") || "Development",
    isProduction: n.bool(r.isProduction, "isProduction", false),
    sites,
    contentElements,
    plugins,
    recordTables,
    extensions,
    modules,
    userPermissions: isObj(r.userPermissions) ? r.userPermissions : null,
  };
  if (isObj(r.availability) && Number(r.availability.pid) > 0) {
    candidate.availability = {
      pid: Number(r.availability.pid),
      ...(typeof r.availability.source === "string" ? { source: r.availability.source } : {}),
      ...(typeof r.availability.warning === "string" ? { warning: r.availability.warning } : {}),
    };
  }
  if (Array.isArray(r.undetected)) candidate.undetected = r.undetected.filter((x) => typeof x === "string");

  const parsed = DiscoverySchema.safeParse(candidate);
  if (parsed.success) return { discovery: parsed.data, warnings: n.warnings };

  // Last resort: drop entries that still fail validation instead of failing the whole discovery.
  for (const issue of parsed.error.issues) {
    const [top, idx] = issue.path;
    if (typeof top === "string" && typeof idx === "number" && Array.isArray(candidate[top])) {
      (candidate[top] as unknown[])[idx] = null;
      n.warn(issue.path.join("."), issue.message + "; entry skipped");
    } else {
      n.warn(issue.path.join(".") || "(root)", issue.message + "; using default");
      if (typeof top === "string") delete candidate[top];
    }
  }
  for (const key of ["sites", "contentElements", "plugins", "recordTables", "extensions", "modules"]) {
    candidate[key] = (candidate[key] as unknown[]).filter((x) => x !== null);
  }
  const retry = DiscoverySchema.safeParse(candidate);
  if (retry.success) return { discovery: retry.data, warnings: n.warnings };
  const minimal = DiscoverySchema.parse({
    discoveredAt: new Date().toISOString(),
    typo3Version: "unknown",
    majorVersion: 0,
    ...(source ? { source } : {}),
  });
  n.warn("(root)", "discovery could not be normalized: " + retry.error.issues.map((i) => i.path.join(".") + " " + i.message).join("; "));
  return { discovery: minimal, warnings: n.warnings };
}

export function logDiscoveryWarnings(warnings: string[], prefix = "[discover]"): void {
  if (warnings.length === 0) return;
  const shown = warnings.slice(0, 8);
  console.warn(prefix + " Discovery normalized with " + warnings.length + " warning(s):");
  for (const w of shown) console.warn(prefix + "   - " + w);
  if (warnings.length > shown.length) console.warn(prefix + "   - ... " + (warnings.length - shown.length) + " more");
}
