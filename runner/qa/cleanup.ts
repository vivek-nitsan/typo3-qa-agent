import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";
import { assertWriteAllowed, QaConfig } from "../config.js";
import { runTypo3Cli } from "./discover.js";

export interface CleanupOptions {
  runId: string;
  config: QaConfig;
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
  details: string;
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

  if (!config.typo3Cli) {
    throw new Error(
      "QA_TYPO3_CLI is not configured. Set QA_TYPO3_CLI (e.g. 'ddev exec vendor/bin/typo3') so qa:cleanup can delete tagged records safely via DataHandler.",
    );
  }

  const args = ["qa:cleanup", `--run-id=${runId.trim()}`, "--json"];
  if (options.dryRun ?? config.dryRun) args.push("--dry-run");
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
    pagesFound?: number[];
    contentElementsFound?: number[];
    error?: string;
  };

  if (!parsed.ok) {
    throw new Error(`qa:cleanup failed: ${parsed.error ?? raw}`);
  }

  return {
    ok: true,
    dryRun: Boolean(parsed.dryRun),
    runId: runId.trim(),
    deletedPages: parsed.deletedPages ?? 0,
    deletedContentElements: parsed.deletedContentElements ?? 0,
    details: parsed.dryRun
      ? `Dry-run found ${parsed.pagesFound?.length ?? 0} page(s) and ${parsed.contentElementsFound?.length ?? 0} content element(s) tagged [QA-AGENT ${runId.trim()}].`
      : `Deleted ${parsed.deletedPages ?? 0} page(s) and ${parsed.deletedContentElements ?? 0} content element(s) tagged [QA-AGENT ${runId.trim()}].`,
  };
}
