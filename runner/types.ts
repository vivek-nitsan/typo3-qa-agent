import { z } from "zod";
import { StepSchema, validateSteps } from "./qa/steps.js";

// ==========================================
// 1. Discovery Schema (output of qa:discover)
// ==========================================

export const FieldItemSchema = z.object({
  value: z.string(),
  label: z.string(),
});

export const FieldSchema = z.object({
  name: z.string(),
  label: z.string(),
  type: z.string(),
  renderType: z.string().nullable().optional(),
  required: z.boolean().default(false),
  eval: z.array(z.string()).default([]),
  min: z.union([z.number(), z.string()]).nullable().optional(),
  max: z.union([z.number(), z.string()]).nullable().optional(),
  minitems: z.union([z.number(), z.string()]).nullable().optional(),
  maxitems: z.union([z.number(), z.string()]).nullable().optional(),
  default: z.unknown().nullable().optional(),
  enableRichtext: z.boolean().default(false),
  foreignTable: z.string().nullable().optional(),
  allowed: z.string().nullable().optional(),
  items: z.array(FieldItemSchema).default([]),
  sheet: z.string().optional(),
});

export const ContentElementSchema = z.object({
  availableInWizard: z.boolean().optional(),
  allowedOnPage: z.boolean().optional(),
  unavailableReason: z.string().optional(),
  extension: z.string().optional(),
  source: z.string().optional(),
  ctype: z.string(),
  label: z.string(),
  group: z.string().default("default"),
  description: z.string().default(""),
  isCustom: z.boolean().default(false),
  hasFlexForm: z.boolean().default(false),
  fields: z.array(FieldSchema).default([]),
});

export const PluginSchema = z.object({
  extension: z.string().optional(),
  source: z.string().optional(),
  availableInWizard: z.boolean().optional(),
  allowedOnPage: z.boolean().optional(),
  unavailableReason: z.string().optional(),
  registrationType: z.enum(["list_type", "ctype"]),
  identifier: z.string(),
  ctype: z.string(),
  listType: z.string().nullable().optional(),
  label: z.string(),
  flexFormFields: z.array(FieldSchema).default([]),
});

export const RecordTableCtrlSchema = z.object({
  label: z.string().default("uid"),
  labelAlt: z.string().nullable().optional(),
  type: z.string().nullable().optional(),
  hiddenField: z.string().nullable().optional(),
  deleteField: z.string().nullable().optional(),
  sortby: z.string().nullable().optional(),
  rootLevel: z.number().default(0),
  hideTable: z.boolean().default(false),
  ignorePageTypeRestriction: z.boolean().default(false),
});

export const RecordTableSchema = z.object({
  extension: z.string().optional(),
  source: z.string().optional(),
  allowedOnPage: z.boolean().optional(),
  allowedOnFolder: z.boolean().optional(),
  table: z.string(),
  title: z.string(),
  isCustom: z.boolean().default(true),
  ctrl: RecordTableCtrlSchema,
  storage: z.enum(["root", "any_page_or_folder", "sysfolder"]).default("sysfolder"),
  typeKeys: z.array(z.string()).default([]),
  fields: z.array(FieldSchema).default([]),
});

export const SiteLanguageSchema = z.object({
  languageId: z.number(),
  title: z.string(),
  base: z.string(),
  locale: z.string(),
  enabled: z.boolean(),
});

export const SiteSchema = z.object({
  identifier: z.string(),
  base: z.string(),
  rootPageId: z.number(),
  languages: z.array(SiteLanguageSchema).default([]),
});

export const ExtensionSchema = z.object({
  key: z.string(),
  composerName: z.string(),
  title: z.string(),
  version: z.string(),
  isCore: z.boolean(),
  source: z.string().optional(),
});

export const ModuleSchema = z.object({
  identifier: z.string(),
  parent: z.string().default(""),
  title: z.string(),
  path: z.string().default(""),
  standalone: z.boolean().default(false),
});

export const DiscoverySchema = z.object({
  availability: z.object({
    pid: z.number(),
    source: z.string().optional(),
    warning: z.string().optional(),
  }).optional(),
  schemaVersion: z.string().default("1.1"),
  discoveredAt: z.string(),
  source: z.enum(["cli", "ui-fallback"]).optional(),
  /** UI fallback only: inventories that could not be read from the backend UI (their arrays are empty, not "none exist"). */
  undetected: z.array(z.string()).optional(),
  typo3Version: z.string(),
  majorVersion: z.number(),
  phpVersion: z.string().default("unknown"),
  applicationContext: z.string().default("Development"),
  isProduction: z.boolean().default(false),
  sites: z.array(SiteSchema).default([]),
  contentElements: z.array(ContentElementSchema).default([]),
  plugins: z.array(PluginSchema).default([]),
  recordTables: z.array(RecordTableSchema).default([]),
  extensions: z.array(ExtensionSchema).default([]),
  modules: z.array(ModuleSchema).default([]),
  userPermissions: z.record(z.unknown()).nullable().optional(),
});

export type Discovery = z.infer<typeof DiscoverySchema>;
export type FieldDef = z.infer<typeof FieldSchema>;
export type ContentElementDef = z.infer<typeof ContentElementSchema>;
export type PluginDef = z.infer<typeof PluginSchema>;
export type RecordTableDef = z.infer<typeof RecordTableSchema>;

// ==========================================
// 2. Test Plan Schema (output of plan)
// ==========================================

export const TestActionSchema = z.enum([
  "create",
  "edit",
  "hide_unhide",
  "delete",
  "verify_frontend",
  "smoke_module",
]);

export const TestCaseSchema = z.object({
  extension: z.string().optional(),
  source: z.string().optional(),
  id: z.string(),
  name: z.string(),
  category: z.enum(["positive", "negative", "edge", "plugin", "lifecycle", "record", "module"]).default("positive"),
  targetType: z.enum(["content_element", "plugin", "record", "module", "steps"]),
  /** Only for targetType "steps": ordered browser steps written by the host agent. */
  steps: z.array(StepSchema).optional(),
  ctype: z.string().default(""),
  table: z.string().optional(),
  labelField: z.string().optional(),
  hiddenField: z.string().nullable().optional(),
  moduleIdentifier: z.string().optional(),
  listType: z.string().nullable().optional(),
  wizardGroup: z.string().optional(),
  useEditForm: z.boolean().optional(),
  skipReason: z.string().optional(),
  description: z.string().default(""),
  fields: z.record(z.union([z.string(), z.number(), z.boolean()])).default({}),
  flexFormFields: z.record(z.union([z.string(), z.number(), z.boolean()])).default({}),
  actions: z.array(TestActionSchema).default(["create", "verify_frontend"]),
  expectSaveSuccess: z.boolean().default(true),
  expectedFrontendText: z.array(z.string()).default([]),
  verifyWithPluginCtype: z.string().optional(),
});

export const TestPlanSchema = z.object({
  schemaVersion: z.string().default("1.1"),
  generatedAt: z.string().default(() => new Date().toISOString()),
  instruction: z.string().default(""),
  wholeTesting: z.boolean().default(false),
  forceHidden: z.boolean().optional(),
  aiProvider: z.string().default("Host Agent"),
  aiModel: z.string().optional(),
  typo3Version: z.string().default("unknown"),
  majorVersion: z.number().default(14),
  rootPageId: z.number().default(0),
  testCases: z.array(TestCaseSchema).min(1),
});

export type TestCase = z.infer<typeof TestCaseSchema>;
export type TestPlan = z.infer<typeof TestPlanSchema>;

/** Parse a plan written by the host agent and throw one readable error listing every problem. */
export function parseTestPlan(raw: unknown): TestPlan {
  const problems: string[] = [];
  const cases = raw && typeof raw === "object" && Array.isArray((raw as { testCases?: unknown }).testCases)
    ? ((raw as { testCases: unknown[] }).testCases)
    : null;
  if (!cases) problems.push('"testCases" must be an array with at least one test case.');
  cases?.forEach((c, i) => {
    const tc = c as Record<string, unknown>;
    const id = typeof tc?.id === "string" ? tc.id : "testCases[" + i + "]";
    if (tc?.targetType === "steps") problems.push(...validateSteps(tc.steps, id));
  });
  const parsed = TestPlanSchema.safeParse(raw);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const msg = issue.path.join(".") + ": " + issue.message;
      if (!problems.some((p) => p.includes(issue.message) && issue.path[0] === "testCases")) problems.push(msg);
    }
  }
  if (problems.length > 0 || !parsed.success) {
    throw new Error("The test plan is not valid:\n  - " + problems.join("\n  - ") + "\nSee skills/typo3-qa/references/plan-schema.md for the format and examples.");
  }
  return parsed.data!;
}

// ==========================================
// 3. QA Run Result Schema (output of run)
// ==========================================

export const IssueSchema = z.object({
  severity: z.enum(["critical", "high", "medium", "low", "info"]),
  title: z.string(),
  testCaseId: z.string().optional(),
  expected: z.string(),
  actual: z.string(),
  reproSteps: z.array(z.string()).default([]),
  likelyCause: z.string().optional(),
  suggestedFix: z.string().optional(),
  screenshot: z.string().optional(),
});

export const TestCaseResultSchema = z.object({
  id: z.string(),
  name: z.string(),
  category: z.string(),
  targetType: z.enum(["content_element", "plugin", "record", "module", "steps"]).default("content_element"),
  ctype: z.string().default(""),
  table: z.string().optional(),
  moduleIdentifier: z.string().optional(),
  status: z.enum(["passed", "failed", "skipped", "blocked"]),
  durationMs: z.number(),
  recordUid: z.number().nullable().optional(),
  frontendUrl: z.string().optional(),
  details: z.string().default(""),
  consoleErrors: z.array(z.string()).default([]),
  failedRequests: z.array(z.string()).default([]),
  phpErrors: z.array(z.string()).default([]),
  screenshots: z.array(z.string()).default([]),
  issues: z.array(IssueSchema).default([]),
});

export const QaRunResultSchema = z.object({
  schemaVersion: z.string().default("1.1"),
  mode: z.literal("qa"),
  runId: z.string(),
  startedAt: z.string(),
  finishedAt: z.string(),
  baseUrl: z.string(),
  typo3Version: z.string(),
  majorVersion: z.number(),
  phpVersion: z.string(),
  aiProvider: z.string(),
  aiModel: z.string().optional(),
  instruction: z.string(),
  wholeTesting: z.boolean().default(false),
  qaPageUid: z.number().nullable(),
  qaPageUrl: z.string().nullable(),
  qaFolderUid: z.number().nullable().optional(),
  manifestPath: z.string().nullable().optional(),
  dryRun: z.boolean().default(false),
  summary: z.object({
    total: z.number(),
    passed: z.number(),
    failed: z.number(),
    skipped: z.number(),
    blocked: z.number(),
  }),
  testedCTypes: z.array(z.string()).default([]),
  testedPlugins: z.array(z.string()).default([]),
  testedTables: z.array(z.string()).default([]),
  testedModules: z.array(z.string()).default([]),
  unavailable: z.array(z.object({
    type: z.enum(["content_element", "plugin", "record"]),
    name: z.string(),
    reason: z.string(),
  })).optional(),
  results: z.array(TestCaseResultSchema),
  issues: z.array(IssueSchema),
  codeCheck: z.lazy(() => CodeCheckResultSchema).optional(),
  a11y: z.array(z.lazy(() => A11yResultSchema)).optional(),
});

export type QaIssue = z.infer<typeof IssueSchema>;
export type TestCaseResult = z.infer<typeof TestCaseResultSchema>;
export type QaRunResult = z.infer<typeof QaRunResultSchema>;

// ==========================================
// 4. Compare Result & Verdict Schema
// ==========================================

export const DiffClassificationSchema = z.enum([
  "expected",
  "cosmetic",
  "regression",
]);

export const PageCompareSchema = z.object({
  slug: z.string(),
  baselineUrl: z.string(),
  candidateUrl: z.string(),
  baselineStatus: z.number(),
  candidateStatus: z.number(),
  baselineTitle: z.string().optional(),
  candidateTitle: z.string().optional(),
  baselineBrokenLinks: z.array(z.string()).optional(),
  candidateBrokenLinks: z.array(z.string()).optional(),
  pixelDiffRatio: z.number(),
  pixelDiffPixels: z.number(),
  totalPixels: z.number(),
  textSimilarity: z.number(),
  addedLines: z.array(z.string()).default([]),
  removedLines: z.array(z.string()).default([]),
  baselineConsoleErrors: z.array(z.string()).default([]),
  candidateConsoleErrors: z.array(z.string()).default([]),
  baselineFailedRequests: z.array(z.string()).default([]),
  candidateFailedRequests: z.array(z.string()).default([]),
  baselineScreenshot: z.string().optional(),
  candidateScreenshot: z.string().optional(),
  diffScreenshot: z.string().optional(),
  classification: DiffClassificationSchema,
  reason: z.string(),
});

export const InventoryDiffSchema = z.object({
  addedCTypes: z.array(z.string()).default([]),
  removedCTypes: z.array(z.string()).default([]),
  addedPlugins: z.array(z.string()).default([]),
  removedPlugins: z.array(z.string()).default([]),
  migratedPlugins: z.array(z.object({
    identifier: z.string(),
    from: z.string(),
    to: z.string(),
  })).default([]),
  addedExtensions: z.array(z.string()).default([]),
  removedExtensions: z.array(z.string()).default([]),
});

export const CompareVerdictSchema = z.object({
  verdict: z.enum(["matches", "matches with minor differences", "regressions found"]),
  parityScore: z.number().min(0).max(100),
  summary: z.string(),
  fixList: z.array(z.object({
    priority: z.enum(["P0", "P1", "P2"]),
    area: z.string(),
    classification: DiffClassificationSchema,
    description: z.string(),
    likelyCause: z.string().optional(),
    suggestedFix: z.string(),
  })).default([]),
});

export const CompareResultSchema = z.object({
  schemaVersion: z.string().default("1.0"),
  mode: z.literal("compare"),
  runId: z.string(),
  startedAt: z.string(),
  finishedAt: z.string(),
  aiProvider: z.string(),
  aiModel: z.string().optional(),
  baseline: z.object({
    url: z.string(),
    typo3Version: z.string(),
    majorVersion: z.number(),
    phpVersion: z.string().default("unknown"),
  }),
  candidate: z.object({
    url: z.string(),
    typo3Version: z.string(),
    majorVersion: z.number(),
    phpVersion: z.string().default("unknown"),
  }),
  changelogNotes: z.array(z.string()).default([]),
  inventoryDiff: InventoryDiffSchema.optional(),
  pages: z.array(PageCompareSchema),
  a11y: z.array(z.lazy(() => A11yResultSchema)).optional(),
  verdict: CompareVerdictSchema,
});

export type PageCompare = z.infer<typeof PageCompareSchema>;
export type InventoryDiff = z.infer<typeof InventoryDiffSchema>;
export type CompareVerdict = z.infer<typeof CompareVerdictSchema>;
export type CompareResult = z.infer<typeof CompareResultSchema>;

// ==========================================
// 5. Optional Code Quality Check Schema
// ==========================================

export const EscapedMutantSchema = z.object({
  file: z.string(),
  line: z.number(),
  mutator: z.string(),
  diff: z.string(),
});

export const CodeToolStatusSchema = z.enum(["passed", "failed", "skipped"]);

export const CodeCheckResultSchema = z.object({
  schemaVersion: z.string().default("1.0"),
  mode: z.literal("code").default("code"),
  runId: z.string(),
  checkedAt: z.string(),
  extensionPath: z.string(),
  phpstan: z.object({
    status: CodeToolStatusSchema,
    level: z.string().optional(),
    errorCount: z.number().default(0),
    messages: z.array(z.string()).default([]),
    reason: z.string().optional(),
    installHint: z.string().optional(),
  }),
  phpunit: z.object({
    status: CodeToolStatusSchema,
    tests: z.number().default(0),
    assertions: z.number().default(0),
    failures: z.number().default(0),
    summary: z.string().default(""),
    reason: z.string().optional(),
    installHint: z.string().optional(),
  }),
  infection: z.object({
    status: CodeToolStatusSchema,
    coverageDriver: z.string().nullable().optional(),
    msi: z.number().nullable().optional(),
    coveredMsi: z.number().nullable().optional(),
    totalMutants: z.number().default(0),
    killed: z.number().default(0),
    escaped: z.number().default(0),
    timedOut: z.number().default(0),
    notCovered: z.number().default(0),
    escapedMutants: z.array(EscapedMutantSchema).default([]),
    reason: z.string().optional(),
    installHint: z.string().optional(),
  }),
});

export type CodeCheckResult = z.infer<typeof CodeCheckResultSchema>;
export type EscapedMutant = z.infer<typeof EscapedMutantSchema>;

// ==========================================
// 6. Accessibility (axe-core) Schema
// ==========================================

export const A11yViolationSchema = z.object({
  id: z.string(),
  impact: z.enum(["critical", "serious", "moderate", "minor"]),
  description: z.string(),
  helpUrl: z.string(),
  nodes: z.number(),
});

export const A11yResultSchema = z.object({
  url: z.string(),
  totalViolations: z.number(),
  byImpact: z.object({
    critical: z.number(),
    serious: z.number(),
    moderate: z.number(),
    minor: z.number(),
  }),
  violations: z.array(A11yViolationSchema).default([]),
  error: z.string().optional(),
});

export type A11yResult = z.infer<typeof A11yResultSchema>;
