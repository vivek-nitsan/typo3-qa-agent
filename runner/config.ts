import dotenv from "dotenv";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

/** Path of the env file selected with --env-file or QA_ENV_FILE, if any. */
export function selectedEnvFile(): string | undefined {
  const argv = process.argv;
  for (let i = 2; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--env-file" && argv[i + 1]) return resolve(argv[i + 1]);
    if (arg.startsWith("--env-file=")) return resolve(arg.slice("--env-file=".length));
  }
  const fromEnv = (process.env.QA_ENV_FILE ?? "").trim();
  return fromEnv ? resolve(fromEnv) : undefined;
}

const envFile = selectedEnvFile();
if (envFile) {
  // Per-project settings. Do not also load a shared .env from the current directory.
  dotenv.config({ path: envFile });
} else {
  dotenv.config();
}

export type AiProviderMode = "rules" | "auto" | "grok" | "cursor";

export interface QaConfig {
  baseUrl: string;
  beUser: string;
  bePassword: string;
  typo3Cli: string;
  allowedHosts: string[];
  aiProvider: AiProviderMode;
  xaiApiKey: string;
  aiBaseUrl: string;
  aiApiKey: string;
  aiModel: string;
  cursorCliBin: string;
  cursorApiKey: string;
  workers: number;
  headless: boolean;
  outputDir: string;
  dryRun: boolean;
  /** TYPO3 project directory; TYPO3 CLI commands run with this working directory (needed for "ddev exec"). */
  projectDir: string;
  /** Parent page for QA pages, folders and records. */
  parentPid?: string;
  /** Site identifier or site base URL. */
  site?: string;
  forceHidden?: boolean;
}

const DEFAULT_ALLOWED_HOSTS = ["localhost", "127.0.0.1", "::1", "*.ddev.site", "*.local"];

export function loadConfig(overrides: Partial<QaConfig> = {}): QaConfig {
  const rawAllowed = (process.env.QA_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const allowedHosts = Array.from(new Set([...DEFAULT_ALLOWED_HOSTS, ...rawAllowed]));

  // Default to "rules" (zero API dependency; host coding agent writes plans via skill when desired).
  // Optional headless providers: QA_AI_PROVIDER=grok|cursor|auto
  const providerRaw = (overrides.aiProvider ?? process.env.QA_AI_PROVIDER ?? "rules").toLowerCase();
  const aiProvider: AiProviderMode =
    providerRaw === "grok" || providerRaw === "cursor" || providerRaw === "rules" || providerRaw === "auto"
      ? providerRaw
      : "rules";

  const xaiApiKey = overrides.xaiApiKey ?? process.env.XAI_API_KEY ?? "";
  const aiApiKey = overrides.aiApiKey ?? process.env.QA_AI_API_KEY ?? xaiApiKey;
  const aiBaseUrl = (overrides.aiBaseUrl ?? process.env.QA_AI_BASE_URL ?? "https://api.x.ai/v1").replace(/\/+$/, "");
  const aiModel = overrides.aiModel ?? process.env.QA_AI_MODEL ?? "grok-4.7";

  return {
    baseUrl: (overrides.baseUrl ?? process.env.QA_BASE_URL ?? "http://127.0.0.1:8114").replace(/\/+$/, ""),
    beUser: overrides.beUser ?? process.env.QA_BE_USER ?? "",
    bePassword: overrides.bePassword ?? process.env.QA_BE_PASSWORD ?? "",
    typo3Cli: overrides.typo3Cli !== undefined ? overrides.typo3Cli : (process.env.QA_TYPO3_CLI ?? ""),
    allowedHosts,
    aiProvider,
    xaiApiKey,
    aiBaseUrl,
    aiApiKey,
    aiModel,
    cursorCliBin: overrides.cursorCliBin ?? process.env.QA_CURSOR_CLI_BIN ?? "cursor-agent",
    cursorApiKey: overrides.cursorApiKey ?? process.env.CURSOR_API_KEY ?? "",
    workers: Math.max(1, Math.min(8, Math.floor(Number(overrides.workers ?? process.env.QA_WORKERS ?? 3) || 3))),
    headless: overrides.headless ?? (process.env.QA_HEADLESS ?? "true").toLowerCase() !== "false",
    outputDir: resolve(overrides.outputDir ?? process.env.QA_OUTPUT_DIR ?? "qa-reports"),
    dryRun: overrides.dryRun ?? (process.env.QA_DRY_RUN ?? "false").toLowerCase() === "true",
    projectDir: overrides.projectDir ?? (process.env.QA_PROJECT_DIR ?? "").trim(),
    parentPid: overrides.parentPid ?? (process.env.QA_PARENT_PID ?? "").trim(),
    site: overrides.site ?? (process.env.QA_SITE ?? "").trim(),
    forceHidden: overrides.forceHidden ?? false,
  };
}

export function isHostAllowed(urlStr: string, allowedHosts: string[]): boolean {
  let hostname: string;
  try {
    hostname = new URL(urlStr).hostname.toLowerCase();
  } catch {
    return false;
  }

  for (const rawPattern of allowedHosts) {
    const pattern = rawPattern.trim().toLowerCase();
    if (!pattern) continue;
    if (pattern.startsWith("*.")) {
      const suffix = pattern.slice(1);
      if (hostname.endsWith(suffix) && hostname.length > suffix.length) {
        return true;
      }
    } else if (hostname === pattern) {
      return true;
    }
  }
  return false;
}

export function assertWriteAllowed(params: {
  url: string;
  allowedHosts: string[];
  applicationContext?: string;
  isProduction?: boolean;
}): void {
  if (!isHostAllowed(params.url, params.allowedHosts)) {
    throw new Error(
      `SAFETY BLOCK: Host for "${params.url}" is not in QA_ALLOWED_HOSTS (${params.allowedHosts.join(", ")}). Refusing write operation.`,
    );
  }
  const ctx = (params.applicationContext ?? "").toLowerCase();
  if (params.isProduction || ctx === "production" || ctx.startsWith("production/")) {
    throw new Error(
      `SAFETY BLOCK: TYPO3 application context is "${params.applicationContext ?? "Production"}". Refusing write operation in Production.`,
    );
  }
}

export function redactSecrets(text: string, secrets: string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret && secret.length >= 3) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

export function generateRunId(): string {
  const now = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}-${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const rand = Math.random().toString(36).slice(2, 6);
  return `${stamp}-${rand}`;
}

/** Working directory for TYPO3 CLI commands (QA_PROJECT_DIR), or undefined for the current directory. */
export function typo3CliCwd(): string | undefined {
  const dir = (process.env.QA_PROJECT_DIR ?? "").trim();
  if (!dir) return undefined;
  const abs = resolve(dir);
  if (!existsSync(abs)) {
    throw new Error(`QA_PROJECT_DIR "${dir}" does not exist. Set it to the TYPO3 project folder (the one containing .ddev or vendor/bin/typo3).`);
  }
  return abs;
}

/** True when the CLI uses DDEV but neither the working directory nor QA_PROJECT_DIR is a DDEV project. */
export function ddevProjectMissing(cli: string, cwd = process.cwd()): boolean {
  if (!/(^|\s|\/)ddev\s/.test(cli + " ")) return false;
  const dir = typo3CliCwd() ?? cwd;
  let cur = dir;
  for (let i = 0; i < 20; i++) {
    if (existsSync(resolve(cur, ".ddev", "config.yaml"))) return false;
    const parent = resolve(cur, "..");
    if (parent === cur) break;
    cur = parent;
  }
  return true;
}
