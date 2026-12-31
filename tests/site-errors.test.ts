import test from "node:test";
import assert from "node:assert/strict";
import { loadConfig } from "../runner/config.js";
import { joinUrl, selectTargetSite } from "../runner/qa/site.js";
import { formatSiteError, parseSiteError } from "../runner/qa/errors.js";

const sites = [
  { identifier: "camino", base: "https://v14compo.ddev.site/camino", rootPageId: 33, languages: [] },
  { identifier: "home", base: "https://v14compo.ddev.site", rootPageId: 15, languages: [] },
];
const config = (extra = {}) => loadConfig({ baseUrl: "https://v14compo.ddev.site", parentPid: "", site: "", ...extra });

test("QA parent defaults to the first discovered site", () => {
  const t = selectTargetSite(config(), { sites, source: "cli" });
  assert.equal(t.parentPid, 33);
  assert.equal(joinUrl(t.frontendBase, "/qa-agent-run"), "https://v14compo.ddev.site/camino/qa-agent-run");
});

test("QA_SITE accepts identifiers and base URLs; QA_PARENT_PID overrides the parent", () => {
  assert.equal(selectTargetSite(config({ site: "home" }), { sites, source: "cli" }).parentPid, 15);
  assert.equal(selectTargetSite(config({ site: "https://v14compo.ddev.site/camino/" }), { sites, source: "cli" }).parentPid, 33);
  const t = selectTargetSite(config({ site: "camino", parentPid: "40" }), { sites, source: "cli" });
  assert.equal(t.parentPid, 40);
  assert.equal(t.frontendBase, "https://v14compo.ddev.site/camino");
  assert.throws(() => selectTargetSite(config({ site: "missing" }), { sites }), /QA_SITE "missing" was not found/);
  assert.throws(() => selectTargetSite(config({ parentPid: "abc" }), { sites }), /QA_PARENT_PID/);
  assert.throws(() => selectTargetSite(config(), { sites: [] }), /Could not determine a TYPO3 site/);
});

test("UI fallback uses the site matching QA_BASE_URL", () => {
  const t = selectTargetSite(config(), { sites, source: "ui-fallback" });
  assert.equal(t.parentPid, 15);
  assert.equal(t.frontendBase, "https://v14compo.ddev.site");
});

function whoops(file: string): string {
  return '<div class="exception-page"><div class="trace"><div class="trace-head">' +
    '<h3 class="trace-class"><span class="exception-title">Error</span></h3>' +
    '<p class="trace-message break-long-words">Call to undefined method NullSite::getConfiguration()</p></div>' +
    '<div class="trace-body"><div class="trace-step"><div class="trace-file"><div class="trace-file-head">' +
    '<span class="block trace-file-path">in <strong data-lineno="55">' + file + '</strong> line 55</span>' +
    '</div></div></div><div class="trace-step"><div class="trace-file"><div class="trace-file-head">' +
    '<span class="block trace-file-path">in <strong data-lineno="49">/var/www/html/vendor/typo3/cms-core/Classes/EventDispatcher/EventDispatcher.php</strong> line 49</span>' +
    '</div></div></div></div></div></div>';
}

test("Whoops errors include message, location and third-party extension", () => {
  const file = "/var/www/html/vendor/t3sbs/t3sbootstrap/Classes/Backend/EventListener/PageInfo.php";
  const e = parseSiteError(whoops(file), "https://v14compo.ddev.site/typo3/module/web/layout?token=secret&id=161", 500);
  assert.ok(e);
  assert.equal(e.file, file);
  assert.equal(e.line, 55);
  assert.equal(e.extension, "t3sbs/t3sbootstrap");
  const text = formatSiteError(e);
  assert.match(text, /site error \(likely not a QA-agent problem\)/);
  assert.match(text, /HTTP 500/);
  assert.match(text, /Call to undefined method NullSite::getConfiguration\(\)/);
  assert.match(text, /PageInfo\.php:55/);
  assert.ok(!text.includes("secret"));

  const core = parseSiteError(whoops("/var/www/html/vendor/typo3/cms-backend/Classes/Controller.php"));
  assert.equal(core?.classification, undefined);
});

test("plain exceptions and generic 500 responses are reported; normal pages are ignored", () => {
  const e = parseSiteError("Uncaught TYPO3 Exception #123: Broken listener thrown in file /var/www/html/vendor/acme/demo/Listener.php in line 12");
  assert.equal(e?.message, "Broken listener");
  assert.equal(e?.extension, "acme/demo");
  assert.equal(e?.line, 12);
  assert.equal(parseSiteError("<html><body>Internal Server Error</body></html>", undefined, 500)?.message, "Internal Server Error");
  assert.equal(parseSiteError("<html><body><h1>Home</h1><p>Welcome</p></body></html>"), null);
});
