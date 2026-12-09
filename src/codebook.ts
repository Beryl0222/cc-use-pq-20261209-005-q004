/**
 * 机构产区简码码表的公共入口（source + code -> 产区登记）。
 */
export { CodeIndex, parseCodebook, interpretArrival } from "./codes.js";
export { CodeIndex as CodeBook } from "./codes.js";
export type {
  CodeEntry,
  CodeName,
  ResolvedCode,
  Candidate,
  Interpretation,
  CodeRegistry,
} from "./codes.js";
