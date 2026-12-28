/**
 * A fullscreen session the suites drive with keys and the mouse: neo-pi on pi's real renderer over a
 * fake terminal, with pi's own prompt editor and a transcript to fill. `boot` starts a new screen
 * for each check that asks for one.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jiti, loadExtension, PI, src, TUI_ENTRY } from "../harness.mjs";

export const piTui = await import(TUI_ENTRY);
export const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
export const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
export const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "neo-pi-session-"));
const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);

export const api = await jiti.import(src("src/api/index.ts"));

/** `tuiOptions` go to pi's renderer, over the label pi gives its jump-to-latest pill. */
export async function boot({ columns = 40, rows = 16, tuiOptions } = {}) {
	const terminal = { columns, rows, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
	const tui = new piTui.TuiAltScreen(terminal, false, undefined, tuiOptions ?? { scrollToEndIndicator: () => " ↓ " });
	tui.altScreenActive = true;
	const chat = new piTui.Container();
	const doc = new piTui.Container();
	doc.addChild(chat);
	const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
	const editor = new agent.CustomEditor(tui, { borderColor: (s) => s, selectList: {} }, { matches: () => false });
	tui.setLayoutRoot(
		new piTui.VStack([
			{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
			{ component: editor, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
		]),
	);
	tui.setFocus(editor);
	editor.actionHandlers = new Map();
	// pi hands extensions a proxy of its renderer, never the renderer itself (interactive-mode.js).
	const tuiProxy = createInteractiveTuiReference(() => tui);
	let listener;
	/** What neo-pi showed through pi's `notify`, as `[level, message]`. */
	const notes = [];
	const ui = {
		theme,
		setStatus() {},
		setWidget: (_key, value) => typeof value === "function" && value(tuiProxy, {}),
		notify: (message, level) => notes.push([level ?? "info", message]),
		editor: async () => {},
		custom: () => new Promise(() => {}),
		onTerminalInput: (fn) => {
			listener = fn;
			return () => (listener = undefined);
		},
	};
	const handlers = new Map();
	const factory = await loadExtension("src/extension/index.ts");
	factory({ on: (name, fn) => handlers.set(name, fn), registerCommand() {}, registerEntryRenderer() {}, appendEntry() {} });
	await handlers.get("session_start")({}, { mode: "tui", hasUI: true, cwd: process.cwd(), ui });

	const frame = () => {
		tui.doRender();
		return tui.previousScreen;
	};
	/** One key through neo-pi's listener, then the frame it asked for. Returns the listener's answer. */
	const press = (data) => {
		try {
			return listener(data);
		} finally {
			frame();
		}
	};
	/** A key that pi's viewport handles itself (a scroll), then the frame it asks for. */
	const key = (data) => {
		tui.handleTerminalInput(data);
		return frame();
	};
	const plain = () => frame().map((line) => piTui.stripTerminalSequences(line));
	/** A fresh frame: the focus providers read the transcript's last render. */
	const redraw = () => {
		tui.requestRender(true);
		return frame();
	};
	/** What a terminal resize does: new columns, and an unforced render. */
	const resize = (width) => {
		terminal.columns = width;
		tui.requestRender();
	};
	/** The pointer over a screen cell, with no button down. */
	const move = (x, y) =>
		tui.dispatchMouseToLayout({ type: "move", button: "none", x, y, screenX: x, screenY: y, width: columns, height: rows, shift: false, alt: false, ctrl: false });
	return { chat, doc, transcript, terminal, tui, editor, ui, modes: api.getModes(), press, key, frame, plain, redraw, resize, move, notes, handlers };
}

/** Keep every copy instead of writing it to the clipboard. `settle` waits for a copy to land. */
export async function captureCopies() {
	const { clipboard } = await jiti.import(src("src/defaults/visual.ts"));
	const copies = [];
	clipboard.write = async (text) => void copies.push(text);
	return { copies, lastCopy: () => copies.at(-1), settle: () => new Promise((resolve) => setTimeout(resolve, 20)) };
}

export const user = (text) => new agent.UserMessageComponent(text);
export const assistant = (content) =>
	new agent.AssistantMessageComponent({ role: "assistant", content, stopReason: "stop" }, false, agent.getMarkdownTheme());
/** An assistant message of one text block. */
export const reply = (text) => assistant([{ type: "text", text }]);
/** Screen rows drawn in reverse video: what pi's selection highlights. */
export const marked = (frame) => frame.flatMap((line, row) => (/\x1b\[7m/.test(line) ? [row] : []));
