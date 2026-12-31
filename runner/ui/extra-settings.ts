import { parseEnvFile, writeEnvValues, envFileFor } from "../setup/settings.js";

/** Extra dashboard settings stored in the same <project>/.qa-agent/.env. */
export const EXTRA_KEYS = {
  maxCases: "QA_MAX_CASES",
  compareMaxPages: "QA_COMPARE_MAX_PAGES",
  recordTables: "QA_RECORD_TABLES",
  role: "QA_ROLE",
  editorUser: "QA_EDITOR_USER",
  editorPassword: "QA_EDITOR_PASSWORD",
  a11y: "QA_A11Y",
  visualTolerance: "QA_VISUAL_TOLERANCE",
  codePath: "QA_CODE_PATH",
  clientName: "QA_CLIENT_NAME",
  clientLanguage: "QA_CLIENT_LANGUAGE",
  aiProvider: "QA_AI_PROVIDER",
  xaiApiKey: "XAI_API_KEY",
  cursorApiKey: "CURSOR_API_KEY",
  keepUser: "QA_KEEP_USER",
  oldProject: "QA_OLD_PROJECT_DIR",
  newProject: "QA_NEW_PROJECT_DIR",
} as const;

export type ExtraSettings = Record<keyof typeof EXTRA_KEYS, string>;

export function loadExtraSettings(projectDir: string): ExtraSettings & { editorPasswordSet: boolean; xaiApiKeySet: boolean; cursorApiKeySet: boolean } {
  const env = parseEnvFile(envFileFor(projectDir));
  const out = {} as ExtraSettings;
  for (const [k, envKey] of Object.entries(EXTRA_KEYS)) out[k as keyof typeof EXTRA_KEYS] = env[envKey] ?? "";
  const editorPasswordSet = Boolean(out.editorPassword);
  const xaiApiKeySet = Boolean(out.xaiApiKey);
  const cursorApiKeySet = Boolean(out.cursorApiKey);
  out.editorPassword = "";
  out.xaiApiKey = "";
  out.cursorApiKey = "";
  if (!out.a11y) out.a11y = "warn";
  if (!out.role) out.role = "admin";
  if (!out.aiProvider) out.aiProvider = "rules";
  if (!out.clientLanguage) out.clientLanguage = "en";
  return { ...out, editorPasswordSet, xaiApiKeySet, cursorApiKeySet };
}

export function saveExtraSettings(projectDir: string, body: Record<string, unknown>): void {
  const values: Record<string, string> = {};
  for (const [k, envKey] of Object.entries(EXTRA_KEYS)) {
    const v = body[k];
    if (typeof v !== "string") continue;
    // Empty secret fields keep the stored secret.
    if ((k === "editorPassword" || k === "xaiApiKey" || k === "cursorApiKey") && v === "") continue;
    values[envKey] = v.trim();
  }
  if (Object.keys(values).length > 0) writeEnvValues(envFileFor(projectDir), values);
}
