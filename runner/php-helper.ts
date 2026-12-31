import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { typo3CliCwd } from "./config.js";

/** Locate the bundled standalone PHP helper. */
export function helperSourcePath(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [join(here, "php", "qa-helper.php"), join(here, "..", "php", "qa-helper.php"), join(here, "..", "runner", "php", "qa-helper.php")];
  const found = candidates.find((c) => existsSync(c));
  if (!found) throw new Error("The PHP helper runner/php/qa-helper.php was not found.");
  return found;
}

function shellQuote(arg: string): string {
  if (/^[A-Za-z0-9_\-\.\/:=,@+]+$/.test(arg)) return arg;
  return "'" + arg.replace(/'/g, "'\\''") + "'";
}

/**
 * Turn the configured TYPO3 CLI prefix into a PHP prefix that runs the helper.
 * "ddev exec vendor/bin/typo3" -> "ddev exec php"
 * "vendor/bin/typo3" -> "php"
 * "php typo3/sysext/core/bin/typo3" -> "php"
 * "ssh user@host \"cd /var/www && vendor/bin/typo3\"" -> "ssh user@host \"cd /var/www && php\""
 */
export function phpPrefixFor(cli: string): string {
  const trimmed = cli.trim();
  if (!trimmed) return "";
  const replaced = trimmed.replace(/(^|\s)(\S*\/)?typo3(["']?)\s*$/, (_m, lead: string, _p, q: string) => (/php$/.test(lead.trim()) ? lead : lead + "php") + q).replace(/\s+$/, "");
  if (replaced !== trimmed) return replaced;
  if (/\bphp\b/.test(trimmed)) return trimmed;
  return trimmed + " php";
}

export interface HelperResult {
  status: number;
  stdout: string;
  stderr: string;
}

/**
 * Run the standalone helper inside the TYPO3 project.
 * The helper is copied to <project>/.qa-helper-<random>.php for the call and deleted right after,
 * so it works when the runner lives outside the project (DDEV container, SSH) and classic installs
 * find the project root from the script location. Nothing stays behind.
 */
export function runPhpHelper(cli: string, args: string[], options: { input?: string; cwd?: string } = {}): HelperResult {
  const projectDir = options.cwd ?? typo3CliCwd() ?? process.cwd();
  const name = ".qa-helper-" + randomBytes(6).toString("hex") + ".php";
  const target = join(projectDir, name);
  const prefix = phpPrefixFor(cli);
  if (!prefix) throw new Error("No TYPO3 CLI/PHP access configured (QA_TYPO3_CLI is empty).");
  copyFileSync(helperSourcePath(), target);
  try {
    const command = prefix + " " + shellQuote(name) + " " + args.map(shellQuote).join(" ");
    const res = spawnSync(command, {
      shell: true,
      cwd: projectDir,
      encoding: "utf8",
      input: options.input,
      maxBuffer: 40 * 1024 * 1024,
      timeout: 300000,
      env: process.env,
    });
    return { status: res.status ?? 1, stdout: res.stdout ?? "", stderr: res.stderr ?? (res.error ? res.error.message : "") };
  } finally {
    rmSync(target, { force: true });
  }
}

/** Translate legacy qa:* arguments ("qa:discover", "--json") into helper arguments ("discover", "--json"). */
export function helperArgsFromLegacy(args: string[]): string[] {
  return args.map((a, i) => (i === 0 ? a.replace(/^qa:/, "") : a));
}

/** Run helper and return stdout, throwing on failure like execSync. */
export function runPhpHelperOrThrow(cli: string, legacyArgs: string[], input?: string): string {
  const res = runPhpHelper(cli, helperArgsFromLegacy(legacyArgs), { input });
  if (res.status !== 0 && !res.stdout.includes("{")) {
    const err = new Error("PHP helper failed: " + (res.stderr || res.stdout).trim().slice(0, 800)) as Error & { stdout?: string; stderr?: string };
    err.stdout = res.stdout;
    err.stderr = res.stderr;
    throw err;
  }
  return res.stdout;
}

export function helperAvailable(cli: string): boolean {
  if (!cli.trim()) return false;
  try {
    const res = runPhpHelper(cli, ["ping"]);
    return res.status === 0 && /"ok":\s*true/.test(res.stdout);
  } catch {
    return false;
  }
}

export const projectRootOf = (p: string) => resolve(p);
