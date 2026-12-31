import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { inspectProject, ProjectInfo } from "../project.js";

export type QaMode = "local" | "staging-live" | "upgrade";
export type BeLoginMode = "auto" | "existing";

export interface SetupSettings {
  projectDir: string;
  installType: "composer" | "classic";
  typo3Cli: string;
  mode: QaMode;
  localUrl: string;
  beLogin: BeLoginMode;
  beUser: string;
  bePassword: string;
  stagingUrl: string;
  liveUrl: string;
  upgrade: boolean;
  sourceVersion: string;
  targetVersion: string;
  oldUrl: string;
  newUrl: string;
  http: Record<"local" | "staging" | "live" | "old" | "new", { user: string; password: string }>;
  liveBeUser: string;
  liveBePassword: string;
  oldBeUser: string;
  oldBePassword: string;
  /** Staging (or new site) is the write target and the user confirmed it is not production. */
  confirmNotProduction: boolean;
  allowedHosts: string[];
  maxPages: string;
}

export const SECRET_KEYS = [
  "QA_BE_PASSWORD",
  "QA_EDITOR_PASSWORD",
  "QA_HTTP_PASSWORD",
  "QA_LOCAL_HTTP_PASSWORD",
  "QA_STAGING_HTTP_PASSWORD",
  "QA_LIVE_HTTP_PASSWORD",
  "QA_OLD_HTTP_PASSWORD",
  "QA_NEW_HTTP_PASSWORD",
  "QA_LIVE_BE_PASSWORD",
  "QA_OLD_BE_PASSWORD",
];

export function envFileFor(projectDir: string): string {
  return join(resolve(projectDir), ".qa-agent", ".env");
}

/** Parse a dotenv file into a map (quotes removed). */
export function parseEnvFile(path: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(path)) return out;
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const m = line.match(/^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
    if (!m) continue;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) {
      const quote = v[0];
      v = v.slice(1, -1);
      if (quote === '"') v = v.replace(/\\(["\\])/g, "$1");
    } else {
      v = v.replace(/\s+#.*$/, "");
    }
    out[m[1]] = v;
  }
  return out;
}

export function formatEnvValue(value: string): string {
  if (/[\r\n]/.test(value)) throw new Error("Values must not contain line breaks.");
  if (value === "" || /^[A-Za-z0-9_./:@%+,=!?-]*$/.test(value)) return value;
  if (!value.includes("'")) return `'${value}'`;
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Merge keys into an env file, keeping other lines and comments. Creates the file with mode 600. */
export function writeEnvValues(path: string, values: Record<string, string | undefined>): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const content = existsSync(path) ? readFileSync(path, "utf8") : "";
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.length > 0 ? content.split(/\r?\n/) : [];
  for (const [key, value] of Object.entries(values)) {
    if (value === undefined) continue;
    const formatted = `${key}=${formatEnvValue(value)}`;
    const re = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);
    let replaced = false;
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) {
        if (!replaced) {
          lines[i] = formatted;
          replaced = true;
        } else {
          lines.splice(i, 1);
          i--;
        }
      }
    }
    if (!replaced) {
      if (lines.length > 0 && lines[lines.length - 1] === "") lines.splice(lines.length - 1, 0, formatted);
      else lines.push(formatted);
    }
  }
  let out = lines.join(eol);
  if (out.length > 0 && !out.endsWith(eol)) out += eol;
  writeFileSync(path, out, { encoding: "utf8", mode: 0o600 });
  chmodSync(path, 0o600);
}

/** Add <project>/.qa-agent/ to the project's .gitignore. */
export function ensureGitignore(projectDir: string): void {
  const file = join(projectDir, ".gitignore");
  const current = existsSync(file) ? readFileSync(file, "utf8") : "";
  if (current.split(/\r?\n/).some((l) => /^\/?\.qa-agent\/?$/.test(l.trim()))) return;
  const prefix = current.length > 0 && !current.endsWith("\n") ? "\n" : "";
  writeFileSync(file, current + prefix + ".qa-agent/\n", "utf8");
}

function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return "";
  }
}

const DEFAULT_ALLOWED = ["localhost", "127.0.0.1", "::1"];
function isDefaultAllowed(host: string): boolean {
  return DEFAULT_ALLOWED.includes(host) || host.endsWith(".ddev.site") || host.endsWith(".local");
}

export function emptyHttp(): SetupSettings["http"] {
  return {
    local: { user: "", password: "" },
    staging: { user: "", password: "" },
    live: { user: "", password: "", },
    old: { user: "", password: "" },
    new: { user: "", password: "" },
  };
}

/** Settings prefilled from detection and an existing .qa-agent/.env. */
export function loadSetupSettings(projectDir: string): { settings: SetupSettings; info?: ProjectInfo; envExists: boolean } {
  const dir = resolve(projectDir);
  const info = inspectProject(dir);
  const envPath = envFileFor(dir);
  const env = parseEnvFile(envPath);
  const mode = (["local", "staging-live", "upgrade"].includes(env.QA_MODE) ? env.QA_MODE : "local") as QaMode;
  const http = emptyHttp();
  for (const site of ["local", "staging", "live", "old", "new"] as const) {
    const S = site.toUpperCase();
    http[site] = { user: env[`QA_${S}_HTTP_USER`] ?? "", password: env[`QA_${S}_HTTP_PASSWORD`] ?? "" };
  }
  if (!http.local.user && env.QA_HTTP_USER) http.local = { user: env.QA_HTTP_USER, password: env.QA_HTTP_PASSWORD ?? "" };
  const detectedTarget = info?.majorVersion ? String(info.majorVersion) : "";
  const settings: SetupSettings = {
    projectDir: dir,
    installType: (env.QA_INSTALL_TYPE as SetupSettings["installType"]) || info?.installType || "composer",
    typo3Cli: env.QA_TYPO3_CLI ?? info?.typo3Cli ?? "",
    mode,
    localUrl: env.QA_BASE_URL || info?.url || "",
    beLogin: env.QA_BE_LOGIN === "existing" || (env.QA_BE_USER && env.QA_BE_USER !== "qa_bot" && env.QA_BE_PASSWORD) ? "existing" : "auto",
    beUser: env.QA_BE_USER ?? "",
    bePassword: env.QA_BE_PASSWORD ?? "",
    stagingUrl: env.QA_STAGING_URL ?? "",
    liveUrl: env.QA_LIVE_URL ?? "",
    upgrade: mode === "upgrade" || env.QA_UPGRADE === "1",
    sourceVersion: env.QA_SOURCE_VERSION ?? "",
    targetVersion: env.QA_TARGET_VERSION || detectedTarget,
    oldUrl: env.QA_OLD_URL ?? "",
    newUrl: env.QA_NEW_URL ?? "",
    http,
    liveBeUser: env.QA_LIVE_BE_USER ?? "",
    liveBePassword: env.QA_LIVE_BE_PASSWORD ?? "",
    oldBeUser: env.QA_OLD_BE_USER ?? "",
    oldBePassword: env.QA_OLD_BE_PASSWORD ?? "",
    confirmNotProduction: env.QA_NOT_PRODUCTION_CONFIRMED === "1",
    allowedHosts: (env.QA_ALLOWED_HOSTS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
    maxPages: env.QA_COMPARE_MAX_PAGES ?? "",
  };
  if (mode === "staging-live" && settings.stagingUrl) settings.localUrl = settings.stagingUrl;
  return { settings, info, envExists: existsSync(envPath) };
}

export interface ValidationResult {
  errors: string[];
  warnings: string[];
}

function validUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function validateSettings(s: SetupSettings): ValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!s.projectDir || !existsSync(s.projectDir)) errors.push("Project folder does not exist.");
  const check = (label: string, url: string, required: boolean) => {
    if (!url) {
      if (required) errors.push(`${label} is required.`);
    } else if (!validUrl(url)) errors.push(`${label} must start with http:// or https://.`);
  };
  if (s.mode === "local") check("Local site URL", s.localUrl, true);
  if (s.mode === "staging-live") {
    check("Staging URL", s.stagingUrl, true);
    check("Live URL", s.liveUrl, true);
    if (s.stagingUrl && s.liveUrl && hostOf(s.stagingUrl) === hostOf(s.liveUrl) && new URL(s.stagingUrl).port === new URL(s.liveUrl).port && validUrl(s.stagingUrl) && validUrl(s.liveUrl)) {
      warnings.push("Staging and live URLs point to the same host.");
    }
  }
  if (s.mode === "upgrade") {
    check("Old site URL", s.oldUrl, true);
    check("New site URL", s.newUrl, true);
    if (!s.sourceVersion) errors.push("Source version is required for an upgrade.");
    if (!s.targetVersion) errors.push("Target version is required for an upgrade.");
  } else {
    check("Local site URL", s.mode === "staging-live" ? "" : s.localUrl, false);
  }
  if (s.beLogin === "existing" && (!s.beUser || !s.bePassword)) errors.push("Enter the backend username and password, or choose automatic qa_bot.");
  const writeUrl = s.mode === "staging-live" ? s.stagingUrl : s.mode === "upgrade" ? s.newUrl : s.localUrl;
  const host = hostOf(writeUrl);
  if (host && !isDefaultAllowed(host) && !s.allowedHosts.includes(host) && !s.confirmNotProduction) {
    errors.push(`${host} is not a local host. Tick "I confirm this is not production" to allow test writes on it.`);
  }
  const liveHost = hostOf(s.liveUrl);
  const originOf = (u: string) => { try { return new URL(u).origin.toLowerCase(); } catch { return ""; } };
  if (s.mode === "staging-live" && s.stagingUrl && s.liveUrl && validUrl(s.stagingUrl) && validUrl(s.liveUrl) && originOf(s.stagingUrl) === originOf(s.liveUrl)) {
    errors.push("The staging URL is the live host. Live is never written to.");
  }
  return { errors, warnings };
}

/** Turn settings into env keys. Empty secret means "keep the stored value" when keepSecrets is true. */
export function settingsToEnv(s: SetupSettings, previous: Record<string, string> = {}): Record<string, string> {
  const out: Record<string, string> = {};
  const secret = (key: string, value: string) => {
    out[key] = value ? value : (previous[key] ?? "");
  };
  const base = s.mode === "staging-live" ? s.stagingUrl : s.mode === "upgrade" ? s.newUrl || s.localUrl : s.localUrl;
  out.QA_MODE = s.mode;
  out.QA_PROJECT_DIR = resolve(s.projectDir);
  out.QA_INSTALL_TYPE = s.installType;
  out.QA_BASE_URL = base.replace(/\/+$/, "");
  out.QA_TYPO3_CLI = s.typo3Cli;
  out.QA_BE_LOGIN = s.beLogin;
  if (s.beLogin === "existing") {
    out.QA_BE_USER = s.beUser;
    secret("QA_BE_PASSWORD", s.bePassword);
  }
  out.QA_STAGING_URL = s.stagingUrl.replace(/\/+$/, "");
  out.QA_LIVE_URL = s.liveUrl.replace(/\/+$/, "");
  out.QA_OLD_URL = s.oldUrl.replace(/\/+$/, "");
  out.QA_NEW_URL = s.newUrl.replace(/\/+$/, "");
  out.QA_SOURCE_VERSION = s.mode === "upgrade" ? s.sourceVersion : s.sourceVersion;
  out.QA_TARGET_VERSION = s.targetVersion;
  for (const site of ["local", "staging", "live", "old", "new"] as const) {
    const S = site.toUpperCase();
    out[`QA_${S}_HTTP_USER`] = s.http[site].user;
    if (s.http[site].user) secret(`QA_${S}_HTTP_PASSWORD`, s.http[site].password);
    else out[`QA_${S}_HTTP_PASSWORD`] = "";
  }
  out.QA_LIVE_BE_USER = s.liveBeUser;
  if (s.liveBeUser) secret("QA_LIVE_BE_PASSWORD", s.liveBePassword);
  out.QA_OLD_BE_USER = s.oldBeUser;
  if (s.oldBeUser) secret("QA_OLD_BE_PASSWORD", s.oldBePassword);

  const writeUrl = base;
  const host = hostOf(writeUrl);
  const liveHost = hostOf(s.liveUrl);
  const allowed = new Set(s.allowedHosts);
  if (host && !isDefaultAllowed(host) && s.confirmNotProduction) allowed.add(host);
  // Never allow writes on the live host (unless the write target is on that same host name, e.g. another port).
  if (liveHost && liveHost !== host) allowed.delete(liveHost);
  out.QA_ALLOWED_HOSTS = Array.from(allowed).join(",");
  out.QA_NOT_PRODUCTION_CONFIRMED = s.confirmNotProduction ? "1" : "0";
  if (s.maxPages) out.QA_COMPARE_MAX_PAGES = s.maxPages;
  return out;
}

/** Save settings to <project>/.qa-agent/.env (mode 600) and gitignore the folder. */
export function saveSetupSettings(s: SetupSettings): string {
  const path = envFileFor(s.projectDir);
  const previous = parseEnvFile(path);
  writeEnvValues(path, settingsToEnv(s, previous));
  ensureGitignore(s.projectDir);
  return path;
}

/** Settings for the browser: secrets replaced by a "set" flag. */
export function publicSettings(s: SetupSettings): Record<string, unknown> {
  const http: Record<string, unknown> = {};
  for (const site of ["local", "staging", "live", "old", "new"] as const) {
    http[site] = { user: s.http[site].user, passwordSet: Boolean(s.http[site].password) };
  }
  return {
    ...s,
    bePassword: "",
    bePasswordSet: Boolean(s.bePassword),
    liveBePassword: "",
    liveBePasswordSet: Boolean(s.liveBePassword),
    oldBePassword: "",
    oldBePasswordSet: Boolean(s.oldBePassword),
    http,
  };
}
