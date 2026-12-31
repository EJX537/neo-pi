/**
 * pi's native modal set, registered through the public api like any other extension.
 *
 * - Contexts: `session` (the transcript, with a cell cursor: cells.ts) and `input` (the
 *   prompt). Both live at pi's main editor, which keeps focus throughout; the context says what
 *   keys mean there. `tree` and `resume` are pi's own pickers (pickers.ts): they bind no key, and
 *   exist for extensions to layer on.
 * - Modes: `normal`, `insert`, `visual`, `visualCells`. `v` enters visual, which selects text in
 *   the cursor's cell or characters in the prompt; `V` selects a range of cells (visual.ts). `input`
 *   supports `normal` (vi motions on the prompt) but has it off; the config can switch it on.
 *   Visual in the prompt starts from `input:normal`, so it needs that on too. `picker` is the
 *   only mode of pi's own pickers, so no wildcard `normal` binding reaches them.
 * - Keys: in the session's normal mode, `i` goes to the prompt in insert mode. A buffer's context
 *   reaches the prompt only when its owner binds `focus.input` there. In normal mode anywhere, `y` copies what the
 *   context has (visual.ts) and the leader (space) reaches pi's actions. Escape leaves insert mode
 *   without interrupting. In the session's normal mode, escape stops the agent while it works and
 *   does nothing while it is idle; `<leader> c` is pi's cancel either way, and `<leader> q` quits. `ctrl+w` then a key moves, closes and resizes
 *   windows (windows/keys.ts), as in vim.
 */

import type { AppKeybinding } from "@earendil-works/pi-coding-agent";
import {
	type Command,
	editsText,
	isMainEditor,
	isPaste,
	type LayerBindings,
	NATIVE_PRIORITY,
	type PiHost,
	registerCommand,
	registerContext,
	registerFocusProvider,
	registerMode,
	registerSurface,
	runAction,
	runSlash,
	setLayer,
} from "../api/index.ts";
import { installCopy } from "../copy/index.ts";
import { PAGER_CONTEXT, pagerCommands, pagerKeys } from "../notices/pager.ts";
import { IMAGE_CONTEXT, viewerCommands, viewerKeys } from "../viewer/viewer.ts";
import { HINT_CONTEXT } from "../host/hint.ts";
import { getCurrentWin, windowBindings, windowCommands } from "../windows/index.ts";
import { ensureSurface } from "../windows/surfaces.ts";
import { FOOTER_CONTEXT, MSG_CONTEXT, STATUS_CONTEXT } from "../windows/types.ts";
import { cellCommands, cellMotionKeys, cellProvider, ensureCursor, SESSION, transcriptView } from "./cells.ts";
import { installCaretCursor } from "./caret-cursor.ts";
import { showHelpMenu } from "./help-menu.ts";
import { INPUT, INSERT, NORMAL, VISUAL } from "./ids.ts";
import { PICKER, registerPickers } from "./pickers.ts";
import { MESSAGE, ensureCaret, messageCommands, messageMotionKeys } from "./message.ts";
import { endSelectionsOnLeave, VISUAL_CELLS, visualBindings, visualCommands } from "./visual.ts";
import { deleteChars, deleteToLineEnd, left, onPrompt, promptMotionKeys, right, times } from "./prompt.ts";
import { scrollHalfPage, scrollToPrompt, toggleSearch } from "./viewport.ts";

export { SESSION } from "./cells.ts";

const APP_ACTIONS: Partial<Record<AppKeybinding, string>> = {
	"app.interrupt": "Cancel",
	"app.clear": "Clear prompt",
	"app.suspend": "Suspend",
	"app.thinking.cycle": "Cycle thinking level",
	"app.thinking.toggle": "Toggle thinking blocks",
	"app.model.cycleForward": "Next model",
	"app.model.cycleBackward": "Previous model",
	"app.model.select": "Model",
	"app.tools.expand": "Toggle tool output",
	"app.editor.external": "External editor",
	"app.message.copy": "Copy last message",
	"app.message.dequeue": "Restore queued messages",
	"app.session.new": "New session",
	"app.session.tree": "Tree",
	"app.session.fork": "Fork",
	"app.session.resume": "Resume",
};

const commands: Record<string, Command<PiHost>> = {
	nop: { description: "Nothing", run: () => {} },
	"focus.input": { description: "Prompt (insert)", run: (h) => h.modes.focus(INPUT, INSERT) },
	"focus.session": { description: "Session", run: (h) => h.modes.focus(SESSION) },
	"mode.insert": { description: "Insert", run: (h) => h.modes.enter(INSERT) },
	"help.shortcuts": { description: "All shortcuts", run: (h) => showHelpMenu(h) },
	"mode.leave": {
		description: "Leave insert/visual",
		run: (h) => {
			// An open autocomplete menu takes escape first, as in pi.
			if (h.editor?.isShowingAutocomplete()) return false;
			if (h.position.mode !== NORMAL && h.modes.isOn(NORMAL)) h.modes.enter(NORMAL);
			// The current window's buffer decides the context: leaving insert or visual in a window
			// showing another buffer goes back there, and to the session without one. The prompt
			// window's context is the one being left, so leaving it goes to the session.
			else {
				const context = getCurrentWin()?.buf.context ?? SESSION;
				h.modes.focus(context === INPUT ? SESSION : context);
			}
		},
	},
	"session.scroll.down": { description: "Scroll down", run: (h, count = 1) => h.tui.scrollBy(count) },
	"session.scroll.up": { description: "Scroll up", run: (h, count = 1) => h.tui.scrollBy(-count) },
	"session.halfPage.down": { description: "Half page down", run: (h) => scrollHalfPage(h.tui, 1) },
	"session.halfPage.up": { description: "Half page up", run: (h) => scrollHalfPage(h.tui, -1) },
	"session.top": { description: "Top", run: (h) => h.tui.scrollToTop() },
	"session.bottom": { description: "Bottom", run: (h) => h.tui.scrollToBottom() },
	"session.prompt.previous": { description: "Previous prompt", run: (h, count = 1) => times((host: PiHost) => scrollToPrompt(host.tui, -1))(h, count) },
	"session.prompt.next": { description: "Next prompt", run: (h, count = 1) => times((host: PiHost) => scrollToPrompt(host.tui, 1))(h, count) },
	"session.search": { description: "Search transcript", run: (h) => toggleSearch(h.tui) },
	"session.stop": {
		description: "Stop the agent",
		// Only while the agent works: pi's own escape handler opens /tree on a double press when idle.
		run: (h) => {
			if (h.pi.isIdle()) return;
			if (!runAction(h.editor, "app.interrupt")) h.pi.ui.notify("pi has no handler for app.interrupt", "warning");
		},
	},
	"pi.quit": { description: "Quit pi", run: (h) => h.pi.shutdown() },
};

/** A prompt command; `op` gets the count typed before its key, and ignores it if it takes none. */
const prompt = (description: string, op: Parameters<typeof onPrompt>[1]): Command<PiHost> => ({
	description,
	run: (h, count) => onPrompt(h.editor, op, () => h.tui.requestRender(), count),
});
Object.assign(commands, {
	"prompt.left": prompt("Left", times(left)),
	"prompt.right": prompt("Right", times(right)),
	"prompt.up": prompt("Up", (e, count = 1) => e.moveCursor(-count, 0)),
	"prompt.down": prompt("Down", (e, count = 1) => e.moveCursor(count, 0)),
	"prompt.wordForward": prompt("Next word", times((e) => e.moveWordForwards())),
	"prompt.wordBackward": prompt("Previous word", times((e) => e.moveWordBackwards())),
	"prompt.lineStart": prompt("Line start", (e) => e.moveToLineStart()),
	"prompt.lineEnd": prompt("Line end", (e) => e.moveToLineEnd()),
	"prompt.deleteChar": prompt("Delete character", (e, count = 1) => deleteChars(e, count)),
	"prompt.deleteToLineEnd": prompt("Delete to line end", deleteToLineEnd),
	"prompt.undo": prompt("Undo", times((e) => e.undo())),
	"prompt.append": {
		description: "Append",
		run: (h) => {
			onPrompt(h.editor, right, () => h.tui.requestRender());
			h.modes.enter(INSERT);
		},
	},
	"prompt.appendLine": {
		description: "Append at line end",
		run: (h) => {
			onPrompt(h.editor, (e) => e.moveToLineEnd(), () => h.tui.requestRender());
			h.modes.enter(INSERT);
		},
	},
	"prompt.insertLine": {
		description: "Insert at line start",
		run: (h) => {
			onPrompt(h.editor, (e) => e.moveToLineStart(), () => h.tui.requestRender());
			h.modes.enter(INSERT);
		},
	},
} satisfies Record<string, Command<PiHost>>);

/** pi's slash commands that have no key action of their own. */
const SLASH_COMMANDS: Record<string, { command: string; description: string }> = {
	"slash.reload": { command: "/reload", description: "Reload extensions, keys, themes" },
	"slash.scopedModels": { command: "/scoped-models", description: "Scoped models" },
};

for (const [id, { command, description }] of Object.entries(SLASH_COMMANDS)) {
	commands[id] = {
		description,
		run: (h) => {
			if (!runSlash(h.editor, command)) h.pi.ui.notify(`neo-pi: cannot run ${command} yet`, "warning");
		},
	};
}

for (const [id, description] of Object.entries(APP_ACTIONS)) {
	commands[id] = {
		description,
		run: (h) => {
			if (!runAction(h.editor, id as AppKeybinding)) h.pi.ui.notify(`pi has no handler for ${id}`, "warning");
		},
	};
}

const bindings: LayerBindings = {
	"*:normal": {
		// Neovim's window keys, under the `ctrl+w` prefix: move, cycle, close, resize.
		...windowBindings["*:normal"],
		"<leader> c": "app.interrupt",
		"<leader> q": "pi.quit",
		"<leader> t": "app.session.tree",
		"<leader> f": "app.session.fork",
		// Registered by the extension entry, which owns the config loading.
		"<leader> r": "neo-pi.reloadAll",
		"<leader> R": "app.session.resume",
		"<leader> n": "app.session.new",
		"<leader> m": "app.model.select",
		"<leader> M": "slash.scopedModels",
		"<leader> e": "app.editor.external",
		"<leader> y": "app.message.copy",
		"<leader> ?": "help.shortcuts",
	},
	// The session's cursor is a cell (cells.ts): j/k move it and the view follows. Each command
	// takes a vim key and, where one exists, the arrow or navigation key.
	"session:normal": {
		// The prompt is the log's: a buffer's context reaches it only when its owner binds
		// `focus.input` there, so a fullscreen view keeps every key it does not hand over.
		i: "focus.input",
		escape: "session.stop",
		...cellMotionKeys,
		// Down to a character caret in the cursor's message (message.ts).
		l: "message.enter",
		right: "message.enter",
		// The cell under the cursor, or the item under the caret inside it. A cell with an image opens
		// the viewer, and `shift+enter` or `Z` expands it.
		enter: "cell.toggle",
		"shift+enter": "cell.toggleWhole",
		Z: "cell.toggleWhole",
		"[": "session.prompt.previous",
		"]": "session.prompt.next",
		"/": "session.search",
		// The message history pager: g then <, as in vim's g<.
		"g <": "notices.pager",
	},
	[`${PAGER_CONTEXT}:normal`]: {
		...pagerKeys,
	},
	// The image viewer, opened by a click on an inline image.
	[`${IMAGE_CONTEXT}:normal`]: {
		...viewerKeys,
	},
	// The caret in a message: character motions; esc goes back to the cell under the caret. `enter`
	// folds the item under the caret, and the whole cell when the row holds none or `shift` is down.
	[`${MESSAGE}:normal`]: {
		...messageMotionKeys,
		escape: "message.leave",
		enter: "cell.toggle",
		"shift+enter": "cell.toggleWhole",
		// The fallback for a terminal that sends shift+enter as plain enter (no kitty keyboard
		// protocol, no modifyOtherKeys): the same command, on a key every terminal can send.
		Z: "cell.toggleWhole",
	},
	"input:*": {
		escape: "mode.leave",
	},
	// In the prompt `i` just starts inserting.
	"input:normal": {
		i: "mode.insert",
		...promptMotionKeys,
		a: "prompt.append",
		A: "prompt.appendLine",
		I: "prompt.insertLine",
		x: "prompt.deleteChar",
		D: "prompt.deleteToLineEnd",
		u: "prompt.undo",
	},
};

const focusEditor = (h: PiHost) => {
	if (h.editor) h.tui.setFocus(h.editor);
};

/** Register the native set. The returned function removes it. */
export function registerDefaults(): () => void {
	const disposers = [
		// Digits before a key are a count in normal and the visual modes: `5j`, `3w`, `2x`. Insert types them.
		registerMode({ id: NORMAL, label: "NORMAL", color: "accent", counts: true }),
		registerMode({ id: INSERT, label: "INSERT", color: "success" }),
		registerMode({ id: VISUAL, label: "VISUAL", color: "warning", counts: true }),
		registerMode({ id: VISUAL_CELLS, label: "V-CELLS", color: "warning", counts: true }),
		// pi's pickers handle their own keys, so their mode carries no wildcard `normal` bindings.
		registerMode({ id: PICKER, label: "PICKER" }),
		registerContext({ id: SESSION, modes: { [NORMAL]: true, [VISUAL]: true, [VISUAL_CELLS]: true }, defaultMode: NORMAL }),
		// A child of the session: it shares its surface, and session keys it does not bind apply.
		registerContext({ id: MESSAGE, parent: SESSION, label: "message", modes: { [NORMAL]: true, [VISUAL]: true }, defaultMode: NORMAL }),
		...Object.entries(messageCommands).map(([id, command]) => registerCommand(id, command)),
		registerFocusProvider(cellProvider),
		...Object.entries(cellCommands).map(([id, command]) => registerCommand(id, command)),
		registerContext({ id: INPUT, modes: { [INSERT]: true, [NORMAL]: false, [VISUAL]: true }, defaultMode: INSERT }),
		// The dock's rows above and below the prompt, as the status and footer buffers' windows show them.
		registerContext({ id: STATUS_CONTEXT, modes: { [NORMAL]: true }, defaultMode: NORMAL }),
		registerContext({ id: FOOTER_CONTEXT, modes: { [NORMAL]: true }, defaultMode: NORMAL }),
		// The notices window, the message history pager and the which-key hint's float.
		registerContext({ id: MSG_CONTEXT, modes: { [NORMAL]: true }, defaultMode: NORMAL }),
		registerContext({ id: PAGER_CONTEXT, modes: { [NORMAL]: true }, defaultMode: NORMAL }),
		registerContext({ id: HINT_CONTEXT, modes: { [NORMAL]: true }, defaultMode: NORMAL }),
		registerContext({ id: IMAGE_CONTEXT, label: "image", modes: { [NORMAL]: true }, defaultMode: NORMAL }),
		...Object.entries(viewerCommands).map(([id, command]) => registerCommand(id, command)),
		registerPickers(),
		...Object.entries(pagerCommands).map(([id, command]) => registerCommand(id, command)),
		...Object.entries(visualCommands).map(([id, command]) => registerCommand(id, command)),
		setLayer({ source: "neo-pi.defaults.visual", priority: NATIVE_PRIORITY, bindings: visualBindings }),
		endSelectionsOnLeave(),
		// What a selection copies and highlights: pi's mouse drag and the visual modes share it.
		installCopy(),
		installCaretCursor(),
		...Object.entries(commands).map(([id, command]) => registerCommand(id, command)),
		...Object.entries(windowCommands).map(([id, command]) => registerCommand(id, command)),
		setLayer({ source: "neo-pi.defaults", priority: NATIVE_PRIORITY, aliases: { leader: "space" }, bindings }),
		registerSurface({
			context: INPUT,
			owns: isMainEditor,
			focus: focusEditor,
			editorCursor: true,
			region: (h) => h.editor,
			// A key with no binding in normal or visual must not edit the prompt.
			unbound: (event, h) => h.position.mode !== INSERT && editsText(event.data),
		}),
		registerSurface({
			context: PAGER_CONTEXT,
			owns: () => false,
			// The pager covers the screen, so no key may reach the prompt behind it.
			unbound: () => true,
		}),
		registerSurface({
			context: IMAGE_CONTEXT,
			owns: () => false,
			// The viewer covers the screen, so no key may reach the prompt behind it.
			unbound: () => true,
		}),
		registerSurface({
			context: SESSION,
			owns: isMainEditor,
			focus: focusEditor,
			region: transcriptView,
			// The session always has a cell cursor. In the message context (served by this surface
			// as its parent), the caret is put back on pi's selection each frame instead, so a mouse
			// click that cleared it, or rows that moved, are put right.
			ensureTarget: (h) => (h.position.context === MESSAGE ? ensureCaret(h) : void ensureCursor(h)),
			unbound: (event, h) => {
				// A paste is text for the prompt: go there and let it through.
				if (isPaste(event.data)) {
					h.modes.focus(INPUT, INSERT);
					return false;
				}
				// Input that would change the prompt is swallowed; arrows, chords and terminal replies reach pi.
				return editsText(event.data);
			},
		}),
	];
	// The pager's surface is the one a pager window needs: wrap the raw surface right away, so a
	// reload that registers this raw surface again does not leave it replacing the wrapper.
	ensureSurface(PAGER_CONTEXT);
	ensureSurface(IMAGE_CONTEXT);
	return () => {
		for (const dispose of disposers.reverse()) dispose();
	};
}
