import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { findProjectDir, inspectProject } from "../project.js";
import { testConnections } from "./checks.js";
import { envFileFor, loadSetupSettings, saveSetupSettings, SetupSettings, validateSettings } from "./settings.js";
import { startSetupServer } from "./server.js";

export interface SetupCliOptions {
  project?: string;
  cli?: boolean;
  noOpen?: boolean;
  port?: string;
  nonInteractive?: boolean;
  test?: boolean;
  print?: boolean;
  installType?: string;
  typo3Cli?: string;
  mode?: string;
  url?: string;
  beLogin?: string;
  beUser?: string;
  bePassword?: string;
  stagingUrl?: string;
  liveUrl?: string;
  oldUrl?: string;
  newUrl?: string;
  sourceVersion?: string;
  targetVersion?: string;
  localHttpUser?: string;
  localHttpPassword?: string;
  stagingHttpUser?: string;
  stagingHttpPassword?: string;
  liveHttpUser?: string;
  liveHttpPassword?: string;
  oldHttpUser?: string;
  oldHttpPassword?: string;
  newHttpUser?: string;
  newHttpPassword?: string;
  liveBeUser?: string;
  liveBePassword?: string;
  oldBeUser?: string;
  oldBePassword?: string;
  confirmNotProduction?: boolean;
  maxPages?: string;
}

const FLAG_KEYS: (keyof SetupCliOptions)[] = [
  "installType", "typo3Cli", "mode", "url", "beLogin", "beUser", "bePassword", "stagingUrl", "liveUrl", "oldUrl", "newUrl",
  "sourceVersion", "targetVersion", "localHttpUser", "localHttpPassword", "stagingHttpUser", "stagingHttpPassword",
  "liveHttpUser", "liveHttpPassword", "oldHttpUser", "oldHttpPassword", "newHttpUser", "newHttpPassword",
  "liveBeUser", "liveBePassword", "oldBeUser", "oldBePassword", "confirmNotProduction", "maxPages",
];

export function resolveSetupProject(project?: string): string {
  if (project) {
    const dir = resolve(project);
    if (!existsSync(dir)) throw new Error(`Project folder ${dir} does not exist.`);
    return dir;
  }
  const found = findProjectDir(process.cwd());
  if (!found) throw new Error("No TYPO3 project found (Composer or classic). Run setup inside the project, or pass --project <dir>.");
  return found;
}

/** Apply flags on top of stored/detected settings. */
export function applyFlags(s: SetupSettings, o: SetupCliOptions): SetupSettings {
  const out: SetupSettings = { ...s, http: JSON.parse(JSON.stringify(s.http)) };
  if (o.installType === "composer" || o.installType === "classic") out.installType = o.installType;
  if (o.typo3Cli !== undefined) out.typo3Cli = o.typo3Cli;
  if (o.mode) {
    if (!["local", "staging-live", "upgrade"].includes(o.mode)) throw new Error("--mode must be local, staging-live or upgrade.");
    out.mode = o.mode as SetupSettings["mode"];
  }
  if (o.url !== undefined) out.localUrl = o.url;
  if (o.beLogin === "auto" || o.beLogin === "existing") out.beLogin = o.beLogin;
  if (o.beUser !== undefined) {
    out.beUser = o.beUser;
    if (!o.beLogin) out.beLogin = "existing";
  }
  if (o.bePassword !== undefined) out.bePassword = o.bePassword;
  if (o.stagingUrl !== undefined) out.stagingUrl = o.stagingUrl;
  if (o.liveUrl !== undefined) out.liveUrl = o.liveUrl;
  if (o.oldUrl !== undefined) out.oldUrl = o.oldUrl;
  if (o.newUrl !== undefined) out.newUrl = o.newUrl;
  if (o.sourceVersion !== undefined) out.sourceVersion = o.sourceVersion;
  if (o.targetVersion !== undefined) out.targetVersion = o.targetVersion;
  const httpFlags = [
    ["local", o.localHttpUser, o.localHttpPassword],
    ["staging", o.stagingHttpUser, o.stagingHttpPassword],
    ["live", o.liveHttpUser, o.liveHttpPassword],
    ["old", o.oldHttpUser, o.oldHttpPassword],
    ["new", o.newHttpUser, o.newHttpPassword],
  ] as const;
  for (const [site, user, password] of httpFlags) {
    if (user !== undefined) out.http[site].user = user;
    if (password !== undefined) out.http[site].password = password;
  }
  if (o.liveBeUser !== undefined) out.liveBeUser = o.liveBeUser;
  if (o.liveBePassword !== undefined) out.liveBePassword = o.liveBePassword;
  if (o.oldBeUser !== undefined) out.oldBeUser = o.oldBeUser;
  if (o.oldBePassword !== undefined) out.oldBePassword = o.oldBePassword;
  if (o.confirmNotProduction) out.confirmNotProduction = true;
  if (o.maxPages !== undefined) out.maxPages = o.maxPages;
  out.upgrade = out.mode === "upgrade";
  return out;
}

function summary(s: SetupSettings, path: string): void {
  console.log(`Saved ${path}`);
  console.log(`  Mode: ${s.mode}`);
  console.log(`  Install type: ${s.installType}`);
  if (s.mode === "local") console.log(`  Local site: ${s.localUrl}`);
  if (s.mode === "staging-live") console.log(`  Staging: ${s.stagingUrl} | Live (read-only): ${s.liveUrl}`);
  if (s.mode === "upgrade") console.log(`  Upgrade ${s.sourceVersion} -> ${s.targetVersion}: ${s.oldUrl} (old, read-only) vs ${s.newUrl} (new)`);
  console.log(`  Backend login: ${s.beLogin === "auto" ? "qa_bot (created automatically)" : s.beUser}`);
}

async function runInteractive(s: SetupSettings, info: ReturnType<typeof inspectProject>): Promise<SetupSettings> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const ask = async (q: string, def = "") => {
    const a = (await rl.question(def ? `${q} [${def}]: ` : `${q}: `)).trim();
    return a || def;
  };
  const askSecret = async (q: string, isSet: boolean) => {
    const a = (await rl.question(isSet ? `${q} (saved, Enter keeps it): ` : `${q}: `)).trim();
    return a;
  };
  try {
    console.log("TYPO3 QA Agent setup (press Enter to keep the value in brackets)\n");
    s.installType = ((await ask("Install type (composer/classic)", s.installType)) === "classic" ? "classic" : "composer");
    s.typo3Cli = await ask("TYPO3 CLI command (empty = backend UI only)", s.typo3Cli);
    const modeAnswer = await ask("What are you testing? 1 = local site, 2 = staging vs live, 3 = upgrade (old vs new)", s.mode === "staging-live" ? "2" : s.mode === "upgrade" ? "3" : "1");
    s.mode = modeAnswer === "2" || modeAnswer === "staging-live" ? "staging-live" : modeAnswer === "3" || modeAnswer === "upgrade" ? "upgrade" : "local";
    const basicAuth = async (site: keyof SetupSettings["http"], label: string) => {
      const cur = s.http[site];
      const yn = await ask(`${label} behind HTTP basic auth? (y/n)`, cur.user ? "y" : "n");
      if (yn.toLowerCase().startsWith("y")) {
        cur.user = await ask(`${label} basic auth username`, cur.user);
        const p = await askSecret(`${label} basic auth password`, Boolean(cur.password));
        if (p) cur.password = p;
      } else {
        cur.user = "";
        cur.password = "";
      }
    };
    if (s.mode === "local") {
      s.localUrl = await ask("Local / test site URL", s.localUrl || info?.url || "");
      await basicAuth("local", "Local site");
    } else if (s.mode === "staging-live") {
      s.stagingUrl = await ask("Staging URL (tests run here)", s.stagingUrl);
      await basicAuth("staging", "Staging");
      s.liveUrl = await ask("Live URL (read-only, never changed)", s.liveUrl);
      await basicAuth("live", "Live");
      s.liveBeUser = await ask("Optional read-only backend user on live (empty = none)", s.liveBeUser);
      if (s.liveBeUser) {
        const p = await askSecret("Live backend password", Boolean(s.liveBePassword));
        if (p) s.liveBePassword = p;
      }
    } else {
      s.sourceVersion = await ask("Source TYPO3 version (11/12/13/14)", s.sourceVersion);
      s.targetVersion = await ask("Target TYPO3 version (11/12/13/14)", s.targetVersion || (info?.majorVersion ? String(info.majorVersion) : ""));
      s.oldUrl = await ask("Old site URL (read-only)", s.oldUrl);
      await basicAuth("old", "Old site");
      s.newUrl = await ask("New site URL (tests run here)", s.newUrl || s.localUrl);
      await basicAuth("new", "New site");
      s.oldBeUser = await ask("Optional read-only backend user on the old site (empty = none)", s.oldBeUser);
      if (s.oldBeUser) {
        const p = await askSecret("Old site backend password", Boolean(s.oldBePassword));
        if (p) s.oldBePassword = p;
      }
    }
    const be = await ask("Backend login: 1 = create qa_bot automatically, 2 = existing user", s.beLogin === "existing" ? "2" : "1");
    s.beLogin = be === "2" ? "existing" : "auto";
    if (s.beLogin === "existing") {
      s.beUser = await ask("Backend username", s.beUser);
      const p = await askSecret("Backend password", Boolean(s.bePassword));
      if (p) s.bePassword = p;
    }
    const writeUrl = s.mode === "staging-live" ? s.stagingUrl : s.mode === "upgrade" ? s.newUrl : s.localUrl;
    let host = "";
    try { host = new URL(writeUrl).hostname; } catch { /* validated later */ }
    const local = ["localhost", "127.0.0.1", "::1"].includes(host) || host.endsWith(".ddev.site") || host.endsWith(".local");
    if (host && !local && !s.allowedHosts.includes(host)) {
      const yn = await ask(`${host} is not a local host. Confirm it is NOT production and allow test writes there? (y/n)`, s.confirmNotProduction ? "y" : "n");
      s.confirmNotProduction = yn.toLowerCase().startsWith("y");
    }
    s.upgrade = s.mode === "upgrade";
    return s;
  } finally {
    rl.close();
  }
}

export async function runSetupCommand(o: SetupCliOptions): Promise<void> {
  const projectDir = resolveSetupProject(o.project);
  const loaded = loadSetupSettings(projectDir);
  const info = loaded.info ?? inspectProject(projectDir);
  const hasFlags = FLAG_KEYS.some((k) => o[k] !== undefined);

  if (o.print) {
    const s = loaded.settings;
    console.log(`Settings file: ${envFileFor(projectDir)}${loaded.envExists ? "" : " (not created yet)"}`);
    console.log(`Project: ${projectDir} (${s.installType})`);
    console.log(`Mode: ${s.mode}`);
    console.log(`Test site: ${s.localUrl || "(not set)"}`);
    if (s.stagingUrl) console.log(`Staging: ${s.stagingUrl}`);
    if (s.liveUrl) console.log(`Live (read-only): ${s.liveUrl}`);
    if (s.oldUrl || s.newUrl) console.log(`Upgrade ${s.sourceVersion} -> ${s.targetVersion}: ${s.oldUrl} vs ${s.newUrl}`);
    console.log(`Backend login: ${s.beLogin === "auto" ? "qa_bot automatic" : s.beUser} (password ${s.bePassword ? "set" : "not set"})`);
    return;
  }

  if (o.nonInteractive || (hasFlags && !o.cli)) {
    const s = applyFlags(loaded.settings, o);
    const v = validateSettings(s);
    if (v.errors.length > 0) {
      for (const e of v.errors) console.error(`[setup] ${e}`);
      process.exitCode = 1;
      return;
    }
    const path = saveSetupSettings(s);
    summary(s, path);
    if (o.test) printChecks(await testConnections(s));
    return;
  }

  if (o.cli) {
    let s = applyFlags(loaded.settings, o);
    s = await runInteractive(s, info);
    const v = validateSettings(s);
    if (v.errors.length > 0) {
      for (const e of v.errors) console.error(`[setup] ${e}`);
      process.exitCode = 1;
      return;
    }
    const path = saveSetupSettings(s);
    summary(s, path);
    if (o.test) printChecks(await testConnections(s));
    return;
  }

  const server = await startSetupServer({
    projectDir,
    port: o.port ? Number(o.port) : undefined,
    open: !o.noOpen,
    onSaved: (path) => console.log(`[setup] Saved ${path}`),
  });
  console.log("[setup] Fill in the setup page in your browser, then click Save. Press Ctrl+C to cancel.");
  const stop = () => {
    void server.close();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  await server.done;
}

function printChecks(results: Awaited<ReturnType<typeof testConnections>>): void {
  for (const r of results) console.log(`  [${r.ok ? "OK" : "FAIL"}] ${r.item}: ${r.detail}`);
}
