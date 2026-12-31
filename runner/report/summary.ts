import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { resolveResultsFile } from "./retest.js";

export interface SummaryOptions {
  reportDir: string;
  clientName?: string;
  language?: string;
  pdf?: boolean;
}

interface CaseLike {
  id: string;
  name: string;
  status: string;
  details?: string;
}

const TEXT = {
  en: {
    title: "QA summary",
    forClient: "Prepared for",
    date: "Date",
    site: "Site",
    version: "TYPO3 version",
    result: "Result",
    passed: "passed",
    failed: "failed",
    skipped: "skipped",
    allGood: "All checks passed.",
    someFailed: "Some checks failed. The details are listed below.",
    what: "What was tested",
    problems: "Problems found",
    none: "None",
    compareTitle: "Comparison summary",
    verdict: "Verdict",
    pages: "Pages compared",
    differences: "Differences",
    worksLikeBefore: "The new site works like the old one.",
    cleanup: "Test data created during testing was removed afterwards.",
  },
  de: {
    title: "QA-Zusammenfassung",
    forClient: "Erstellt für",
    date: "Datum",
    site: "Website",
    version: "TYPO3-Version",
    result: "Ergebnis",
    passed: "bestanden",
    failed: "fehlgeschlagen",
    skipped: "übersprungen",
    allGood: "Alle Prüfungen wurden bestanden.",
    someFailed: "Einige Prüfungen sind fehlgeschlagen. Die Details stehen unten.",
    what: "Was getestet wurde",
    problems: "Gefundene Probleme",
    none: "Keine",
    compareTitle: "Vergleichs-Zusammenfassung",
    verdict: "Ergebnis",
    pages: "Verglichene Seiten",
    differences: "Unterschiede",
    worksLikeBefore: "Die neue Website funktioniert wie die alte.",
    cleanup: "Während des Tests angelegte Testdaten wurden anschließend entfernt.",
  },
};

function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] as string);
}

function cleanName(name: string): string {
  return name.replace(/\s+—\s+.*$/, "");
}

/** Plain-language client summary (HTML, optionally PDF) for a QA or compare report folder. */
export async function writeClientSummary(options: SummaryOptions): Promise<{ html: string; pdf?: string }> {
  const resultsFile = resolveResultsFile(options.reportDir);
  const dir = resolve(resultsFile, "..");
  const data = JSON.parse(readFileSync(resultsFile, "utf8")) as Record<string, unknown>;
  const lang = (options.language ?? process.env.QA_CLIENT_LANGUAGE ?? "en").toLowerCase().startsWith("de") ? "de" : "en";
  const t = TEXT[lang];
  const client = options.clientName ?? process.env.QA_CLIENT_NAME ?? "";
  const isCompare = data.mode === "compare" || resultsFile.endsWith("compare-results.json");
  const date = new Date(String(data.finishedAt ?? data.startedAt ?? Date.now())).toLocaleString(lang === "de" ? "de-DE" : "en-GB");

  let body = "";
  if (isCompare) {
    const pages = (data.pages ?? []) as { slug: string; classification: string; reason: string }[];
    const verdict = (data.verdict ?? {}) as { verdict?: string; parityScore?: number };
    const diffs = pages.filter((p) => p.classification === "regression" || p.classification === "cosmetic");
    const baseline = (data.baseline ?? {}) as { url?: string };
    const candidate = (data.candidate ?? {}) as { url?: string };
    const bad = diffs.some((d) => d.classification === "regression");
    body = `
      <h1>${t.compareTitle}</h1>
      <p class="meta">${esc(baseline.url)} &harr; ${esc(candidate.url)}</p>
      <div class="box ${bad ? "bad" : "good"}">
        <b>${t.verdict}:</b> ${esc(verdict.verdict ?? "")} (${esc(verdict.parityScore ?? "")}%)
        ${verdict.verdict === "matches" ? "<br>" + t.worksLikeBefore : ""}
      </div>
      <p>${t.pages}: ${pages.length}</p>
      <h2>${t.differences}</h2>
      ${diffs.length === 0 ? "<p>" + t.none + "</p>" : "<ul>" + diffs.map((d) => `<li><b>${esc(d.slug)}</b>: ${esc(d.reason)}</li>`).join("") + "</ul>"}
    `;
  } else {
    const results = (data.results ?? []) as CaseLike[];
    const summary = (data.summary ?? {}) as { passed?: number; failed?: number; skipped?: number };
    const failed = results.filter((r) => r.status === "failed" || r.status === "blocked");
    body = `
      <h1>${t.title}</h1>
      <p class="meta">${t.site}: ${esc(data.baseUrl)} &middot; ${t.version}: ${esc(data.typo3Version)}</p>
      <div class="box ${failed.length ? "bad" : "good"}">
        <b>${t.result}:</b> ${summary.passed ?? 0} ${t.passed}, ${summary.failed ?? 0} ${t.failed}, ${summary.skipped ?? 0} ${t.skipped}<br>
        ${failed.length ? t.someFailed : t.allGood}
      </div>
      <h2>${t.what}</h2>
      <p>${esc(data.instruction)}</p>
      <ul>${results.map((r) => `<li>${r.status === "passed" ? "&#10004;" : r.status === "skipped" ? "&ndash;" : "&#10008;"} ${esc(cleanName(r.name))}</li>`).join("")}</ul>
      <h2>${t.problems}</h2>
      ${failed.length === 0 ? "<p>" + t.none + "</p>" : "<ul>" + failed.map((r) => `<li><b>${esc(cleanName(r.name))}</b>: ${esc((r.details ?? "").slice(0, 300))}</li>`).join("") + "</ul>"}
      <p class="meta">${t.cleanup}</p>
    `;
  }

  const html = `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${isCompare ? t.compareTitle : t.title}</title>
<style>
  body { font: 15px/1.55 "Segoe UI", -apple-system, Roboto, Helvetica, Arial, sans-serif; color: #172033; max-width: 760px; margin: 32px auto; padding: 0 20px 40px; background: #f3f5f8; }
  h1 { font-size: 26px; margin-bottom: 4px; letter-spacing: -.03em; } h2 { font-size: 17px; margin-top: 24px; }
  .meta { color: #667085; } .client { font-weight: 600; }
  .box { border-radius: 12px; padding: 14px 16px; margin: 16px 0; background: #fff; }
  .good { background: #eaf7ee; border: 1px solid #b7e1c2; } .bad { background: #fdeeee; border: 1px solid #f2bcbc; }
  li { margin: 4px 0; }
</style></head><body>
${client ? `<p class="client">${t.forClient} ${esc(client)}</p>` : ""}
<p class="meta">${t.date}: ${esc(date)}</p>
${body}
</body></html>`;
  const htmlPath = join(dir, "client-summary.html");
  writeFileSync(htmlPath, html, "utf8");
  const out: { html: string; pdf?: string } = { html: htmlPath };
  if (options.pdf !== false) {
    const pdfPath = join(dir, "client-summary.pdf");
    const browser = await chromium.launch({ headless: true });
    try {
      const page = await browser.newPage();
      await page.setContent(html, { waitUntil: "load" });
      await page.pdf({ path: pdfPath, format: "A4", printBackground: true, margin: { top: "15mm", bottom: "15mm", left: "12mm", right: "12mm" } });
      out.pdf = pdfPath;
    } finally {
      await browser.close();
    }
  }
  return out;
}
