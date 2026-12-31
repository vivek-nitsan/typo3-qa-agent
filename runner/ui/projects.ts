import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, resolve } from "node:path";
import { inspectProject } from "../project.js";
import { envFileFor, parseEnvFile } from "../setup/settings.js";

export interface ProjectEntry {
  path: string;
  name: string;
  addedAt: string;
}

interface ProjectStore {
  active?: string;
  projects: ProjectEntry[];
}

export function projectsFile(): string {
  const home = (process.env.QA_AGENT_HOME ?? "").trim() || join(homedir(), ".typo3-qa-agent");
  return join(home, "projects.json");
}

export function readProjects(): ProjectStore {
  const file = projectsFile();
  if (!existsSync(file)) return { projects: [] };
  try {
    const data = JSON.parse(readFileSync(file, "utf8")) as ProjectStore;
    return { active: data.active, projects: Array.isArray(data.projects) ? data.projects : [] };
  } catch {
    return { projects: [] };
  }
}

function writeProjects(store: ProjectStore): void {
  const file = projectsFile();
  mkdirSync(resolve(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify(store, null, 2) + "\n", "utf8");
}

export function addProject(path: string): ProjectEntry {
  const dir = resolve(path);
  if (!existsSync(dir)) throw new Error("Folder does not exist: " + dir);
  if (!inspectProject(dir)) throw new Error(dir + " is not a TYPO3 project (Composer or classic).");
  const store = readProjects();
  let entry = store.projects.find((p) => p.path === dir);
  if (!entry) {
    entry = { path: dir, name: basename(dir), addedAt: new Date().toISOString() };
    store.projects.push(entry);
  }
  if (!store.active) store.active = dir;
  writeProjects(store);
  return entry;
}

export function removeProject(path: string): void {
  const dir = resolve(path);
  const store = readProjects();
  store.projects = store.projects.filter((p) => p.path !== dir);
  if (store.active === dir) store.active = store.projects[0]?.path;
  writeProjects(store);
}

export function setActiveProject(path: string): void {
  const dir = resolve(path);
  const store = readProjects();
  if (!store.projects.some((p) => p.path === dir)) throw new Error("Project is not in the list: " + dir);
  store.active = dir;
  writeProjects(store);
}

export function describeProjects() {
  const store = readProjects();
  return {
    active: store.active ?? "",
    projects: store.projects.map((p) => {
      const info = existsSync(p.path) ? inspectProject(p.path) : undefined;
      const env = parseEnvFile(envFileFor(p.path));
      return {
        ...p,
        exists: existsSync(p.path),
        installType: env.QA_INSTALL_TYPE || info?.installType || "unknown",
        ddev: Boolean(info?.ddev),
        typo3Version: info?.typo3Version ?? "",
        cli: env.QA_TYPO3_CLI ?? info?.typo3Cli ?? "",
        url: env.QA_BASE_URL || info?.url || "",
        mode: env.QA_MODE || "local",
        configured: existsSync(envFileFor(p.path)),
      };
    }),
  };
}
