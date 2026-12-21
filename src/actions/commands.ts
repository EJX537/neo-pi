/**
 * The cell commands: each runs one action of the cell under the session cursor, so a key does what
 * the cell's menu does. `.` opens the menu of the cell under the caret in a message, else the
 * cursor cell; the menu's own keys run its `menu.*` commands in the `menu.cell` context, and a key
 * looks the cell's actions up by id and runs the one it names.
 *
 * An extension that owns an action registers the command for it through the api: dynamic-bash-cell does
 * that for `cell.run`, whose code runs in dynamic-bash-cell's process. The commands here are the menu and
 * the copies neo-pi owns for its own kinds.
 */

import type { TuiAltScreen } from "@earendil-works/pi-tui";
import { type CellAction, cellTypeOf } from "../cells/index.ts";
import { record } from "../log/index.ts";
import {
	type Command,
	EXTENSION_PRIORITY,
	type LayerBindings,
	type PiHost,
	registerCommand,
	registerContext,
	registerSurface,
	setLayer,
} from "../api/index.ts";
import { SESSION } from "../defaults/cells.ts";
import { FLASH_TINT_MS } from "../defaults/visual.ts";
import { MENU_CONTEXT, openMenu } from "./menu.ts";
import { state } from "./state.ts";
import { cellRowSpot, cellSpot, cursorCell } from "./target.ts";
import { caretPlace, toggleAtCursor } from "./toggle.ts";

/** Command id → the action id it runs, and the description the keymap shows. */
const COMMANDS: Record<string, { action: string; description: string }> = {
	"cell.copy": { action: "copy", description: "Copy the cell" },
	"cell.copyMarkdown": { action: "copyMarkdown", description: "Copy the table as Markdown" },
	"cell.copyTsv": { action: "copyTsv", description: "Copy the table as TSV" },
	"cell.copyCsv": { action: "copyCsv", description: "Copy the table as CSV" },
};

/** The menu's own commands: what a key in the `menu.cell` context runs. */
const MENU_COMMANDS: Record<string, Command<PiHost>> = {
	"menu.next": { description: "Next action", run: () => state.menu?.next() },
	"menu.previous": { description: "Previous action", run: () => state.menu?.previous() },
	"menu.pick": { description: "Choose action", run: () => state.menu?.pick() },
	"menu.close": { description: "Close menu", run: () => state.menu?.close() },
};

/**
 * `.` opens the actions of the cell under the caret in a message, else the cursor cell. `r`
 * runs a shell code block, which dynamic-bash-cell registers.
 * `y` copies the cell, and stays with the extension that owns it. `enter` and `shift+enter` are
 * bound by the native set, beside the keys that move the cursor.
 */
const BINDINGS: LayerBindings = {
	"session:normal": {
		".": "cell.menu",
	},
	// The menu's float window: move the selection, pick one, or close it.
	[`${MENU_CONTEXT}:normal`]: {
		j: "menu.next",
		right: "menu.next",
		down: "menu.next",
		tab: "menu.next",
		k: "menu.previous",
		left: "menu.previous",
		up: "menu.previous",
		enter: "menu.pick",
		escape: "menu.close",
		q: "menu.close",
	},
};

/**
 * The action `id` of the cell under the cursor; undefined when there is no cursor or that cell
 * does not offer it. A missing cursor is reported, not placed: a key must not move the cursor to
 * say that its cell has nothing to do.
 */
function actionOf(host: PiHost, id: string): CellAction | undefined {
	if (host.modes.path(SESSION).length === 0) return undefined;
	const cell = host.modes.target(SESSION);
	return cell ? cellTypeOf(cell)?.actions(cell).find((action) => action.id === id) : undefined;
}

/** Run one of the cell's actions, flashing what it returns; a failure goes to the notice line. */
async function runCellAction(host: PiHost, id: string): Promise<void> {
	const action = actionOf(host, id);
	if (!action) {
		host.pi.ui.notify(`No ${id} action for this cell`, "info");
		return;
	}
	try {
		const message = await action.run();
		host.tui.flash(message);
		// A copy pulses the cell, as `y` does.
		const cell = host.modes.target(SESSION);
		if (cell) host.modes.flash([cell], FLASH_TINT_MS);
	} catch (error) {
		record("error", "actions", error instanceof Error ? error.message : String(error), error);
	}
}

const cellCommand = (action: string, description: string): Command<PiHost> => ({
	description,
	run: (host) => runCellAction(host, action),
});

/**
 * `.`: open the menu of the cell under the caret inside a message, else the cell under the
 * cursor, anchored at its first content row and right edge. The key draws nothing on the cell
 * itself.
 */
function openCursorMenu(host: PiHost): void {
	const place = caretPlace(host);
	if (!place && host.modes.path(SESSION).length === 0) {
		host.pi.ui.notify("No cell under the cursor", "info");
		return;
	}
	const cell = place?.cell ?? cursorCell(host.modes.target(SESSION));
	const type = cell && cellTypeOf(cell);
	if (!cell || !type) {
		host.pi.ui.notify("No actions for this cell", "info");
		return;
	}
	// The anchor's row inside the cell is fixed here; every frame reads only where that row is now, so
	// the menu moves with the cell and closes once it scrolls out of view.
	const spot = cellSpot(host.tui, cell);
	openMenu(
		type,
		cell,
		spot && { row: spot.row, right: spot.right },
		spot && ((tui) => {
			const at = cellRowSpot(tui as TuiAltScreen, cell, spot.rowInCell);
			return at && { row: at.row, right: at.right };
		}),
	);
}

/** Register the cell commands, the menu context and its keys. The returned function removes them. */
export function installCellCommands(): () => void {
	const undo: (() => void)[] = [
		registerContext({ id: MENU_CONTEXT, label: "menu", modes: { normal: true }, defaultMode: "normal" }),
		registerSurface({ context: MENU_CONTEXT, owns: () => false, unbound: () => true }),
	];
	undo.push(...Object.entries(COMMANDS).map(([id, { action, description }]) => registerCommand(id, cellCommand(action, description))));
	undo.push(...Object.entries(MENU_COMMANDS).map(([id, command]) => registerCommand(id, command)));
	undo.push(registerCommand<PiHost>("cell.menu", { description: "Cell actions", run: (host) => openCursorMenu(host) }));
	undo.push(registerCommand<PiHost>("cell.toggle", { description: "Expand or collapse the cell", run: (host) => toggleAtCursor(host, false) }));
	undo.push(
		registerCommand<PiHost>("cell.toggleWhole", { description: "Expand or collapse the whole cell", run: (host) => toggleAtCursor(host, true) }),
	);
	undo.push(setLayer({ source: "neo-pi.actions", priority: EXTENSION_PRIORITY, bindings: BINDINGS }));
	return () => {
		for (const step of undo.reverse()) step();
	};
}
