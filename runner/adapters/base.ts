import { Frame, Locator, Page } from "playwright";
import { assertNoSiteError } from "../qa/errors.js";

export interface Typo3Selectors {
  loginUser: string;
  loginPassword: string;
  loginSubmit: string;
  contentIframe: string;
  pageModuleNav: string;
  newContentButton: string;
  wizardItem: string;
  wizardTab: string;
  wizardSearch: string;
  formSaveButton: string;
  formCloseButton: string;
  ceCard: string;
  flashMessageSuccess: string;
  flashMessageError: string;
}

export interface Typo3Adapter {
  readonly majorVersion: number;
  readonly selectors: Typo3Selectors;
  login(page: Page, baseUrl: string, username: string, password: string): Promise<void>;
  dismissUnsavedModalIfPresent(page: Page): Promise<void>;
  openPageModule(page: Page, pageUid: number): Promise<Frame>;
  openListModule(page: Page, pageUid: number): Promise<Frame>;
  openNewRecordForm(page: Page, table: string, pid: number): Promise<Frame>;
  openBackendModule(page: Page, moduleIdentifier: string): Promise<{ opened: boolean; phpErrors: string[] }>;
  openNewContentWizard(page: Page, contentFrame: Frame, ctype: string, wizardGroup?: string, label?: string): Promise<Frame>;
  readFormCType(formFrame: Frame): Promise<string | null>;
  ensureFormCType(formFrame: Frame, ctype: string): Promise<void>;
  collectFormEngineErrors(formFrame: Frame): Promise<string[]>;
  openNewContentEditForm(page: Page, contentFrame: Frame, pageUid: number, ctype: string, listType?: string | null): Promise<Frame>;
  fillFormField(formFrame: Frame, fieldName: string, value: string | number | boolean, table?: string): Promise<boolean>;
  fillFlexFormField(formFrame: Frame, fieldName: string, value: string | number | boolean): Promise<boolean>;
  saveForm(formFrame: Frame, table?: string): Promise<{ savedUid: number | null; flashErrors: string[]; phpErrors: string[] }>;
  closeForm(formFrame: Frame): Promise<void>;
  detectErrorsOnPage(pageOrFrame: Page | Frame): Promise<string[]>;
  detectBackendVersion(page: Page): Promise<{ version: string; major: number } | null>;
}

export function detectPhpOrTypo3ErrorsInHtml(html: string, text: string): string[] {
  const errors: string[] = [];
  const patterns: Array<[RegExp, string]> = [
    [/Uncaught TYPO3 Exception/i, "Uncaught TYPO3 Exception"],
    [/Oops, an error occurred!/i, "TYPO3 Oops Error Page"],
    [/Fatal error:\s+[^\n<]{5,180}/i, "PHP Fatal Error"],
    [/Parse error:\s+[^\n<]{5,180}/i, "PHP Parse Error"],
    [/Warning:\s+[^\n<]{5,180}\s+in\s+\//i, "PHP Warning"],
    [/TypeError:\s+[^\n<]{5,180}/i, "PHP TypeError"],
    [/TYPO3\\CMS\\Core\\Exception/i, "TYPO3 Core Exception"],
  ];
  const combined = text + "\n" + html.slice(0, 10000);
  for (const [re, label] of patterns) {
    const m = combined.match(re);
    if (m) {
      errors.push(`${label}: ${m[0].slice(0, 160)}`);
    }
  }
  return Array.from(new Set(errors));
}

export class WizardItemMissingError extends Error {}
export class SkipCaseError extends Error {}

export class BaseTypo3Adapter implements Typo3Adapter {
  readonly majorVersion: number;
  readonly selectors: Typo3Selectors;

  constructor(majorVersion: number, selectors: Typo3Selectors) {
    this.majorVersion = majorVersion;
    this.selectors = selectors;
  }

  async login(page: Page, baseUrl: string, username: string, password: string): Promise<void> {
    await page.goto(`${baseUrl}/typo3`, { waitUntil: "networkidle", timeout: 30000 });
    const userInput = page.locator(this.selectors.loginUser);
    if (await userInput.count()) {
      await userInput.fill(username);
      await page.locator(this.selectors.loginPassword).fill(password);
      await page.locator(this.selectors.loginSubmit).click();
      await page.locator(this.selectors.contentIframe).first().waitFor({ state: "attached", timeout: 20000 }).catch(() => {});
    }
    const iframe = page.locator(this.selectors.contentIframe);
    if ((await iframe.count()) === 0) {
      const errText = await page.locator(".alert-danger, .t3js-login-error").first().textContent().catch(() => "");
      throw new Error(`TYPO3 backend login failed at ${baseUrl}/typo3${errText ? `: ${errText.trim()}` : ""}`);
    }
  }

  async dismissUnsavedModalIfPresent(page: Page): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const modal = page.locator("typo3-backend-modal .modal.show, .modal.show").first();
      if ((await modal.count()) === 0 || !(await modal.isVisible().catch(() => false))) return;
      // Prefer non-destructive choices: keep editing / discard changes / close. Never "Save and refresh".
      const candidates = [
        'button[name="cancel"]',
        'button:has-text("Keep editing")',
        'button[name="no"]',
        'button:has-text("Discard")',
        'button:has-text("No, discard")',
        "button.t3js-modal-close",
      ];
      let clicked = false;
      for (const sel of candidates) {
        const btn = modal.locator(sel).first();
        if ((await btn.count()) > 0 && (await btn.isVisible().catch(() => false))) {
          await btn.click({ timeout: 3000 }).catch(() => {});
          clicked = true;
          break;
        }
      }
      if (!clicked) await page.keyboard.press("Escape").catch(() => {});
      await modal.waitFor({ state: "hidden", timeout: 2000 }).catch(() => {});
    }
  }

  private async navigateIframeToPageId(page: Page, pageUid: number): Promise<Frame> {
    const iframeHandle = await page.waitForSelector(this.selectors.contentIframe, { timeout: 15000 });
    const frame = await iframeHandle.contentFrame();
    if (!frame) {
      throw new Error("Could not access TYPO3 backend content iframe.");
    }
    await frame.waitForLoadState("networkidle").catch(() => {});
    const curUrl = frame.url();
    const targetUrl = curUrl.includes("id=")
      ? curUrl.replace(/id=\d+/, `id=${pageUid}`)
      : curUrl.includes("?")
        ? `${curUrl}&id=${pageUid}`
        : `${curUrl}?id=${pageUid}`;

    const response = await frame.goto(targetUrl, { waitUntil: "domcontentloaded", timeout: 20000 });
    await frame.locator("body").first().waitFor({ state: "attached", timeout: 10000 }).catch(() => {});
    await assertNoSiteError(frame, response);
    return frame;
  }

  // Open the requested page directly. Clicking the module first would load the
  // previously visited page, which may be outside the selected site.
  private async openModuleDirectly(page: Page, nav: Locator, pageUid: number): Promise<Frame | null> {
    if (!(await nav.count())) return null;
    const href = await nav.getAttribute("href");
    if (!href || href.startsWith("#") || href.startsWith("javascript:")) return null;
    const iframeHandle = await page.waitForSelector(this.selectors.contentIframe, { timeout: 15000 });
    const frame = await iframeHandle.contentFrame();
    if (!frame) throw new Error("Could not access TYPO3 backend content iframe.");
    const url = new URL(href, page.url());
    url.searchParams.set("id", String(pageUid));
    const response = await frame.goto(url.href, { waitUntil: "domcontentloaded", timeout: 20000 });
    await frame.locator("body").first().waitFor({ state: "attached", timeout: 10000 }).catch(() => {});
    await assertNoSiteError(frame, response);
    return frame;
  }

  async openPageModule(page: Page, pageUid: number): Promise<Frame> {
    await this.dismissUnsavedModalIfPresent(page);
    const navBtn = page.locator(this.selectors.pageModuleNav).first();
    const direct = await this.openModuleDirectly(page, navBtn, pageUid);
    if (direct) return direct;
    if (await navBtn.count()) {
      await navBtn.click();
      await page.locator(this.selectors.contentIframe).first().waitFor({ state: "attached", timeout: 15000 });
      await this.dismissUnsavedModalIfPresent(page);
    }
    return this.navigateIframeToPageId(page, pageUid);
  }

  async openListModule(page: Page, pageUid: number): Promise<Frame> {
    await this.dismissUnsavedModalIfPresent(page);
    // TYPO3 v12/v13 uses web_list; TYPO3 v14 renamed it to "records"
    const listNav = page
      .locator('[data-modulemenu-identifier="records"], [data-modulemenu-identifier="web_list"]')
      .first();
    const direct = await this.openModuleDirectly(page, listNav, pageUid);
    if (direct) return direct;
    if (await listNav.count()) {
      await listNav.click();
      await page.locator(this.selectors.contentIframe).first().waitFor({ state: "attached", timeout: 15000 });
      await this.dismissUnsavedModalIfPresent(page);
    }
    return this.navigateIframeToPageId(page, pageUid);
  }

  async openNewRecordForm(page: Page, table: string, pid: number): Promise<Frame> {
    const listFrame = await this.openListModule(page, pid);

    // Click "Create new record" in docheader to open the new-record wizard/chooser
    const createBtn = listFrame
      .locator('a[href*="/record/new"], a[title*="Create new record"], button[title*="Create new record"]')
      .first();
    if ((await createBtn.count()) === 0) {
      throw new Error(`Could not find "Create new record" button in List/Records module for PID ${pid}.`);
    }
    await createBtn.click();
    await listFrame.waitForLoadState("networkidle").catch(() => {});
    await assertNoSiteError(listFrame, null);
    // Find the signed edit[table][pid]=new link on the New Record page.
    // Tables with several record types (e.g. News on TYPO3 v14) hide these links in a collapsed group.
    const linkSel = `a[href*="edit%5B${table}%5D"], a[href*="edit[${table}]"]`;
    await listFrame.locator(linkSel).first().waitFor({ state: "attached", timeout: 10000 }).catch(() => {});
    const allLinks = listFrame.locator(linkSel);
    if ((await allLinks.count()) === 0) {
      throw new Error(`Table "${table}" is not offered on the New Record page for PID ${pid}.`);
    }
    let link = allLinks.first();
    const n = await allLinks.count();
    let anyVisible = false;
    for (let i = 0; i < n; i++) {
      if (await allLinks.nth(i).isVisible().catch(() => false)) {
        link = allLinks.nth(i);
        anyVisible = true;
        break;
      }
    }
    if (!anyVisible) {
      const toggle = listFrame
        .locator(`button[data-bs-target="#${table}-types"], [data-bs-toggle="collapse"][aria-controls="${table}-types"]`)
        .first();
      if ((await toggle.count()) > 0) {
        await toggle.click({ timeout: 5000 }).catch(() => {});
        await allLinks.first().waitFor({ state: "visible", timeout: 5000 }).catch(() => {});
      }
      for (let i = 0; i < n; i++) {
        if (await allLinks.nth(i).isVisible().catch(() => false)) {
          link = allLinks.nth(i);
          break;
        }
      }
    }
    await link.click({ timeout: 10000 });
    await listFrame.waitForLoadState("domcontentloaded").catch(() => {});

    const iframeHandle = await page.waitForSelector(this.selectors.contentIframe, { timeout: 15000 });
    const formFrame = await iframeHandle.contentFrame();
    if (!formFrame) {
      throw new Error(`Could not access FormEngine iframe for table "${table}".`);
    }
    await formFrame.locator(this.selectors.formSaveButton).first().waitFor({ state: "visible", timeout: 15000 });
    await assertNoSiteError(formFrame, null);
    return formFrame;
  }

  async openBackendModule(page: Page, moduleIdentifier: string): Promise<{ opened: boolean; phpErrors: string[] }> {
    await this.dismissUnsavedModalIfPresent(page);
    const nav = page.locator(`a[data-modulemenu-identifier="${moduleIdentifier}"], button[data-modulemenu-identifier="${moduleIdentifier}"]`).first();
    if ((await nav.count()) === 0) {
      return { opened: false, phpErrors: [] };
    }
    await nav.click({ timeout: 10000 });
    await page.locator(this.selectors.contentIframe).first().waitFor({ state: "attached", timeout: 15000 }).catch(() => {});
    await this.dismissUnsavedModalIfPresent(page);

    const iframeHandle = await page.$(this.selectors.contentIframe);
    const frame = iframeHandle ? await iframeHandle.contentFrame() : null;
    if (!frame) {
      return { opened: true, phpErrors: await this.detectErrorsOnPage(page) };
    }
    await frame.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
    await assertNoSiteError(frame, null);
    const phpErrors = await this.detectErrorsOnPage(frame);
    return { opened: true, phpErrors };
  }

  private wizardItemSelector(ctype: string, wizardGroup?: string): string {
    const ids = [ctype, wizardGroup ? wizardGroup + "_" + ctype : ""].filter(Boolean);
    const parts = ids.flatMap((id) => [
      `button.item[data-identifier="${id}"]`,
      `button[data-identifier="${id}"]`,
    ]);
    parts.push(`button.item[data-identifier$="_${ctype}"]`, `button[data-identifier$="_${ctype}"]`);
    return parts.join(", ");
  }

  private async findWizardItem(page: Page, ctype: string, wizardGroup?: string): Promise<Locator> {
    const item = page.locator(this.wizardItemSelector(ctype, wizardGroup)).first();
    if ((await item.count()) > 0) return item;
    return page.locator(this.wizardItemSelector(ctype, wizardGroup)).first();
  }

  async readFormCType(formFrame: Frame): Promise<string | null> {
    return formFrame.evaluate(() => {
      const el = document.querySelector('[data-formengine-input-name$="[CType]"]') as HTMLInputElement | HTMLSelectElement | null;
      return el ? el.value : null;
    }).catch(() => null);
  }

  async collectFormEngineErrors(formFrame: Frame): Promise<string[]> {
    const errors: string[] = [];
    const errLoc = formFrame.locator(this.selectors.flashMessageError + ", .form-notice, .has-error .help-block, .t3js-form-validation-marker");
    const errCount = await errLoc.count();
    for (let i = 0; i < errCount; i++) {
      const txt = (await errLoc.nth(i).textContent())?.trim();
      if (txt) errors.push(txt.replace(/\s+/g, " "));
    }
    const fieldErrors = await formFrame.evaluate(() => {
      const out: string[] = [];
      for (const wrap of Array.from(document.querySelectorAll(".has-error, .form-wizards-element.has-error"))) {
        const label = wrap.querySelector("label, .t3js-formengine-label")?.textContent?.trim();
        const input = wrap.querySelector("[data-formengine-input-name]") as HTMLElement | null;
        const name = input?.getAttribute("data-formengine-input-name") ?? "";
        if (label || name) out.push((label || name) + " is invalid");
      }
      return out;
    }).catch(() => [] as string[]);
    errors.push(...fieldErrors);
    return Array.from(new Set(errors.filter(Boolean)));
  }

  async ensureFormCType(formFrame: Frame, ctype: string): Promise<void> {
    const actual = await this.readFormCType(formFrame);
    if (actual === ctype) return;
    const select = formFrame.locator('[data-formengine-input-name$="[CType]"]').first();
    if ((await select.count()) === 0) {
      throw new Error("The form did not show a CType field for " + ctype + (actual ? " (opened " + actual + ")" : "") + ".");
    }
    const tag = await select.evaluate((n) => n.tagName.toLowerCase()).catch(() => "");
    if (tag === "select") {
      await select.selectOption(ctype);
    } else {
      await select.evaluate((node, value) => {
        const el = node as HTMLInputElement;
        el.value = value;
        el.dispatchEvent(new Event("change", { bubbles: true }));
      }, ctype);
    }
    await this.confirmRefreshModal(formFrame.page());
    await formFrame.locator(this.selectors.formSaveButton).first().waitFor({ state: "visible", timeout: 15000 }).catch(() => {});
    const after = await this.readFormCType(formFrame);
    if (after && after !== ctype) {
      throw new Error("The form opened CType " + after + " instead of " + ctype + ".");
    }
  }

  private async confirmRefreshModal(page: Page): Promise<void> {
    const modal = page.locator("typo3-backend-modal .modal.show, .modal.show, typo3-backend-modal dialog[open]").first();
    if ((await modal.count()) === 0 || !(await modal.isVisible().catch(() => false))) return;
    const save = modal.locator('button[name="save"], button:has-text("Save and refresh"), button:has-text("OK")').first();
    if ((await save.count()) > 0 && (await save.isVisible().catch(() => false))) {
      await save.click({ timeout: 5000 }).catch(() => {});
      await page.locator(this.selectors.contentIframe).first().waitFor({ state: "attached", timeout: 15000 }).catch(() => {});
    }
  }

  async openNewContentWizard(page: Page, contentFrame: Frame, ctype: string, wizardGroup?: string, label?: string): Promise<Frame> {
    await this.dismissUnsavedModalIfPresent(page);
    await page.keyboard.press("Escape").catch(() => {});
    // Backend layouts can put a restricted column first. Prefer the main content column.
    const mainColBtn = contentFrame.locator('typo3-backend-new-content-element-wizard-button[url*="colPos=0"]').first();
    const newBtn = (await mainColBtn.count()) ? mainColBtn : contentFrame.locator(this.selectors.newContentButton).first();
    await newBtn.waitFor({ state: "visible", timeout: 10000 });
    await newBtn.click();
    await page.locator("typo3-backend-new-record-wizard").first().waitFor({ state: "visible", timeout: 15000 });
    await page.locator(this.selectors.wizardItem).first().waitFor({ state: "visible", timeout: 15000 });

    const clickGroup = async (group: string) => {
      const groupTab = page.locator(`button.navigation-item[data-identifier="${group}"]`).first();
      if ((await groupTab.count()) === 0) return false;
      await groupTab.click();
      // v14 renders only the selected category, so wait for that group's items, not any leftover item.
      await page.locator(`button.item[data-identifier^="${group}_"]`).first().waitFor({ state: "attached", timeout: 8000 }).catch(() => {});
      return true;
    };

    if (wizardGroup) await clickGroup(wizardGroup);
    let item = await this.findWizardItem(page, ctype, wizardGroup);
    if ((await item.count()) === 0 && wizardGroup) {
      await clickGroup(wizardGroup);
      item = await this.findWizardItem(page, ctype, wizardGroup);
    }

    if ((await item.count()) === 0) {
      const tabs = page.locator(this.selectors.wizardTab);
      const tabCount = await tabs.count();
      for (let i = 0; i < tabCount; i++) {
        const group = (await tabs.nth(i).getAttribute("data-identifier")) || "";
        await tabs.nth(i).click();
        if (group) {
          await page.locator(`button.item[data-identifier^="${group}_"]`).first().waitFor({ state: "attached", timeout: 5000 }).catch(() => {});
        }
        item = await this.findWizardItem(page, ctype, wizardGroup);
        if ((await item.count()) > 0) break;
      }
    }

    if ((await item.count()) === 0) {
      const searchBox = page.locator('typo3-backend-new-record-wizard input[type="search"], typo3-backend-new-record-wizard input[name="search"], ' + this.selectors.wizardSearch).first();
      if (await searchBox.count()) {
        for (const query of [label, ctype].filter((q): q is string => Boolean(q))) {
          await searchBox.fill(query);
          await page.locator(this.wizardItemSelector(ctype, wizardGroup)).first().waitFor({ state: "attached", timeout: 4000 }).catch(() => {});
          item = await this.findWizardItem(page, ctype, wizardGroup);
          if ((await item.count()) > 0) break;
        }
      }
    }

    if ((await item.count()) === 0) {
      throw new WizardItemMissingError(`Content element "${ctype}" not found in TYPO3 v${this.majorVersion} New Content Element wizard.`);
    }

    await item.click();
    const iframeHandle = await page.waitForSelector(this.selectors.contentIframe, { timeout: 15000 });
    const formFrame = await iframeHandle.contentFrame();
    if (!formFrame) {
      throw new Error("Could not access FormEngine iframe after selecting wizard item.");
    }
    await formFrame.locator(this.selectors.formSaveButton).first().waitFor({ state: "visible", timeout: 15000 });
    await assertNoSiteError(formFrame, null);
    await this.ensureFormCType(formFrame, ctype);
    return formFrame;
  }

  async openNewContentEditForm(page: Page, contentFrame: Frame, pageUid: number, ctype: string, listType?: string | null): Promise<Frame> {
    await page.keyboard.press("Escape").catch(() => {});
    const current = new URL(contentFrame.url(), page.url());
    const index = current.pathname.indexOf("/typo3/");
    const prefix = index >= 0 ? current.pathname.slice(0, index) : "";
    const url = new URL(prefix + "/typo3/record/edit", current.origin);
    url.searchParams.set("edit[tt_content][" + pageUid + "]", "new");
    url.searchParams.set("defVals[tt_content][CType]", ctype);
    url.searchParams.set("defVals[tt_content][colPos]", "0");
    if (listType) url.searchParams.set("defVals[tt_content][list_type]", listType);
    url.searchParams.set("returnUrl", contentFrame.url());

    // Open through the top-level backend so TYPO3 loads the form into its normal content iframe.
    const response = await page.goto(url.href, { waitUntil: "networkidle", timeout: 20000 });
    const deadline = Date.now() + 15000;
    let formFrame: Frame | null = null;
    while (Date.now() < deadline && !formFrame) {
      for (const frame of page.frames()) {
        if (!frame.url().includes("/typo3/record/edit")) continue;
        if (await frame.locator(this.selectors.formSaveButton).first().isVisible().catch(() => false)) {
          formFrame = frame;
          break;
        }
      }
      if (!formFrame) await page.locator(this.selectors.contentIframe).first().waitFor({ state: "attached", timeout: 250 }).catch(() => {});
    }
    if (!formFrame) {
      for (const frame of page.frames()) await assertNoSiteError(frame, null);
      throw new Error("Could not open the direct record edit form for " + ctype + ". Browser frames: " +
        page.frames().map((f) => { try { return new URL(f.url()).pathname; } catch { return f.url(); } }).join(", "));
    }
    await assertNoSiteError(formFrame, response);
    await this.ensureFormCType(formFrame, ctype);
    return formFrame;
  }

  async fillFormField(
    formFrame: Frame,
    fieldName: string,
    value: string | number | boolean,
    table = "tt_content",
  ): Promise<boolean> {
    // 1. Handle CKEditor 5 rich text & CodeMirror (t3editor) bodytext/description fields
    if (fieldName === "bodytext" || fieldName === "description") {
      const ckContainer = formFrame.locator(`[data-formengine-input-name*="[${fieldName}]"]`).first();
      const ckEditable = formFrame
        .locator("typo3-rte-ckeditor-ckeditor5 .ck-editor__editable, .ck-editor__editable")
        .first();
      if (fieldName === "bodytext" && (await ckEditable.count())) {
        await ckEditable.evaluate((node) => {
          const pane = node.closest(".tab-pane");
          if (pane && pane.id && !pane.classList.contains("active")) {
            const trigger = document.querySelector(
              `[data-bs-target="#${pane.id}"], a[href="#${pane.id}"], button[aria-controls="${pane.id}"]`,
            ) as HTMLElement | null;
            trigger?.click();
          }
        }).catch(() => {});
        await ckEditable.waitFor({ state: "visible", timeout: 3000 }).catch(() => {});
        if (await ckEditable.isVisible().catch(() => false)) {
          await ckEditable.click();
          await ckEditable.fill(String(value));
          return true;
        }
        return false;
      }
      if (fieldName === "bodytext") {
        const cmContent = formFrame
          .locator("typo3-t3editor-codemirror .cm-content[contenteditable='true'], .cm-content[contenteditable='true']")
          .first();
        if (await cmContent.count()) {
          await cmContent.click();
          await cmContent.fill(String(value));
          return true;
        }
      }
      void ckContainer;
    }

    // 2. Standard FormEngine input / textarea / select via data-formengine-input-name
    const feSelector = `[data-formengine-input-name^="data[${table}]["][data-formengine-input-name$="[${fieldName}]"]`;
    let el = formFrame.locator(feSelector).first();
    if ((await el.count()) === 0) {
      el = formFrame.locator(`[data-formengine-input-name*="[${fieldName}]"]`).first();
    }
    if ((await el.count()) === 0) {
      el = formFrame
        .locator(`input[name*="[${fieldName}]"]:not([type="hidden"]), textarea[name*="[${fieldName}]"], select[name*="[${fieldName}]"]`)
        .first();
    }
    if ((await el.count()) === 0) {
      return false;
    }

    // Activate parent tab if element is inside an inactive tab pane
    await el.evaluate((node) => {
      const pane = node.closest(".tab-pane");
      if (pane && pane.id && !pane.classList.contains("active")) {
        const trigger = document.querySelector(
          `[data-bs-target="#${pane.id}"], a[href="#${pane.id}"], button[aria-controls="${pane.id}"]`,
        ) as HTMLElement | null;
        trigger?.click();
      }
    });

    const tagName = await el.evaluate((n) => n.tagName.toLowerCase());
    const inputType = (await el.getAttribute("type"))?.toLowerCase() ?? "";

    // Skip hidden or widget-obscured inputs (e.g. FormEngine datetime mirror or table wizard textarea)
    if (inputType === "hidden" || !(await el.isVisible().catch(() => false))) {
      return false;
    }

    if (tagName === "select") {
      await el.selectOption(String(value)).catch(async () => {
        await el.selectOption({ index: 0 }).catch(() => {});
      });
      await this.confirmRefreshModal(formFrame.page());
      await this.dismissUnsavedModalIfPresent(formFrame.page());
      return true;
    }
    if (inputType === "checkbox") {
      const shouldCheck = Boolean(value);
      if (shouldCheck) await el.check({ force: true }).catch(() => {});
      else await el.uncheck({ force: true }).catch(() => {});
      return true;
    }

    await el.fill(String(value));
    await el.dispatchEvent("change");
    await el.dispatchEvent("blur");
    return true;
  }

  async fillFlexFormField(formFrame: Frame, fieldName: string, value: string | number | boolean): Promise<boolean> {
    const pluginTab = formFrame.locator('button[role="tab"]:has-text("Plugin"), a[role="tab"]:has-text("Plugin")').first();
    if (await pluginTab.count()) {
      await pluginTab.click().catch(() => {});
      await formFrame.locator(`[data-formengine-input-name*="[pi_flexform]"], [name*="[pi_flexform]"]`).first().waitFor({ state: "attached", timeout: 5000 }).catch(() => {});
    }
    const fieldSel = `[data-formengine-input-name*="[${fieldName}]"], [name*="[${fieldName.replace(/\./g, "\\.")}]"]`;
    if ((await formFrame.locator(fieldSel).count()) === 0) {
      const tabs = formFrame.locator('button[role="tab"], a[role="tab"]');
      const tabCount = await tabs.count();
      for (let i = 0; i < tabCount; i++) {
        await tabs.nth(i).click().catch(() => {});
        if ((await formFrame.locator(fieldSel).count()) > 0) break;
      }
    }

    const escaped = fieldName.replace(/\./g, "\\.");
    const selector = `[data-formengine-input-name*="[pi_flexform]"][data-formengine-input-name*="[${fieldName}]"], [name*="[pi_flexform]"][name*="[${escaped}]"]:not([type="hidden"])`;
    const el = formFrame.locator(selector).first();
    if ((await el.count()) === 0) {
      return false;
    }

    const tagName = await el.evaluate((n) => n.tagName.toLowerCase());
    if (tagName === "select") {
      await el.selectOption(String(value)).catch(() => {});
      await this.confirmRefreshModal(formFrame.page());
      await this.dismissUnsavedModalIfPresent(formFrame.page());
      return true;
    }
    await el.fill(String(value)).catch(() => {});
    await el.dispatchEvent("change").catch(() => {});
    return true;
  }

  async saveForm(
    formFrame: Frame,
    table = "tt_content",
  ): Promise<{ savedUid: number | null; flashErrors: string[]; phpErrors: string[] }> {
    const saveBtn = formFrame.locator(this.selectors.formSaveButton).first();
    await saveBtn.waitFor({ state: "visible", timeout: 10000 });
    const escapedTable = table.replace(/[.*+?^$()|[\]\\]/g, "\\$&");
    const savedUrl = new RegExp(`edit\\[${escapedTable}\\]\\[(\\d+)\\]=edit`);
    // The Save button is already in the DOM, so waiting for it returns before TYPO3 finishes the POST.
    const posted = formFrame.page().waitForResponse(
      (res) => res.request().method() === "POST" && res.url().includes("/record/edit"),
      { timeout: 15000 },
    ).catch(() => null);
    await saveBtn.click();
    await posted;
    if (!savedUrl.test(decodeURIComponent(formFrame.url()))) {
      await formFrame.waitForURL((url) => savedUrl.test(decodeURIComponent(url.toString())), { timeout: 15000 }).catch(() => null);
    }
    await formFrame.locator(this.selectors.formSaveButton + ", " + this.selectors.flashMessageError + ", .has-error").first().waitFor({ state: "attached", timeout: 15000 }).catch(() => {});
    await formFrame.waitForLoadState("domcontentloaded").catch(() => {});

    await assertNoSiteError(formFrame, null);
    const phpErrors = await this.detectErrorsOnPage(formFrame);
    const flashErrors = await this.collectFormEngineErrors(formFrame);

    let savedUid: number | null = null;
    const url = decodeURIComponent(formFrame.url());
    const m = url.match(savedUrl);
    if (m) {
      savedUid = Number(m[1]);
    } else {
      const firstInput = await formFrame
        .locator(`[data-formengine-input-name^="data[${table}]["]`)
        .first()
        .getAttribute("data-formengine-input-name")
        .catch(() => null);
      const m2 = firstInput?.match(new RegExp(`data\\[${escapedTable}\\]\\[(\\d+)\\]`));
      if (m2) savedUid = Number(m2[1]);
    }

    return { savedUid, flashErrors, phpErrors };
  }

  async closeForm(formFrame: Frame): Promise<void> {
    const closeBtn = formFrame.locator(this.selectors.formCloseButton).first();
    if (await closeBtn.count()) {
      await closeBtn.click({ timeout: 5000 }).catch(() => {});
      await this.dismissUnsavedModalIfPresent(formFrame.page()).catch(() => {});
      await formFrame.locator(this.selectors.newContentButton + ", " + this.selectors.ceCard).first().waitFor({ state: "attached", timeout: 10000 }).catch(() => {});
    }
  }

  async detectErrorsOnPage(pageOrFrame: Page | Frame): Promise<string[]> {
    try {
      const html = await pageOrFrame.content();
      const text = await pageOrFrame.locator("body").innerText().catch(() => "");
      return detectPhpOrTypo3ErrorsInHtml(html, text);
    } catch {
      return [];
    }
  }

  async detectBackendVersion(page: Page): Promise<{ version: string; major: number } | null> {
    try {
      const bodyText = await page.locator("body").innerText();
      const m = bodyText.match(/TYPO3\s+CMS\s+(\d+\.\d+\.\d+)/i);
      if (m) {
        return { version: m[1], major: Number(m[1].split(".")[0]) };
      }
    } catch {
      // ignore
    }
    return null;
  }
}
