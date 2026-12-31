import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

function root(): string {
  let dir = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 4; i++) {
    if (existsSync(join(dir, "VERSION"))) return dir;
    dir = dirname(dir);
  }
  return process.cwd();
}

export function runnerVersion(): { version: string; commit: string } {
  const base = root();
  let version = "unknown";
  try {
    version = readFileSync(join(base, "VERSION"), "utf8").trim();
  } catch {}
  let commit = "unknown";
  try {
    commit = execFileSync("git", ["-C", base, "rev-parse", "--short", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const dirty = execFileSync("git", ["-C", base, "status", "--porcelain"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    if (dirty) commit += "+local";
  } catch {}
  return { version, commit };
}

export function runnerVersionLabel(): string {
  const v = runnerVersion();
  return "TYPO3 QA Agent " + v.version + " (commit " + v.commit + ")";
}
