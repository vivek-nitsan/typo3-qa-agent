import { runPhpHelper } from "../php-helper.js";

export interface BackendSnapshot {
  ok: boolean;
  typo3Version: string;
  extensions: Record<string, string>;
  sites: Record<string, { rootPageId: number; base: string; languages: { id: number; title: string; locale: string }[]; routes: string[] }>;
  ctypes: Record<string, string>;
  plugins: Record<string, string>;
  tables: Record<string, number>;
  pages: { total: number | null; hidden: number | null; doktypes: Record<string, number> };
  groups: Record<string, Record<string, string[]>>;
  pageTsconfig: Record<string, string[]>;
  userTsconfig: Record<string, string[]>;
  typoscript: Record<string, { root: number; setup: string[]; constants: string[] }>;
  grid: GridSide;
  container: GridSide;
  error?: string;
}

export interface GridSide {
  installed: boolean;
  grids?: number;
  containers?: number;
  children: { uid: number; pid: number; parent: number; col: number }[];
  pages: number[];
  parents?: number[];
  ctypes?: string[];
}

export interface BackendDiff {
  area: string;
  severity: "high" | "medium" | "low" | "info";
  message: string;
}

export interface BackendComparison {
  available: boolean;
  note?: string;
  baselineVersion?: string;
  candidateVersion?: string;
  differences: BackendDiff[];
  gridCheck?: GridCheck;
}

export interface GridCheck {
  applicable: boolean;
  note: string;
  oldGrids?: number;
  newContainers?: number;
  oldChildren?: number;
  newChildren?: number;
  orphans?: { uid: number; pid: number; reason: string }[];
  missingChildren?: number[];
  pages?: number[];
}

export function readSnapshot(cli: string, cwd: string): BackendSnapshot | { error: string } {
  if (!cli.trim()) return { error: "No TYPO3 CLI configured." };
  try {
    const res = runPhpHelper(cli, ["snapshot"], { cwd });
    const start = res.stdout.indexOf("{");
    if (start < 0) return { error: (res.stderr || res.stdout).trim().slice(0, 300) || "No output" };
    const parsed = JSON.parse(res.stdout.slice(start)) as BackendSnapshot;
    if (!parsed.ok) return { error: parsed.error ?? "Snapshot failed" };
    return parsed;
  } catch (e) {
    return { error: (e as Error).message };
  }
}

const list = (a: string[]) => a.join(", ") || "none";

function diffKeys(area: string, a: Record<string, unknown>, b: Record<string, unknown>, severity: BackendDiff["severity"], label: string): BackendDiff[] {
  const out: BackendDiff[] = [];
  const onlyOld = Object.keys(a).filter((k) => !(k in b));
  const onlyNew = Object.keys(b).filter((k) => !(k in a));
  if (onlyOld.length) out.push({ area, severity, message: label + " only on old: " + onlyOld.join(", ") });
  if (onlyNew.length) out.push({ area, severity: severity === "high" ? "medium" : severity, message: label + " only on new: " + onlyNew.join(", ") });
  return out;
}

function diffLines(area: string, a: Record<string, string[]>, b: Record<string, string[]>, severity: BackendDiff["severity"]): BackendDiff[] {
  const out: BackendDiff[] = [];
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const x = a[key] ?? [];
    const y = b[key] ?? [];
    if (x.join("\n") === y.join("\n")) continue;
    const removed = x.filter((l) => !y.includes(l));
    const added = y.filter((l) => !x.includes(l));
    out.push({
      area,
      severity,
      message: key + ": " + removed.length + " line(s) removed, " + added.length + " added" +
        (removed.length ? "; removed e.g. " + removed.slice(0, 3).join(" | ") : "") +
        (added.length ? "; added e.g. " + added.slice(0, 3).join(" | ") : ""),
    });
  }
  return out;
}

export function compareSnapshots(oldS: BackendSnapshot, newS: BackendSnapshot): BackendDiff[] {
  const d: BackendDiff[] = [];
  if (oldS.typo3Version !== newS.typo3Version) d.push({ area: "TYPO3", severity: "info", message: "TYPO3 " + oldS.typo3Version + " -> " + newS.typo3Version });
  d.push(...diffKeys("Extensions", oldS.extensions, newS.extensions, "medium", "Extensions"));
  for (const k of Object.keys(oldS.extensions)) {
    if (k in newS.extensions && oldS.extensions[k] !== newS.extensions[k]) {
      d.push({ area: "Extensions", severity: "info", message: k + " " + (oldS.extensions[k] || "?") + " -> " + (newS.extensions[k] || "?") });
    }
  }
  d.push(...diffKeys("Sites", oldS.sites, newS.sites, "high", "Sites"));
  for (const id of Object.keys(oldS.sites)) {
    const a = oldS.sites[id];
    const b = newS.sites[id];
    if (!b) continue;
    const la = a.languages.map((l) => l.id + ":" + l.locale).sort().join(",");
    const lb = b.languages.map((l) => l.id + ":" + l.locale).sort().join(",");
    if (la !== lb) d.push({ area: "Sites", severity: "high", message: "Site " + id + " languages differ: [" + la + "] vs [" + lb + "]" });
    if (a.routes.join(",") !== b.routes.join(",")) d.push({ area: "Sites", severity: "medium", message: "Site " + id + " route enhancers differ: [" + list(a.routes) + "] vs [" + list(b.routes) + "]" });
  }
  d.push(...diffKeys("Content types", oldS.ctypes, newS.ctypes, "high", "CTypes"));
  d.push(...diffKeys("Plugins", oldS.plugins, newS.plugins, "high", "Plugins"));
  d.push(...diffKeys("Record tables", oldS.tables, newS.tables, "medium", "Tables"));
  for (const t of Object.keys(oldS.tables)) {
    if (t in newS.tables && oldS.tables[t] !== newS.tables[t]) {
      d.push({ area: "Record tables", severity: "medium", message: t + ": " + oldS.tables[t] + " -> " + newS.tables[t] + " record(s)" });
    }
  }
  if (oldS.pages.total !== newS.pages.total) d.push({ area: "Pages", severity: "medium", message: "Pages: " + oldS.pages.total + " -> " + newS.pages.total });
  if (oldS.pages.hidden !== newS.pages.hidden) d.push({ area: "Pages", severity: "low", message: "Hidden pages: " + oldS.pages.hidden + " -> " + newS.pages.hidden });
  d.push(...diffKeys("Backend groups", oldS.groups, newS.groups, "medium", "Groups"));
  for (const g of Object.keys(oldS.groups)) {
    const b = newS.groups[g];
    if (!b) continue;
    for (const field of Object.keys(oldS.groups[g])) {
      const x = oldS.groups[g][field] ?? [];
      const y = b[field] ?? [];
      if (x.join(",") !== y.join(",")) {
        const lost = x.filter((v) => !y.includes(v));
        d.push({ area: "Backend groups", severity: lost.length ? "high" : "low", message: "Group " + g + " " + field + ": " + (lost.length ? "lost " + lost.join(", ") : "added " + y.filter((v) => !x.includes(v)).join(", ")) });
      }
    }
  }
  d.push(...diffLines("Page TSconfig", oldS.pageTsconfig, newS.pageTsconfig, "medium"));
  d.push(...diffLines("User TSconfig", oldS.userTsconfig, newS.userTsconfig, "medium"));
  const oldTs = Object.fromEntries(Object.entries(oldS.typoscript).map(([k, v]) => [k, v.setup]));
  const newTs = Object.fromEntries(Object.entries(newS.typoscript).map(([k, v]) => [k, v.setup]));
  d.push(...diffLines("TypoScript", oldTs, newTs, "low"));
  return d;
}

/** Grid elements -> b13/container migration check. Pure, so it can be unit-tested with fixtures. */
export function checkGridMigration(oldS: Pick<BackendSnapshot, "grid">, newS: Pick<BackendSnapshot, "container">): GridCheck {
  const grid = oldS.grid;
  const cont = newS.container;
  if (!grid?.installed) return { applicable: false, note: "Old site has no gridelements. Grid-to-container check skipped." };
  if (!cont?.installed) return { applicable: true, note: "Old site uses gridelements but the new site has no b13/container.", oldGrids: grid.grids, oldChildren: grid.children.length, pages: grid.pages };
  const parents = new Set(cont.parents ?? []);
  const orphans: GridCheck["orphans"] = [];
  for (const c of cont.children) {
    if (!parents.has(c.parent)) orphans!.push({ uid: c.uid, pid: c.pid, reason: "parent " + c.parent + " is missing or not a container" });
    else if (c.col < 0 || (c.col < 100 && c.col !== 0)) orphans!.push({ uid: c.uid, pid: c.pid, reason: "invalid colPos " + c.col });
  }
  const newChildUids = new Set(cont.children.map((c) => c.uid));
  const missingChildren = grid.children.filter((c) => !newChildUids.has(c.uid)).map((c) => c.uid);
  return {
    applicable: true,
    note: "Old gridelements vs new containers.",
    oldGrids: grid.grids ?? 0,
    newContainers: cont.containers ?? 0,
    oldChildren: grid.children.length,
    newChildren: cont.children.length,
    orphans,
    missingChildren,
    pages: [...new Set([...(grid.pages ?? []), ...(cont.pages ?? [])])],
  };
}

export function gridDiffs(g: GridCheck): BackendDiff[] {
  if (!g.applicable) return [{ area: "Grid to container", severity: "info", message: g.note }];
  const d: BackendDiff[] = [];
  if (g.newContainers === undefined) return [{ area: "Grid to container", severity: "high", message: g.note }];
  if (g.oldGrids !== g.newContainers) d.push({ area: "Grid to container", severity: "high", message: "Grid elements on old: " + g.oldGrids + ", containers on new: " + g.newContainers });
  else d.push({ area: "Grid to container", severity: "info", message: "Grid elements " + g.oldGrids + " = containers " + g.newContainers });
  if (g.missingChildren?.length) d.push({ area: "Grid to container", severity: "high", message: g.missingChildren.length + " child element(s) of old grids have no container parent on new: " + g.missingChildren.slice(0, 20).join(", ") });
  if (g.orphans?.length) d.push({ area: "Grid to container", severity: "high", message: g.orphans.length + " orphan container child(ren): " + g.orphans.slice(0, 10).map((o) => o.uid + " (" + o.reason + ")").join("; ") });
  if (!g.missingChildren?.length && !g.orphans?.length) d.push({ area: "Grid to container", severity: "info", message: "All " + g.newChildren + " container children have a valid parent." });
  return d;
}

export function runBackendComparison(oldSide: { cli: string; dir: string } | undefined, newSide: { cli: string; dir: string } | undefined): BackendComparison {
  if (!oldSide || !newSide) {
    return { available: false, note: "Backend comparison needs PHP/CLI access to both projects. Set QA_OLD_PROJECT_DIR and QA_NEW_PROJECT_DIR (local projects).", differences: [] };
  }
  const a = readSnapshot(oldSide.cli, oldSide.dir);
  const b = readSnapshot(newSide.cli, newSide.dir);
  if ("error" in a || "error" in b) {
    return { available: false, note: "Backend snapshot failed: " + ("error" in a ? "old: " + a.error : "") + ("error" in b ? " new: " + b.error : ""), differences: [] };
  }
  const differences = compareSnapshots(a, b);
  const gridCheck = checkGridMigration(a, b);
  differences.push(...gridDiffs(gridCheck));
  return { available: true, baselineVersion: a.typo3Version, candidateVersion: b.typo3Version, differences, gridCheck };
}
