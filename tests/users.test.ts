import test from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import dotenv from "dotenv";
import { loadConfig } from "../runner/config.js";
import {
  applyEditorCredentials,
  callUserCommand,
  ensureBackendUser,
  generatePassword,
  mergeEnv,
  parseRole,
  writeEnvCredentials,
  type EnsureUserDeps,
} from "../runner/qa/user.js";

async function fixture(fn: (f: {
  dir: string;
  envPath: string;
  logs: string[];
  calls: { username: string; role: string; password: string; reset: boolean }[];
  deps: EnsureUserDeps;
}) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "qa-user-"));
  const envPath = join(dir, ".env");
  const saved = { ...process.env };
  const logs: string[] = [];
  const calls: { username: string; role: string; password: string; reset: boolean }[] = [];
  let stored = "";
  const deps: EnsureUserDeps = {
    checkLogin: async (_cfg, user, password) =>
      user && password && password === stored ? { status: "ok" } : { status: "failed", reason: "invalid credentials" },
    provision: (_cli, username, role, password, reset = false) => {
      calls.push({ username, role, password, reset });
      stored = password;
      return { ok: true, status: "created" };
    },
    confirm: async () => false,
    log: (m) => { logs.push(m); },
  };
  try {
    process.env.QA_BE_USER = "qa_bot";
    process.env.QA_BE_PASSWORD = "change-me";
    delete process.env.QA_EDITOR_USER;
    delete process.env.QA_EDITOR_PASSWORD;
    await fn({ dir, envPath, logs, calls, deps });
  } finally {
    for (const key of Object.keys(process.env)) {
      if (!(key in saved)) delete process.env[key];
    }
    Object.assign(process.env, saved);
    rmSync(dir, { recursive: true, force: true });
  }
}

const config = (overrides = {}) => loadConfig({
  baseUrl: "http://127.0.0.1:8114",
  beUser: "qa_bot",
  bePassword: "change-me",
  typo3Cli: "vendor/bin/typo3",
  allowedHosts: ["127.0.0.1"],
  dryRun: false,
  ...overrides,
});

test("generatePassword creates distinct strong passwords", () => {
  const a = generatePassword();
  const b = generatePassword();
  assert.notEqual(a, b);
  assert.ok(a.length >= 32);
  assert.match(a, /[A-Z]/);
  assert.match(a, /[a-z]/);
  assert.match(a, /[0-9]/);
  assert.match(a, /[^A-Za-z0-9]/);
});

test("parseRole accepts admin and editor only", () => {
  assert.equal(parseRole(undefined), "admin");
  assert.equal(parseRole("admin"), "admin");
  assert.equal(parseRole("editor"), "editor");
  assert.throws(() => parseRole("root"), /Invalid role/);
});

test("mergeEnv preserves other values, comments and line endings", () => {
  const original = "# keep\r\nQA_BASE_URL=http://localhost\r\nexport QA_BE_USER=admin\r\n# QA_BE_PASSWORD=comment\r\nOTHER=\"a=b\"\r\nQA_BE_USER=duplicate\r\n";
  const merged = mergeEnv(original, { QA_BE_USER: "qa_bot", QA_BE_PASSWORD: "Qa9!abc" });
  assert.equal(merged, "# keep\r\nQA_BASE_URL=http://localhost\r\nQA_BE_USER=qa_bot\r\n# QA_BE_PASSWORD=comment\r\nOTHER=\"a=b\"\r\nQA_BE_PASSWORD=Qa9!abc\r\n");
  assert.equal(mergeEnv("", { QA_BE_USER: "qa_bot" }), "QA_BE_USER=qa_bot\n");
  assert.equal(mergeEnv("A=1", { QA_BE_USER: "qa_bot" }), "A=1\nQA_BE_USER=qa_bot\n");
  assert.throws(() => mergeEnv("", { QA_BE_PASSWORD: "x" + String.fromCharCode(10) + "INJECTED=1" }));
});

test("ensureBackendUser creates admin, saves credentials and is idempotent", async () => {
  await fixture(async ({ envPath, logs, calls, deps }) => {
    writeFileSync(envPath, "# local\nQA_BASE_URL=http://127.0.0.1:8114\nQA_BE_USER=admin\nOTHER=keep\n");
    const cfg = config({ beUser: "admin" });
    assert.equal(await ensureBackendUser(cfg, { create: true, envPath, deps }), true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].username, "qa_bot");
    const before = readFileSync(envPath, "utf8");
    const parsed = dotenv.parse(before);
    assert.equal(parsed.QA_BE_USER, "qa_bot");
    assert.equal(parsed.QA_BE_PASSWORD, calls[0].password);
    assert.equal(parsed.OTHER, "keep");
    assert.ok(before.startsWith("# local\n"));
    assert.equal(statSync(envPath).mode & 0o777, 0o600);
    assert.equal(cfg.bePassword, calls[0].password);

    assert.equal(await ensureBackendUser(cfg, { create: true, envPath, deps }), true);
    assert.equal(calls.length, 1);
    assert.equal(readFileSync(envPath, "utf8"), before);
    assert.ok(!logs.join("\n").includes(calls[0].password));
  });
});

test("editor role stores separate credentials", async () => {
  await fixture(async ({ envPath, calls, deps }) => {
    writeFileSync(envPath, "QA_BE_USER=admin\nQA_BE_PASSWORD=original\n");
    const cfg = config({ beUser: "admin", bePassword: "original" });
    assert.equal(await ensureBackendUser(cfg, { role: "editor", create: true, envPath, deps }), true);
    assert.equal(calls[0].username, "qa_editor");
    assert.equal(calls[0].role, "editor");
    const parsed = dotenv.parse(readFileSync(envPath, "utf8"));
    assert.equal(parsed.QA_BE_USER, "admin");
    assert.equal(parsed.QA_BE_PASSWORD, "original");
    assert.equal(parsed.QA_EDITOR_USER, "qa_editor");
    assert.equal(cfg.beUser, "admin");
    applyEditorCredentials(cfg);
    assert.equal(cfg.beUser, "qa_editor");
    assert.equal(cfg.bePassword, calls[0].password);
  });
});

test("interactive creation asks before creating a user", async () => {
  await fixture(async ({ envPath, calls, deps, logs }) => {
    assert.equal(await ensureBackendUser(config(), { envPath, deps }), false);
    assert.equal(calls.length, 0);
    assert.match(logs.join("\n"), /doctor --create-user/);
    deps.confirm = async () => true;
    assert.equal(await ensureBackendUser(config(), { envPath, deps }), true);
    assert.equal(calls.length, 1);
  });
});

test("missing CLI prints manual steps without creating a user", async () => {
  await fixture(async ({ envPath, calls, deps, logs }) => {
    assert.equal(await ensureBackendUser(config({ typo3Cli: "" }), { create: true, envPath, deps }), false);
    assert.equal(calls.length, 0);
    assert.match(logs.join("\n"), /Backend Users/);
    assert.match(logs.join("\n"), /QA_BE_PASSWORD/);
  });
});

test("disallowed hosts, dry runs and unreachable sites never create users", async () => {
  await fixture(async ({ envPath, calls, deps }) => {
    assert.equal(await ensureBackendUser(config({ baseUrl: "https://live.example.com" }), { create: true, envPath, deps }), false);
    assert.equal(await ensureBackendUser(config({ dryRun: true }), { create: true, envPath, deps }), false);
    deps.checkLogin = async () => ({ status: "unreachable", reason: "offline" });
    assert.equal(await ensureBackendUser(config(), { create: true, envPath, deps }), false);
    assert.equal(calls.length, 0);
  });
});

test("existing user with unknown password is not overwritten", async () => {
  await fixture(async ({ envPath, deps, logs }) => {
    writeEnvCredentials(envPath, { QA_BE_USER: "qa_bot", QA_BE_PASSWORD: "old" });
    const before = readFileSync(envPath, "utf8");
    deps.provision = () => ({ ok: true, status: "exists" });
    assert.equal(await ensureBackendUser(config(), { create: true, envPath, deps }), false);
    assert.equal(readFileSync(envPath, "utf8"), before);
    assert.match(logs.join("\n"), /--reset-password/);

    deps.provision = (_cli, _u, _r, password) => ({ ok: false, error: "failure " + password });
    assert.equal(await ensureBackendUser(config(), { create: true, envPath, deps }), false);
    assert.match(logs.join("\n"), /\[REDACTED\]/);
  });
});

test("callUserCommand sends password only through stdin and redacts output", async () => {
  await fixture(async ({ dir }) => {
    const fakeFile = join(dir, "fake-typo3");
    const script = fakeFile;
    const body = [
      "#!/usr/bin/env node",
      'const fs = require("fs");',
      'const input = fs.readFileSync(0, "utf8").trim();',
      "fs.writeFileSync(__dirname + '/args.json', JSON.stringify({ args: process.argv.slice(2), received: input.length }));",
      'console.log(JSON.stringify({ ok: false, error: "echo " + input }));',
      "process.exit(1);",
      "",
    ].join(String.fromCharCode(10));
    writeFileSync(fakeFile, body);
    chmodSync(fakeFile, 0o700);
    const password = generatePassword();
    const oldPath = process.env.PATH;
    process.env.PATH = "/tmp/fakepath:" + oldPath;
    process.env.QA_FAKE_ARGS = join(dir, "args.json");
    let res;
    try {
      res = callUserCommand(script, "qa_editor", "editor", password);
    } finally {
      process.env.PATH = oldPath;
    }
    const recorded = JSON.parse(readFileSync(join(dir, "args.json"), "utf8"));
    assert.deepEqual(recorded.args.filter((a: string) => a !== "php" && !a.startsWith(".qa-helper-")), ["user", "--username=qa_editor", "--role=editor", "--password-stdin"]);
    assert.ok(!recorded.args.some((a: string) => a.includes(password)), "password must not be on the command line");
    assert.equal(recorded.received, password.length);
    assert.equal(res.ok, false);
    assert.ok(!(res.error ?? "").includes(password));
    assert.throws(() => callUserCommand(script, "qa;bad", "admin", password), /Invalid/);
  });
});

test("Production guard is present in companion qa:user command", () => {
  const php = readFileSync(new URL("../ns_qa_agent/Classes/Command/UserCommand.php", import.meta.url), "utf8");
  assert.match(php, /Environment::getContext\(\)->isProduction\(\)/);
  const services = readFileSync(new URL("../ns_qa_agent/Configuration/Services.yaml", import.meta.url), "utf8");
  assert.match(services, /command: 'qa:user'/);
});
