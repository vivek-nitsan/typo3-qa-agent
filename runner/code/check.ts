import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { generateRunId } from "../config.js";
import { CodeCheckResult, EscapedMutant } from "../types.js";

export interface CodeCheckOptions {
  extensionPath: string;
  runId?: string;
  maxEscaped?: number;
  threads?: number;
  timeoutSec?: number;
  phpBin?: string;
  disableCoverageCheckForTest?: boolean;
  bootstrapTests?: boolean;
}

export function resolveExtensionPath(inputPath: string): string {
  const direct = resolve(inputPath);
  if (existsSync(direct)) return direct;
  const underPackages = resolve("packages", inputPath);
  if (existsSync(underPackages)) return underPackages;
  throw new Error(`Extension path not found: tried "${direct}" and "${underPackages}".`);
}

function findVendorBin(extPath: string, toolName: string): string | null {
  let cur = extPath;
  for (let i = 0; i < 5; i++) {
    const candidate = join(cur, "vendor", "bin", toolName);
    if (existsSync(candidate)) return candidate;
    const parent = dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  const which = spawnSync("which", [toolName], { encoding: "utf8" });
  if (which.status === 0 && which.stdout.trim()) {
    return which.stdout.trim();
  }
  return null;
}

export function detectPhpCoverageDriver(phpBin = "php"): string | null {
  const res = spawnSync(phpBin, ["-m"], { encoding: "utf8", timeout: 5000 });
  if (res.status !== 0) return null;
  const mods = res.stdout.toLowerCase().split(/\r?\n/).map((s) => s.trim());
  if (mods.includes("pcov")) return "pcov";
  if (mods.includes("xdebug")) return "xdebug";
  const phpdbg = spawnSync("which", ["phpdbg"], { encoding: "utf8" });
  if (phpdbg.status === 0 && phpdbg.stdout.trim()) return "phpdbg";
  return null;
}

export function parseInfectionJsonLog(
  rawJson: string,
  maxEscaped = 10,
): {
  msi: number | null;
  coveredMsi: number | null;
  totalMutants: number;
  killed: number;
  escaped: number;
  timedOut: number;
  notCovered: number;
  escapedMutants: EscapedMutant[];
} {
  const data = JSON.parse(rawJson) as {
    stats?: {
      totalMutantsCount?: number;
      killedCount?: number;
      escapedCount?: number;
      timeOutCount?: number;
      notCoveredCount?: number;
      msi?: number;
      coveredCodeMsi?: number;
    };
    escaped?: Array<{
      mutator?: { originalFilePath?: string; originalStartLine?: number; mutatorName?: string };
      diff?: string;
    }>;
  };
  const s = data.stats ?? {};
  const escapedMutants: EscapedMutant[] = (data.escaped ?? []).slice(0, maxEscaped).map((e) => ({
    file: e.mutator?.originalFilePath ?? "unknown",
    line: e.mutator?.originalStartLine ?? 0,
    mutator: e.mutator?.mutatorName ?? "UnknownMutator",
    diff: (e.diff ?? "").split("\n").slice(0, 8).join("\n"),
  }));

  return {
    msi: typeof s.msi === "number" ? Math.round(s.msi * 10) / 10 : null,
    coveredMsi: typeof s.coveredCodeMsi === "number" ? Math.round(s.coveredCodeMsi * 10) / 10 : null,
    totalMutants: s.totalMutantsCount ?? 0,
    killed: s.killedCount ?? 0,
    escaped: s.escapedCount ?? escapedMutants.length,
    timedOut: s.timeOutCount ?? 0,
    notCovered: s.notCoveredCount ?? 0,
    escapedMutants,
  };
}

export function runCodeCheck(options: CodeCheckOptions): CodeCheckResult {
  const extPath = resolveExtensionPath(options.extensionPath);
  const runId = options.runId ?? generateRunId();
  const maxEscaped = options.maxEscaped ?? 10;
  const phpBin = options.phpBin ?? "php";
  const classesDir = join(extPath, "Classes");
  const testsDir = join(extPath, "Tests");
  const unitTestsDir = existsSync(join(testsDir, "Unit")) ? join(testsDir, "Unit") : testsDir;
  if (options.bootstrapTests) {
    const skillSetup = [
      resolve(".agents/skills/typo3-testing/scripts/setup-testing.sh"),
      resolve(".cursor/skills/typo3-testing/scripts/setup-testing.sh"),
    ].find((p) => existsSync(p));
    if (skillSetup) {
      spawnSync("bash", [skillSetup, extPath], { cwd: extPath, encoding: "utf8", timeout: 120_000, stdio: "inherit" });
    } else {
      console.warn("[code] --bootstrap-tests requested, but typo3-testing skill not installed. Run 'npx qa-agent doctor --with-testing-skill'.");
    }
  }
  const runTestsSh = join(extPath, "Build", "Scripts", "runTests.sh");
  const hasRunTestsSh = existsSync(runTestsSh);

  if (hasRunTestsSh) {
    const runSuite = (suite: string) =>
      spawnSync("bash", [runTestsSh, "-s", suite], { cwd: extPath, encoding: "utf8", timeout: 180_000 });

    const pProc = runSuite("phpstan");
    const uProc = runSuite("unit");
    const mProc = runSuite("mutation");
    const pOut = (pProc.stdout + "\n" + pProc.stderr).trim();
    const uOut = (uProc.stdout + "\n" + uProc.stderr).replace(/\u001b\[[0-9;]*m/g, "").trim();
    const uTests = Number(uOut.match(/Tests:\s*(\d+)/)?.[1] ?? uOut.match(/OK \((\d+) tests?/)?.[1] ?? 0);
    const uAssertions = Number(uOut.match(/Assertions:\s*(\d+)/)?.[1] ?? uOut.match(/(\d+) assertions?\)/)?.[1] ?? 0);
    const uFailed = Number(uOut.match(/Failures:\s*(\d+)/)?.[1] ?? 0) + Number(uOut.match(/Errors:\s*(\d+)/)?.[1] ?? 0);
    const uPassed = uFailed === 0 && (uProc.status === 0 || /\bOK\b/.test(uOut));
    const mOut = (mProc.stdout + "\n" + mProc.stderr).trim();
    const msiMatch = mOut.match(/Mutation Score Indicator \(MSI\):\s*(\d+(?:\.\d+)?)%/i);
    const covMatch = mOut.match(/Covered Code MSI:\s*(\d+(?:\.\d+)?)%/i);

    return {
      schemaVersion: "1.0",
      mode: "code",
      runId,
      checkedAt: new Date().toISOString(),
      extensionPath: extPath,
      phpstan: {
        status: pProc.status === 0 ? "passed" : "failed",
        level: "runTests.sh",
        errorCount: pProc.status === 0 ? 0 : 1,
        messages: pProc.status === 0 ? [] : [pOut.slice(-400)],
      },
      phpunit: {
        status: uPassed ? "passed" : "failed",
        tests: uTests,
        assertions: uAssertions,
        failures: uFailed || (uPassed ? 0 : 1),
        summary: uOut.split("\n").slice(-5).join(" | ").slice(0, 300),
      },
      infection: {
        status: mProc.status === 0 ? "passed" : mOut.includes("not found") || mOut.includes("Invalid") ? "skipped" : "failed",
        coverageDriver: detectPhpCoverageDriver(phpBin),
        msi: msiMatch ? Number(msiMatch[1]) : null,
        coveredMsi: covMatch ? Number(covMatch[1]) : null,
        totalMutants: 0,
        killed: 0,
        escaped: 0,
        timedOut: 0,
        notCovered: 0,
        escapedMutants: [],
        reason: mProc.status === 0 ? undefined : mOut.slice(-300),
      },
    };
  }

  // ====================================================
  // 1. PHPStan
  // ====================================================
  let phpstanRes: CodeCheckResult["phpstan"];
  const phpstanBin = findVendorBin(extPath, "phpstan");
  if (!phpstanBin) {
    phpstanRes = {
      status: "skipped",
      errorCount: 0,
      messages: [],
      reason: "PHPStan binary not found in vendor/bin or PATH.",
      installHint: "composer require --dev phpstan/phpstan saschaegerer/phpstan-typo3",
    };
  } else if (!existsSync(classesDir)) {
    phpstanRes = {
      status: "skipped",
      errorCount: 0,
      messages: [],
      reason: `No Classes/ directory found in ${extPath}.`,
    };
  } else {
    const ownConfig = ["phpstan.neon", "phpstan.neon.dist", "Build/phpstan.neon"]
      .map((f) => join(extPath, f))
      .find((p) => existsSync(p));
    const args = ["analyse", "--error-format=json", "--no-progress"];
    let level = "5";
    if (ownConfig) {
      args.push("-c", ownConfig);
      level = "config";
    } else {
      args.push("--level=5", classesDir);
    }

    const proc = spawnSync(phpstanBin, args, { cwd: extPath, encoding: "utf8", timeout: 120_000 });
    let errorCount = 0;
    const messages: string[] = [];
    try {
      const start = proc.stdout.indexOf("{");
      if (start >= 0) {
        const parsed = JSON.parse(proc.stdout.slice(start)) as {
          totals?: { file_errors?: number; errors?: number };
          files?: Record<string, { messages?: Array<{ line?: number; message?: string }> }>;
        };
        errorCount = (parsed.totals?.file_errors ?? 0) + (parsed.totals?.errors ?? 0);
        for (const [file, info] of Object.entries(parsed.files ?? {})) {
          for (const m of (info.messages ?? []).slice(0, 10)) {
            messages.push(`${file}:${m.line ?? 0} — ${m.message ?? ""}`);
          }
        }
      }
    } catch {
      if (proc.status !== 0) {
        messages.push((proc.stderr || proc.stdout).slice(0, 400));
        errorCount = 1;
      }
    }

    phpstanRes = {
      status: proc.status === 0 && errorCount === 0 ? "passed" : "failed",
      level,
      errorCount,
      messages: messages.slice(0, 20),
    };
  }

  // ====================================================
  // 2. PHPUnit
  // ====================================================
  let phpunitRes: CodeCheckResult["phpunit"];
  const phpunitBin = findVendorBin(extPath, "phpunit");
  const hasTests = existsSync(unitTestsDir);
  if (!phpunitBin) {
    const noTestSetup = !existsSync(testsDir) && !hasRunTestsSh;
    phpunitRes = {
      status: "skipped",
      tests: 0,
      assertions: 0,
      failures: 0,
      summary: "",
      reason: noTestSetup
        ? `No tests found in ${extPath} (no Tests/ directory or Build/Scripts/runTests.sh), and PHPUnit is not installed.`
        : "PHPUnit binary not found in vendor/bin or PATH.",
      installHint: noTestSetup
        ? "Bootstrap tests with the typo3-testing skill's scripts/setup-testing.sh (install via: npx qa-agent doctor --with-testing-skill), or rerun with --bootstrap-tests."
        : "composer require --dev phpunit/phpunit",
    };
  } else if (!hasTests) {
    phpunitRes = {
      status: "skipped",
      tests: 0,
      assertions: 0,
      failures: 0,
      summary: "",
      reason: `No Tests/ directory or Build/Scripts/runTests.sh found in ${extPath}.`,
      installHint: "Bootstrap tests with typo3-testing skill's scripts/setup-testing.sh (install via: npx qa-agent doctor --with-testing-skill)",
    };
  } else {
    const phpunitCfg = [
      "phpunit.xml",
      "phpunit.xml.dist",
      "Tests/Unit/phpunit.xml",
      "Build/phpunit/UnitTests.xml",
    ]
      .map((f) => join(extPath, f))
      .find((p) => existsSync(p));
    const args = phpunitCfg ? ["-c", phpunitCfg] : [unitTestsDir];
    const proc = spawnSync(phpunitBin, args, { cwd: extPath, encoding: "utf8", timeout: 120_000 });
    // Strip ANSI colours (PHPUnit 10+ colourises the summary) before parsing.
    const out = (proc.stdout + "\n" + proc.stderr).replace(/\u001b\[[0-9;]*m/g, "").trim();
    const okMatch = out.match(/OK \((\d+) tests?, (\d+) assertions?\)/);
    const failMatch = out.match(/Tests:\s*(\d+),\s*Assertions:\s*(\d+)(?:,\s*Failures:\s*(\d+))?/);
    const tests = okMatch ? Number(okMatch[1]) : failMatch ? Number(failMatch[1]) : 0;
    const assertions = okMatch ? Number(okMatch[2]) : failMatch ? Number(failMatch[2]) : 0;
    const errors = Number(out.match(/Errors:\s*(\d+)/)?.[1] ?? 0);
    const failedCount = Number(failMatch?.[3] ?? 0);
    const noTests = /No tests executed/i.test(out);
    // PHPUnit 10+ exits non-zero for warnings/deprecations ("OK, but there were issues!");
    // that is still a passing test run as long as no test failed or errored.
    const passed = !noTests && failedCount === 0 && errors === 0 && (proc.status === 0 || /\bOK\b/.test(out));
    const failures = failedCount + errors || (passed ? 0 : 1);

    if (noTests) {
      phpunitRes = {
        status: "skipped",
        tests: 0,
        assertions: 0,
        failures: 0,
        summary: "No tests executed.",
        reason: "Test configuration exists but no test cases were found.",
        installHint: "Generate tests with the typo3-testing skill's scripts/generate-test.sh (install via: npx qa-agent doctor --with-testing-skill)",
      };
    } else
    phpunitRes = {
      status: passed ? "passed" : "failed",
      tests,
      assertions,
      failures,
      summary: out.split("\n").slice(-5).join(" | ").slice(0, 300),
    };
  }

  // ====================================================
  // 3. Infection (Mutation Testing)
  // ====================================================
  let infectionRes: CodeCheckResult["infection"];
  const infectionBin = findVendorBin(extPath, "infection");
  const coverageDriver = options.disableCoverageCheckForTest ? null : detectPhpCoverageDriver(phpBin);

  if (!infectionBin) {
    infectionRes = {
      status: "skipped",
      coverageDriver,
      totalMutants: 0,
      killed: 0,
      escaped: 0,
      timedOut: 0,
      notCovered: 0,
      escapedMutants: [],
      reason: "Infection binary not found in vendor/bin or PATH.",
      installHint: "composer require --dev infection/infection",
    };
  } else if (phpunitRes.status !== "passed") {
    infectionRes = {
      status: "skipped",
      coverageDriver,
      totalMutants: 0,
      killed: 0,
      escaped: 0,
      timedOut: 0,
      notCovered: 0,
      escapedMutants: [],
      reason: "Infection requires passing PHPUnit tests first.",
      installHint: "Add PHPUnit tests under Tests/Unit/ and ensure they pass.",
    };
  } else if (!coverageDriver) {
    infectionRes = {
      status: "skipped",
      coverageDriver: null,
      totalMutants: 0,
      killed: 0,
      escaped: 0,
      timedOut: 0,
      notCovered: 0,
      escapedMutants: [],
      reason: "No PHP coverage driver detected (requires PCOV, Xdebug, or phpdbg).",
      installHint: "Install PCOV (e.g. apt install php-pcov or pecl install pcov) or Xdebug.",
    };
  } else {
    const tmp = mkdtempSync(join(tmpdir(), "qa-infection-"));
    try {
      const jsonLog = join(tmp, "infection-log.json");
      const ownInfCfg = ["infection.json5", "infection.json", "infection.json.dist"]
        .map((f) => join(extPath, f))
        .find((p) => existsSync(p));
      let cfgPath = ownInfCfg;
      if (!cfgPath) {
        cfgPath = join(tmp, "infection.json5");
        const phpunitCfg = ["phpunit.xml", "phpunit.xml.dist", "Tests/Unit/phpunit.xml", "Build/phpunit/UnitTests.xml"]
          .map((f) => join(extPath, f))
          .find((p) => existsSync(p));
        const cfgObj: Record<string, unknown> = {
          $schema: "https://raw.githubusercontent.com/infection/infection/0.29.0/resources/schema.json",
          source: { directories: [existsSync(classesDir) ? classesDir : extPath] },
          logs: { json: jsonLog },
          mutators: { "@default": true },
          timeout: options.timeoutSec ?? 10,
        };
        if (phpunitCfg && /^phpunit\.xml(\.dist)?$/.test(phpunitCfg.split("/").pop() ?? "")) {
          cfgObj.phpUnit = { configDir: dirname(phpunitCfg) };
        } else if (phpunitCfg) {
          // e.g. Build/phpunit/UnitTests.xml (typo3-testing skill layout): Infection only looks for phpunit.xml,
          // so write a copy named phpunit.xml into the temp dir with relative paths made absolute.
          const cfgDir = dirname(phpunitCfg);
          const xml = readFileSync(phpunitCfg, "utf8").replace(
            /(bootstrap|xsi:noNamespaceSchemaLocation)="([^"]+)"|<directory(?:\s[^>]*)?>([^<]+)<\/directory>|<exclude>([^<]+)<\/exclude>/g,
            (m, attr, attrVal, dirVal, exclVal) => {
              const val = (attrVal ?? dirVal ?? exclVal) as string;
              if (val.startsWith("/") || /^[a-z]+:/i.test(val)) return m;
              return m.replace(val, resolve(cfgDir, val));
            },
          );
          writeFileSync(join(tmp, "phpunit.xml"), xml, "utf8");
          cfgObj.phpUnit = { configDir: tmp };
        }
        writeFileSync(cfgPath, JSON.stringify(cfgObj, null, 2), "utf8");
      }

      const args = [
        `--configuration=${cfgPath}`,
        `--threads=${options.threads ?? 4}`,
        `--logger-json=${jsonLog}`,
        "--no-interaction",
        "--no-progress",
      ];
      if (coverageDriver === "phpdbg") {
        args.push("--initial-tests-php-options=-d pcov.enabled=0");
      }

      const proc = spawnSync(infectionBin, args, {
        cwd: extPath,
        encoding: "utf8",
        timeout: 180_000,
        env: { ...process.env, XDEBUG_MODE: "coverage" },
      });

      if (existsSync(jsonLog)) {
        const parsed = parseInfectionJsonLog(readFileSync(jsonLog, "utf8"), maxEscaped);
        infectionRes = {
          status: proc.status === 0 || parsed.totalMutants > 0 ? "passed" : "failed",
          coverageDriver,
          ...parsed,
        };
      } else {
        infectionRes = {
          status: "failed",
          coverageDriver,
          msi: null,
          coveredMsi: null,
          totalMutants: 0,
          killed: 0,
          escaped: 0,
          timedOut: 0,
          notCovered: 0,
          escapedMutants: [],
          reason: `Infection did not produce JSON log: ${(proc.stderr || proc.stdout).slice(0, 300)}`,
        };
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  }

  return {
    schemaVersion: "1.0",
    mode: "code",
    runId,
    checkedAt: new Date().toISOString(),
    extensionPath: extPath,
    phpstan: phpstanRes,
    phpunit: phpunitRes,
    infection: infectionRes,
  };
}
