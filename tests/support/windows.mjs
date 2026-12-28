/**
 * The screen the window suites run on: neo-pi mounted on a real `TuiAltScreen` over a fake terminal
 * of 60 by 14 cells, with three messages in the log and pi's dock below. Each suite is a process of
 * its own, so this module is one screen per suite; `reset` puts it back between two checks.
 *
 * The tree is laid out by pi's own layout engine, so a window's size is read from the painted
 * frame: a `solid` buffer draws one character per column, and its count is the window's width.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jiti, loadExtension, PI, src, TUI_ENTRY } from "../harness.mjs";

export const piTui = await import(TUI_ENTRY);
export const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
// Load a theme before pointing pi at an empty agent dir, where no custom theme exists.
export const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "neo-pi-windows-"));

export const api = await jiti.import(src("src/api/index.ts"));
// Not exported from the package yet: load the modules by path, as an extension would by name.
export const windowApi = await jiti.import(src("src/windows/windows.ts"));
export const bufferApi = await jiti.import(src("src/windows/buffers.ts"));
export const layoutApi = await jiti.import(src("src/windows/layout.ts"));

export const COLUMNS = 60;
export const ROWS = 14;
export const terminal = {
	columns: COLUMNS,
	rows: ROWS,
	out: [],
	write(data) {
		this.out.push(data);
	},
	start() {},
	stop() {},
	hideCursor() {},
	showCursor() {},
};
export const tui = new piTui.TuiAltScreen(terminal);
tui.altScreenActive = true;

export const chat = new piTui.Container();
for (let i = 0; i < 3; i++) {
	chat.addChild(new agent.UserMessageComponent(`message ${i}`));
	chat.addChild(new piTui.Spacer(1));
}
export const doc = new piTui.Container();
doc.addChild(chat);
export const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
/** The keys pi's main editor receives once neo-pi's listener lets them through. */
export const typed = [];
/** pi's main editor, as far as the host is concerned: an action handler map and layout rows. */
export const editor = {
	actionHandlers: new Map(),
	layoutText: () => [{ text: "prompt", hasCursor: true }],
	isShowingAutocomplete: () => false,
	render: () => ["prompt"],
	handleInput: (data) => typed.push(data),
	invalidate() {},
	getText: () => "",
	getCursor: () => ({ line: 0, col: 0 }),
	setText() {},
	onSubmit() {},
};
/** pi's dock slots: queued messages, the status line, widgets above, the prompt, widgets below, the footer. */
export const pendingSlot = new piTui.Container();
export const statusSlot = new piTui.Container();
export const widgetsAboveSlot = new piTui.Container();
export const widgetsBelowSlot = new piTui.Container();
export const footerSlot = new piTui.Container();
/** The container pi's prompt sits in: a dialog takes its place, and the prompt comes back after. */
export const editorSlot = new piTui.Container();
editorSlot.addChild(editor);
/**
 * pi's input dock (chat-viewport.js): what pi draws above the prompt, the prompt, and what it
 * draws below. The slots pi leaves empty when nothing is pending render no rows.
 */
export const dock = new piTui.VStack([
	{ component: pendingSlot, shrink: 1, minSize: 0 },
	{ component: statusSlot, shrink: 1, minSize: 0 },
	{ component: widgetsAboveSlot, shrink: 1, minSize: 0 },
	{ component: editorSlot, shrink: 1, minSize: 1 },
	{ component: widgetsBelowSlot, shrink: 1, minSize: 0 },
	{ component: footerSlot, shrink: 1, minSize: 0 },
]);
/** pi's fullscreen root (chat-viewport.js): the transcript above, the dock below. */
export const root = new piTui.VStack([
	{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
	{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
]);

let listener;
/** The messages neo-pi showed through pi's `notify`. */
export const notes = [];
export const ctx = {
	mode: "tui",
	hasUI: true,
	cwd: process.cwd(),
	ui: {
		theme,
		setStatus() {},
		// neo-pi captures the TUI through this factory; pi's own `setWidget` does the same.
		setWidget: (_key, value) => typeof value === "function" && value(tui, {}),
		notify: (message) => notes.push(message),
		editor: async () => {},
		onTerminalInput: (fn) => {
			listener = fn;
			return () => (listener = undefined);
		},
	},
};
export const handlers = new Map();
const factory = await loadExtension("src/extension/index.ts");
factory({ on: (name, fn) => handlers.set(name, fn), registerCommand() {}, registerEntryRenderer() {}, appendEntry() {} });
// After the factory installed the layout patch, as pi does when it mounts the TUI.
tui.setLayoutRoot(root);
tui.setFocus(editor);
await handlers.get("session_start")({}, ctx);

api.registerContext({ id: "tree", modes: { normal: true }, defaultMode: "normal" });
api.registerContext({ id: "side", modes: { normal: true }, defaultMode: "normal" });
api.registerContext({ id: "bar", modes: { normal: true }, defaultMode: "normal" });
export const modes = api.getModes();

/** A buffer's context reaches the prompt only when its owner binds `focus.input` there. */
export const promptFromTree = () =>
	api.setLayer({ source: "test.tree-prompt", priority: api.EXTENSION_PRIORITY, bindings: { "tree:normal": { i: "focus.input" } } });

/** Two passes: a pane learns its height from the previous layout pass, then draws at it. */
export const frame = () => {
	tui.doRender();
	tui.doRender();
	return tui.previousScreen;
};
/** One key through neo-pi's listener. Its answer is undefined when the key goes on to pi. */
export const send = (data) => listener(data);
export const press = (data) => {
	send(data);
	return frame();
};
export const ctrlW = (key) => {
	send("\x17");
	return press(key);
};
/** A row without the styling and hyperlink resets pi's compositor adds around it. */
export const plain = (line) => line.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\]8;;\x07/g, "");
export const screen = () => frame().map(plain).join("\n");
/** `openWin`, then the frame pi would paint before the next key arrives. */
export const open = (buf, enter, config) => {
	const win = api.openWin(buf, enter, config);
	frame();
	return win;
};
export const rowsWith = (ch) => frame().flatMap((line, row) => (line.includes(ch) ? [row] : []));
/** How wide a window is: the most cells of its character on one row. */
export const count = (ch) => Math.max(0, ...frame().map((line) => line.split(ch).length - 1));
/** A buffer that fills every row of its window with one character, so the frame shows its size. */
export const solid = (context, ch) =>
	api.createBuf({ context, render: (width, height) => Array.from({ length: height }, () => ch.repeat(width)) });

/** The key neo-pi keeps its window state under on `globalThis`. */
export const STATE_KEY = Symbol.for("pi.neo-pi.windows.v3");
/** neo-pi's own state, on `globalThis`: every open window, mounted or not. */
export const winState = () => globalThis[STATE_KEY];
/** Where a window landed on the last painted frame. */
export const rectOf = (win) => winState().mount.rects.get(win.view);
/** How many rows a window took on the last painted frame: 0 for one the frame gave no box. */
export const heightOf = (win) => rectOf(win)?.height ?? 0;
/** The built-in buffers of pi's dock, top to bottom: what pi draws above the prompt, the prompt, and below. */
export const dockBufs = () => [api.statusBuf(), api.promptBuf(), api.footerBuf()];
/** Whether a window shows one of the dock's buffers. */
export const isDock = (win) => dockBufs().includes(win.buf);
/** The windows that are not the dock's, in layout order. */
export const ownWins = () => api.listWins().filter((win) => !isDock(win));
export const ownIds = () => ownWins().map((win) => win.id);
/** The window that shows `buf`, if any. */
export const winOn = (buf) => api.listWins().find((win) => win.buf === buf);
/** The root neo-pi hands pi: the tree's own stack. */
export const treeRoot = () => winState().tree.stack;
/** The float windows open now, in the order they were opened. */
export const floatWins = () => winState().floats.map((entry) => entry.win);
/** The float entry of `win`, or undefined for a tree window. */
export const floatEntry = (win) => winState().floats.find((entry) => entry.win === win);
/** Where a float drew on the last frame: its overlay's bounds, which are not a box of the layout. */
export const floatRect = (win) => windowApi.rectOf(win);
/** The windows of the tree, in layout order: every window listWins names but the floats. */
export const treeWins = () => api.listWins().filter((win) => !floatWins().includes(win));

/** Mount again from nothing: one window on the log, no buffer of a check, and the dock as pi starts it. */
export function remount() {
	tui.setLayoutRoot(undefined);
	delete globalThis[STATE_KEY];
	tui.setLayoutRoot(root);
	tui.setFocus(editor);
	for (const slot of [pendingSlot, statusSlot, widgetsAboveSlot, widgetsBelowSlot, footerSlot]) slot.clear();
	editorSlot.clear();
	editorSlot.addChild(editor);
}

/** Put the screen back between two checks. It paints no frame. */
export function reset() {
	api.setCurrentWin(api.listWins()[0] ?? api.sessionBuf());
	remount();
}
