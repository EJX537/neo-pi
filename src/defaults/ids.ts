/**
 * The mode and context ids the native set shares, in one leaf module so no scope can drift from
 * another. `session` and `session.message` are declared beside the code that registers them:
 * `cells.ts` and `message.ts`. The pickers' ids live here, since `src/api/client.ts` hands them to
 * consumers and must not evaluate `pickers.ts` to do so.
 */

export const NORMAL = "normal";
export const INSERT = "insert";
export const VISUAL = "visual";
export const INPUT = "input";
/** pi's tree picker and session picker, as contexts; see `pickers.ts`. */
export const TREE = "tree";
export const RESUME = "resume";
/** The one mode a picker context supports. */
export const PICKER = "picker";
