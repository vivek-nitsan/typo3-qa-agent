import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

interface ChangelogStep {
  fromMajor: number;
  toMajor: number;
  notes: string[];
  expectedRemovals: string[];
}

const here = dirname(fileURLToPath(import.meta.url));

function loadStep(fromMajor: number, toMajor: number): ChangelogStep | null {
  try {
    const file = resolve(here, `${fromMajor}-to-${toMajor}.json`);
    return JSON.parse(readFileSync(file, "utf8")) as ChangelogStep;
  } catch {
    return null;
  }
}

/**
 * Chains changelog knowledge files between any two TYPO3 major versions
 * (e.g. 12 -> 14 chains 12-to-13 and 13-to-14).
 */
export function getChangelogChain(sourceMajor: number, targetMajor: number): {
  notes: string[];
  expectedRemovals: string[];
} {
  const notes: string[] = [];
  const expectedRemovals: string[] = [];

  if (sourceMajor === targetMajor) {
    notes.push(`Same-version comparison (TYPO3 v${sourceMajor} -> v${targetMajor}): no core breaking changes expected.`);
    return { notes, expectedRemovals };
  }

  const start = Math.min(sourceMajor, targetMajor);
  const end = Math.max(sourceMajor, targetMajor);
  for (let v = start; v < end; v++) {
    const step = loadStep(v, v + 1);
    if (step) {
      notes.push(...step.notes);
      expectedRemovals.push(...step.expectedRemovals);
    } else {
      notes.push(`No built-in changelog file for TYPO3 v${v} -> v${v + 1}; relying on runtime and DOM comparison.`);
    }
  }

  return { notes, expectedRemovals };
}
