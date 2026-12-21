/**
 * The user-cell hook: an extension draws user messages through the one patch neo-pi owns on
 * `UserMessageComponent.render`. See `docs/cells.md`, "User cells".
 */

export { registerUserCellRenderer, userCellRenderer, type UserCellDraw, type UserCellRenderer } from "./cell.ts";
export { installUserCell } from "./layer.ts";
