import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { BrowserContext, Frame, Locator, Page, Response } from "playwright";
import { formatSiteError, parseSiteError, SiteError } from "./errors.js";
import { z } from "zod";
import { detectPhpOrTypo3ErrorsInHtml, Typo3Adapter } from "../adapters/base.js";
import { QaConfig, typo3CliCwd } from "../config.js";

const role = z.enum(["admin", "editor"]);
const text = z.string().min(1);

export const StepSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("login"), as: role.default("admin") }),
  z.object({ action: z.literal("gotoModule"), name: text }),
  z.object({ action: z.literal("gotoUrl"), path: z.string(), area: z.enum(["frontend", "backend"]).default("frontend") }),
  z.object({ action: z.literal("click"), selector: z.string().optional(), role: z.string().optional(), text: z.string().optional(), label: z.string().optional() }),
  z.object({ action: z.literal("fill"), label: z.string().optional(), fieldName: z.string().optional(), selector: z.string().optional(), value: z.union([z.string(), z.number()]) }),
  z.object({ action: z.literal("select"), label: z.string().optional(), fieldName: z.string().optional(), option: z.union([z.string(), z.number()]) }),
  z.object({ action: z.literal("check"), label: z.string().optional(), fieldName: z.string().optional(), checked: z.boolean().default(true) }),
  z.object({ action: z.literal("save") }),
  z.object({ action: z.literal("expectVisible"), text: z.string().optional(), selector: z.string().optional() }),
  z.object({ action: z.literal("expectHidden"), text: z.string().optional(), selector: z.string().optional() }),
  z.object({ action: z.literal("expectText"), text: text }),
  z.object({ action: z.literal("expectNoErrors") }),
  z.object({ action: z.literal("expectStatus"), status: z.number().int() }),
  z.object({ action: z.literal("screenshot"), name: text }),
  z.object({ action: z.literal("createRecord"), table: text, values: z.record(z.union([z.string(), z.number(), z.boolean()])).default({}), pid: z.number().int().optional() }),
]);

export type Step = z.infer<typeof StepSchema>;

export const STEP_ACTIONS = [
  "login", "gotoModule", "gotoUrl", "click", "fill", "select", "check", "save",
  "expectVisible", "expectHidden", "expectText", "expectNoErrors", "expectStatus", "screenshot", "createRecord",
];

export function validateSteps(steps: unknown, caseId: string): string[] {
  const errors: string[] = [];
  if (!Array.isArray(steps) || steps.length === 0) return [caseId + ': "steps" must be a non-empty array.'];
  steps.forEach((step, i) => {
    const where = caseId + " step " + (i + 1);
    if (!step || typeof step !== "object") {
      errors.push(where + ": must be an object.");
      return;
    }
    const s = step as Record<string, unknown>;
    if (typeof s.action !== "string" || !STEP_ACTIONS.includes(s.action)) {
      errors.push(where + ': unknown action "' + String(s.action) + '". Use one of: ' + STEP_ACTIONS.join(", ") + ".");
      return;
    }
    const parsed = StepSchema.safeParse(s);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) errors.push(where + " (" + s.action + "): " + (issue.path.join(".") || "step") + " " + issue.message);
    }
    if ((s.action === "expectVisible" || s.action === "expectHidden") && !s.text && !s.selector) errors.push(where + " (" + s.action + '): add "text" or "selector".');
    if (s.action === "click" && !s.selector && !s.text && !s.label) errors.push(where + ' (click): add "text", "label" or "selector".');
    if (s.action === "fill" && !s.selector && !s.label && !s.fieldName) errors.push(where + ' (fill): add "label", "fieldName" or "selector".');
    if (s.action === "select" && !s.label && !s.fieldName) errors.push(where + ' (select): add "label" or "fieldName".');
  });
  return errors;
}

export interface StepsContext {
  config: QaConfig;
  context: BrowserContext;
  adapter: Typo3Adapter;
  runId: string;
  shotsDir: string;
  manifestRecords: { table: string; uid: number; pid: number }[];
  parentPid?: number;
  frontendBase?: string;
}

export interface StepsOutcome {
  passed: boolean;
  log: string[];
  failures: string[];
  screenshots: string[];
  consoleErrors: string[];
  failedRequests: string[];
  phpErrors: string[];
  siteError?: { error: SiteError; area: string };
}

type Scope = Page | Frame;

export async function runStepsCase(inputSteps: Step[], ctx: StepsContext, caseId: string): Promise<StepsOutcome> {
  // "{{runId}}" in any string is replaced with the run ID, e.g. the slug /qa-agent-<runId> of a created QA page.
  const steps = JSON.parse(JSON.stringify(inputSteps).split("{{runId}}").join(ctx.runId)) as Step[];
  const out: StepsOutcome = { passed: true, log: [], failures: [], screenshots: [], consoleErrors: [], failedRequests: [], phpErrors: [] };
  // Own browser context: logging in as a role clears cookies, and that must not log out the suite's admin pages.
  const ownContext = await ctx.context.browser()!.newContext({ viewport: { width: 1440, height: 900 } });
  let page = await ownContext.newPage();
  let area: "frontend" | "backend" = "backend";
  let loggedInAs: "admin" | "editor" | null = null;
  let lastStatus: number | null = null;
  const serverErrors: Response[] = [];

  const attach = (p: Page) => {
    p.on("console", (m) => {
      if (m.type() === "error") out.consoleErrors.push(m.text().slice(0, 300));
    });
    p.on("response", (r) => {
      if (r.status() >= 400 && !r.url().includes("favicon")) out.failedRequests.push("HTTP " + r.status() + " " + r.url());
      if (r.status() >= 500 && ["document", "xhr", "fetch"].includes(r.request().resourceType())) serverErrors.push(r);
    });
  };
  attach(page);


  const findSiteError = async (includeFlash = false): Promise<{ error: SiteError; area: string } | null> => {
    const areaOf = (url: string) => new URL(url, ctx.config.baseUrl).pathname.includes("/typo3") ? "Backend" : area === "frontend" ? "Frontend" : "Backend";
    for (const f of page.frames()) {
      const html = await f.content().catch(() => "");
      const r = serverErrors.find((item) => item.url() === f.url());
      const error = html ? parseSiteError(html, f.url(), r?.status()) : null;
      if (error) return { error, area: areaOf(f.url()) };
    }
    for (const r of serverErrors) {
      const body = await r.text().catch(() => "");
      const error = parseSiteError(body, r.url(), r.status());
      if (error && (r.request().resourceType() === "document" || error.file || /Whoops|Oops, an error occurred|Uncaught TYPO3 Exception/i.test(body))) {
        return { error, area: areaOf(r.url()) };
      }
    }
    if (includeFlash) {
      for (const f of page.frames()) {
        const flashes = await f.locator(".alert-danger, .callout-danger").allInnerTexts().catch(() => [] as string[]);
        const message = flashes.map((x) => x.trim().replace(/\s+/g, " ")).filter(Boolean)[0];
        if (message) {
          const error = parseSiteError(message, f.url(), 500);
          if (error) {
            delete error.status;
            return { error, area: areaOf(f.url()) };
          }
        }
      }
    }
    return null;
  };

  const contentFrame = async (): Promise<Frame | null> => {
    if (area !== "backend") return null;
    const handle = await page.$('iframe[name="list_frame"], #typo3-contentIframe').catch(() => null);
    return handle ? await handle.contentFrame() : null;
  };

  const scopes = async (): Promise<Scope[]> => {
    const list: Scope[] = [];
    const cf = await contentFrame();
    if (cf) list.push(cf);
    list.push(page);
    for (const f of page.frames()) if (f !== page.mainFrame() && f !== cf) list.push(f);
    return list;
  };

  const findVisible = async (build: (s: Scope) => Locator, timeoutMs = 8000): Promise<Locator | null> => {
    const deadline = Date.now() + timeoutMs;
    do {
      for (const scope of await scopes()) {
        const loc = build(scope);
        const n = await loc.count().catch(() => 0);
        for (let k = 0; k < n; k++) {
          if (await loc.nth(k).isVisible().catch(() => false)) return loc.nth(k);
        }
      }
      await page.waitForTimeout(250);
    } while (Date.now() < deadline);
    return null;
  };

  const existsAnywhere = async (build: (s: Scope) => Locator): Promise<boolean> => {
    for (const scope of await scopes()) {
      const loc = build(scope);
      const n = await loc.count().catch(() => 0);
      for (let k = 0; k < n; k++) {
        if (await loc.nth(k).isVisible().catch(() => false)) return true;
      }
    }
    return false;
  };

  const login = async (as: "admin" | "editor") => {
    const user = as === "editor" ? process.env.QA_EDITOR_USER ?? "" : ctx.config.beUser;
    const password = as === "editor" ? process.env.QA_EDITOR_PASSWORD ?? "" : ctx.config.bePassword;
    if (!user || !password) {
      throw new Error(as === "editor"
        ? "Editor login is not configured. Run: npx qa-agent doctor --create-user --role editor"
        : "QA_BE_USER / QA_BE_PASSWORD are not configured.");
    }
    // The browser context may already hold another backend session (the suite logs in as admin).
    // Clear it so the requested user really logs in.
    await ownContext.clearCookies();
    await page.close().catch(() => {});
    page = await ownContext.newPage();
    attach(page);
    await ctx.adapter.login(page, ctx.config.baseUrl, user, password);
    loggedInAs = as;
    area = "backend";
  };

  const fail = (i: number, step: Step, message: string) => {
    out.passed = false;
    out.failures.push("Step " + (i + 1) + " (" + step.action + "): " + message);
  };

  const fieldLocator = (s: Scope, fieldName: string) =>
    s.locator('[data-formengine-input-name$="[' + fieldName + ']"], [name$="[' + fieldName + ']"]:not([type=hidden])').first();

  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    try {
      switch (step.action) {
        case "login":
          await login(step.as);
          out.log.push("Logged in as " + step.as);
          break;
        case "gotoModule": {
          if (!loggedInAs) await login("admin");
          area = "backend";
          const byId = page.locator('[data-modulemenu-identifier="' + step.name + '"]');
          const item = ((await byId.count()) > 0
            ? byId
            : page.locator("[data-modulemenu-identifier]").filter({ hasText: new RegExp("^\\s*" + escapeRe(step.name) + "\\s*$", "i") })
          ).first();
          if ((await item.count()) === 0) throw new Error('Module "' + step.name + '" is not in the module menu.');
          if (!(await item.isVisible().catch(() => false))) {
            const parents = page.locator("[data-modulemenu-identifier][aria-expanded=false]");
            for (let p = 0; p < (await parents.count()); p++) await parents.nth(p).click().catch(() => {});
          }
          const moduleId = await item.getAttribute("data-modulemenu-identifier");
          if (ctx.parentPid && moduleId === "web_layout") {
            await ctx.adapter.openPageModule(page, ctx.parentPid);
          } else if (ctx.parentPid && (moduleId === "records" || moduleId === "web_list")) {
            await ctx.adapter.openListModule(page, ctx.parentPid);
          } else {
            await item.click({ timeout: 8000 });
          }
          await page.waitForLoadState("networkidle").catch(() => {});
          await page.waitForTimeout(600);
          out.log.push('Opened module "' + step.name + '"');
          break;
        }
        case "gotoUrl": {
          area = step.area;
          if (step.area === "backend" && !loggedInAs) await login("admin");
          let url: string;
          if (step.path.startsWith("http://") || step.path.startsWith("https://")) {
            url = step.path;
          } else {
            const path = step.path.startsWith("/") ? step.path : "/" + step.path;
            const base = step.area === "frontend" && ctx.frontendBase ? ctx.frontendBase : ctx.config.baseUrl;
            const prefix = new URL(base).pathname.replace(/\/+$/, "");
            if (step.area === "frontend" && prefix && (path === prefix || path.startsWith(prefix + "/") || path.startsWith(prefix + "?"))) {
              url = new URL(base).origin + path;
            } else {
              url = base + path;
            }
          }
          const resp = await page.goto(url, { waitUntil: "networkidle", timeout: 30000 });
          lastStatus = resp?.status() ?? null;
          out.log.push("Opened " + url + " (HTTP " + lastStatus + ")");
          break;
        }
        case "click": {
          const loc = await findVisible((s) => {
            if (step.selector) return s.locator(step.selector);
            if (step.label) return s.getByLabel(step.label);
            const t = step.text ?? "";
            if (step.role) return s.getByRole(step.role as Parameters<Scope["getByRole"]>[0], { name: t });
            return s.getByRole("button", { name: t })
              .or(s.getByRole("link", { name: t }))
              .or(s.getByRole("tab", { name: t }))
              .or(s.getByRole("menuitem", { name: t }))
              .or(s.getByText(t, { exact: true }));
          });
          if (!loc) throw new Error("Could not find a visible element to click (" + describeTarget(step) + ").");
          await loc.click({ timeout: 8000 });
          await page.waitForLoadState("networkidle").catch(() => {});
          await page.waitForTimeout(400);
          out.log.push("Clicked " + describeTarget(step));
          break;
        }
        case "fill": {
          const loc = await findVisible((s) => {
            if (step.selector) return s.locator(step.selector);
            if (step.fieldName) return fieldLocator(s, step.fieldName);
            return s.getByLabel(step.label ?? "", { exact: false });
          });
          if (!loc) throw new Error("Could not find a visible field to fill (" + describeTarget(step) + ").");
          const isRte = await loc.evaluate((el) => el.tagName === "TYPO3-RTE-CKEDITOR-CKEDITOR5" || el.classList.contains("ck-editor__editable")).catch(() => false);
          if (isRte) {
            const editable = loc.locator(".ck-editor__editable, [contenteditable=true]").first();
            const target = (await editable.count()) ? editable : loc;
            await target.click();
            await page.keyboard.type(String(step.value));
          } else {
            await loc.fill(String(step.value), { timeout: 8000 });
          }
          out.log.push("Filled " + describeTarget(step));
          break;
        }
        case "select": {
          const loc = await findVisible((s) => (step.fieldName ? s.locator('select[name$="[' + step.fieldName + ']"]').first() : s.getByLabel(step.label ?? "")));
          if (!loc) throw new Error("Could not find a visible select (" + describeTarget(step) + ").");
          const option = String(step.option);
          try {
            await loc.selectOption({ label: option });
          } catch {
            await loc.selectOption({ value: option });
          }
          out.log.push("Selected " + option);
          break;
        }
        case "check": {
          const loc = await findVisible((s) => (step.fieldName ? s.locator('input[type=checkbox][data-formengine-input-name$="[' + step.fieldName + ']"], input[type=checkbox][name$="[' + step.fieldName + ']"]').first() : s.getByLabel(step.label ?? "")));
          if (!loc) throw new Error("Could not find a visible checkbox.");
          await loc.setChecked(step.checked, { timeout: 8000 });
          out.log.push((step.checked ? "Checked " : "Unchecked ") + describeTarget(step));
          break;
        }
        case "save": {
          const loc = await findVisible((s) => s.locator('button[name="_savedok"], button[name="_saveandclosedok"]').or(s.getByRole("button", { name: /^Save$/ })));
          if (!loc) throw new Error("Could not find a Save button.");
          await loc.click({ timeout: 8000 });
          await page.waitForLoadState("networkidle").catch(() => {});
          await page.waitForTimeout(800);
          out.log.push("Saved");
          break;
        }
        case "expectVisible": {
          const found = await findVisible((s) => (step.selector ? s.locator(step.selector) : s.getByText(step.text ?? "")), 6000);
          if (!found) fail(i, step, '"' + (step.text ?? step.selector) + '" is not visible.');
          else out.log.push('"' + (step.text ?? step.selector) + '" is visible');
          break;
        }
        case "expectHidden": {
          await page.waitForTimeout(500);
          const found = await existsAnywhere((s) => (step.selector ? s.locator(step.selector) : s.getByText(step.text ?? "")));
          if (found) fail(i, step, '"' + (step.text ?? step.selector) + '" is visible but should be hidden.');
          else out.log.push('"' + (step.text ?? step.selector) + '" is hidden');
          break;
        }
        case "expectText": {
          let found = false;
          const deadline = Date.now() + 6000;
          while (!found && Date.now() < deadline) {
            for (const scope of await scopes()) {
              const body = await scope.locator("body").innerText().catch(() => "");
              if (body.includes(step.text)) found = true;
            }
            if (!found) await page.waitForTimeout(300);
          }
          if (!found) fail(i, step, 'Text "' + step.text + '" was not found.');
          else out.log.push('Found text "' + step.text + '"');
          break;
        }
        case "expectNoErrors": {
          const errors: string[] = [];
          for (const scope of [page, ...page.frames()]) {
            const html = await scope.content().catch(() => "");
            const body = await scope.locator("body").innerText().catch(() => "");
            errors.push(...detectPhpOrTypo3ErrorsInHtml(html, body));
          }
          errors.push(...out.failedRequests);
          const unique = Array.from(new Set(errors));
          out.phpErrors.push(...unique.filter((e) => !out.phpErrors.includes(e) && !e.startsWith("HTTP ")));
          if (unique.length > 0) fail(i, step, "Errors found: " + unique.slice(0, 5).join(" | "));
          else out.log.push("No TYPO3, PHP or network errors" + (out.consoleErrors.length ? " (" + out.consoleErrors.length + " console error(s) noted)" : ""));
          break;
        }
        case "expectStatus":
          if (lastStatus !== step.status) fail(i, step, "Expected HTTP " + step.status + " but got " + (lastStatus ?? "no response") + ".");
          else out.log.push("HTTP status " + lastStatus);
          break;
        case "screenshot": {
          const file = join(ctx.shotsDir, caseId + "-" + step.name.replace(/[^a-z0-9_-]+/gi, "_") + ".png");
          await page.screenshot({ path: file, fullPage: true });
          out.screenshots.push(file);
          out.log.push("Screenshot " + step.name);
          break;
        }
        case "createRecord": {
          if (!ctx.config.typo3Cli) throw new Error("createRecord needs the TYPO3 CLI (QA_TYPO3_CLI). Without it, create the record with UI steps (gotoModule, click, fill, save).");
          const recordPid = step.pid ?? ctx.parentPid;
          if (recordPid === undefined) throw new Error("No parent page for createRecord. Set pid, QA_PARENT_PID or QA_SITE.");
          const action = step.table === "pages" ? "create-page" : "create-record";
          const values = { ...step.values } as Record<string, unknown>;
          const title = typeof values.title === "string" ? values.title : undefined;
          if (step.table === "pages") delete values.title;
          const args = ["qa:fixture", "--action=" + action, "--run-id=" + ctx.runId, "--table=" + step.table, "--pid=" + (recordPid), "--fields=" + JSON.stringify(values)];
          if (title) args.push("--title=" + title);
          const raw = execFileSync("/bin/sh", ["-c", ctx.config.typo3Cli + ' "$@"', "qa", ...args], { encoding: "utf8", cwd: typo3CliCwd(), stdio: ["ignore", "pipe", "pipe"] });
          const parsed = JSON.parse(raw.slice(raw.indexOf("{"))) as { ok?: boolean; uid?: number; error?: string; errors?: string[] };
          if (parsed.ok === false || !parsed.uid) throw new Error("Could not create " + step.table + " record: " + (parsed.error ?? (parsed.errors ?? []).join("; ")));
          ctx.manifestRecords.push({ table: step.table, uid: parsed.uid, pid: recordPid });
          out.log.push("Created " + step.table + " record UID " + parsed.uid + " (tracked for cleanup)");
          break;
        }
      }
    } catch (err) {
      fail(i, step, err instanceof Error ? err.message.split("\n")[0] : String(err));
    }
    const detected = await findSiteError(!out.passed);
    if (detected) {
      out.siteError = detected;
      const message = formatSiteError(detected.error, detected.area);
      out.phpErrors.push(message);
      out.passed = false;
      out.failures = ["Step " + (i + 1) + " (" + step.action + "): " + message];
    }
    if (!out.passed && steps[i].action !== "screenshot") {
      const shot = join(ctx.shotsDir, caseId + "-step" + (i + 1) + "-fail.png");
      await page.screenshot({ path: shot, fullPage: true }).catch(() => {});
      out.screenshots.push(shot);
      break;
    }
  }
  await ownContext.close().catch(() => {});
  return out;
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function describeTarget(step: Record<string, unknown>): string {
  return ["selector", "label", "fieldName", "text", "role"].filter((k) => step[k]).map((k) => k + "=" + String(step[k])).join(", ");
}
