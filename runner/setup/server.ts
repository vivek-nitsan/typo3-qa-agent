import { spawn } from "node:child_process";
import { randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { createServer, IncomingMessage, ServerResponse } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { testConnections } from "./checks.js";
import { loadSetupSettings, publicSettings, saveSetupSettings, SetupSettings, validateSettings } from "./settings.js";

export interface SetupServerOptions {
  projectDir: string;
  port?: number;
  open?: boolean;
  log?: (message: string) => void;
  /** Called after settings were saved. */
  onSaved?: (path: string) => void;
}

export interface SetupServerHandle {
  url: string;
  port: number;
  token: string;
  close: () => Promise<void>;
  /** Resolves when the server has closed. */
  done: Promise<void>;
}

export function tokenMatches(expected: string, given: string | null | undefined): boolean {
  if (!given) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(given);
  return a.length === b.length && timingSafeEqual(a, b);
}

function readBody(req: IncomingMessage, limit = 200_000): Promise<string> {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > limit) reject(new Error("Body too large"));
      else chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}

const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

/** Merge posted form data onto the stored settings. Empty password fields keep the stored password. */
export function mergePosted(projectDir: string, body: Record<string, unknown>): SetupSettings {
  const { settings } = loadSetupSettings(projectDir);
  const s: SetupSettings = { ...settings, http: JSON.parse(JSON.stringify(settings.http)) };
  const mode = str(body.mode);
  if (mode === "local" || mode === "staging-live" || mode === "upgrade") s.mode = mode;
  const it = str(body.installType);
  if (it === "composer" || it === "classic") s.installType = it;
  if (typeof body.typo3Cli === "string") s.typo3Cli = body.typo3Cli.trim();
  for (const k of ["localUrl", "stagingUrl", "liveUrl", "oldUrl", "newUrl", "sourceVersion", "targetVersion", "beUser", "liveBeUser", "oldBeUser", "maxPages"] as const) {
    if (typeof body[k] === "string") s[k] = (body[k] as string).trim();
  }
  if (body.beLogin === "existing" || body.beLogin === "auto") s.beLogin = body.beLogin;
  for (const k of ["bePassword", "liveBePassword", "oldBePassword"] as const) {
    const v = typeof body[k] === "string" ? (body[k] as string) : "";
    if (v) s[k] = v;
  }
  if (s.beLogin === "auto") {
    // Keep qa_bot credentials created earlier.
    s.beUser = settings.beUser;
    s.bePassword = settings.bePassword;
  }
  const http = (body.http ?? {}) as Record<string, { user?: unknown; password?: unknown }>;
  for (const site of ["local", "staging", "live", "old", "new"] as const) {
    const h = http[site];
    if (!h) continue;
    if (typeof h.user === "string") s.http[site].user = h.user.trim();
    if (typeof h.password === "string" && h.password) s.http[site].password = h.password;
  }
  s.confirmNotProduction = body.confirmNotProduction === true;
  s.upgrade = s.mode === "upgrade";
  return s;
}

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
    // headless: the URL is printed instead
  }
}

export async function startSetupServer(options: SetupServerOptions): Promise<SetupServerHandle> {
  const token = randomBytes(24).toString("hex");
  const log = options.log ?? ((m: string) => console.log(m));
  const pageHtml = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "page.html"), "utf8");
  let resolveDone: () => void = () => undefined;
  const done = new Promise<void>((r) => (resolveDone = r));

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      const host = (req.headers.host ?? "").split(":")[0];
      if (host !== "127.0.0.1" && host !== "localhost") {
        res.writeHead(403).end("Forbidden");
        return;
      }
      const given = url.searchParams.get("token") ?? (req.headers["x-setup-token"] as string | undefined);
      if (!tokenMatches(token, given)) {
        if (url.pathname.startsWith("/api/")) json(res, 403, { errors: ["Invalid or missing setup token."] });
        else res.writeHead(403, { "Content-Type": "text/plain" }).end("Invalid or missing setup token. Open the link printed by setup.");
        return;
      }
      if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
        res.end(pageHtml);
        return;
      }
      if (req.method === "GET" && url.pathname === "/api/settings") {
        const { settings, info } = loadSetupSettings(options.projectDir);
        json(res, 200, { ...publicSettings(settings), detected: { installType: info?.installType ?? "", typo3Version: info?.typo3Version ?? "", url: info?.url ?? "" } });
        return;
      }
      if (req.method === "POST" && (url.pathname === "/api/save" || url.pathname === "/api/test")) {
        const body = JSON.parse((await readBody(req)) || "{}") as Record<string, unknown>;
        const settings = mergePosted(options.projectDir, body);
        if (url.pathname === "/api/test") {
          json(res, 200, { results: await testConnections(settings) });
          return;
        }
        const v = validateSettings(settings);
        if (v.errors.length > 0) {
          json(res, 400, { errors: v.errors });
          return;
        }
        const path = saveSetupSettings(settings);
        json(res, 200, { ok: true, path, warnings: v.warnings });
        options.onSaved?.(path);
        setTimeout(() => {
          server.close(() => resolveDone());
        }, 300);
        return;
      }
      res.writeHead(404).end("Not found");
    } catch (err) {
      json(res, 500, { errors: [err instanceof Error ? err.message : String(err)] });
    }
  });

  const listen = (port: number) =>
    new Promise<number>((resolve, reject) => {
      const onError = (err: NodeJS.ErrnoException) => {
        server.off("listening", onListening);
        reject(err);
      };
      const onListening = () => {
        server.off("error", onError);
        const addr = server.address();
        resolve(typeof addr === "object" && addr ? addr.port : port);
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(port, "127.0.0.1");
    });

  let port: number;
  const wanted = options.port ?? 4321;
  try {
    port = await listen(wanted);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "EADDRINUSE" || options.port) throw err;
    port = await listen(0);
  }
  server.on("close", () => resolveDone());
  const url = `http://127.0.0.1:${port}/?token=${token}`;
  log(`Setup page: ${url}`);
  if (options.open !== false) openBrowser(url);
  return {
    url,
    port,
    token,
    done,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}
