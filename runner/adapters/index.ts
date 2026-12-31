import { Typo3Adapter } from "./base.js";
import { Typo3V12Adapter } from "./v12.js";
import { Typo3V13Adapter } from "./v13.js";
import { Typo3V14Adapter } from "./v14.js";

export * from "./base.js";
export { Typo3V12Adapter } from "./v12.js";
export { Typo3V13Adapter } from "./v13.js";
export { Typo3V14Adapter } from "./v14.js";

export function getAdapterForVersion(majorVersion: number): Typo3Adapter {
  if (majorVersion <= 12) return new Typo3V12Adapter();
  if (majorVersion === 13) return new Typo3V13Adapter();
  return new Typo3V14Adapter();
}
