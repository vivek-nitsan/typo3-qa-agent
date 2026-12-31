import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export type InstallType = "composer" | "classic";

export interface ProjectInfo {
  projectDir: string;
  installType: InstallType;
  ddev: boolean;
  typo3Cli: string;
  typo3Version: string;
  majorVersion?: number;
  url: string;
}

function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

function readText(p: string): string {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return "";
  }
}

/** Composer install: composer.json requires typo3/cms-core, or vendor/typo3/cms-core exists. */
export function isComposerTypo3(dir: string): boolean {
  const composer = join(dir, "composer.json");
  if (existsSync(composer)) {
    try {
      const json = JSON.parse(readFileSync(composer, "utf8")) as { require?: Record<string, string>; name?: string };
      if (json.require && "typo3/cms-core" in json.require) return true;
    } catch {
      // ignore broken composer.json
    }
  }
  return isDir(join(dir, "vendor", "typo3", "cms-core"));
}

/**
 * Classic (non-Composer) install: typo3conf/ plus the core sources
 * (typo3/sysext or a typo3_src folder/symlink), and no composer cms-core.
 */
export function isClassicTypo3(dir: string): boolean {
  if (isComposerTypo3(dir)) return false;
  const hasConf = isDir(join(dir, "typo3conf"));
  const hasCore =
    isDir(join(dir, "typo3", "sysext")) ||
    existsSync(join(dir, "typo3_src")) ||
    isDir(join(dir, "typo3_src", "typo3", "sysext"));
  const hasSettings =
    existsSync(join(dir, "typo3conf", "LocalConfiguration.php")) ||
    existsSync(join(dir, "typo3conf", "system", "settings.php")) ||
    existsSync(join(dir, "typo3conf", "PackageStates.php")) ||
    isDir(join(dir, "typo3conf", "ext"));
  return hasConf && hasCore && hasSettings;
}

export function detectInstallType(dir: string): InstallType | undefined {
  if (isComposerTypo3(dir)) return "composer";
  if (isClassicTypo3(dir)) return "classic";
  return undefined;
}

/** Walk up from start (and check QA_PROJECT_DIR) to find a Composer or classic TYPO3 project. */
export function findProjectDir(start = process.cwd(), envProjectDir = process.env.QA_PROJECT_DIR ?? ""): string | undefined {
  let cur = resolve(start);
  for (let i = 0; i < 30; i++) {
    if (detectInstallType(cur)) return cur;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  const env = envProjectDir.trim();
  if (env && existsSync(env) && detectInstallType(resolve(env))) return resolve(env);
  return undefined;
}

export function isDdevProject(dir: string): boolean {
  return existsSync(join(dir, ".ddev", "config.yaml"));
}

function commandExists(name: string): boolean {
  return spawnSync("which", [name], { encoding: "utf8" }).status === 0;
}

/** Suggested TYPO3 CLI command for the project (empty when no CLI is available). */
export function detectTypo3Cli(dir: string, installType = detectInstallType(dir)): string {
  const ddev = isDdevProject(dir) && commandExists("ddev");
  if (installType === "classic") {
    const bin = existsSync(join(dir, "typo3", "sysext", "core", "bin", "typo3"))
      ? "typo3/sysext/core/bin/typo3"
      : existsSync(join(dir, "typo3_src", "typo3", "sysext", "core", "bin", "typo3"))
        ? "typo3_src/typo3/sysext/core/bin/typo3"
        : "";
    if (!bin) return "";
    return ddev ? `ddev exec ${bin}` : `php ${bin}`;
  }
  if (ddev) return "ddev exec vendor/bin/typo3";
  if (existsSync(join(dir, "vendor", "bin", "typo3"))) return "vendor/bin/typo3";
  return "";
}

/** TYPO3 version string from the core version class (composer or classic layout). */
export function detectTypo3Version(dir: string): string {
  const candidates = [
    join(dir, "vendor", "typo3", "cms-core", "Classes", "Information", "Typo3Version.php"),
    join(dir, "typo3", "sysext", "core", "Classes", "Information", "Typo3Version.php"),
    join(dir, "typo3_src", "typo3", "sysext", "core", "Classes", "Information", "Typo3Version.php"),
  ];
  for (const file of candidates) {
    const text = readText(file);
    const m = text.match(/VERSION\s*=\s*'([^']+)'/);
    if (m) return m[1];
  }
  const lock = readText(join(dir, "composer.lock"));
  const m = lock.match(/"name":\s*"typo3\/cms-core",\s*"version":\s*"v?([^"]+)"/);
  return m ? m[1] : "";
}

function ddevUrl(dir: string): string {
  if (!commandExists("ddev")) return "";
  const res = spawnSync("ddev", ["describe", "-j"], { cwd: dir, encoding: "utf8", timeout: 30000 });
  if (res.status !== 0 || !res.stdout) return "";
  try {
    const text = res.stdout.slice(res.stdout.indexOf("{"));
    const json = JSON.parse(text) as { raw?: { primary_url?: string; urls?: string[] }; primary_url?: string; urls?: string[] };
    const r = json.raw ?? json;
    return String(r.primary_url || (r.urls && r.urls[0]) || "");
  } catch {
    return "";
  }
}

/** Site URL from DDEV, otherwise from the first site configuration base. */
export function detectSiteUrl(dir: string): string {
  if (isDdevProject(dir)) {
    const url = ddevUrl(dir);
    if (url) return url.replace(/\/+$/, "");
  }
  for (const base of [join(dir, "config", "sites"), join(dir, "typo3conf", "sites")]) {
    if (!isDir(base)) continue;
    for (const site of readdirSync(base).sort()) {
      const text = readText(join(base, site, "config.yaml"));
      const m = text.match(/^base:\s*['"]?(https?:\/\/[^'"\s]+)/m);
      if (m) return m[1].replace(/\/+$/, "");
    }
  }
  return "";
}

export function inspectProject(dir: string): ProjectInfo | undefined {
  const installType = detectInstallType(dir);
  if (!installType) return undefined;
  const typo3Version = detectTypo3Version(dir);
  const major = Number(typo3Version.split(".")[0]);
  return {
    projectDir: resolve(dir),
    installType,
    ddev: isDdevProject(dir),
    typo3Cli: detectTypo3Cli(dir, installType),
    typo3Version,
    majorVersion: Number.isFinite(major) && major > 0 ? major : undefined,
    url: detectSiteUrl(dir),
  };
}
