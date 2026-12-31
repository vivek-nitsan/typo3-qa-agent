import type { BackendComparison } from "../compare/backend.js";
import { coverageBannerHtml, type Coverage } from "../coverage.js";
import { existsSync as covExists, readFileSync as covRead } from "node:fs";
import { dirname as covDir, join as covJoin } from "node:path";
import { runnerVersionLabel } from "../version.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { A11yResult, CodeCheckResult, CompareResult, QaRunResult, TestCaseResult } from "../types.js";

function esc(str: unknown): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function imgToDataUri(filePath?: string): string | null {
  if (!filePath || !existsSync(filePath)) return null;
  try {
    const buf = readFileSync(filePath);
    return `data:image/png;base64,${buf.toString("base64")}`;
  } catch {
    return null;
  }
}

function formatAiBadge(aiProvider: string, aiModel?: string): string {
  if (aiModel && !aiProvider.includes(aiModel)) {
    return `AI: ${aiProvider} ${aiModel}`;
  }
  return `AI: ${aiProvider}`;
}

const BASE_CSS = `
:root { --bg:#f3f5f8; --card:#ffffff; --border:#e4e8ef; --text:#172033; --muted:#667085; --pass:#157a3a; --fail:#c0262d; --warn:#b45309; --info:#1d4ed8; }
* { box-sizing:border-box; }
body { margin:0; font-family:"Segoe UI",system-ui,-apple-system,Roboto,sans-serif; background:radial-gradient(1000px 360px at 8% -8%, rgba(29,78,216,.08), transparent 50%), var(--bg); color:var(--text); line-height:1.5; }
.wrap { max-width:1280px; margin:0 auto; padding:28px 24px 64px; }
.header { background:linear-gradient(135deg,#0f172a,#1e3a5f); color:#fff; padding:28px 32px; border-radius:18px; margin-bottom:24px; box-shadow:0 16px 40px rgba(15,23,42,.18); }
.header h1 { margin:0 0 8px; font-size:26px; letter-spacing:-.03em; }
.meta { display:flex; flex-wrap:wrap; gap:10px; font-size:13px; opacity:0.92; margin-top:12px; }
.chip { background:rgba(255,255,255,0.14); padding:4px 10px; border-radius:999px; font-weight:500; }
.chip-ai { background:#ff8700; color:#fff; font-weight:600; }
.grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(160px,1fr)); gap:14px; margin-bottom:24px; }
.kpi { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:16px 18px; box-shadow:0 8px 24px rgba(23,32,51,.05); }
.kpi .label { font-size:12px; text-transform:uppercase; letter-spacing:0.05em; color:var(--muted); }
.kpi .val { font-size:28px; font-weight:700; margin-top:4px; }
.pass { color:var(--pass); } .fail { color:var(--fail); } .warn { color:var(--warn); } .info { color:var(--info); }
.card { background:var(--card); border:1px solid var(--border); border-radius:14px; padding:20px; margin-bottom:18px; box-shadow:0 8px 24px rgba(23,32,51,.05); }
.card h2 { margin:0 0 14px; font-size:18px; }
.section-heading { margin:28px 0 12px; font-size:19px; border-bottom:2px solid var(--border); padding-bottom:6px; }
.badge { display:inline-block; padding:2px 9px; border-radius:999px; font-size:12px; font-weight:600; text-transform:uppercase; }
.b-passed, .b-expected, .b-matches { background:#dcfce7; color:#166534; }
.b-failed, .b-regression, .b-critical, .b-high, .b-p0 { background:#fee2e2; color:#991b1b; }
.b-skipped, .b-cosmetic, .b-medium, .b-p1 { background:#fef3c7; color:#92400e; }
.b-blocked, .b-low, .b-info, .b-p2 { background:#dbeafe; color:#1e40af; }
table { width:100%; border-collapse:collapse; font-size:14px; }
th, td { text-align:left; padding:10px 12px; border-bottom:1px solid var(--border); vertical-align:top; }
th { background:#f1f5f9; font-weight:600; color:#334155; }
.screens { display:grid; grid-template-columns:repeat(auto-fit,minmax(280px,1fr)); gap:12px; margin-top:12px; }
.screen-box { border:1px solid var(--border); border-radius:10px; overflow:hidden; background:#fff; }
.screen-box .cap { font-size:12px; font-weight:600; padding:6px 10px; background:#f8fafc; border-bottom:1px solid var(--border); color:#475569; }
.screen-box img { width:100%; height:auto; display:block; cursor:zoom-in; }
.verdict-banner { padding:20px 24px; border-radius:14px; margin-bottom:20px; display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:16px; }
.v-matches { background:#dcfce7; border:1px solid #86efac; color:#14532d; }
.v-minor { background:#fef3c7; border:1px solid #fcd34d; color:#78350f; }
.v-regressions { background:#fee2e2; border:1px solid #fca5a5; color:#7f1d1d; }
.score-pill { font-size:32px; font-weight:800; padding:8px 18px; border-radius:12px; background:rgba(255,255,255,0.75); }
.diff-lines, pre.code-diff { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; background:#0f172a; color:#e2e8f0; padding:10px 12px; border-radius:8px; overflow-x:auto; margin-top:8px; white-space:pre-wrap; }
.diff-add { color:#86efac; } .diff-rem { color:#fca5a5; }
ul { margin:6px 0; padding-left:20px; }
.filters { display:flex; gap:8px; flex-wrap:wrap; margin:0 0 16px; }
.filters button { border:1px solid var(--border); background:#fff; border-radius:999px; padding:6px 12px; cursor:pointer; font:inherit; }
.filters button.on { background:var(--info); border-color:var(--info); color:#fff; }
.case-card[hidden] { display:none; }
.lightbox { position:fixed; inset:0; background:rgba(10,14,20,.78); display:none; align-items:center; justify-content:center; z-index:20; padding:24px; }
.lightbox.on { display:flex; }
.lightbox img { max-width:min(1200px,96vw); max-height:86vh; border-radius:10px; }
`;

const REPORT_SCRIPT = `
<div class="lightbox" id="lightbox"><img alt="Screenshot preview"></div>
<script>
document.querySelectorAll("[data-status-filter]").forEach((btn) => btn.addEventListener("click", () => {
  document.querySelectorAll("[data-status-filter]").forEach((b) => b.classList.toggle("on", b === btn));
  const want = btn.getAttribute("data-status-filter");
  document.querySelectorAll(".case-card").forEach((card) => { card.hidden = want !== "all" && card.getAttribute("data-status") !== want; });
}));
const box = document.getElementById("lightbox");
document.querySelectorAll(".screen-box img").forEach((img) => img.addEventListener("click", () => { box.querySelector("img").src = img.src; box.classList.add("on"); }));
box.addEventListener("click", () => box.classList.remove("on"));
document.addEventListener("keydown", (e) => { if (e.key === "Escape") box.classList.remove("on"); });
</script>
`;

function renderTestCaseCard(r: TestCaseResult): string {
  const thumbs = r.screenshots
    .map((s, idx) => {
      const uri = imgToDataUri(s);
      if (!uri) return "";
      const cap = s.includes("backend")
        ? "Backend FormEngine"
        : s.includes("frontend")
          ? "Frontend Rendered"
          : s.includes("record")
            ? "Record FormEngine"
            : s.includes("module")
              ? "Backend Module"
              : `Capture ${idx + 1}`;
      return `<div class="screen-box"><div class="cap">${esc(cap)}</div><img src="${uri}" alt="${esc(r.name)}"/></div>`;
    })
    .filter(Boolean)
    .join("");

  const targetMeta = r.table
    ? `Table: <code>${esc(r.table)}</code>`
    : r.moduleIdentifier
      ? `Module: <code>${esc(r.moduleIdentifier)}</code>`
      : `CType: <code>${esc(r.ctype)}</code>`;

  return `
  <div class="card case-card" data-status="${esc(r.status)}">
    <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
      <div>
        <strong>${esc(r.id)} — ${esc(r.name)}</strong>
        <span style="color:var(--muted);font-size:13px;margin-left:8px">${targetMeta} · ${esc(r.category)} · ${r.durationMs} ms</span>
      </div>
      <span class="badge b-${esc(r.status)}">${esc(r.status)}</span>
    </div>
    <p style="margin:8px 0 0;font-size:14px;color:#334155">${esc(r.details)}</p>
    ${r.consoleErrors.length ? `<p style="color:var(--fail);font-size:13px">Console errors: ${esc(r.consoleErrors.join(" | "))}</p>` : ""}
    ${r.failedRequests.length ? `<p style="color:var(--fail);font-size:13px">Failed requests: ${esc(r.failedRequests.join(" | "))}</p>` : ""}
    ${r.phpErrors.length ? `<p style="color:var(--fail);font-size:13px">PHP/TYPO3 errors: ${esc(r.phpErrors.join(" | "))}</p>` : ""}
    ${thumbs ? `<div class="screens">${thumbs}</div>` : ""}
  </div>`;
}


function renderA11ySection(a11yList?: A11yResult[]): string {
  if (!a11yList || a11yList.length === 0) return "";
  const totals = a11yList.reduce(
    (acc, a) => ({
      critical: acc.critical + a.byImpact.critical,
      serious: acc.serious + a.byImpact.serious,
      moderate: acc.moderate + a.byImpact.moderate,
      minor: acc.minor + a.byImpact.minor,
    }),
    { critical: 0, serious: 0, moderate: 0, minor: 0 },
  );
  const rows = a11yList.flatMap((a) =>
    a.violations.map(
      (v) => `<tr>
        <td><span class="badge b-${v.impact === "critical" || v.impact === "serious" ? "high" : v.impact === "moderate" ? "medium" : "low"}">${esc(v.impact)}</span></td>
        <td><code>${esc(v.id)}</code></td>
        <td>${esc(v.description)} (<a href="${esc(v.helpUrl)}" target="_blank" rel="noreferrer">docs</a>)</td>
        <td>${v.nodes}</td>
        <td><code>${esc(a.url)}</code></td>
      </tr>`,
    ),
  );
  return `
  <div class="card">
    <h2>Accessibility (axe-core) — ${a11yList.length} page(s) audited</h2>
    <p>
      <span class="badge b-critical">Critical: ${totals.critical}</span>
      <span class="badge b-high">Serious: ${totals.serious}</span>
      <span class="badge b-medium">Moderate: ${totals.moderate}</span>
      <span class="badge b-low">Minor: ${totals.minor}</span>
    </p>
    ${rows.length === 0 ? `<p style="color:var(--pass);font-weight:600">0 axe-core accessibility violations detected.</p>` : `<table><thead><tr><th>Impact</th><th>Rule</th><th>Description</th><th>Nodes</th><th>URL</th></tr></thead><tbody>${rows.join("")}</tbody></table>`}
  </div>`;
}

export function renderCodeQualitySection(code: CodeCheckResult): string {
  const escapedRows = code.infection.escapedMutants
    .map(
      (m) => `<tr>
        <td><code>${esc(m.file)}:${m.line}</code></td>
        <td><code>${esc(m.mutator)}</code></td>
        <td><pre class="code-diff">${esc(m.diff)}</pre></td>
      </tr>`,
    )
    .join("");

  return `
  <div class="card">
    <h2>Code Quality (${esc(code.extensionPath)})</h2>
    <table>
      <thead><tr><th>Tool</th><th>Status</th><th>Details</th></tr></thead>
      <tbody>
        <tr>
          <td><strong>PHPStan</strong></td>
          <td><span class="badge b-${esc(code.phpstan.status)}">${esc(code.phpstan.status)}</span></td>
          <td>
            ${code.phpstan.status === "skipped"
              ? `${esc(code.phpstan.reason ?? "Skipped")}${code.phpstan.installHint ? `<br/><code>${esc(code.phpstan.installHint)}</code>` : ""}`
              : `Level ${esc(code.phpstan.level ?? "5")} · ${code.phpstan.errorCount} error(s)${code.phpstan.messages.length ? `<ul>${code.phpstan.messages.slice(0, 6).map((m) => `<li>${esc(m)}</li>`).join("")}</ul>` : ""}`}
          </td>
        </tr>
        <tr>
          <td><strong>PHPUnit</strong></td>
          <td><span class="badge b-${esc(code.phpunit.status)}">${esc(code.phpunit.status)}</span></td>
          <td>
            ${code.phpunit.status === "skipped"
              ? `${esc(code.phpunit.reason ?? "Skipped")}${code.phpunit.installHint ? `<br/><code>${esc(code.phpunit.installHint)}</code>` : ""}`
              : `${code.phpunit.tests} test(s), ${code.phpunit.assertions} assertion(s), ${code.phpunit.failures} failure(s)`}
          </td>
        </tr>
        <tr>
          <td><strong>Infection (Mutation)</strong></td>
          <td><span class="badge b-${esc(code.infection.status)}">${esc(code.infection.status)}</span></td>
          <td>
            ${code.infection.status === "skipped"
              ? `${esc(code.infection.reason ?? "Skipped")}${code.infection.installHint ? `<br/><code>${esc(code.infection.installHint)}</code>` : ""}`
              : `MSI: <strong>${code.infection.msi ?? "n/a"}%</strong> · Covered MSI: <strong>${code.infection.coveredMsi ?? "n/a"}%</strong> · Driver: <code>${esc(code.infection.coverageDriver ?? "unknown")}</code> · Mutants: ${code.infection.totalMutants} (killed: ${code.infection.killed}, escaped: ${code.infection.escaped}, timeout: ${code.infection.timedOut}, uncovered: ${code.infection.notCovered})`}
          </td>
        </tr>
      </tbody>
    </table>
    ${escapedRows ? `<h3 style="margin:16px 0 8px;font-size:15px">Top Escaped Mutants (${code.infection.escapedMutants.length})</h3><table><thead><tr><th>Location</th><th>Mutator</th><th>Diff</th></tr></thead><tbody>${escapedRows}</tbody></table>` : ""}
  </div>`;
}

export function renderCodeHtmlReport(code: CodeCheckResult): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><title>TYPO3 Code Quality Report — ${esc(code.runId)}</title><style>${BASE_CSS}</style></head>
<body><div class="wrap">
  <div class="header">
    <h1>TYPO3 Extension Code Quality Report</h1>
    <div class="meta"><span class="chip runner-version">${esc(runnerVersionLabel())}</span></div>
    <div>Extension: <strong>${esc(code.extensionPath)}</strong></div>
    <div class="meta">
      <span class="chip">Run ID: ${esc(code.runId)}</span>
      <span class="chip">Checked: ${esc(code.checkedAt)}</span>
    </div>
  </div>
  ${renderCodeQualitySection(code)}
</div></body></html>`;
}

export function renderQaHtmlReport(result: QaRunResult, coverage?: Coverage): string {
  const aiLabel = formatAiBadge(result.aiProvider, result.aiModel);

  const ceResults = result.results.filter((r) => r.targetType === "content_element");
  const pluginResults = result.results.filter((r) => r.targetType === "plugin");
  const recordResults = result.results.filter((r) => r.targetType === "record");
  const moduleResults = result.results.filter((r) => r.targetType === "module");

  const renderSection = (title: string, items: TestCaseResult[]) =>
    items.length === 0
      ? ""
      : `<h2 class="section-heading">${esc(title)} (${items.length})</h2>${items.map(renderTestCaseCard).join("")}`;

  const issuesHtml =
    result.issues.length === 0
      ? `<p style="color:var(--pass);font-weight:600">No issues detected during this QA run.</p>`
      : `<table><thead><tr><th>Severity</th><th>Issue</th><th>Expected vs Actual</th><th>Repro / Suggested Fix</th></tr></thead><tbody>${result.issues
          .map(
            (i) => `<tr>
              <td><span class="badge b-${esc(i.severity)}">${esc(i.severity)}</span></td>
              <td><strong>${esc(i.title)}</strong>${i.testCaseId ? `<br/><small>${esc(i.testCaseId)}</small>` : ""}</td>
              <td><strong>Expected:</strong> ${esc(i.expected)}<br/><strong>Actual:</strong> ${esc(i.actual)}</td>
              <td>${i.reproSteps.length ? `<ul>${i.reproSteps.map((s) => `<li>${esc(s)}</li>`).join("")}</ul>` : ""}${i.suggestedFix ? `<div><strong>Fix:</strong> ${esc(i.suggestedFix)}</div>` : ""}</td>
            </tr>`,
          )
          .join("")}</tbody></table>`;

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><title>TYPO3 QA Report — ${esc(result.runId)}</title><style>${BASE_CSS}</style></head>
<body><div class="wrap">
  ${coverageBannerHtml(coverage)}
  <div class="header">
    <h1>TYPO3 Backend QA/QC Report${result.wholeTesting ? " (Whole Testing)" : ""}</h1>
    <div class="meta"><span class="chip runner-version">${esc(runnerVersionLabel())}</span></div>
    <div>Instruction: <strong>${esc(result.instruction)}</strong></div>
    <div class="meta">
      <span class="chip chip-ai">${esc(aiLabel)}</span>
      <span class="chip">TYPO3 ${esc(result.typo3Version)}</span>
      <span class="chip">PHP ${esc(result.phpVersion)}</span>
      <span class="chip">Target: ${esc(result.baseUrl)}</span>
      <span class="chip">Run ID: ${esc(result.runId)}</span>
      <span class="chip">Finished: ${esc(result.finishedAt)}</span>
    </div>
  </div>

  <div class="grid">
    <div class="kpi"><div class="label">Total Cases</div><div class="val info">${result.summary.total}</div></div>
    <div class="kpi"><div class="label">Passed</div><div class="val pass">${result.summary.passed}</div></div>
    <div class="kpi"><div class="label">Failed</div><div class="val fail">${result.summary.failed}</div></div>
    <div class="kpi"><div class="label">Skipped</div><div class="val warn">${result.summary.skipped}</div></div>
    <div class="kpi"><div class="label">Blocked</div><div class="val">${result.summary.blocked}</div></div>
  </div>

  ${result.unavailable && result.unavailable.length > 0 ? `<div class="card">
    <h2>Not available on this page</h2>
    <ul>
      ${result.unavailable.map((item) => `<li><code>${esc(item.name)}</code> (${esc(item.type.replace("_", " "))}) — ${esc(item.reason)}</li>`).join("")}
    </ul>
  </div>` : ""}

  <div class="card">
    <h2>Coverage</h2>
    <p><strong>Tested Content Elements:</strong> ${esc(result.testedCTypes.join(", ") || "None")}</p>
    <p><strong>Tested Plugins:</strong> ${esc(result.testedPlugins.join(", ") || "None")}</p>
    <p><strong>Tested Record Tables:</strong> ${esc(result.testedTables.join(", ") || "None")}</p>
    <p><strong>Tested Backend Modules:</strong> ${esc(result.testedModules.join(", ") || "None")}</p>
    ${result.qaPageUrl ? `<p><strong>Isolated QA Page:</strong> UID ${result.qaPageUid} (${esc(result.qaPageUrl)})</p>` : ""}
    ${result.qaFolderUid ? `<p><strong>Isolated QA Records Folder:</strong> UID ${result.qaFolderUid}</p>` : ""}
  </div>

  <div class="card"><h2>Identified Issues (${result.issues.length})</h2>${issuesHtml}</div>

  ${result.codeCheck ? renderCodeQualitySection(result.codeCheck) : ""}
  ${renderA11ySection(result.a11y)}
  <div class="filters">
    <button type="button" class="on" data-status-filter="all">All cases</button>
    <button type="button" data-status-filter="passed">Passed</button>
    <button type="button" data-status-filter="failed">Failed</button>
    <button type="button" data-status-filter="skipped">Skipped</button>
  </div>
  ${renderSection("Content Elements", ceResults)}
  ${renderSection("Plugins", pluginResults)}
  ${renderSection("TCA Record Tables", recordResults)}
  ${renderSection("Backend Modules Smoke Check", moduleResults)}
</div>${REPORT_SCRIPT}</body></html>`;
}

export function renderCompareHtmlReport(result: CompareResult): string {
  const aiLabel = formatAiBadge(result.aiProvider, result.aiModel);
  const bannerCls =
    result.verdict.verdict === "matches"
      ? "v-matches"
      : result.verdict.verdict === "matches with minor differences"
        ? "v-minor"
        : "v-regressions";

  const fixRows =
    result.verdict.fixList.length === 0
      ? `<p style="color:var(--pass);font-weight:600">No fixes required — candidate matches baseline.</p>`
      : `<table><thead><tr><th>Priority</th><th>Area</th><th>Class</th><th>Description &amp; Likely Cause</th><th>Suggested Fix</th></tr></thead><tbody>${result.verdict.fixList
          .map(
            (f) => `<tr>
              <td><span class="badge b-${esc(f.priority.toLowerCase())}">${esc(f.priority)}</span></td>
              <td><code>${esc(f.area)}</code></td>
              <td><span class="badge b-${esc(f.classification)}">${esc(f.classification)}</span></td>
              <td>${esc(f.description)}${f.likelyCause ? `<br/><small style="color:var(--muted)">Likely cause: ${esc(f.likelyCause)}</small>` : ""}</td>
              <td>${esc(f.suggestedFix)}</td>
            </tr>`,
          )
          .join("")}</tbody></table>`;

  const invHtml = result.inventoryDiff
    ? `<div class="card">
        <h2>Inventory Diff (Baseline vs Candidate)</h2>
        <p><strong>Added CTypes:</strong> ${esc(result.inventoryDiff.addedCTypes.join(", ") || "None")}</p>
        <p><strong>Removed CTypes:</strong> ${esc(result.inventoryDiff.removedCTypes.join(", ") || "None")}</p>
        <p><strong>Added Plugins:</strong> ${esc(result.inventoryDiff.addedPlugins.join(", ") || "None")}</p>
        <p><strong>Removed Plugins:</strong> ${esc(result.inventoryDiff.removedPlugins.join(", ") || "None")}</p>
        <p><strong>Plugin Migrations (list_type → CType):</strong> ${esc(result.inventoryDiff.migratedPlugins.map((m) => `${m.identifier} (${m.from}→${m.to})`).join(", ") || "None")}</p>
      </div>`
    : "";

  const pagesHtml = result.pages
    .map((p) => {
      const bUri = imgToDataUri(p.baselineScreenshot);
      const cUri = imgToDataUri(p.candidateScreenshot);
      const dUri = imgToDataUri(p.diffScreenshot);

      const diffLines =
        p.addedLines.length || p.removedLines.length
          ? `<div class="diff-lines">${p.removedLines
              .slice(0, 6)
              .map((l) => `<div class="diff-rem">- ${esc(l)}</div>`)
              .join("")}${p.addedLines
              .slice(0, 6)
              .map((l) => `<div class="diff-add">+ ${esc(l)}</div>`)
              .join("")}</div>`
          : "";

      return `<div class="card">
        <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px">
          <div>
            <strong><code>${esc(p.slug)}</code></strong>
            <span style="color:var(--muted);font-size:13px;margin-left:8px">HTTP ${p.baselineStatus} → ${p.candidateStatus} · Pixel diff: ${(p.pixelDiffRatio * 100).toFixed(2)}% · Text similarity: ${Math.round(p.textSimilarity * 100)}%</span>
          </div>
          <span class="badge b-${esc(p.classification)}">${esc(p.classification)}</span>
        </div>
        <p style="margin:8px 0 0;font-size:14px;color:#334155">${esc(p.reason)}</p>
        ${diffLines}
        <div class="screens">
          ${bUri ? `<div class="screen-box"><div class="cap">Baseline (TYPO3 ${esc(result.baseline.typo3Version)})</div><img src="${bUri}" alt="Baseline ${esc(p.slug)}"/></div>` : ""}
          ${cUri ? `<div class="screen-box"><div class="cap">Candidate (TYPO3 ${esc(result.candidate.typo3Version)})</div><img src="${cUri}" alt="Candidate ${esc(p.slug)}"/></div>` : ""}
          ${dUri ? `<div class="screen-box"><div class="cap">Pixel Diff (${(p.pixelDiffRatio * 100).toFixed(2)}%)</div><img src="${dUri}" alt="Diff ${esc(p.slug)}"/></div>` : ""}
        </div>
      </div>`;
    })
    .join("");

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"/><title>TYPO3 Upgrade Comparison — ${esc(result.runId)}</title><style>${BASE_CSS}</style></head>
<body><div class="wrap">
  <div class="header">
    <h1>TYPO3 Upgrade &amp; Version Comparison Report</h1>
    <div class="meta"><span class="chip runner-version">${esc(runnerVersionLabel())}</span></div>
    <div>Comparing <strong>${esc(result.baseline.url)}</strong> (TYPO3 ${esc(result.baseline.typo3Version)}) → <strong>${esc(result.candidate.url)}</strong> (TYPO3 ${esc(result.candidate.typo3Version)})</div>
    <div class="meta">
      <span class="chip chip-ai">${esc(aiLabel)}</span>
      <span class="chip">Baseline: TYPO3 ${esc(result.baseline.typo3Version)} (read-only)</span>
      <span class="chip">Candidate: TYPO3 ${esc(result.candidate.typo3Version)}</span>
      <span class="chip">Pages: ${result.pages.length}</span>
      <span class="chip">Run ID: ${esc(result.runId)}</span>
    </div>
  </div>

  <div class="verdict-banner ${bannerCls}">
    <div>
${backendSectionHtml((result as unknown as { backend?: BackendComparison }).backend)}
      <div style="font-size:12px;text-transform:uppercase;font-weight:700;letter-spacing:0.06em">Final Verdict</div>
      <div style="font-size:24px;font-weight:800;text-transform:capitalize">${esc(result.verdict.verdict)}</div>
      <div style="margin-top:4px;font-size:14px">${esc(result.verdict.summary)}</div>
    </div>
    <div class="score-pill">${result.verdict.parityScore}% Parity</div>
  </div>

  <div class="card">
    <h2>Prioritized Fix List (${result.verdict.fixList.length})</h2>
    ${fixRows}
  </div>

  ${invHtml}
  ${renderA11ySection(result.a11y)}

  ${result.changelogNotes.length ? `<div class="card"><h2>Version Step Changelog Context</h2><ul>${result.changelogNotes.map((n) => `<li>${esc(n)}</li>`).join("")}</ul></div>` : ""}

  <h2 style="margin:24px 0 12px">Page-by-Page Side-by-Side Comparison (${result.pages.length})</h2>
  ${pagesHtml}
</div>${REPORT_SCRIPT}</body></html>`;
}

export function writeHtmlReport(inputJsonPath: string, outputHtmlPath: string): string {
  const data = JSON.parse(readFileSync(inputJsonPath, "utf8")) as QaRunResult | CompareResult | CodeCheckResult;
  const html =
    data.mode === "compare"
      ? renderCompareHtmlReport(data)
      : data.mode === "code"
        ? renderCodeHtmlReport(data)
        : renderQaHtmlReport(data, loadCoverage(inputJsonPath));
  mkdirSync(dirname(outputHtmlPath), { recursive: true });
  writeFileSync(outputHtmlPath, html, "utf8");
  return outputHtmlPath;
}

function loadCoverage(resultsPath: string): Coverage | undefined {
  const file = covJoin(covDir(resultsPath), "coverage.json");
  if (!covExists(file)) return undefined;
  try {
    return JSON.parse(covRead(file, "utf8")) as Coverage;
  } catch {
    return undefined;
  }
}

function backendSectionHtml(b: BackendComparison | undefined): string {
  if (!b) return "";
  if (!b.available) return `<h2>Backend comparison</h2><p>${esc(b.note ?? "Not available")}</p>`;
  const color: Record<string, string> = { high: "#c0262d", medium: "#b45309", low: "#555", info: "#16803c" };
  const rows = b.differences.map((d) => `<tr><td>${esc(d.area)}</td><td style="color:${color[d.severity]};font-weight:600">${esc(d.severity)}</td><td>${esc(d.message)}</td></tr>`).join("");
  return `<h2>Backend comparison (read-only)</h2><p>TYPO3 ${esc(b.baselineVersion)} vs ${esc(b.candidateVersion)}</p><table><thead><tr><th>Area</th><th>Severity</th><th>Difference</th></tr></thead><tbody>${rows || '<tr><td colspan="3">No backend differences.</td></tr>'}</tbody></table>`;
}
