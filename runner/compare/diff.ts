import { readFileSync, writeFileSync } from "node:fs";
import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import { Discovery, InventoryDiff } from "../types.js";

function padPngToSize(src: PNG, width: number, height: number): PNG {
  if (src.width === width && src.height === height) return src;
  const out = new PNG({ width, height, fill: true });
  out.data.fill(255);
  for (let y = 0; y < src.height; y++) {
    for (let x = 0; x < src.width; x++) {
      const si = (src.width * y + x) << 2;
      const di = (width * y + x) << 2;
      out.data[di] = src.data[si];
      out.data[di + 1] = src.data[si + 1];
      out.data[di + 2] = src.data[si + 2];
      out.data[di + 3] = src.data[si + 3];
    }
  }
  return out;
}

export function diffScreenshots(
  baselinePath: string,
  candidatePath: string,
  diffOutPath: string,
  threshold = 0.15,
): { diffPixels: number; totalPixels: number; diffRatio: number } {
  const imgA = PNG.sync.read(readFileSync(baselinePath));
  const imgB = PNG.sync.read(readFileSync(candidatePath));

  const width = Math.max(imgA.width, imgB.width);
  const height = Math.max(imgA.height, imgB.height);
  const paddedA = padPngToSize(imgA, width, height);
  const paddedB = padPngToSize(imgB, width, height);
  const diff = new PNG({ width, height });

  const diffPixels = pixelmatch(paddedA.data, paddedB.data, diff.data, width, height, {
    threshold,
    includeAA: false,
  });

  writeFileSync(diffOutPath, PNG.sync.write(diff));
  const totalPixels = width * height;
  return {
    diffPixels,
    totalPixels,
    diffRatio: totalPixels > 0 ? diffPixels / totalPixels : 0,
  };
}

export function normalizeTextLines(rawText: string): string[] {
  return rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter((l) => l.length > 0);
}

export function diffTextContent(
  baselineText: string,
  candidateText: string,
): { similarity: number; addedLines: string[]; removedLines: string[] } {
  const baseLines = normalizeTextLines(baselineText);
  const candLines = normalizeTextLines(candidateText);

  const baseSet = new Set(baseLines);
  const candSet = new Set(candLines);

  const addedLines = candLines.filter((l) => !baseSet.has(l));
  const removedLines = baseLines.filter((l) => !candSet.has(l));

  const intersectionCount = baseLines.filter((l) => candSet.has(l)).length;
  const unionCount = new Set([...baseLines, ...candLines]).size;
  const similarity = unionCount === 0 ? 1 : intersectionCount / unionCount;

  return { similarity, addedLines, removedLines };
}

export function diffDiscoveries(baseline: Discovery, candidate: Discovery): InventoryDiff {
  const baseCTypes = new Set(baseline.contentElements.map((c) => c.ctype));
  const candCTypes = new Set(candidate.contentElements.map((c) => c.ctype));

  const addedCTypes = Array.from(candCTypes).filter((c) => !baseCTypes.has(c));
  const removedCTypes = Array.from(baseCTypes).filter((c) => !candCTypes.has(c));

  const basePlugins = new Map(baseline.plugins.map((p) => [p.identifier, p]));
  const candPlugins = new Map(candidate.plugins.map((p) => [p.identifier, p]));

  const addedPlugins = Array.from(candPlugins.keys()).filter((k) => !basePlugins.has(k));
  const removedPlugins = Array.from(basePlugins.keys()).filter((k) => !candPlugins.has(k));
  const migratedPlugins: InventoryDiff["migratedPlugins"] = [];

  for (const [id, bp] of basePlugins) {
    const cp = candPlugins.get(id);
    if (cp && bp.registrationType !== cp.registrationType) {
      migratedPlugins.push({
        identifier: id,
        from: bp.registrationType,
        to: cp.registrationType,
      });
    }
  }

  const baseExts = new Set(baseline.extensions.map((e) => e.key));
  const candExts = new Set(candidate.extensions.map((e) => e.key));

  return {
    addedCTypes,
    removedCTypes,
    addedPlugins,
    removedPlugins,
    migratedPlugins,
    addedExtensions: Array.from(candExts).filter((e) => !baseExts.has(e)),
    removedExtensions: Array.from(baseExts).filter((e) => !candExts.has(e)),
  };
}
