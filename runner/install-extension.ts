import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { detectInstallType, detectTypo3Cli } from "./project.js";
import { fileURLToPath } from "node:url";

export interface InstallExtensionOptions {
  projectDir: string;
  /** Skip ddev/composer/TYPO3 commands and only copy the extension. */
  copyOnly?: boolean;
  log?: (message: string) => void;
}

/** Locate the bundled companion extension (ns_qa_agent) next to the runner. */
export function findCompanionExtension(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [resolve(here, "../../ns_qa_agent"), resolve(here, "../ns_qa_agent"), resolve(process.cwd(), "ns_qa_agent")];
  const found = candidates.find((c) => existsSync(join(c, "composer.json")));
  if (!found) throw new Error("Could not locate the bundled companion extension (ns_qa_agent).");
  return found;
}

const EXCLUDES = new Set([".git", "node_modules", ".DS_Store"]);

function copyDir(src: string, dest: string): void {
  mkdirSync(dest, { recursive: true });
  for (const entry of readdirSync(src)) {
    if (EXCLUDES.has(entry)) continue;
    const s = join(src, entry);
    const d = join(dest, entry);
    if (statSync(s).isDirectory()) copyDir(s, d);
    else cpSync(s, d);
  }
}

function run(cmd: string, args: string[], cwd: string, log: (m: string) => void): void {
  log("$ " + [cmd, ...args].join(" "));
  const res = spawnSync(cmd, args, { cwd, stdio: "inherit", encoding: "utf8" });
  if (res.status !== 0) {
    throw new Error("Command failed (" + (res.status ?? res.error?.message ?? "unknown") + "): " + [cmd, ...args].join(" "));
  }
}

/**
 * Copy the companion extension into <projectDir>/packages/qa_agent and install it with DDEV composer.
 * A composer path repository outside the project is not visible inside the DDEV container, so the
 * extension must live inside the project.
 */
export function installExtension(options: InstallExtensionOptions): { target: string } {
  const log = options.log ?? ((m: string) => console.log(m));
  const projectDir = resolve(options.projectDir);
  // Composer projects without typo3/cms-core in the root composer.json still count as Composer.
  const installType = detectInstallType(projectDir) ?? (existsSync(join(projectDir, "composer.json")) ? "composer" : undefined);
  if (!installType) {
    throw new Error(projectDir + " does not look like a TYPO3 project (no composer.json with typo3/cms-core and no classic typo3conf/ install).");
  }
  if (installType === "classic") {
    return installClassic(projectDir, options, log);
  }
  const source = findCompanionExtension();
  const target = join(projectDir, "packages", "qa_agent");
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  copyDir(source, target);
  log("Copied companion extension to " + target);

  const composerPath = join(projectDir, "composer.json");
  const composer = JSON.parse(readFileSync(composerPath, "utf8")) as { repositories?: unknown };
  const repos = Array.isArray(composer.repositories)
    ? composer.repositories
    : composer.repositories && typeof composer.repositories === "object"
      ? Object.values(composer.repositories as Record<string, unknown>)
      : [];
  const coversPackages = repos.some((r) => {
    const url = (r as { type?: string; url?: string }).url ?? "";
    return (r as { type?: string }).type === "path" && /^(\.\/)?packages\/\*$/.test(url);
  });

  if (options.copyOnly) return { target };

  const useDdev = existsSync(join(projectDir, ".ddev", "config.yaml"));
  if (!coversPackages) {
    run(useDdev ? "ddev" : "composer", [...(useDdev ? ["composer"] : []), "config", "repositories.qa-agent", JSON.stringify({ type: "path", url: "packages/qa_agent", options: { symlink: true } })], projectDir, log);
  } else {
    log("composer.json already has a packages/* path repository.");
  }
  run(useDdev ? "ddev" : "composer", [...(useDdev ? ["composer"] : []), "require", "nitsan/typo3-qa-agent:@dev"], projectDir, log);
  const typo3 = useDdev ? ["ddev", "exec", "vendor/bin/typo3"] : ["vendor/bin/typo3"];
  run(typo3[0], [...typo3.slice(1), "extension:setup", "--extension=qa_agent"], projectDir, log);
  run(typo3[0], [...typo3.slice(1), "cache:flush"], projectDir, log);
  log("Companion extension installed. Set QA_TYPO3_CLI=" + (useDdev ? '"ddev exec vendor/bin/typo3"' : "vendor/bin/typo3") + (useDdev ? " and QA_PROJECT_DIR=" + projectDir : "") + " in .env.");
  return { target };
}

function runCapture(cmd: string, cwd: string): { status: number | null; out: string } {
  const res = spawnSync(cmd, { cwd, shell: true, encoding: "utf8", timeout: 300000 });
  return { status: res.status, out: (res.stdout ?? "") + (res.stderr ?? "") };
}

/**
 * Classic (non-Composer) install: copy the extension to typo3conf/ext/qa_agent,
 * activate it (extension:setup, falling back to extension:activate) and flush caches.
 */
function installClassic(projectDir: string, options: InstallExtensionOptions, log: (m: string) => void): { target: string } {
  const source = findCompanionExtension();
  const target = join(projectDir, "typo3conf", "ext", "qa_agent");
  if (existsSync(target)) rmSync(target, { recursive: true, force: true });
  copyDir(source, target);
  log("Copied companion extension to " + target);
  if (options.copyOnly) return { target };

  const cli = (process.env.QA_TYPO3_CLI ?? "").trim() || detectTypo3Cli(projectDir, "classic");
  if (!cli) throw new Error("Could not find the TYPO3 CLI (typo3/sysext/core/bin/typo3) in " + projectDir);
  let res = runCapture(cli + " extension:setup --extension=qa_agent", projectDir);
  log("$ " + cli + " extension:setup --extension=qa_agent");
  if (res.status !== 0) {
    log(res.out.trim().slice(-500));
    log("$ " + cli + " extension:activate qa_agent");
    res = runCapture(cli + " extension:activate qa_agent", projectDir);
    if (res.status !== 0) {
      throw new Error("Could not activate qa_agent: " + res.out.trim().slice(-500));
    }
  }
  const flush = runCapture(cli + " cache:flush", projectDir);
  if (flush.status !== 0) throw new Error("cache:flush failed: " + flush.out.trim().slice(-500));
  const list = runCapture(cli + " list", projectDir);
  if (!/qa:discover/.test(list.out)) {
    throw new Error("qa_agent was copied but its commands are not available. Check typo3conf/ext/qa_agent and flush the cache.");
  }
  log("Companion extension installed (classic mode). TYPO3 CLI: " + cli);
  return { target };
}
