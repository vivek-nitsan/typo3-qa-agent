import { runPhpHelper } from "../php-helper.js";
import { newQaContext, qaFetch } from "../http-auth.js";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { chromium } from "playwright";
import { getAdapterForVersion } from "../adapters/index.js";
import { assertWriteAllowed, isHostAllowed, QaConfig, redactSecrets, selectedEnvFile, typo3CliCwd } from "../config.js";

export type QaRole = "admin" | "editor";

export type LoginCheck =
  | { status: "ok" }
  | { status: "failed"; reason: string }
  | { status: "unreachable"; reason: string };

export function parseRole(value: unknown): QaRole {
  const role = value === undefined || value === null || value === "" ? "admin" : String(value);
  if (role !== "admin" && role !== "editor") {
    throw new Error(`Invalid role "${role}". Use --role admin or --role editor.`);
  }
  return role;
}

export function credentialKeys(role: QaRole): { user: string; password: string } {
  return role === "editor"
    ? { user: "QA_EDITOR_USER", password: "QA_EDITOR_PASSWORD" }
    : { user: "QA_BE_USER", password: "QA_BE_PASSWORD" };
}

export function generatePassword(): string {
  // Hex plus a fixed prefix guarantees upper/lower case, digits and a symbol, and is safe in .env files.
  return `Qa9!${randomBytes(24).toString("hex")}`;
}

export function mergeEnv(content: string, values: Record<string, string>): string {
  const eol = content.includes("\r\n") ? "\r\n" : "\n";
  const lines = content.length > 0 ? content.split(/\r?\n/) : [];
  for (const [key, value] of Object.entries(values)) {
    if (!/^[A-Za-z0-9_!.,@:+/-]*$/.test(value)) {
      throw new Error(`Refusing to write an unsupported value for ${key} to .env.`);
    }
    const re = new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`);
    let replaced = false;
    for (let i = 0; i < lines.length; i++) {
      if (re.test(lines[i])) {
        if (!replaced) {
          lines[i] = `${key}=${value}`;
          replaced = true;
        } else {
          lines.splice(i, 1);
          i--;
        }
      }
    }
    if (!replaced) {
      if (lines.length > 0 && lines[lines.length - 1] === "") {
        lines.splice(lines.length - 1, 0, `${key}=${value}`);
      } else {
        lines.push(`${key}=${value}`);
      }
    }
  }
  let out = lines.join(eol);
  if (out.length > 0 && !out.endsWith(eol)) out += eol;
  return out;
}

export function writeEnvCredentials(path: string, values: Record<string, string>): void {
  const current = existsSync(path) ? readFileSync(path, "utf8") : "";
  writeFileSync(path, mergeEnv(current, values), { encoding: "utf8", mode: 0o600 });
  chmodSync(path, 0o600);
}

export function applyEditorCredentials(config: QaConfig): void {
  config.beUser = process.env.QA_EDITOR_USER ?? "";
  config.bePassword = process.env.QA_EDITOR_PASSWORD ?? "";
}

export async function checkBackendLogin(config: QaConfig, user: string, password: string): Promise<LoginCheck> {
  if (!user || !password) {
    return { status: "failed", reason: "username or password is not configured" };
  }
  try {
    await qaFetch(`${config.baseUrl}/typo3`, { redirect: "manual", signal: AbortSignal.timeout(10000) });
  } catch (err) {
    // DDEV may use a local certificate that Node does not trust; the browser check can still proceed.
    if (!isLocalDdev(config.baseUrl)) {
      return { status: "unreachable", reason: `cannot reach ${config.baseUrl}/typo3 (${err instanceof Error ? err.message : String(err)})` };
    }
  }
  const browser = await chromium.launch({ headless: true });
  try {
    const context = await newQaContext(browser, { ignoreHTTPSErrors: isLocalDdev(config.baseUrl) });
    const page = await context.newPage();
    try {
      await getAdapterForVersion(14).login(page, config.baseUrl, user, password);
      return { status: "ok" };
    } catch (err) {
      const msg = redactSecrets(err instanceof Error ? err.message : String(err), [password]);
      return { status: "failed", reason: msg.split("\n")[0] };
    }
  } finally {
    await browser.close();
  }
}

function isLocalDdev(url: string): boolean {
  try {
    return new URL(url).hostname.endsWith(".ddev.site");
  } catch {
    return false;
  }
}

export interface ProvisionResult {
  ok: boolean;
  status?: string;
  error?: string;
  warning?: string;
  role?: string;
  uid?: number;
  groupUid?: number;
}

export function callUserCommand(
  cli: string,
  username: string,
  role: QaRole,
  password: string,
  reset = false,
): ProvisionResult {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,49}$/.test(username)) {
    throw new Error("Invalid QA backend username.");
  }
  // The password travels only through stdin. Never put it in the command line.
  const helperArgs = ["user", `--username=${username}`, `--role=${role}`, "--password-stdin", ...(reset ? ["--reset-password"] : [])];
  const proc = (() => {
    try {
      const r = runPhpHelper(cli, helperArgs, { input: password + "\n" });
      return { status: r.status, stdout: r.stdout, stderr: r.stderr, error: undefined as Error | undefined };
    } catch (e) {
      return { status: 1, stdout: "", stderr: (e as Error).message, error: e as Error };
    }
  })();
  const stdout = redactSecrets(proc.stdout ?? "", [password]);
  const stderr = redactSecrets(proc.stderr ?? "", [password]);
  let parsed: ProvisionResult | undefined;
  const start = stdout.indexOf("{");
  const end = stdout.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try {
      parsed = JSON.parse(stdout.slice(start, end + 1)) as ProvisionResult;
    } catch {
      // handled below
    }
  }
  if (proc.status === 0 && parsed?.ok) return parsed;
  return {
    ok: false,
    error: parsed?.error || stderr.trim() || (proc.error ? redactSecrets(proc.error.message, [password]) : "") || stdout.trim() || "qa:user command failed",
  };
}

function manualSteps(role: QaRole, username: string): string {
  const keys = credentialKeys(role);
  return [
    "Create the QA backend user manually:",
    "  1. In the TYPO3 backend, open System > Backend Users and create a new user (for example " + username + ").",
    role === "admin"
      ? "     Enable Admin for the QA admin user."
      : "     Create a non-admin user and assign it to an editor group with access to the pages, content elements and record tables to test.",
    "     On a server with the companion extension you can also run: TYPO3_CONTEXT=Development vendor/bin/typo3 qa:user --username=" + username + " --role=" + role + " --generate",
    `  2. Set ${keys.user} and ${keys.password} in .env (or in your CI/cloud secrets).`,
    "  3. Run npx qa-agent doctor again.",
  ].join("\n");
}

async function askToCreate(username: string, role: QaRole): Promise<boolean> {
  if (!process.stdin.isTTY || !process.stdout.isTTY) return false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`Create QA backend user "${username}" (${role}) and save credentials to .env? [y/N] `);
    return /^y(es)?$/i.test(answer.trim());
  } finally {
    rl.close();
  }
}

export interface EnsureUserDeps {
  checkLogin: typeof checkBackendLogin;
  provision: typeof callUserCommand;
  confirm: (username: string, role: QaRole) => Promise<boolean>;
  log: (message: string) => void;
}

export interface EnsureUserOptions {
  role?: QaRole;
  create?: boolean;
  resetPassword?: boolean;
  username?: string;
  envPath?: string;
  interactive?: boolean;
  deps?: Partial<EnsureUserDeps>;
}

/** Verify the configured backend login and, when allowed and requested, create a dedicated QA user. */
export async function ensureBackendUser(config: QaConfig, options: EnsureUserOptions = {}): Promise<boolean> {
  const role = parseRole(options.role);
  const deps: EnsureUserDeps = {
    checkLogin: checkBackendLogin,
    provision: callUserCommand,
    confirm: askToCreate,
    log: (m) => console.log(m),
    ...options.deps,
  };
  const keys = credentialKeys(role);
  const currentUser = role === "editor" ? (process.env.QA_EDITOR_USER ?? "") : config.beUser;
  const currentPassword = role === "editor" ? (process.env.QA_EDITOR_PASSWORD ?? "") : config.bePassword;
  const label = role === "editor" ? "Editor login" : "Backend login";

  const check = await deps.checkLogin(config, currentUser, currentPassword);
  if (check.status === "ok") {
    deps.log(`${label}: ${currentUser} can log in ✓`);
    return true;
  }
  deps.log(`${label}: ${currentUser ? `user "${currentUser}" ` : ""}cannot log in — ${check.reason}`);
  if (check.status === "unreachable") {
    deps.log("Fix the site URL or start the site, then try again. No user was created.");
    return false;
  }

  const defaultName = role === "editor" ? "qa_editor" : "qa_bot";
  // Never take over an existing personal or admin account: only reuse a dedicated qa_* name.
  const username =
    options.username ||
    (currentUser && /^qa[a-z0-9_.-]*$/i.test(currentUser) ? currentUser : defaultName);

  if (!config.typo3Cli) {
    deps.log("No TYPO3 CLI is configured, so the user cannot be created automatically.\n" + manualSteps(role, username));
    return false;
  }
  if (!isHostAllowed(config.baseUrl, config.allowedHosts)) {
    deps.log(`SAFETY BLOCK: ${config.baseUrl} is not in QA_ALLOWED_HOSTS. No user was created.\n` + manualSteps(role, username));
    return false;
  }
  if (config.dryRun) {
    deps.log("Dry run: no user was created.");
    return false;
  }

  const flag = role === "editor" ? " --role editor" : "";
  const create = options.create || (options.interactive !== false && (await deps.confirm(username, role)));
  if (!create) {
    deps.log(`Run 'npx qa-agent doctor --create-user${flag}' to create QA user "${username}" automatically, or set ${keys.user} and ${keys.password}.`);
    return false;
  }

  assertWriteAllowed({ url: config.baseUrl, allowedHosts: config.allowedHosts });
  const password = generatePassword();
  const res = deps.provision(config.typo3Cli, username, role, password, Boolean(options.resetPassword));
  if (!res.ok) {
    deps.log(`Could not create QA user "${username}": ${redactSecrets(res.error ?? "unknown error", [password])}`);
    return false;
  }
  if (res.status === "exists") {
    deps.log(
      `QA user "${username}" already exists, but the configured password does not work. Its password was not changed.\n` +
        `Set ${keys.user} and ${keys.password} to the correct credentials, or for a user created by qa:user run:` +
        `\n  npx qa-agent doctor --create-user --reset-password${flag}`,
    );
    return false;
  }

  if (res.status === "created" || res.status === "password-reset") {
    recordCreatedQaUser(res.uid, username, role, res.groupUid);
  }
  const envPath = resolve(options.envPath ?? selectedEnvFile() ?? ".env");
  writeEnvCredentials(envPath, { [keys.user]: username, [keys.password]: password });
  process.env[keys.user] = username;
  process.env[keys.password] = password;
  if (role === "admin") {
    config.beUser = username;
    config.bePassword = password;
  }
  deps.log(`${res.status === "password-reset" ? "Reset password for" : "Created"} QA user "${username}" (${role}). Credentials saved to ${envPath}.`);

  const verify = await deps.checkLogin(config, username, password);
  if (verify.status !== "ok") {
    deps.log(`${label}: verification failed — ${verify.reason}`);
    return false;
  }
  deps.log(`${label}: ${username} can log in ✓`);
  return true;
}

/** Users created by the QA agent, listed in <project>/.qa-agent/created-users.json and copied into each run manifest. */
export function createdUsersFile(): string {
  const env = selectedEnvFile();
  const dir = env ? dirname(resolve(env)) : resolve(process.env.QA_PROJECT_DIR ?? process.cwd(), ".qa-agent");
  return join(dir, "created-users.json");
}

export function readCreatedQaUsers(): { uid?: number; username: string; role: string; groupUid?: number }[] {
  const file = createdUsersFile();
  if (!existsSync(file)) return [];
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

function recordCreatedQaUser(uid: number | undefined, username: string, role: string, groupUid?: number): void {
  const list = readCreatedQaUsers().filter((u) => u.username !== username);
  list.push({ uid, username, role, ...(groupUid ? { groupUid } : {}) });
  const file = createdUsersFile();
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(list, null, 2), "utf8");
}
