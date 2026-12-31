#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve, join } from "node:path";
import { existsSync } from "node:fs";
import { homedir } from "node:os";

// Trust the local mkcert CA (used by DDEV) so local https URLs like *.ddev.site work.
function findMkcertRoot() {
  const candidates = [];
  if (process.env.CAROOT) candidates.push(process.env.CAROOT);
  try {
    const out = spawnSync("mkcert", ["-CAROOT"], { encoding: "utf8" });
    if (out.status === 0 && out.stdout.trim()) candidates.push(out.stdout.trim());
  } catch {}
  candidates.push(
    join(homedir(), "Library/Application Support/mkcert"),
    join(homedir(), ".local/share/mkcert"),
    process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, "mkcert") : "",
  );
  for (const dir of candidates) {
    if (dir && existsSync(join(dir, "rootCA.pem"))) return join(dir, "rootCA.pem");
  }
  return "";
}

const here = dirname(fileURLToPath(import.meta.url));
const cliPath = resolve(here, "../runner/cli.ts");
const tsxBin = resolve(here, "../node_modules/.bin/tsx");

const env = { ...process.env };
if (!env.NODE_EXTRA_CA_CERTS) {
  const ca = findMkcertRoot();
  if (ca) env.NODE_EXTRA_CA_CERTS = ca;
}

const result = spawnSync(tsxBin, [cliPath, ...process.argv.slice(2)], {
  stdio: "inherit",
  env,
});

process.exit(result.status ?? 1);
