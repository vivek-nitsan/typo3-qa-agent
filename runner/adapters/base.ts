import { Frame, Page } from "playwright";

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
  openPageModule(page: Page, pageUid: number): Promise<Frame>;
  openNewContentWizard(page: Page, contentFrame: Frame, ctype: string, wizardGroup?: string): Promise<Frame>;
  fillFormField(formFrame: Frame, fieldName: string, value: string | number | boolean): Promise<boolean>;
  fillFlexFormField(formFrame: Frame, fieldName: string, value: string | number | boolean): Promise<boolean>;
  saveForm(formFrame: Frame): Promise<{ savedUid: number | null; flashErrors: string[]; phpErrors: string[] }>;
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
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1000);
    }
    const iframe = page.locator(this.selectors.contentIframe);
    if ((await iframe.count()) === 0) {
      const errText = await page.locator(".alert-danger, .t3js-login-error").first().textContent().catch(() => "");
      throw new Error(`TYPO3 backend login failed at ${baseUrl}/typo3${errText ? `: ${errText.trim()}` : ""}`);
    }
  }

  async dismissUnsavedModalIfPresent(page: Page): Promise<void> {
    const discardBtn = page
      .locator('typo3-backend-modal button:has-text("Discard"), typo3-backend-modal button[name="no"], .modal.show button:has-text("Discard")')
      .first();
    if (await discardBtn.count()) {
      await discardBtn.click().catch(() => {});
      await page.waitForTimeout(400);
    }
  }

  async openPageModule(page: Page, pageUid: number): Promise<Frame> {
    await this.dismissUnsavedModalIfPresent(page);
    const navBtn = page.locator(this.selectors.pageModuleNav).first();
    if (await navBtn.count()) {
      await navBtn.click();
      await page.waitForTimeout(600);
      await this.dismissUnsavedModalIfPresent(page);
      await page.waitForTimeout(500);
    }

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

    await frame.goto(targetUrl, { waitUntil: "networkidle", timeout: 20000 });
    await page.waitForTimeout(600);
    return frame;
  }

  async openNewContentWizard(page: Page, contentFrame: Frame, ctype: string, wizardGroup?: string): Promise<Frame> {
    const newBtn = contentFrame.locator(this.selectors.newContentButton).first();
    await newBtn.waitFor({ state: "visible", timeout: 10000 });
    await newBtn.click();
    await page.waitForTimeout(900);

    // Helper to find item matching exact CType (wizard identifiers are typically "<group>_<ctype>" or "<ctype>")
    const findItem = () =>
      page.locator(
        `button.item[data-identifier$="_${ctype}"], button.item[data-identifier="${ctype}"], button[data-identifier$="_${ctype}"], button[data-identifier="${ctype}"]`,
      ).first();

    let item = findItem();
    if ((await item.count()) === 0) {
      // Try switching to the specified wizard group tab first
      if (wizardGroup) {
        const groupTab = page.locator(`button.navigation-item[data-identifier="${wizardGroup}"], button[data-identifier="${wizardGroup}"]`).first();
        if (await groupTab.count()) {
          await groupTab.click();
          await page.waitForTimeout(400);
        }
      }
      item = findItem();
    }

    if ((await item.count()) === 0) {
      // Iterate through all category tabs until the CType item appears
      const tabs = page.locator(this.selectors.wizardTab);
      const tabCount = await tabs.count();
      for (let i = 0; i < tabCount; i++) {
        await tabs.nth(i).click();
        await page.waitForTimeout(250);
        item = findItem();
        if ((await item.count()) > 0) break;
      }
    }

    if ((await item.count()) === 0) {
      // Fallback: type into wizard search box if present
      const searchBox = page.locator(this.selectors.wizardSearch).first();
      if (await searchBox.count()) {
        await searchBox.fill(ctype);
        await page.waitForTimeout(400);
        item = findItem();
      }
    }

    if ((await item.count()) === 0) {
      throw new Error(`Content element "${ctype}" not found in TYPO3 v${this.majorVersion} New Content Element wizard.`);
    }

    await item.click();
    await page.waitForTimeout(1200);

    const iframeHandle = await page.waitForSelector(this.selectors.contentIframe, { timeout: 15000 });
    const formFrame = await iframeHandle.contentFrame();
    if (!formFrame) {
      throw new Error("Could not access FormEngine iframe after selecting wizard item.");
    }
    await formFrame.waitForLoadState("networkidle").catch(() => {});
    return formFrame;
  }

  async fillFormField(formFrame: Frame, fieldName: string, value: string | number | boolean): Promise<boolean> {
    // 1. Handle CKEditor 5 rich text & CodeMirror (t3editor) bodytext
    if (fieldName === "bodytext") {
      const ckEditable = formFrame.locator("typo3-rte-ckeditor-ckeditor5 .ck-editor__editable, .ck-editor__editable").first();
      if (await ckEditable.count()) {
        await ckEditable.click();
        await ckEditable.fill(String(value));
        return true;
      }
      const cmContent = formFrame.locator("typo3-t3editor-codemirror .cm-content[contenteditable='true'], .cm-content[contenteditable='true']").first();
      if (await cmContent.count()) {
        await cmContent.click();
        await cmContent.fill(String(value));
        return true;
      }
    }

    // 2. Standard FormEngine input / textarea / select via data-formengine-input-name
    const feSelector = `[data-formengine-input-name*="[${fieldName}]"]`;
    let el = formFrame.locator(feSelector).first();
    if ((await el.count()) === 0) {
      el = formFrame.locator(`input[name*="[${fieldName}]"]:not([type="hidden"]), textarea[name*="[${fieldName}]"], select[name*="[${fieldName}]"]`).first();
    }
    if ((await el.count()) === 0) {
      return false;
    }

    const tagName = await el.evaluate((n) => n.tagName.toLowerCase());
    const inputType = (await el.getAttribute("type"))?.toLowerCase() ?? "";

    // Ensure the parent tab is active if the element is inside a hidden tab pane
    await el.evaluate((node) => {
      const pane = node.closest(".tab-pane");
      if (pane && pane.id && !pane.classList.contains("active")) {
        const trigger = document.querySelector(`[data-bs-target="#${pane.id}"], a[href="#${pane.id}"], button[aria-controls="${pane.id}"]`) as HTMLElement | null;
        trigger?.click();
      }
    });

    if (tagName === "select") {
      await el.selectOption(String(value)).catch(async () => {
        await el.selectOption({ index: 0 }).catch(() => {});
      });
      return true;
    }
    if (inputType === "checkbox") {
      const shouldCheck = Boolean(value);
      if (shouldCheck) await el.check().catch(() => {});
      else await el.uncheck().catch(() => {});
      return true;
    }

    await el.fill(String(value));
    await el.dispatchEvent("change");
    await el.dispatchEvent("blur");
    return true;
  }

  async fillFlexFormField(formFrame: Frame, fieldName: string, value: string | number | boolean): Promise<boolean> {
    // Activate the Plugin / FlexForm tab if present
    const pluginTab = formFrame.locator('button[role="tab"]:has-text("Plugin"), a[role="tab"]:has-text("Plugin")').first();
    if (await pluginTab.count()) {
      await pluginTab.click().catch(() => {});
      await formFrame.waitForTimeout(300);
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
      return true;
    }
    await el.fill(String(value)).catch(() => {});
    await el.dispatchEvent("change").catch(() => {});
    return true;
  }

  async saveForm(formFrame: Frame): Promise<{ savedUid: number | null; flashErrors: string[]; phpErrors: string[] }> {
    const saveBtn = formFrame.locator(this.selectors.formSaveButton).first();
    await saveBtn.waitFor({ state: "visible", timeout: 10000 });
    await saveBtn.click();
    await formFrame.waitForLoadState("networkidle").catch(() => {});
    await formFrame.waitForTimeout(800);

    const phpErrors = await this.detectErrorsOnPage(formFrame);
    const flashErrors: string[] = [];
    const errLoc = formFrame.locator(this.selectors.flashMessageError);
    const errCount = await errLoc.count();
    for (let i = 0; i < errCount; i++) {
      const txt = (await errLoc.nth(i).textContent())?.trim();
      if (txt) flashErrors.push(txt);
    }

    // Extract saved record UID from edit URL (edit[tt_content][<uid>]=edit)
    let savedUid: number | null = null;
    const url = decodeURIComponent(formFrame.url());
    const m = url.match(/edit\[tt_content\]\[(\d+)\]=edit/);
    if (m) {
      savedUid = Number(m[1]);
    } else {
      // Also check FormEngine hidden input names: data[tt_content][<uid>][...]
      const firstInput = await formFrame.locator('[data-formengine-input-name^="data[tt_content]["]').first().getAttribute("data-formengine-input-name").catch(() => null);
      const m2 = firstInput?.match(/data\[tt_content\]\[(\d+)\]/);
      if (m2) savedUid = Number(m2[1]);
    }

    return { savedUid, flashErrors, phpErrors };
  }

  async closeForm(formFrame: Frame): Promise<void> {
    const closeBtn = formFrame.locator(this.selectors.formCloseButton).first();
    if (await closeBtn.count()) {
      await closeBtn.click();
      await formFrame.waitForLoadState("networkidle").catch(() => {});
      await formFrame.waitForTimeout(500);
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
