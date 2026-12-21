/**
 * The cell protocol, shared by the extensions that draw over transcript cells.
 *
 * - Which components are cells and what each offers (`registry.ts`).
 * - What a kind's cells offer: the actions extensions add to the kind, and the copies a
 *   built-in kind offers (`actions.ts`).
 */

export { cellActions, type CellKind, type CopyTarget, copyTargets, registerCellAction } from "./actions.ts";
export { type CellAction, type CellType, cellTypeOf, onCellRegistered, registerCell } from "./registry.ts";
