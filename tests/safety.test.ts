import test from "node:test";
import assert from "node:assert/strict";
import { assertWriteAllowed, isHostAllowed, redactSecrets } from "../runner/config.js";
import { runCleanup } from "../runner/qa/cleanup.js";
import { loadConfig } from "../runner/config.js";

test("isHostAllowed allows localhost, 127.0.0.1, *.ddev.site and blocks production domains", () => {
  const allow = ["localhost", "127.0.0.1", "*.ddev.site"];
  assert.equal(isHostAllowed("https://v14compo.ddev.site/typo3", allow), true);
  assert.equal(isHostAllowed("http://127.0.0.1:8114/", allow), true);
  assert.equal(isHostAllowed("http://localhost:8080/", allow), true);
  assert.equal(isHostAllowed("https://production-client.com/typo3", allow), false);
  assert.equal(isHostAllowed("https://ddev.site/", allow), false);
});

test("assertWriteAllowed blocks non-allowlisted hosts and Production context", () => {
  assert.throws(
    () => assertWriteAllowed({ url: "https://live.example.com", allowedHosts: ["localhost", "*.ddev.site"] }),
    /SAFETY BLOCK/,
  );
  assert.throws(
    () =>
      assertWriteAllowed({
        url: "https://v14compo.ddev.site",
        allowedHosts: ["*.ddev.site"],
        applicationContext: "Production",
        isProduction: true,
      }),
    /Production/,
  );
  assert.doesNotThrow(() =>
    assertWriteAllowed({
      url: "https://v14compo.ddev.site",
      allowedHosts: ["*.ddev.site"],
      applicationContext: "Development",
      isProduction: false,
    }),
  );
});

test("redactSecrets strips credentials from logs", () => {
  const out = redactSecrets("Login failed for Password1! with xai-secret-999", ["Password1!", "xai-secret-999"]);
  assert.equal(out, "Login failed for [REDACTED] with [REDACTED]");
});

test("runCleanup refuses missing or short runId", async () => {
  const cfg = loadConfig({ baseUrl: "http://127.0.0.1:8114" });
  await assert.rejects(() => runCleanup({ runId: "", config: cfg }), /SAFETY BLOCK/);
  await assert.rejects(() => runCleanup({ runId: "ab", config: cfg }), /SAFETY BLOCK/);
});
