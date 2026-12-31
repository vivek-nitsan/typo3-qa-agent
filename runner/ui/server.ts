import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { extname, join, resolve } from "node:path";
import { tokenMatches } from "../setup/server.js";
import { mergePosted } from "../setup/server.js";
import { loadSetupSettings, publicSettings, saveSetupSettings, validateSettings } from "../setup/settings.js";
import { testConnections } from "../setup/checks.js";
import { inspectProject } from "../project.js";
import { addProject, describeProjects, removeProject, setActiveProject } from "./projects.js";
import { loadExtraSettings, saveExtraSettings } from "./extra-settings.js";
import { getJob, isInsideProject, listReports, prepareJob, publicJob, startJob, stopAllJobs, stopJob, JobRequest } from "./jobs.js";
import { writeClientSummary } from "../report/summary.js";
import { selectFailedCases } from "../report/retest.js";

export interface UiServerOptions {
  projectDir?: string;
  port?: number;
  open?: boolean;
  log?: (m: string) => void;
}

function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolvePromise, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > 1_000_000) reject(new Error("Body too large"));
      else chunks.push(c);
    });
    req.on("end", () => {
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolvePromise(text ? (JSON.parse(text) as Record<string, unknown>) : {});
      } catch (err) {
        reject(err);
      }
    });
    req.on("error", reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".png": "image/png",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".jpg": "image/jpeg",
  ".zip": "application/zip",
};

function openBrowser(url: string): void {
  const platform = process.platform;
  if (platform !== "darwin" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY) return;
  const cmd = platform === "darwin" ? "open" : platform === "win32" ? "cmd" : "xdg-open";
  const args = platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // print URL only
  }
}

function activeProject(fallback?: string): string {
  const list = describeProjects();
  return list.active || fallback || "";
}

export async function startUiServer(options: UiServerOptions) {
  const token = randomBytes(24).toString("hex");
  const log = options.log ?? ((m: string) => console.log(m));
  if (options.projectDir) {
    try {
      addProject(options.projectDir);
      if (!describeProjects().active) setActiveProject(options.projectDir);
    } catch (err) {
      log("[dashboard] " + (err instanceof Error ? err.message : String(err)));
    }
  }
  const html = readFileSync(join(__dirnameSafe(), "dashboard.html"), "utf8");

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const host = (req.headers.host ?? "").split(":")[0];
      if (host !== "127.0.0.1" && host !== "localhost") return void res.writeHead(403).end("Forbidden");
      const given = url.searchParams.get("token") ?? (req.headers["x-setup-token"] as string | undefined);
      if (!tokenMatches(token, given)) {
        if (url.pathname.startsWith("/api/")) return json(res, 403, { errors: ["Invalid or missing token."] });
        return void res.writeHead(403, { "Content-Type": "text/plain" }).end("Invalid or missing token. Open the link printed by the dashboard command.");
      }
      const p = url.pathname;
      const projectParam = url.searchParams.get("project");
      const project = projectParam ? resolve(projectParam) : activeProject(options.projectDir);

      if (req.method === "GET" && (p === "/" || p === "/index.html")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
        return void res.end(html);
      }

      if (p === "/api/projects" && req.method === "GET") return json(res, 200, describeProjects());
      if (p === "/api/projects" && req.method === "POST") {
        const body = await readBody(req);
        const entry = addProject(String(body.path ?? ""));
        if (body.active) setActiveProject(entry.path);
        return json(res, 200, describeProjects());
      }
      if (p === "/api/projects/detect" && req.method === "POST") {
        const body = await readBody(req);
        const raw = String(body.path ?? "").trim();
        const dir = raw.startsWith("~/") ? join((await import("node:os")).homedir(), raw.slice(2)) : resolve(raw);
        if (!raw || !existsSync(dir)) return json(res, 200, { found: false, message: "Folder does not exist." });
        const info = inspectProject(dir);
        if (!info) return json(res, 200, { found: false, message: "No TYPO3 project found in this folder (Composer or classic)." });
        return json(res, 200, { found: true, path: dir, installType: info.installType, typo3Version: info.typo3Version, url: info.url ?? "", cli: info.typo3Cli });
      }
      if (p === "/api/projects/remove" && req.method === "POST") {
        const body = await readBody(req);
        removeProject(String(body.path ?? ""));
        return json(res, 200, describeProjects());
      }
      if (p === "/api/projects/active" && req.method === "POST") {
        const body = await readBody(req);
        setActiveProject(String(body.path ?? ""));
        return json(res, 200, describeProjects());
      }

      if (p === "/api/settings" && req.method === "GET") {
        if (!project) return json(res, 400, { errors: ["Add a project first."] });
        const { settings, info } = loadSetupSettings(project);
        return json(res, 200, {
          ...publicSettings(settings),
          extra: loadExtraSettings(project),
          detected: { installType: info?.installType ?? "", typo3Version: info?.typo3Version ?? "", url: info?.url ?? "" },
        });
      }
      if (p === "/api/settings" && req.method === "POST") {
        const body = await readBody(req);
        const target = typeof body.projectDir === "string" && body.projectDir ? resolve(body.projectDir) : project;
        const settings = mergePosted(target, body);
        const v = validateSettings(settings);
        if (v.errors.length) return json(res, 400, { errors: v.errors });
        const path = saveSetupSettings(settings);
        if (body.extra && typeof body.extra === "object") saveExtraSettings(target, body.extra as Record<string, unknown>);
        return json(res, 200, { ok: true, path, warnings: v.warnings });
      }
      if (p === "/api/test-ai" && req.method === "POST") {
        const body = await readBody(req);
        const target = typeof body.projectDir === "string" && body.projectDir ? resolve(body.projectDir) : project;
        if (!target) return json(res, 400, { errors: ["Add a project first."] });
        const extra = (body.extra && typeof body.extra === "object" ? body.extra : {}) as Record<string, unknown>;
        const stored = loadExtraSettings(target);
        const provider = String(extra.aiProvider || stored.aiProvider || "rules");
        if (provider === "rules" || provider === "none") return json(res, 200, { ok: true, detail: "Built-in rules do not need an API key." });
        if (provider === "cursor" || provider === "auto") {
          const { testCursorCli } = await import("../ai/cursor-cli.js");
          const posted = typeof extra.cursorApiKey === "string" ? extra.cursorApiKey.trim() : "";
          const env = (await import("../setup/settings.js")).parseEnvFile((await import("../setup/settings.js")).envFileFor(target));
          const result = testCursorCli({ apiKey: posted || env.CURSOR_API_KEY || "" });
          if (result.ok || provider === "cursor") return json(res, 200, result);
        }
        if (provider === "grok" || provider === "auto") {
          const posted = typeof extra.xaiApiKey === "string" ? extra.xaiApiKey.trim() : "";
          const env = (await import("../setup/settings.js")).parseEnvFile((await import("../setup/settings.js")).envFileFor(target));
          const key = posted || env.XAI_API_KEY || env.QA_AI_API_KEY || "";
          if (!key) return json(res, 200, { ok: false, detail: "No Grok API key is saved." });
          try {
            const r = await fetch("https://api.x.ai/v1/models", { headers: { Authorization: "Bearer " + key } });
            return json(res, 200, { ok: r.ok, detail: r.ok ? "Grok API key works." : "Grok API returned HTTP " + r.status + "." });
          } catch (err) {
            return json(res, 200, { ok: false, detail: err instanceof Error ? err.message : String(err) });
          }
        }
        return json(res, 200, { ok: false, detail: "Unknown AI provider." });
      }
      if (p === "/api/test" && req.method === "POST") {
        const body = await readBody(req);
        const target = typeof body.projectDir === "string" && body.projectDir ? resolve(body.projectDir) : project;
        const settings = mergePosted(target, body);
        return json(res, 200, { results: await testConnections(settings) });
      }

      if (p === "/api/picker") {
        if (!project) return json(res, 400, { errors: ["Add a project first."] });
        const file = join(project, ".qa-agent", "picker.json");
        let saved: Record<string, unknown> = {};
        try { if (existsSync(file)) saved = JSON.parse(readFileSync(file, "utf8")); } catch { saved = {}; }
        if (req.method === "GET") return json(res, 200, saved);
        if (req.method === "POST") {
          const body = await readBody(req);
          const scope = String(body.scope ?? "");
          if (!["content_elements", "plugins", "records", "mixed"].includes(scope)) return json(res, 400, { errors: ["Unknown group."] });
          const strings = (v: unknown) => Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
          saved[scope] = { filters: strings(body.filters), selected: strings(body.selected), search: typeof body.search === "string" ? body.search : "" };
          const fs = await import("node:fs");
          fs.mkdirSync(join(project, ".qa-agent"), { recursive: true });
          fs.writeFileSync(file, JSON.stringify(saved, null, 2));
          return json(res, 200, { ok: true });
        }
      }
      if (p === "/api/plan" && req.method === "POST") {
        const body = await readBody(req);
        const target = typeof body.projectDir === "string" && body.projectDir ? resolve(body.projectDir) : project;
        const job = await prepareJob({ ...(body as unknown as JobRequest), projectDir: target });
        return json(res, 200, publicJob(job));
      }
      if (p === "/api/run" && req.method === "POST") {
        const body = await readBody(req);
        const job = await startJob(String(body.jobId ?? ""), Array.isArray(body.selectedIds) ? (body.selectedIds as string[]) : undefined);
        return json(res, 200, publicJob(job));
      }
      if (p === "/api/stop" && req.method === "POST") {
        const body = await readBody(req);
        return json(res, 200, publicJob(stopJob(String(body.jobId ?? ""))));
      }
      if (p === "/api/job" && req.method === "GET") {
        const job = getJob(url.searchParams.get("id") ?? "");
        if (!job) return json(res, 404, { errors: ["Unknown job"] });
        return json(res, 200, publicJob(job));
      }
      if (p === "/api/events" && req.method === "GET") {
        const job = getJob(url.searchParams.get("id") ?? "");
        if (!job) return json(res, 404, { errors: ["Unknown job"] });
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive" });
        let lastProgress = "";
        let sentLog = 0;
        const tick = () => {
          const snap = publicJob(job);
          const prog = JSON.stringify({ status: snap.status, progress: snap.progress, screenshots: snap.screenshots, reportDir: snap.reportDir, error: snap.error });
          if (prog !== lastProgress) {
            lastProgress = prog;
            res.write("event: progress\ndata: " + prog + "\n\n");
          }
          while (sentLog < job.log.length) {
            res.write("event: log\ndata: " + JSON.stringify(job.log[sentLog]) + "\n\n");
            sentLog++;
          }
          if (["done", "failed", "stopped"].includes(job.status)) {
            res.write("event: end\ndata: {}\n\n");
            clearInterval(timer);
            res.end();
          }
        };
        const timer = setInterval(tick, 1000);
        tick();
        req.on("close", () => clearInterval(timer));
        return;
      }

      if (p === "/api/reports" && req.method === "GET") {
        if (!project) return json(res, 200, { reports: [] });
        return json(res, 200, { reports: listReports(project) });
      }
      if (p === "/api/report" && req.method === "GET") {
        const dir = resolve(url.searchParams.get("dir") ?? "");
        if (!project || !isInsideProject(project, dir)) return json(res, 403, { errors: ["Forbidden"] });
        const file = existsSync(join(dir, "results.json")) ? join(dir, "results.json") : existsSync(join(dir, "compare-results.json")) ? join(dir, "compare-results.json") : join(dir, "code-results.json");
        if (!existsSync(file)) return json(res, 404, { errors: ["Report not found"] });
        const data = JSON.parse(readFileSync(file, "utf8"));
        let failed: string[] = [];
        try {
          failed = selectFailedCases(dir).failedIds;
        } catch {
          failed = [];
        }
        let coverage: unknown;
        if (existsSync(join(dir, "coverage.json"))) {
          try { coverage = JSON.parse(readFileSync(join(dir, "coverage.json"), "utf8")); } catch { coverage = undefined; }
        }
        return json(res, 200, { dir, data, failedIds: failed, coverage, hasHtml: existsSync(join(dir, "report.html")) });
      }
      if (p === "/api/summary" && req.method === "POST") {
        const body = await readBody(req);
        const dir = resolve(String(body.dir ?? ""));
        const target = typeof body.projectDir === "string" && body.projectDir ? resolve(body.projectDir) : project;
        if (!isInsideProject(target, dir)) return json(res, 403, { errors: ["Forbidden"] });
        const extra = loadExtraSettings(target);
        const out = await writeClientSummary({ reportDir: dir, clientName: extra.clientName, language: extra.clientLanguage });
        return json(res, 200, out);
      }
      if (p === "/api/discovery" && req.method === "GET") {
        if (!project) return json(res, 400, { errors: ["Add a project first."] });
        const file = join(project, ".qa-agent", "discovery.json");
        let refresh = url.searchParams.get("refresh") === "1";
        if (!refresh && existsSync(file)) {
          try {
            const ageMs = Date.now() - statSync(file).mtimeMs;
            const cached = JSON.parse(readFileSync(file, "utf8"));
            const items = [...(cached.contentElements ?? []), ...(cached.plugins ?? [])];
            if (ageMs > 10 * 60 * 1000) refresh = true;
            else if (items.length && !items.some((x: { extension?: string }) => x.extension)) refresh = true;
          } catch { refresh = true; }
        }
        if (refresh || !existsSync(file)) {
          const { spawnSync } = await import("node:child_process");
          const root = resolve(__dirnameSafe(), "../..");
          const tsx = join(root, "node_modules", "tsx", "dist", "cli.mjs");
          const inherited = { ...process.env };
          for (const k of Object.keys(inherited)) {
            if (/^QA_(BE_|EDITOR_|BASE_URL|TYPO3_CLI|PROJECT_DIR|MODE|.*_URL|.*HTTP_)/.test(k)) delete inherited[k];
          }
          const env = { ...inherited, QA_ENV_FILE: join(project, ".qa-agent", ".env"), QA_PROJECT_DIR: project };
          const r = spawnSync(process.execPath, [tsx, join(root, "runner", "cli.ts"), "discover", "--out", file], { cwd: project, env, encoding: "utf8", timeout: 300000 });
          if (r.status !== 0 || !existsSync(file)) return json(res, 500, { errors: ["Discovery failed.", (r.stderr ?? "").slice(-500)] });
        }
        return json(res, 200, { discovery: JSON.parse(readFileSync(file, "utf8")), updatedAt: statSync(file).mtime.toISOString() });
      }

      if (p === "/api/file" && req.method === "GET") {
        const file = resolve(url.searchParams.get("path") ?? "");
        const projects = describeProjects().projects.map((x) => x.path);
        if (!projects.some((pr) => isInsideProject(pr, file)) || !existsSync(file)) return void res.writeHead(404).end("Not found");
        res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream", "Cache-Control": "no-store" });
        return void res.end(readFileSync(file));
      }

      res.writeHead(404).end("Not found");
    } catch (err) {
      json(res, 500, { errors: [err instanceof Error ? err.message : String(err)] });
    }
  });

  const listen = (port: number) =>
    new Promise<number>((resolvePromise, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        const addr = server.address();
        resolvePromise(typeof addr === "object" && addr ? addr.port : port);
      });
    });
  let port: number;
  try {
    port = await listen(options.port ?? 4322);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE" || options.port) throw err;
    port = await listen(0);
  }
  const url = "http://127.0.0.1:" + port + "/?token=" + token;
  log("QA dashboard: " + url);
  if (options.open !== false) openBrowser(url);
  const stop = () => {
    stopAllJobs();
    server.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  return { url, port, token, close: () => server.close() };
}

function __dirnameSafe(): string {
  return new URL(".", import.meta.url).pathname;
}

export function projectInfoFor(dir: string) {
  return inspectProject(dir);
}
