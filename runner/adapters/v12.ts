import { BaseTypo3Adapter, Typo3Selectors } from "./base.js";

export const V12_SELECTORS: Typo3Selectors = {
  loginUser: "#t3-username",
  loginPassword: "#t3-password",
  loginSubmit: "#t3-login-submit",
  contentIframe: 'iframe[name="list_frame"], #typo3-contentIframe',
  pageModuleNav: '[data-modulemenu-identifier="web_layout"]',
  newContentButton:
    'typo3-backend-new-content-element-wizard-button, a[title*="Create new content"], button[title*="Create new content"]',
  wizardItem: "button.item[data-identifier], .t3js-wizard-item, button[data-identifier]",
  wizardTab: "button.navigation-item[data-identifier], .nav-tabs .nav-link",
  wizardSearch: 'input[type="search"], input[name="search"]',
  formSaveButton: 'button[name="_savedok"][form="EditDocumentController"], button[name="_savedok"]',
  formCloseButton: 'a[title="Close"], button[title="Close"]',
  ceCard: '[data-table="tt_content"]',
  flashMessageSuccess: ".alert-success, .callout-success",
  flashMessageError: ".alert-danger, .callout-danger, .has-error",
};

export class Typo3V12Adapter extends BaseTypo3Adapter {
  constructor() {
    super(12, V12_SELECTORS);
  }
}
