import dotenv from "dotenv";
import { resolve } from "node:path";

dotenv.config();

export type AiProviderMode = "auto" | "grok" | "cursor" | "rules";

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
  headless: boolean;
  outputDir: string;
  dryRun: boolean;
}

const DEFAULT_ALLOWED_HOSTS = ["localhost", "127.0.0.1", "::1", "*.ddev.site", "*.local"];

export function loadConfig(overrides: Partial<QaConfig> = {}): QaConfig {
  const rawAllowed = (process.env.QA_ALLOWED_HOSTS ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);

  const allowedHosts = Array.from(new Set([...DEFAULT_ALLOWED_HOSTS, ...rawAllowed]));

  const providerRaw = (overrides.aiProvider ?? process.env.QA_AI_PROVIDER ?? "auto").toLowerCase();
  const aiProvider: AiProviderMode =
    providerRaw === "grok" || providerRaw === "cursor" || providerRaw === "rules" || providerRaw === "auto"
      ? providerRaw
      : "auto";

  const xaiApiKey = overrides.xaiApiKey ?? process.env.XAI_API_KEY ?? "";
  const aiApiKey = overrides.aiApiKey ?? process.env.QA_AI_API_KEY ?? xaiApiKey;
  const aiBaseUrl = (overrides.aiBaseUrl ?? process.env.QA_AI_BASE_URL ?? "https://api.x.ai/v1").replace(/\/+$/, "");
  const aiModel = overrides.aiModel ?? process.env.QA_AI_MODEL ?? "grok-4.7";

  return {
    baseUrl: (overrides.baseUrl ?? process.env.QA_BASE_URL ?? "http://127.0.0.1:8114").replace(/\/+$/, ""),
    beUser: overrides.beUser ?? process.env.QA_BE_USER ?? "",
    bePassword: overrides.bePassword ?? process.env.QA_BE_PASSWORD ?? "",
    typo3Cli: overrides.typo3Cli ?? process.env.QA_TYPO3_CLI ?? "",
    allowedHosts,
    aiProvider,
    xaiApiKey,
    aiBaseUrl,
    aiApiKey,
    aiModel,
    cursorCliBin: overrides.cursorCliBin ?? process.env.QA_CURSOR_CLI_BIN ?? "cursor-agent",
    headless: overrides.headless ?? (process.env.QA_HEADLESS ?? "true").toLowerCase() !== "false",
    outputDir: resolve(overrides.outputDir ?? process.env.QA_OUTPUT_DIR ?? "qa-reports"),
    dryRun: overrides.dryRun ?? (process.env.QA_DRY_RUN ?? "false").toLowerCase() === "true",
  };
}

/**
 * Checks whether a target URL hostname matches the configured allowlist patterns.
 * Supports exact hosts and leading wildcard subdomains like "*.ddev.site".
 */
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
      const suffix = pattern.slice(1); // ".ddev.site"
      if (hostname.endsWith(suffix) && hostname.length > suffix.length) {
        return true;
      }
    } else if (hostname === pattern) {
      return true;
    }
  }
  return false;
}

/**
 * Safety gate invoked before any write operation (run, fixture, cleanup).
 * Refuses if host is not allowlisted OR TYPO3 context is Production.
 */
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

/**
 * Redacts known secrets/passwords from any log or report string.
 */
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
