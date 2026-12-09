/**
 * 译名来件与补发英文展签的公共入口。
 * 核心实现分别在 names.ts（来件台账与签发判定）与 codes.ts（机构简码解析）。
 */
export { NameBook, nameReport } from "./names.js";
export type {
  NameEntry,
  NameStatus,
  NameFilter,
  ClarifyRecord,
} from "./names.js";
export {
  CodeIndex,
  parseCodebook,
  interpretArrival,
} from "./codes.js";
export type {
  CodeEntry,
  CodeName,
  ResolvedCode,
  Candidate,
  Interpretation,
  CodeRegistry,
} from "./codes.js";

// 常见命名别名
export { NameBook as TranslationBook } from "./names.js";
export { NameBook as TranslationLedger } from "./names.js";
export { CodeIndex as CodeBook } from "./codes.js";
