/**
 * neo-pi yank: `y` in normal mode, and what a copy shows. It copies the cell under the cursor in
 * `session`, the whole message in `session.message` (where the caret alone selects one
 * character), and the prompt's text in `input:normal`. Every copy paints the region it took in a
 * stronger tint for a moment and names what it took in pi's flash; an empty copy keeps the
 * warning. Real pi components under pi-tui's real fullscreen renderer, keys through neo-pi's host.
 */
import assert from "node:assert/strict";
import {  mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createReporter, jiti, loadExtension, PI, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/neo-pi-yank-`);
const { check, checkAsync, finish } = createReporter();

const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
const { clipboard, copyLabel } = await jiti.import(new URL("../src/defaults/visual.ts", import.meta.url).pathname);
const { focusTints } = await jiti.import(new URL("../src/host/focus.ts", import.meta.url).pathname);
const copies = [];
clipboard.write = async (text) => void copies.push(text);
const lastCopy = () => copies.at(-1);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const tints = focusTints(theme, undefined);
/** The backgrounds a user message carries as the focus tint, and as the flash tint over it. */
const focusBg = tints.focus.ansi(theme.colors.userMessageBg);
const flashBg = tints.flash.ansi(theme.colors.userMessageBg);
const promptFlashBg = tints.flash.ansi(undefined);

/** A fullscreen pi with neo-pi loaded: a transcript to fill and a prompt. */
async function boot({ columns = 40, rows = 16 } = {}) {
	const terminal = {
		columns,
		rows,
		out: [],
		write(data) {
			this.out.push(data);
		},
		start() {},
		stop() {},
		hideCursor() {},
		showCursor() {},
	};
	// pi passes this option; its default label names ctrl+end.
	const tui = new piTui.TuiAltScreen(terminal, false, undefined, { scrollToEndIndicator: () => " ↓ " });
	tui.altScreenActive = true;
	const chat = new piTui.Container();
	const doc = new piTui.Container();
	doc.addChild(chat);
	const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
	const editor = new agent.CustomEditor(tui, { borderColor: (s) => s, selectList: {} }, { matches: () => false });
	editor.focused = true;
	const root = new piTui.VStack([
		{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
		{ component: editor, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
	]);
	tui.setLayoutRoot(root);
	tui.setFocus(editor);
	editor.actionHandlers = new Map();
	// pi hands extensions a proxy of its renderer, never the renderer itself (interactive-mode.js).
	const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);
	const tuiProxy = createInteractiveTuiReference(() => tui);
	let listener;
	const notes = [];
	const ctx = {
		mode: "tui",
		hasUI: true,
		cwd: process.cwd(),
		ui: {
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
		},
	};
	const handlers = new Map();
	const factory = await loadExtension("src/extension/index.ts");
	factory({ on: (name, fn) => handlers.set(name, fn), registerCommand() {}, registerEntryRenderer() {}, appendEntry() {} });
	await handlers.get("session_start")({}, ctx);
	const frame = () => {
		tui.doRender();
		return tui.previousScreen;
	};
	const press = (data) => {
		const result = listener(data);
		frame();
		return result;
	};
	const plain = () => frame().map((line) => piTui.stripTerminalSequences(line));
	/** A fresh frame: the focus providers read the transcript's last render. */
	const redraw = () => {
		tui.requestRender(true);
		return frame();
	};
	return { chat, tui, editor, modes: api.getModes(), press, frame, plain, redraw, notes, handlers };
}

const user = (text) => new agent.UserMessageComponent(text);
/** Screen rows of `cell` that are in view. */
const rowsOf = (modes, cell) => {
	const span = modes.contentSpan(cell);
	const view = modes.viewport();
	return Array.from({ length: span.height }, (_, i) => span.top - view.top + i).filter((r) => r >= 0 && r < view.height);
};
const rowsWith = (frame, bg) => frame.flatMap((line, row) => (line.includes(bg) ? [row] : []));
/** The copy labels pi's flash composites in the top-right corner. */
const flashLabels = (plain) => plain.map((line) => /Copied \d+ (?:lines|chars?)/.exec(line)?.[0]).filter((label) => label !== undefined);

// ── copies with keys ─────────────────────────────────────────────────────────

await checkAsync("y in session normal copies the cell under the cursor, and says how many lines", async () => {
	const { chat, modes, press, plain, redraw } = await boot();
	const first = user("message one\nsecond line");
	chat.addChild(first);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("message two"));
	redraw();
	modes.setPath([first], "session");
	press("y");
	await settle();
	assert.equal(lastCopy(), "message one\nsecond line", `the whole cell: ${JSON.stringify(lastCopy())}`);
	assert.deepEqual(flashLabels(plain()), ["Copied 2 lines"], "pi's flash names what was copied");
	assert.deepEqual(modes.current(), { context: "session", mode: "normal" }, "y copies without entering visual");
});

await checkAsync("y in the session copies every cell it walks over with V, blank-line separated", async () => {
	const { chat, modes, press, redraw } = await boot();
	const first = user("message one");
	chat.addChild(first);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("message two"));
	redraw();
	modes.setPath([first], "session");
	press("V");
	press("j");
	press("y");
	await settle();
	assert.equal(lastCopy(), "message one\n\nmessage two");
});

await checkAsync("y in the message context copies the whole message, where the caret selects one character", async () => {
	const { chat, modes, press, plain, redraw, tui } = await boot();
	const first = user("message one\nsecond line");
	chat.addChild(first);
	redraw();
	modes.setPath([first], "session");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "m", "normal mode in a message is a one-character caret");
	press("y");
	await settle();
	assert.equal(lastCopy(), "message one\nsecond line", `the whole message: ${JSON.stringify(lastCopy())}`);
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" }, "y keeps the caret where it was");
	assert.deepEqual(flashLabels(plain()), ["Copied 2 lines"]);
});

await checkAsync("y in the message keeps the caret's position for the next motion", async () => {
	const { chat, modes, press, redraw, tui } = await boot();
	const first = user("message one\nsecond line");
	chat.addChild(first);
	redraw();
	modes.setPath([first], "session");
	press("l");
	press("y");
	await settle();
	assert.equal(tui.getActiveSelectionText(), "m", "the caret is still one character, on the same cell");
});

await checkAsync("y on an assistant message has no leading blank line, and the label counts what it took", async () => {
	const { chat, modes, press, plain, redraw } = await boot({ rows: 24 });
	chat.addChild(
		new agent.AssistantMessageComponent(
			{
				role: "assistant",
				content: [
					{ type: "text", text: "Intro paragraph that is long enough to wrap onto a second row here." },
					{ type: "text", text: "```ts\ndef alpha():\n    return beta\n```" },
					{ type: "text", text: "after the code" },
				],
				stopReason: "stop",
			},
			false,
			agent.getMarkdownTheme(),
		),
	);
	redraw();
	modes.setPath([modes.focusables()[0]], "session");
	press("l");
	press("y");
	await settle();
	const copy = lastCopy();
	assert.doesNotMatch(copy, /^\n/, `no leading blank line: ${JSON.stringify(copy)}`);
	assert.doesNotMatch(copy, /\n$/, "and no trailing one");
	assert.match(copy, /^Intro paragraph/, `it starts at the first text: ${JSON.stringify(copy.slice(0, 20))}`);
	assert.deepEqual(flashLabels(plain()), [`Copied ${copy.split("\n").length} lines`], "the label counts the lines it copied");
});

await checkAsync("y in input:normal copies the prompt's text, and says how many characters", async () => {
	const { editor, modes, press, plain } = await boot();
	editor.setText("alpha beta");
	modes.focus("input", "insert");
	// input:normal is off by default; turn it on the way neo-pi.ts would.
	const offMode = api.setLayer({ source: "t.yank.normal-in-input", priority: 100, modes: { input: { normal: true } } });
	press("\x1b");
	assert.deepEqual(modes.current(), { context: "input", mode: "normal" });
	press("y");
	await settle();
	assert.equal(lastCopy(), "alpha beta");
	assert.deepEqual(flashLabels(plain()), ["Copied 10 chars"]);
	offMode();
	modes.focus("session");
});

await checkAsync("an empty copy keeps the warning: no flash, no label", async () => {
	const { editor, modes, press, plain, notes, frame } = await boot();
	editor.setText("");
	modes.focus("input", "insert");
	const offMode = api.setLayer({ source: "t.yank.empty", priority: 100, modes: { input: { normal: true } } });
	press("\x1b");
	const before = copies.length;
	press("y");
	await settle();
	frame();
	assert.equal(copies.length, before, "nothing reached the clipboard");
	assert.deepEqual(notes.at(-1), ["warning", "neo-pi: nothing selected"]);
	assert.deepEqual(flashLabels(plain()), [], "no copy label");
	assert.deepEqual(rowsWith(frame(), promptFlashBg), [], "the prompt is not flashed");
	assert.deepEqual(modes.current(), { context: "input", mode: "normal" }, "the key is still consumed");
	offMode();
	modes.focus("session");
});

// ── what a copy shows ────────────────────────────────────────────────────────

await checkAsync("a copy flashes the copied cell in a stronger tint for its moment, then the focus tint returns", async () => {
	const { chat, modes, press, frame, plain, redraw } = await boot({ rows: 12 });
	const first = user("message one\nsecond line");
	chat.addChild(first);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("message two"));
	redraw();
	modes.setPath([first], "session");
	const rows = rowsOf(modes, first);
	assert.ok(rows.length > 0, "the cell is in view");
	assert.ok(rowsWith(frame(), focusBg).length >= rows.length - 1, "the cursor's cell carries the focus tint before the copy");
	press("y");
	await settle();
	const flashed = rowsWith(frame(), flashBg);
	for (const row of rows) assert.ok(flashed.includes(row), `row ${row} of the copied cell flashes`);
	assert.deepEqual(rowsWith(frame(), focusBg).filter((row) => rows.includes(row)), [], "the flash replaces the focus tint, not blends with it");
	await wait(350);
	assert.deepEqual(rowsWith(frame(), flashBg), [], "the flash is gone after its 300 ms");
	const back = rowsWith(frame(), focusBg);
	for (const row of rows) assert.ok(back.includes(row), `row ${row} is back to the focus tint`);
	assert.deepEqual(flashLabels(plain()), ["Copied 2 lines"], "pi's flash lasts longer than the tint");
});

await checkAsync("an empty flash list leaves a running pulse alone", async () => {
	const { chat, modes, frame, redraw } = await boot({ rows: 12 });
	const first = user("message one\nsecond line");
	chat.addChild(first);
	redraw();
	modes.setPath([first], "session");
	modes.flash([first], 300);
	frame();
	assert.ok(rowsWith(frame(), flashBg).length > 0, "the cell carries the flash tint");
	modes.flash([], 300);
	assert.ok(rowsWith(frame(), flashBg).length > 0, "an empty list does nothing, so the pulse runs on");
	await wait(350);
	assert.deepEqual(rowsWith(frame(), flashBg), [], "and it ends on its own timer");
});

await checkAsync("V and y flash the whole range of cells, and y in visual mode leaves it", async () => {
	const { chat, modes, press, frame, plain, redraw } = await boot({ rows: 16 });
	const first = user("message one");
	const second = user("message two");
	chat.addChild(first);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(second);
	redraw();
	modes.setPath([first], "session");
	press("V");
	press("j");
	press("y");
	await settle();
	assert.deepEqual(modes.current(), { context: "session", mode: "normal" }, "y leaves visual cells");
	const flashed = rowsWith(frame(), flashBg);
	for (const cell of [first, second]) {
		for (const row of rowsOf(modes, cell)) assert.ok(flashed.includes(row), `row ${row} of the copied range flashes`);
	}
	assert.deepEqual(flashLabels(plain()), ["Copied 3 lines"], "the two cells and the blank line between them");
	await wait(350);
	assert.deepEqual(rowsWith(frame(), flashBg), [], "the flash ends");
});

/** The characters of `line` drawn on background `bg`. */
const textOn = (line, bg) => {
	let on = false;
	let out = "";
	for (const part of line.split(/(\x1b\[[0-9;:]*m|\x1b\]8;;\x07)/)) {
		if (part.startsWith("\x1b")) {
			if (part === bg) on = true;
			else if (/\x1b\[(?:0|49|48;[0-9;:]+)m/.test(part) || part === "\x1b[m") on = false;
			continue;
		}
		if (on) out += part;
	}
	return out;
};

await checkAsync("v and y in a message flash the characters copied, not the whole message", async () => {
	const { chat, modes, press, frame, redraw } = await boot({ rows: 12 });
	const first = user("message one\nsecond line");
	chat.addChild(first);
	redraw();
	modes.setPath([first], "session");
	press("l");
	press("v");
	press("w");
	press("y");
	await settle();
	assert.equal(lastCopy(), "message o");
	const screen = frame();
	const flashed = rowsWith(screen, flashBg);
	assert.equal(flashed.length, 1, `one row flashes: ${flashed}`);
	assert.equal(textOn(screen[flashed[0]], flashBg).trim(), "message o", "only the copied characters carry the flash");
	await wait(350);
	assert.deepEqual(rowsWith(frame(), flashBg), [], "the flash ends");
});

await checkAsync("v and y in the prompt flash the characters copied, not the whole prompt", async () => {
	const { editor, modes, press, frame } = await boot();
	editor.setText("alpha beta");
	modes.focus("input", "insert");
	const offMode = api.setLayer({ source: "t.yank.flash-prompt-range", priority: 100, modes: { input: { normal: true } } });
	press("\x1b");
	press("0");
	press("v");
	press("l");
	const selecting = frame().find((line) => line.includes("pha beta"));
	assert.ok(selecting, "the prompt shows the range");
	assert.ok(!piTui.stripTerminalSequences(selecting).includes("["), `the cursor does not split an escape into text: ${JSON.stringify(selecting)}`);
	press("y");
	await settle();
	assert.equal(lastCopy(), "al");
	const screen = frame();
	const flashed = rowsWith(screen, promptFlashBg);
	assert.equal(flashed.length, 1, `one row flashes: ${flashed}`);
	assert.equal(textOn(screen[flashed[0]], promptFlashBg), "al", "only the copied characters carry the flash");
	await wait(350);
	assert.deepEqual(rowsWith(frame(), promptFlashBg), [], "the flash ends");
	offMode();
	modes.focus("session");
});

await checkAsync("a prompt copy flashes the prompt's rows", async () => {
	const { editor, modes, press, frame } = await boot();
	editor.setText("alpha beta");
	modes.focus("input", "insert");
	const offMode = api.setLayer({ source: "t.yank.flash-prompt", priority: 100, modes: { input: { normal: true } } });
	press("\x1b");
	press("y");
	await settle();
	assert.ok(rowsWith(frame(), promptFlashBg).length > 0, "the prompt carries the flash tint");
	await wait(350);
	assert.deepEqual(rowsWith(frame(), promptFlashBg), [], "the flash ends");
	offMode();
	modes.focus("session");
});

await checkAsync("the copy label counts lines, characters, and their singulars", async () => {
	assert.equal(copyLabel("one\ntwo\nthree"), "Copied 3 lines");
	assert.equal(copyLabel("only line"), "Copied 9 chars");
	assert.equal(copyLabel("a"), "Copied 1 char");
	assert.equal(copyLabel("😀"), "Copied 1 char", "a character is a code point, not a UTF-16 unit");
	assert.equal(copyLabel("one\n"), "Copied 2 lines", "a trailing newline is another line");
});

finish("neo-pi yank");
