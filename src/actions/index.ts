/**
 * Cell actions, on top of the modal keys: a transcript cell's menu offers what that cell can do.
 * A right-click on a cell opens its menu at the pointer, and `.` opens the menu of the cursor's
 * cell; the copies are commands too (`cell.copy`, `cell.copyMarkdown`, …), so a key does what
 * the menu does. The menu is a focusable float window whose keys run in the `menu.cell` context.
 *
 * pi's own message components are registered here, and the table block neo-pi splits out registers
 * itself with the splitter (`blocks/cells.ts`). Other extensions register their cells through
 * `neo-pi/cells`: neo-pi-code-cell its code blocks, mermaid its diagrams. An extension that cannot
 * draw the cell it acts on adds its action to the kind with `registerCellAction` instead: dynamic-bash-cell
 * the run action every `code` cell offers, behind its own `cell.run` command. The menu and the
 * mouse press are pi-patch layers, which stay installed; a load replaces them by owner.
 */

import {
	AssistantMessageComponent,
	CustomMessageComponent,
	type ExtensionAPI,
	ToolExecutionComponent,
	UserMessageComponent,
} from "@earendil-works/pi-coding-agent";
import { cellActions, type CellKind, type CellType, onCellRegistered, registerCell } from "../cells/index.ts";
import { installCellCommands } from "./commands.ts";
import { TOGGLES } from "./toggle.ts";
import { patchCell, patchMouseDispatch } from "./hover.ts";
import { state } from "./state.ts";

const builtIn = (kind: CellKind): CellType => ({ kind, actions: (cell) => cellActions(kind, cell), toggle: TOGGLES[kind] });

/**
 * Give pi's message cells their menu, and add the commands and keys that do the same from the
 * keyboard: the default set of cells is the four message components registered here.
 *
 * Call it once per load, before `session_start` fires: the menu opens in the UI that event
 * carries. Returns the removal of the commands, the keys and the session watching; the patches
 * stay, as neo-pi/patch never removes a wrapper.
 */
export function installActions(pi: ExtensionAPI): () => void {
	registerCell(UserMessageComponent.prototype, builtIn("user"));
	registerCell(AssistantMessageComponent.prototype, builtIn("assistant"));
	registerCell(ToolExecutionComponent.prototype, builtIn("tool"));
	registerCell(CustomMessageComponent.prototype, builtIn("custom"));
	onCellRegistered(patchCell);
	patchMouseDispatch();

	const undo = [installCellCommands(), watchSession(pi)];
	return () => {
		state.closeMenu?.();
		for (const step of undo.reverse()) step();
	};
}

/** The UI the menu opens in, and the menu to close, across one session. */
function watchSession(pi: ExtensionAPI): () => void {
	const offStart = pi.on("session_start", (_event, ctx) => {
		if (!ctx.hasUI) return;
		state.ui = ctx.ui;
	});
	const offShutdown = pi.on("session_shutdown", (_event, ctx) => {
		if (!ctx.hasUI) return;
		state.closeMenu?.();
		state.ui = undefined;
		state.menu = undefined;
		state.pressed = undefined;
	});
	return () => {
		offStart();
		offShutdown();
	};
}
