import { BaseTypo3Adapter, Typo3Selectors } from "./base.js";

/**
 * Verified against live TYPO3 13.4.42 backend markup:
 * - Page module button: typo3-backend-new-content-element-wizard-button
 * - Wizard items render inside shadow DOM (auto-pierced by Playwright locators)
 * - Save button: button[name="_savedok"][form="EditDocumentController"]
 * - Close button: a[title="Close"]
 */
export const V13_SELECTORS: Typo3Selectors = {
  loginUser: "#t3-username",
  loginPassword: "#t3-password",
  loginSubmit: "#t3-login-submit",
  contentIframe: 'iframe[name="list_frame"], #typo3-contentIframe',
  pageModuleNav: '[data-modulemenu-identifier="web_layout"]',
  newContentButton: "typo3-backend-new-content-element-wizard-button",
  wizardItem: "button.item[data-identifier]",
  wizardTab: "button.navigation-item[data-identifier]",
  wizardSearch: 'input[type="search"], input[name="search"]',
  formSaveButton: 'button[name="_savedok"][form="EditDocumentController"], button[name="_savedok"]',
  formCloseButton: 'a[title="Close"], button[title="Close"]',
  ceCard: '[data-table="tt_content"][data-uid]',
  flashMessageSuccess: ".alert-success, .callout-success",
  flashMessageError: ".alert-danger, .callout-danger, .has-error",
};

export class Typo3V13Adapter extends BaseTypo3Adapter {
  constructor() {
    super(13, V13_SELECTORS);
  }
}
