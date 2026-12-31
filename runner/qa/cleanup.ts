import { newQaContext } from "../http-auth.js";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { chromium } from "playwright";
import { getAdapterForVersion } from "../adapters/index.js";
import { assertWriteAllowed, QaConfig } from "../config.js";
import { runTypo3Cli } from "./discover.js";
import { runPhpHelper } from "../php-helper.js";
import { createdUsersFile } from "./user.js";
import { typo3CliCwd } from "../config.js";
import { QaManifest } from "./run.js";

export interface CleanupOptions {
  runId: string;
  config: QaConfig;
  manifestPath?: string;
  dryRun?: boolean;
  hard?: boolean;
  allowUntagged?: boolean;
  applicationContext?: string;
}

export interface CleanupResult {
  ok: boolean;
  dryRun: boolean;
  runId: string;
  deletedPages: number;
  deletedContentElements: number;
  deletedRecords: number;
  deletedByTable: Record<string, number>;
  details: string;
}

/**
 * Deletes every { table, uid } record listed in qa-manifest.json via TYPO3 Backend UI
 * (used when QA_TYPO3_CLI is empty, e.g. cloud agents or staging without companion extension).
 */
async function cleanupViaUiManifest(
  config: QaConfig,
  manifestPath: string,
  runId: string,
  dryRun: boolean,
): Promise<CleanupResult> {
  if (!existsSync(manifestPath)) {
    throw new Error(`UI cleanup requires manifest file (${manifestPath}), which does not exist.`);
  }
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as QaManifest;
  if (manifest.runId !== runId) {
    throw new Error(`Manifest runId ("${manifest.runId}") does not match --run-id ("${runId}").`);
  }

  const deletedByTable: Record<string, number> = {};
  if (dryRun) {
    for (const r of manifest.records) {
      deletedByTable[r.table] = (deletedByTable[r.table] ?? 0) + 1;
    }
    return {
      ok: true,
      dryRun: true,
      runId,
      deletedPages: 0,
      deletedContentElements: 0,
      deletedRecords: 0,
      deletedByTable,
      details: `[UI dry-run] Manifest lists ${manifest.records.length} record(s) for runId ${runId}.`,
    };
  }

  if (!config.beUser || !config.bePassword) {
    throw new Error("UI cleanup requires QA_BE_USER and QA_BE_PASSWORD.");
  }

  const browser = await chromium.launch({ headless: config.headless });
  try {
    const context = await newQaContext(browser, { viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const adapter = getAdapterForVersion(14);
    await adapter.login(page, config.baseUrl, config.beUser, config.bePassword);

    // Delete non-page records first, then pages
    const ordered = [
      ...manifest.records.filter((r) => r.table !== "pages"),
      ...manifest.records.filter((r) => r.table === "pages"),
    ];

    // Group by pid so we open List/Records module once per pid
    const byPid = new Map<number, Array<{ table: string; uid: number }>>();
    for (const r of ordered) {
      const pid = r.pid;
      if (pid === undefined || pid === null) throw new Error("Cleanup manifest entry for " + r.table + " " + r.uid + " has no parent page (pid).");
      const list = byPid.get(pid) ?? [];
      list.push({ table: r.table, uid: r.uid });
      byPid.set(pid, list);
    }

    for (const [pid, items] of byPid) {
      const listFrame = await adapter.openListModule(page, pid);
      for (const item of items) {
        // Find delete button in List/Records row for data-table & data-uid
        const row = listFrame.locator(`tr[data-table="${item.table}"][data-uid="${item.uid}"], [data-table="${item.table}"][data-uid="${item.uid}"]`).first();
        const delBtn = row.locator('button[data-action="delete"], a.t3js-modal-trigger[title*="Delete"], button[title*="Delete"], a[title*="Delete"]').first();
        if (await delBtn.count()) {
          await delBtn.click();
          await page.waitForTimeout(400);
          // The modal header close button is labelled "Close Delete this record?", so match the footer button exactly.
          const confirmBtn = page
            .locator('typo3-backend-modal .modal-footer button, .modal.show .modal-footer button')
            .filter({ hasText: /^\s*Delete\s*$/ })
            .first();
          if (await confirmBtn.count()) {
            await confirmBtn.click({ timeout: 5000 });
            await page.waitForTimeout(900);
            await listFrame.waitForLoadState("networkidle").catch(() => {});
            const stillThere = await listFrame
              .locator(`tr[data-table="${item.table}"][data-uid="${item.uid}"]`)
              .count();
            if (stillThere === 0) {
              deletedByTable[item.table] = (deletedByTable[item.table] ?? 0) + 1;
            }
          }
        }
      }
    }
  } finally {
    await browser.close();
  }

  const deletedPages = deletedByTable.pages ?? 0;
  const deletedContentElements = deletedByTable.tt_content ?? 0;
  const deletedRecords = Object.entries(deletedByTable)
    .filter(([k]) => k !== "pages" && k !== "tt_content")
    .reduce((sum, [, v]) => sum + v, 0);

  return {
    ok: true,
    dryRun: false,
    runId,
    deletedPages,
    deletedContentElements,
    deletedRecords,
    deletedByTable,
    details: `[UI cleanup] Deleted ${deletedPages} page(s), ${deletedContentElements} CE(s), and ${deletedRecords} record(s) from manifest (${runId}).`,
  };
}

export async function runCleanup(options: CleanupOptions): Promise<CleanupResult> {
  const { runId, config } = options;

  assertWriteAllowed({
    url: config.baseUrl,
    allowedHosts: config.allowedHosts,
    applicationContext: options.applicationContext,
  });

  if (!runId || runId.trim().length < 3) {
    if (!options.allowUntagged) {
      throw new Error(
        "SAFETY BLOCK: Refusing cleanup without a valid --run-id (min 3 chars). Only records tagged [QA-AGENT <runId>] may be deleted automatically.",
      );
    }
    const rl = createInterface({ input: stdin, output: stdout });
    const answer = await rl.question(
      "WARNING: You requested cleanup without a runId. Type 'DELETE UNTAGGED' to confirm: ",
    );
    rl.close();
    if (answer.trim() !== "DELETE UNTAGGED") {
      throw new Error("Cleanup cancelled by user.");
    }
  }

  const dryRun = Boolean(options.dryRun ?? config.dryRun);

  // Fallback to UI manifest cleanup when QA_TYPO3_CLI is not configured (cloud agents / no extension)
  if (!config.typo3Cli) {
    if (options.manifestPath) {
      return cleanupViaUiManifest(config, options.manifestPath, runId.trim(), dryRun);
    }
    throw new Error(
      "QA_TYPO3_CLI is not configured and no --manifest path was provided. Pass --manifest <qa-manifest.json> for UI cleanup, or configure QA_TYPO3_CLI.",
    );
  }

  const args = ["qa:cleanup", `--run-id=${runId.trim()}`, "--json"];
  if (options.manifestPath && existsSync(options.manifestPath)) {
    args.push(`--manifest=${options.manifestPath}`);
  }
  if (dryRun) args.push("--dry-run");
  if (options.hard) args.push("--hard");

  const raw = runTypo3Cli(config.typo3Cli, args);
  const start = raw.indexOf("{");
  if (start < 0) {
    throw new Error(`Unexpected qa:cleanup output: ${raw.slice(0, 300)}`);
  }
  const parsed = JSON.parse(raw.slice(start)) as {
    ok?: boolean;
    dryRun?: boolean;
    deletedPages?: number;
    deletedContentElements?: number;
    deletedRecords?: number;
    deletedByTable?: Record<string, number>;
    foundByTable?: Record<string, number[]>;
    error?: string;
  };

  if (!parsed.ok) {
    throw new Error(`qa:cleanup failed: ${parsed.error ?? raw}`);
  }

  const deletedPages = parsed.deletedPages ?? 0;
  const deletedContentElements = parsed.deletedContentElements ?? 0;
  const deletedRecords = parsed.deletedRecords ?? 0;
  const deletedByTable = parsed.deletedByTable ?? {};

  const tableSummary = Object.entries(deletedByTable)
    .map(([tbl, cnt]) => `${tbl}:${cnt}`)
    .join(", ");

  return {
    ok: true,
    dryRun: Boolean(parsed.dryRun),
    runId: runId.trim(),
    deletedPages,
    deletedContentElements,
    deletedRecords,
    deletedByTable,
    details: parsed.dryRun
      ? `Dry-run matched records across tables: ${JSON.stringify(parsed.foundByTable ?? {})}`
      : `Deleted ${deletedPages} page(s), ${deletedContentElements} CE(s), and ${deletedRecords} record(s) [${tableSummary || "none"}] tagged [QA-AGENT ${runId.trim()}].`,
  };
}

/** True when QA users should stay between runs (--keep-user or QA_KEEP_USER=1). Default: remove them. */
export function keepQaUser(flag?: boolean): boolean {
  if (flag) return true;
  return /^(1|true|yes|on)$/i.test(process.env.QA_KEEP_USER ?? "");
}

/**
 * Remove backend users and groups created by the QA agent (description starts with [QA-AGENT]),
 * and leftover temporary helper files in the project. Hard delete.
 */
export function removeQaUsersAndFiles(config: QaConfig, dryRun = false): string {
  const notes: string[] = [];
  if (config.typo3Cli) {
    try {
      const res = runPhpHelper(config.typo3Cli, ["remove-users", ...(dryRun ? ["--dry-run"] : [])]);
      const start = res.stdout.indexOf("{");
      const parsed = start >= 0 ? (JSON.parse(res.stdout.slice(start)) as { ok?: boolean; users?: { username: string }[]; groups?: { title: string }[]; error?: string }) : undefined;
      if (parsed?.ok) {
        const users = (parsed.users ?? []).map((u) => u.username);
        const groups = (parsed.groups ?? []).map((g) => g.title);
        notes.push((dryRun ? "Would remove" : "Removed") + " QA user(s): " + (users.join(", ") || "none") + "; QA group(s): " + (groups.join(", ") || "none"));
        if (!dryRun && users.length) {
          const file = createdUsersFile();
          if (existsSync(file)) rmSync(file, { force: true });
        }
      } else {
        notes.push("QA user cleanup failed: " + (parsed?.error ?? res.stderr.trim().slice(0, 200)));
      }
    } catch (e) {
      notes.push("QA user cleanup failed: " + (e as Error).message);
    }
  }
  const projectDir = typo3CliCwd() ?? process.env.QA_PROJECT_DIR ?? process.cwd();
  let files = 0;
  for (const dir of [projectDir, join(projectDir, ".qa-agent"), join(projectDir, ".qa-agent", "tmp")]) {
    if (!existsSync(dir)) continue;
    for (const name of readdirSync(dir)) {
      if (/^\.?qa-helper-[a-z0-9]+\.php$/.test(name) || /^qa-helper-[a-z0-9]+\.php$/.test(name)) {
        if (!dryRun) rmSync(join(dir, name), { force: true });
        files++;
      }
    }
  }
  if (files) notes.push((dryRun ? "Would remove" : "Removed") + " " + files + " temporary helper file(s)");
  return notes.join(". ");
}
