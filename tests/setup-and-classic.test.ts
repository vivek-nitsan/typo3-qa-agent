import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { detectInstallType, detectTypo3Cli, findProjectDir } from "../runner/project.js";
import { basicAuthHeaders, credentialForUrl, loadHttpCredentials } from "../runner/http-auth.js";
import {
  envFileFor,
  loadSetupSettings,
  parseEnvFile,
  publicSettings,
  saveSetupSettings,
  settingsToEnv,
  validateSettings,
} from "../runner/setup/settings.js";
import { applyFlags } from "../runner/setup/command.js";
import { startSetupServer, tokenMatches } from "../runner/setup/server.js";

function tmp(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

test("detects Composer and classic TYPO3 projects", () => {
  const composer = tmp("qa-composer-");
  const classic = tmp("qa-classic-");
  const other = tmp("qa-other-");
  try {
    writeFileSync(join(composer, "composer.json"), JSON.stringify({ require: { "typo3/cms-core": "^14.0" } }));
    mkdirSync(join(composer, "typo3conf"));
    assert.equal(detectInstallType(composer), "composer");

    mkdirSync(join(classic, "typo3conf", "ext"), { recursive: true });
    mkdirSync(join(classic, "typo3conf", "system"));
    writeFileSync(join(classic, "typo3conf", "system", "settings.php"), "<?php return [];");
    mkdirSync(join(classic, "src", "typo3", "sysext", "core", "bin"), { recursive: true });
    writeFileSync(join(classic, "src", "typo3", "sysext", "core", "bin", "typo3"), "");
    symlinkSync("src", join(classic, "typo3_src"));
    symlinkSync("typo3_src/typo3", join(classic, "typo3"));
    assert.equal(detectInstallType(classic), "classic");
    assert.equal(detectTypo3Cli(classic, "classic"), "php typo3/sysext/core/bin/typo3");

    mkdirSync(join(classic, "sub", "deep"), { recursive: true });
    assert.equal(findProjectDir(join(classic, "sub", "deep"), ""), classic);

    assert.equal(detectInstallType(other), undefined);
  } finally {
    for (const d of [composer, classic, other]) rmSync(d, { recursive: true, force: true });
  }
});

test("setup writes .qa-agent/.env with mode 600, keeps secrets, gitignores the folder", () => {
  const dir = tmp("qa-setup-");
  try {
    writeFileSync(join(dir, "composer.json"), JSON.stringify({ require: { "typo3/cms-core": "^14.0" } }));
    let { settings } = loadSetupSettings(dir);
    settings = applyFlags(settings, {
      mode: "staging-live",
      stagingUrl: "https://staging.example.com/",
      liveUrl: "https://www.example.com",
      stagingHttpUser: "stg",
      stagingHttpPassword: "p@ss word#1",
      confirmNotProduction: true,
    });
    assert.deepEqual(validateSettings(settings).errors, []);
    const path = saveSetupSettings(settings);
    assert.equal(path, envFileFor(dir));
    assert.equal(statSync(path).mode & 0o777, 0o600);
    const env = parseEnvFile(path);
    assert.equal(env.QA_MODE, "staging-live");
    assert.equal(env.QA_BASE_URL, "https://staging.example.com");
    assert.equal(env.QA_STAGING_HTTP_PASSWORD, "p@ss word#1");
    assert.equal(env.QA_ALLOWED_HOSTS, "staging.example.com");
    assert.match(readFileSync(join(dir, ".gitignore"), "utf8"), /^\.qa-agent\/$/m);

    // Saving again with an empty password keeps the stored one.
    const again = loadSetupSettings(dir).settings;
    assert.equal(again.http.staging.password, "p@ss word#1");
    again.http.staging.password = "";
    saveSetupSettings(again);
    assert.equal(parseEnvFile(path).QA_STAGING_HTTP_PASSWORD, "p@ss word#1");

    const pub = publicSettings(loadSetupSettings(dir).settings) as { http: { staging: { passwordSet: boolean; password?: string } } };
    assert.equal(pub.http.staging.passwordSet, true);
    assert.equal(pub.http.staging.password, undefined);
    assert.ok(!JSON.stringify(pub).includes("p@ss word#1"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("setup refuses a non-local write host without confirmation and never allows the live host", () => {
  const dir = tmp("qa-setup2-");
  try {
    const base = loadSetupSettings(dir).settings;
    const s = applyFlags(base, { mode: "staging-live", stagingUrl: "https://staging.example.com", liveUrl: "https://www.example.com" });
    assert.ok(validateSettings(s).errors.some((e) => /not production/.test(e)));
    const same = applyFlags(base, { mode: "staging-live", stagingUrl: "https://www.example.com", liveUrl: "https://www.example.com", confirmNotProduction: true });
    assert.ok(validateSettings(same).errors.some((e) => /live/.test(e)));
    const up = applyFlags(base, { mode: "upgrade", oldUrl: "https://old.ddev.site", newUrl: "https://new.ddev.site", sourceVersion: "12", targetVersion: "14" });
    assert.deepEqual(validateSettings(up).errors, []);
    assert.equal(settingsToEnv(up).QA_BASE_URL, "https://new.ddev.site");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("basic auth credentials are mapped per site origin", () => {
  const creds = loadHttpCredentials({
    QA_MODE: "staging-live",
    QA_BASE_URL: "http://127.0.0.1:8213",
    QA_STAGING_URL: "http://127.0.0.1:8213",
    QA_STAGING_HTTP_USER: "stg",
    QA_STAGING_HTTP_PASSWORD: "sp",
    QA_LIVE_URL: "http://127.0.0.1:8214",
    QA_LIVE_HTTP_USER: "live",
    QA_LIVE_HTTP_PASSWORD: "lp",
  });
  assert.equal(credentialForUrl("http://127.0.0.1:8213/about", creds)?.username, "stg");
  assert.equal(credentialForUrl("http://127.0.0.1:8214/", creds)?.username, "live");
  assert.equal(credentialForUrl("https://cdn.example.org/app.js", creds), undefined);
  assert.equal(basicAuthHeaders("http://127.0.0.1:8214/", creds).Authorization, "Basic " + Buffer.from("live:lp").toString("base64"));
  assert.deepEqual(basicAuthHeaders("https://cdn.example.org/app.js", creds), {});
});

test("setup server requires the one-time token and only returns password set flags", async () => {
  const dir = tmp("qa-server-");
  try {
    writeFileSync(join(dir, "composer.json"), JSON.stringify({ require: { "typo3/cms-core": "^14.0" } }));
    const s = applyFlags(loadSetupSettings(dir).settings, { url: "http://127.0.0.1:8114", beLogin: "existing", beUser: "editor", bePassword: "topsecret" });
    saveSetupSettings(s);
    const server = await startSetupServer({ projectDir: dir, port: 0, open: false, log: () => {} });
    try {
      const base = "http://127.0.0.1:" + server.port;
      assert.equal((await fetch(base + "/api/settings")).status, 403);
      assert.equal((await fetch(base + "/api/settings?token=wrong")).status, 403);
      assert.equal((await fetch(base + "/?token=wrong")).status, 403);
      const ok = await fetch(base + "/api/settings?token=" + server.token);
      assert.equal(ok.status, 200);
      const text = await ok.text();
      assert.ok(!text.includes("topsecret"));
      assert.equal(JSON.parse(text).bePasswordSet, true);
      assert.equal((await fetch(base + "/?token=" + server.token)).status, 200);
      assert.equal(tokenMatches(server.token, server.token), true);
      assert.equal(tokenMatches(server.token, ""), false);
    } finally {
      await server.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
