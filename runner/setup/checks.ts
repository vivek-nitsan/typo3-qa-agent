import { helperAvailable } from "../php-helper.js";
import { spawnSync } from "node:child_process";
import { request as httpsRequest } from "node:https";
import { existsSync } from "node:fs";
import { chromium } from "playwright";
import { getAdapterForVersion } from "../adapters/index.js";
import { SetupSettings } from "./settings.js";

export interface CheckResult {
  item: string;
  ok: boolean;
  detail: string;
}

interface SiteTarget {
  label: string;
  url: string;
  httpUser: string;
  httpPassword: string;
}

function authHeader(user: string, password: string): Record<string, string> {
  if (!user) return {};
  return { Authorization: "Basic " + Buffer.from(`${user}:${password}`).toString("base64") };
}

function isLocalHost(url: string): boolean {
  try {
    const h = new URL(url).hostname;
    return h === "localhost" || h === "127.0.0.1" || h === "::1" || h.endsWith(".ddev.site") || h.endsWith(".local") || h.endsWith(".test") || h.endsWith(".localhost");
  } catch {
    return false;
  }
}

/** Local dev certificates (mkcert/DDEV) are often not in Node's trust store; accept them for local hosts only. */
function localStatus(url: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolveStatus, reject) => {
    const req = httpsRequest(url, { method: "GET", headers, rejectUnauthorized: false, timeout: 15000 }, (res) => {
      res.resume();
      resolveStatus(res.statusCode ?? 0);
    });
    req.on("timeout", () => req.destroy(new Error("timeout")));
    req.on("error", reject);
    req.end();
  });
}

async function checkUrl(t: SiteTarget): Promise<CheckResult> {
  if (t.url.startsWith("https:") && isLocalHost(t.url)) {
    try {
      const status = await localStatus(t.url, authHeader(t.httpUser, t.httpPassword));
      if (status === 401) {
        return { item: t.label, ok: false, detail: t.httpUser ? "Basic auth rejected (401). Check the username and password." : "This site needs HTTP basic auth (401). Add the basic auth username and password." };
      }
      if (status >= 500) return { item: t.label, ok: false, detail: `Server error HTTP ${status}` };
      return { item: t.label, ok: true, detail: `Reachable (HTTP ${status})` };
    } catch (err) {
      return { item: t.label, ok: false, detail: `Cannot reach ${t.url} (${err instanceof Error ? err.message : String(err)})` };
    }
  }
  try {
    const res = await fetch(t.url, {
      redirect: "manual",
      headers: authHeader(t.httpUser, t.httpPassword),
      signal: AbortSignal.timeout(15000),
    });
    if (res.status === 401) {
      return { item: t.label, ok: false, detail: t.httpUser ? "Basic auth rejected (401). Check the username and password." : "This site needs HTTP basic auth (401). Add the basic auth username and password." };
    }
    if (res.status >= 500) return { item: t.label, ok: false, detail: `Server error HTTP ${res.status}` };
    return { item: t.label, ok: true, detail: `Reachable (HTTP ${res.status})` };
  } catch (err) {
    const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : err instanceof Error ? err.message : String(err);
    return { item: t.label, ok: false, detail: `Cannot reach ${t.url} (${cause})` };
  }
}

async function checkBackendLogin(label: string, url: string, user: string, password: string, httpUser: string, httpPassword: string): Promise<CheckResult> {
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await browser.newContext({
      ignoreHTTPSErrors: true,
      ...(httpUser ? { httpCredentials: { username: httpUser, password: httpPassword } } : {}),
    });
    const page = await context.newPage();
    try {
      await getAdapterForVersion(14).login(page, url.replace(/\/+$/, ""), user, password);
      return { item: label, ok: true, detail: `Logged in as ${user}` };
    } catch (err) {
      let msg = err instanceof Error ? err.message.split("\n")[0] : String(err);
      if (password) msg = msg.split(password).join("[REDACTED]");
      return { item: label, ok: false, detail: msg };
    }
  } finally {
    await browser.close();
  }
}

function checkCli(s: SetupSettings): CheckResult {
  const cli = s.typo3Cli.trim();
  if (!cli) return { item: "TYPO3 CLI", ok: true, detail: "No CLI set. Tests will use the backend UI." };
  if (!existsSync(s.projectDir)) return { item: "TYPO3 CLI", ok: false, detail: "Project folder not found." };
  const res = spawnSync(`${cli} --version`, { shell: true, cwd: s.projectDir, encoding: "utf8", timeout: 60000 });
  const out = `${res.stdout ?? ""}${res.stderr ?? ""}`;
  const m = out.match(/TYPO3 CMS [0-9][^\s]*(\s*\(Application Context: [^)]+\))?/);
  if (res.status === 0 && m) {
    // The CLI context can differ from the web context, so it is shown for information only.
    return { item: "TYPO3 CLI", ok: true, detail: "Works: " + m[0] };
  }
  return { item: "TYPO3 CLI", ok: false, detail: (out.trim().split("\n").slice(-2).join(" ") || "Command failed").slice(0, 300) };
}

function checkCompanion(s: SetupSettings): CheckResult | undefined {
  const cli = s.typo3Cli.trim();
  if (!cli || !existsSync(s.projectDir)) return undefined;
  const ok = helperAvailable(cli);
  return { item: "PHP helper", ok, detail: ok ? "The standalone PHP helper can read this TYPO3 install. No extension is installed." : "The PHP helper could not start TYPO3 with this CLI. Backend UI mode is used instead." };
}

/** Run all connection checks for the given settings. Read-only. */
export async function testConnections(s: SetupSettings): Promise<CheckResult[]> {
  const results: CheckResult[] = [];
  const sites: SiteTarget[] = [];
  if (s.mode === "local") sites.push({ label: "Local site", url: s.localUrl, httpUser: s.http.local.user, httpPassword: s.http.local.password });
  if (s.mode === "staging-live") {
    sites.push({ label: "Staging site", url: s.stagingUrl, httpUser: s.http.staging.user, httpPassword: s.http.staging.password });
    sites.push({ label: "Live site (read-only)", url: s.liveUrl, httpUser: s.http.live.user, httpPassword: s.http.live.password });
  }
  if (s.mode === "upgrade") {
    sites.push({ label: "Old site", url: s.oldUrl, httpUser: s.http.old.user, httpPassword: s.http.old.password });
    sites.push({ label: "New site", url: s.newUrl, httpUser: s.http.new.user, httpPassword: s.http.new.password });
  }
  for (const site of sites) {
    if (!site.url) {
      results.push({ item: site.label, ok: false, detail: "No URL entered." });
      continue;
    }
    results.push(await checkUrl(site));
  }

  results.push(checkCli(s));
  const companion = checkCompanion(s);
  if (companion) results.push(companion);

  const testSite = sites[0];
  if (testSite?.url) {
    if (s.beLogin === "existing") {
      results.push(await checkBackendLogin("Backend login", testSite.url, s.beUser, s.bePassword, testSite.httpUser, testSite.httpPassword));
    } else if (s.beUser && s.bePassword) {
      results.push(await checkBackendLogin("Backend login (qa_bot)", testSite.url, s.beUser, s.bePassword, testSite.httpUser, testSite.httpPassword));
    } else {
      results.push({ item: "Backend login (qa_bot)", ok: true, detail: "qa_bot is created automatically on the first test run." });
    }
  }
  if (s.mode === "upgrade" && s.oldBeUser) {
    results.push(await checkBackendLogin("Old site backend login (read-only)", s.oldUrl, s.oldBeUser, s.oldBePassword, s.http.old.user, s.http.old.password));
  }
  if (s.mode === "staging-live" && s.liveBeUser) {
    results.push(await checkBackendLogin("Live backend login (read-only)", s.liveUrl, s.liveBeUser, s.liveBePassword, s.http.live.user, s.http.live.password));
  }
  return results;
}
