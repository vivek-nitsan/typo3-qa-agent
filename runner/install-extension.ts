import { spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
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
  if (!existsSync(join(projectDir, "composer.json"))) {
    throw new Error(projectDir + " does not look like a TYPO3 project (no composer.json).");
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
