import { BaseTypo3Adapter, Typo3Selectors } from "./base.js";

/**
 * Verified against live TYPO3 14.3.14 backend markup:
 * - Page module CE cards: [data-table="tt_content"][data-uid][data-ctype]
 * - New CE button: typo3-backend-new-content-element-wizard-button
 * - Wizard: typo3-backend-new-record-wizard shadow DOM; items button.item[data-identifier]; tabs button.navigation-item[data-identifier]. Only the selected category is rendered. DCE items use id dce_{ctype}.
 * - Save button: button[name="_savedok"][form="EditDocumentController"]
 * - Close button: button[title="Close"]
 */
export const V14_SELECTORS: Typo3Selectors = {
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
  formCloseButton: 'button[title="Close"], a[title="Close"]',
  ceCard: '[data-table="tt_content"][data-uid][data-ctype]',
  flashMessageSuccess: ".alert-success, .callout-success",
  flashMessageError: ".alert-danger, .callout-danger, .has-error",
};

export class Typo3V14Adapter extends BaseTypo3Adapter {
  constructor() {
    super(14, V14_SELECTORS);
  }
}
