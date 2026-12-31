import { spawn, spawnSync, ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { generateRunId } from "../config.js";
import { envFileFor, parseEnvFile } from "../setup/settings.js";
import { buildRetestPlan, selectFailedCases } from "../report/retest.js";

export type JobKind = "test" | "compare" | "retest" | "code";

export interface JobRequest {
  projectDir: string;
  kind: JobKind;
  instruction?: string;
  all?: boolean;
  /** Quick button: content_elements | plugins | records */
  scope?: string;
  /** Items ticked in the dashboard picker. */
  items?: string[];
  /** Mixed picker: items from Content elements, Plugins and Records together. */
  entries?: { scope: string; id: string }[];
  compareMode?: "staging-live" | "upgrade";
  retestDir?: string;
  codePath?: string;
}

export interface PlannedCase {
  id: string;
  name: string;
  targetType: string;
  skipReason?: string;
  extension?: string;
  source?: string;
}

export interface Job extends JobRequest {
  id: string;
  runId: string;
  status: "planning" | "planned" | "running" | "stopping" | "done" | "failed" | "stopped";
  outDir: string;
  reportDir?: string;
  log: string[];
  cases: PlannedCase[];
  planFile?: string;
  discoveryFile?: string;
  exitCode?: number | null;
  startedAt: string;
  finishedAt?: string;
  error?: string;
  child?: ChildProcess;
  listeners: Set<(event: string, data: unknown) => void>;
}

const jobs = new Map<string, Job>();

function runnerRoot(): string {
  // runner/ui -> repo root
  return resolve(dirname(fileURLToPath(import.meta.url)), "../..");
}

function cliArgs(args: string[]): { cmd: string; args: string[] } {
  const root = runnerRoot();
  const tsx = join(root, "node_modules", "tsx", "dist", "cli.mjs");
  if (existsSync(tsx)) return { cmd: process.execPath, args: [tsx, join(root, "runner", "cli.ts"), ...args] };
  return { cmd: join(root, "node_modules", ".bin", "tsx"), args: [join(root, "runner", "cli.ts"), ...args] };
}

function childEnv(projectDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const k of Object.keys(env)) {
    if (/^QA_(BE_|EDITOR_|BASE_URL|TYPO3_CLI|PROJECT_DIR|MODE|.*_URL|.*HTTP_)/.test(k)) delete env[k];
  }
  env.QA_ENV_FILE = envFileFor(projectDir);
  env.QA_PROJECT_DIR = projectDir;
  env.QA_OUTPUT_DIR = join(projectDir, ".qa-agent", "qa-reports");
  return env;
}

function emit(job: Job, event: string, data: unknown): void {
  for (const l of job.listeners) l(event, data);
}

function log(job: Job, line: string): void {
  const clean = line.replace(/\u001b\[[0-9;]*m/g, "");
  job.log.push(clean);
  if (job.log.length > 2000) job.log.shift();
  emit(job, "log", clean);
}

function runCli(job: Job, args: string[]): Promise<number> {
  return new Promise((resolvePromise) => {
    const c = cliArgs(args);
    const child = spawn(c.cmd, c.args, { cwd: job.projectDir, env: childEnv(job.projectDir), detached: true });
    job.child = child;
    let buf = "";
    const onData = (d: Buffer) => {
      buf += d.toString("utf8");
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? "";
      for (const line of lines) if (line.trim()) log(job, line);
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", (err) => {
      log(job, "[dashboard] " + err.message);
      resolvePromise(1);
    });
    child.on("close", (code) => {
      if (buf.trim()) log(job, buf);
      job.child = undefined;
      resolvePromise(code ?? 1);
    });
  });
}

function instructionFor(req: JobRequest, env: Record<string, string>): { instruction: string; all: boolean } {
  if (req.all) return { instruction: "Test everything (whole testing)", all: true };
  if (req.scope === "content_elements") return { instruction: "Test all content elements", all: false };
  if (req.scope === "plugins") return { instruction: "Test all plugins", all: false };
  if (req.scope === "records") {
    const tables = (env.QA_RECORD_TABLES ?? "").trim();
    return { instruction: tables ? "Test records " + tables : "Test all records", all: false };
  }
  return { instruction: (req.instruction ?? "").trim() || "Test standard content elements", all: false };
}

export function getJob(id: string): Job | undefined {
  return jobs.get(id);
}

export function publicJob(job: Job) {
  const { child, listeners, ...rest } = job;
  void child;
  void listeners;
  return { ...rest, progress: readProgress(job), screenshots: listScreenshots(job) };
}

function reportDirFor(job: Job): string | undefined {
  if (job.reportDir && existsSync(job.reportDir)) return job.reportDir;
  const prefix = job.kind === "compare" ? "compare-" : job.kind === "code" ? "code-" : "qa-";
  const dir = join(job.outDir, prefix + job.runId);
  return existsSync(dir) ? dir : undefined;
}

function readProgress(job: Job) {
  const dir = reportDirFor(job);
  if (!dir) return [];
  const file = join(dir, "progress.jsonl");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      try {
        return JSON.parse(l) as { id: string; name: string; status: string; screenshots: string[] };
      } catch {
        return undefined;
      }
    })
    .filter(Boolean);
}

function listScreenshots(job: Job): string[] {
  const dir = reportDirFor(job);
  if (!dir) return [];
  const shots = join(dir, "screenshots");
  if (!existsSync(shots)) return [];
  return readdirSync(shots)
    .filter((f) => f.endsWith(".png"))
    .map((f) => join(shots, f))
    .sort((a, b) => statSync(a).mtimeMs - statSync(b).mtimeMs);
}

/** Step 1: discover + plan, so the user can review and untick cases. Compare/code/retest skip planning. */
export async function prepareJob(req: JobRequest): Promise<Job> {
  const id = generateRunId();
  const runId = generateRunId();
  const projectDir = resolve(req.projectDir);
  const outDir = join(projectDir, ".qa-agent", "qa-reports");
  mkdirSync(outDir, { recursive: true });
  const job: Job = {
    ...req,
    projectDir,
    id,
    runId,
    status: "planning",
    outDir,
    log: [],
    cases: [],
    startedAt: new Date().toISOString(),
    listeners: new Set(),
  };
  jobs.set(id, job);
  const env = parseEnvFile(envFileFor(projectDir));

  if (req.kind !== "test") {
    if (req.kind === "retest" && req.retestDir) {
      const sel = selectFailedCases(req.retestDir);
      job.cases = sel.cases.map((c) => ({ id: c.id, name: c.name, targetType: c.targetType }));
      if (sel.cases.length > 0) {
        const planFile = join(projectDir, ".qa-agent", "retest-" + id + ".json");
        writeFileSync(planFile, JSON.stringify(buildRetestPlan(sel), null, 2), "utf8");
        job.planFile = planFile;
        const disc = join(sel.reportDir, "discovery.json");
        if (existsSync(disc)) job.discoveryFile = disc;
      }
    }
    job.status = "planned";
    return job;
  }

  const work = join(projectDir, ".qa-agent", "ui-" + id);
  mkdirSync(work, { recursive: true });
  const discoveryFile = join(work, "discovery.json");
  const planFile = join(work, "plan.json");
  const mixed = Array.isArray(req.entries);
  const selected = mixed || Array.isArray(req.items);
  const cached = join(projectDir, ".qa-agent", "discovery.json");
  let code = 0;
  if (selected) {
    if (mixed) {
      if (!req.entries!.length) throw new Error("Select at least one item.");
      if (req.entries!.some((e) => !e || !["content_elements", "plugins", "records"].includes(e.scope) || !e.id)) throw new Error("Unknown group.");
    } else {
      if (!req.items!.length) throw new Error("Select at least one item.");
      if (!["content_elements", "plugins", "records"].includes(req.scope ?? "")) throw new Error("Unknown group.");
    }
    const stale = !existsSync(cached) || Date.now() - statSync(cached).mtimeMs > 10 * 60 * 1000;
    if (stale) code = await runCli(job, ["discover", "--out", cached]);
    if (code === 0 && existsSync(cached)) writeFileSync(discoveryFile, readFileSync(cached));
  } else {
    code = await runCli(job, ["discover", "--out", discoveryFile]);
  }
  if (code !== 0 || !existsSync(discoveryFile)) {
    job.status = "failed";
    job.error = "Discovery failed. Check the log.";
    return job;
  }
  const initial = instructionFor(req, env);
  const all = initial.all;
  const instruction = mixed
    ? "Selected " + req.entries!.length + " item(s)"
    : selected
      ? ({ content_elements: "Content elements", plugins: "Plugins", records: "Records" } as Record<string, string>)[req.scope ?? ""] + ": selected " + (req.items ?? []).length + " item(s)"
      : initial.instruction;
  job.instruction = instruction;
  const planArgs = ["plan", "-d", discoveryFile, "-i", instruction, "-o", planFile];
  if (all) planArgs.push("--all");
  if (env.QA_MAX_CASES) planArgs.push("--max-cases", env.QA_MAX_CASES);
  if (selected) {
    const selectionFile = join(work, "selection.json");
    writeFileSync(selectionFile, JSON.stringify(mixed ? { entries: req.entries } : { scope: req.scope, items: req.items }), "utf8");
    planArgs.push("--selection", selectionFile);
  }
  code = await runCli(job, planArgs);
  if (code !== 0 || !existsSync(planFile)) {
    job.status = "failed";
    job.error = "Planning failed. Check the log.";
    return job;
  }
  const plan = JSON.parse(readFileSync(planFile, "utf8")) as { testCases: PlannedCase[]; aiProvider?: string };
  job.cases = plan.testCases.map((c) => ({ id: c.id, name: c.name, targetType: c.targetType, skipReason: c.skipReason, extension: c.extension, source: c.source }));
  job.planFile = planFile;
  job.discoveryFile = discoveryFile;
  job.status = "planned";
  log(job, "[dashboard] Planned " + job.cases.length + " case(s) via " + (plan.aiProvider ?? "planner") + ".");
  return job;
}

/** Make sure the backend login works; create qa_bot when setup chose automatic login. */
async function ensureLogin(job: Job): Promise<boolean> {
  const env = parseEnvFile(envFileFor(job.projectDir));
  const role = env.QA_ROLE === "editor" ? "editor" : "admin";
  let code = await runCli(job, ["doctor", "--role", role]);
  if (job.log.some((l) => /can log in/.test(l) && !/cannot log in/.test(l))) return true;
  if (role === "admin" && env.QA_BE_LOGIN !== "existing") {
    log(job, "[dashboard] Creating the QA backend user qa_bot if needed ...");
    const before = job.log.length;
    code = await runCli(job, ["doctor", "--create-user"]);
    void code;
    if (job.log.slice(before).some((l) => /can log in/.test(l) && !/cannot log in/.test(l))) return true;
  }
  return false;
}

/** Step 2: run the (possibly reduced) plan. */
export async function startJob(id: string, selectedIds?: string[]): Promise<Job> {
  const job = jobs.get(id);
  if (!job) throw new Error("Unknown job");
  if (job.status !== "planned") throw new Error("Job is " + job.status);
  job.status = "running";
  void execute(job, selectedIds);
  return job;
}

async function execute(job: Job, selectedIds?: string[]): Promise<void> {
  try {
    const env = parseEnvFile(envFileFor(job.projectDir));
    let code = 0;
    if (job.kind === "compare") {
      const mode = job.compareMode ?? (env.QA_MODE === "upgrade" ? "upgrade" : "staging-live");
      const base = mode === "upgrade" ? env.QA_OLD_URL : env.QA_LIVE_URL;
      const cand = mode === "upgrade" ? env.QA_NEW_URL : env.QA_STAGING_URL;
      if (!base || !cand) throw new Error("Set the " + (mode === "upgrade" ? "old and new" : "staging and live") + " URLs in Settings first.");
      log(job, "[dashboard] Comparing " + cand + " with " + base + " (read-only).");
      const compareArgs = ["compare", base, cand, "--run-id", job.runId];
      const oldProject = env.QA_OLD_PROJECT_DIR || (mode === "staging-live" ? "" : "");
      const newProject = env.QA_NEW_PROJECT_DIR || job.projectDir;
      if (oldProject) compareArgs.push("--old-project", oldProject);
      if (newProject) compareArgs.push("--new-project", newProject);
      code = await runCli(job, compareArgs);
      job.reportDir = join(job.outDir, "compare-" + job.runId);
    } else if (job.kind === "code") {
      const path = job.codePath || env.QA_CODE_PATH;
      if (!path) throw new Error("Set the extension path for the code check in Settings.");
      code = await runCli(job, ["code", path, "--run-id", job.runId]);
      job.reportDir = join(job.outDir, "code-" + job.runId);
    } else {
      if (!(await ensureLogin(job))) throw new Error("Backend login failed. Check the backend login in Settings.");
      if (job.status === "stopping") throw new Error("stopped");
      let planFile = job.planFile!;
      if (selectedIds && job.planFile) {
        const plan = JSON.parse(readFileSync(job.planFile, "utf8")) as { testCases: { id: string }[] };
        const keep = new Set(selectedIds);
        plan.testCases = plan.testCases.filter((c) => keep.has(c.id));
        planFile = join(dirname(job.planFile), "plan-selected.json");
        writeFileSync(planFile, JSON.stringify(plan, null, 2), "utf8");
      }
      const args = ["test", "--plan", planFile, "--run-id", job.runId];
      if (env.QA_ROLE === "editor") args.push("--role", "editor");
      void job.discoveryFile;
      if (env.QA_A11Y === "strict") args.push("--a11y-strict");
      code = await runCli(job, args);
      job.reportDir = join(job.outDir, "qa-" + job.runId);
      // "test" cleans up itself; after Stop (killed process) clean up this run's test data here.
      if ((job.status as string) !== "stopping") {
        job.exitCode = code;
        job.status = existsSync(join(job.reportDir, "results.json")) ? "done" : "failed";
        job.finishedAt = new Date().toISOString();
        emit(job, "status", publicJob(job));
        return;
      }
      log(job, "[dashboard] Cleaning up test data ...");
      const manifest = join(job.reportDir, "qa-manifest.json");
      const cleanArgs = ["cleanup", "--run-id", job.runId];
      if (existsSync(manifest)) cleanArgs.push("--manifest", manifest);
      if (env.QA_TYPO3_CLI) cleanArgs.push("--hard");
      await runCli(job, cleanArgs);
    }
    job.exitCode = code;
    if (job.status === "stopping") job.status = "stopped";
    else job.status = job.reportDir && existsSync(job.reportDir) ? "done" : "failed";
  } catch (err) {
    job.error = err instanceof Error ? err.message : String(err);
    job.status = job.status === "stopping" || job.error === "stopped" ? "stopped" : "failed";
    log(job, "[dashboard] " + job.error);
  }
  job.finishedAt = new Date().toISOString();
  emit(job, "status", publicJob(job));
}

export function stopJob(id: string): Job {
  const job = jobs.get(id);
  if (!job) throw new Error("Unknown job");
  if (job.status === "running" || job.status === "planning") {
    job.status = "stopping";
    log(job, "[dashboard] Stop requested.");
    if (job.child?.pid) {
      try {
        process.kill(-job.child.pid, "SIGTERM");
      } catch {
        job.child.kill("SIGTERM");
      }
    }
  }
  return job;
}

export function stopAllJobs(): void {
  for (const job of jobs.values()) if (job.child) stopJob(job.id);
}

export interface ReportEntry {
  dir: string;
  name: string;
  kind: string;
  date: string;
  mtime: number;
  instruction: string;
  counts: { total: number; passed: number; failed: number; skipped: number };
  verdict?: string;
  diffVsPrevious?: string;
}

export function listReports(projectDir: string): ReportEntry[] {
  const base = join(projectDir, ".qa-agent", "qa-reports");
  if (!existsSync(base)) return [];
  const entries: ReportEntry[] = [];
  for (const name of readdirSync(base)) {
    const dir = join(base, name);
    try {
      if (!statSync(dir).isDirectory()) continue;
    } catch {
      continue;
    }
    const results = join(dir, "results.json");
    const compare = join(dir, "compare-results.json");
    const codeFile = join(dir, "code-results.json");
    try {
      if (existsSync(results)) {
        const r = JSON.parse(readFileSync(results, "utf8")) as { instruction?: string; startedAt?: string; summary?: ReportEntry["counts"]; wholeTesting?: boolean };
        entries.push({
          dir,
          name,
          kind: name.startsWith("qa-") && /Retest/.test(r.instruction ?? "") ? "retest" : r.wholeTesting ? "whole testing" : "test",
          date: r.startedAt ?? "",
          mtime: statSync(results).mtimeMs,
          instruction: r.instruction ?? "",
          counts: r.summary ?? { total: 0, passed: 0, failed: 0, skipped: 0 },
        });
      } else if (existsSync(compare)) {
        const r = JSON.parse(readFileSync(compare, "utf8")) as { startedAt?: string; pages?: { classification: string }[]; verdict?: { verdict?: string; parityScore?: number }; baseline?: { url?: string }; candidate?: { url?: string } };
        const pages = r.pages ?? [];
        entries.push({
          dir,
          name,
          kind: "compare",
          date: r.startedAt ?? "",
          mtime: statSync(compare).mtimeMs,
          instruction: (r.baseline?.url ?? "") + " vs " + (r.candidate?.url ?? ""),
          counts: {
            total: pages.length,
            passed: pages.filter((p) => p.classification === "expected").length,
            failed: pages.filter((p) => p.classification === "regression").length,
            skipped: pages.filter((p) => p.classification === "cosmetic").length,
          },
          verdict: (r.verdict?.verdict ?? "") + (r.verdict?.parityScore !== undefined ? " (" + r.verdict.parityScore + "%)" : ""),
        });
      } else if (existsSync(codeFile)) {
        entries.push({ dir, name, kind: "code", date: statSync(codeFile).mtime.toISOString(), mtime: statSync(codeFile).mtimeMs, instruction: "Code check", counts: { total: 0, passed: 0, failed: 0, skipped: 0 } });
      }
    } catch {
      // skip unreadable report
    }
  }
  entries.sort((a, b) => a.mtime - b.mtime);
  for (let i = 1; i < entries.length; i++) {
    const prev = entries[i - 1];
    const cur = entries[i];
    if (prev.kind === "compare" || cur.kind === "compare") continue;
    const d = cur.counts.failed - prev.counts.failed;
    cur.diffVsPrevious = d === 0 ? "same failures as previous run" : d < 0 ? Math.abs(d) + " fewer failure(s) than previous run" : d + " more failure(s) than previous run";
  }
  return entries.reverse();
}

export function isInsideProject(projectDir: string, file: string): boolean {
  const root = resolve(projectDir, ".qa-agent") + "/";
  return (resolve(file) + "").startsWith(root);
}

export function fileLabel(file: string): string {
  return basename(file);
}

export function syncNoop(): void {
  spawnSync("true");
}
