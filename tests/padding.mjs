/**
 * neo-pi selection: a cell's top-level padding must not reach the highlight or the copy.
 *
 * "Top-level padding" is the blank row or bar row a cell's outer component adds above and below its
 * content: pi's `Markdown` and `Box` padding rows, the rows tool-display's user box adds around the
 * message, and the spacer row `AssistantMessageComponent` puts before its first block.
 *
 * Run from the extensions directory:
 *
 *   node tests/test-neo-pi-padding.mjs
 *
 * The rules the checks pin down, all in neo-pi/src/copy/selection.ts:
 *
 * 1. A blank padding row has no content columns, so pi's `applySelection` paints nothing on it. A
 *    real blank line inside content still copies as a blank line.
 * 2. A row a component lays out but leaves without a place (a bar row) reports a zero-width range,
 *    rather than falling back to pi's default range, which covers the whole drawn row.
 * 3. A selection over rows no component declares a source for copies the text as drawn, trimmed of
 *    blank edges, so a drag copies what `y` on the cell copies.
 * 4. A frame after a forced redraw paints the selection as a settled frame does. The layout it is
 *    painted onto is handed to `applySelection`; `currentLayout` still holds the frame before.
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { consumer, createReporter, jiti, loadExtension, PI, suiteNeedsConsumers, TUI_ENTRY } = await import("./harness.mjs");
suiteNeedsConsumers("neo-pi padding");
/** A file of this checkout, for `jiti.import`, which takes a path rather than a URL. */
const source = (relative) => new URL(relative, import.meta.url).pathname;

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "neo-pi-padding-"));
const { checkAsync, finish } = createReporter();

const api = await jiti.import(source("../src/api/index.ts"));
/** The copy layer on its own; these checks read it through pi's selection without keys. */
const { installCopy } = await jiti.import(source("../src/copy/index.ts"));
installCopy();
/** neo-pi owns the layer on `AssistantMessageComponent.updateContent`, and splits fences and tables itself. */
const { installBlocks } = await jiti.import(source("../src/blocks/index.ts"));
installBlocks();
/** neo-pi's copy of the clipboard, replaced so a check can read what `y` wrote. */
const { clipboard } = await jiti.import(source("../src/defaults/visual.ts"));
const copies = [];
clipboard.write = async (text) => void copies.push(text);

const mdTheme = () => themeModule.getMarkdownTheme();
const WIDTHS = [40, 72];
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/**
 * A fullscreen pi with neo-pi-code-cell, tool-display's user box and neo-pi loaded, as the copy
 * suite boots it. The user box matters here: its bar rows and margin row are padding a selection
 * shows.
 */
async function boot({ columns = 40, rows = 30 } = {}) {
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
	const tui = new piTui.TuiAltScreen(terminal, false, undefined, { scrollToEndIndicator: () => " ↓ " });
	tui.altScreenActive = true;
	const chat = new piTui.Container();
	const doc = new piTui.Container();
	doc.addChild(chat);
	const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
	const editor = new agent.CustomEditor(tui, { borderColor: (s) => s, selectList: {} }, { matches: () => false });
	const root = new piTui.VStack([
		{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
		{ component: editor, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
	]);
	tui.setLayoutRoot(root);
	tui.setFocus(editor);
	editor.actionHandlers = new Map();
	const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);
	const tuiProxy = createInteractiveTuiReference(() => tui);
	let listener;
	const ctx = {
		mode: "tui",
		hasUI: true,
		cwd: process.cwd(),
		ui: {
			theme,
			setStatus() {},
			setWidget: (_key, value) => typeof value === "function" && value(tuiProxy, {}),
			notify() {},
			editor: async () => {},
			custom: () => new Promise(() => {}),
			onTerminalInput: (fn) => {
				listener = fn;
				return () => (listener = undefined);
			},
		},
	};
	const cellHandlers = new Map();
	const cellFactory = await loadExtension(consumer("neo-pi-code-cell/index.ts"));
	cellFactory({ on: (name, fn) => cellHandlers.set(name, fn), registerCommand() {}, registerEntryRenderer() {} });
	await cellHandlers.get("session_start")({}, ctx);
	const handlers = new Map();
	const factory = await loadExtension("src/extension/index.ts");
	factory({ on: (name, fn) => handlers.set(name, fn), registerCommand() {}, registerEntryRenderer() {}, appendEntry() {} });
	await handlers.get("session_start")({}, ctx);
	const { installUserBar } = await jiti.import(consumer("tool-display/src/user-box/index.ts"));
	installUserBar();
	/** Two plain frames: the first settles the layout the second draws the selection from. */
	const frame = () => {
		for (let pass = 0; pass < 2; pass++) {
			tui.requestRender();
			tui.doRender();
		}
		return tui.previousScreen;
	};
	const press = (data) => {
		const result = listener(data);
		frame();
		return result;
	};
	return { chat, tui, modes: api.getModes(), press, frame };
}

const user = (text) => new agent.UserMessageComponent(text);
const assistant = (blocks) =>
	new agent.AssistantMessageComponent({ role: "assistant", content: blocks, stopReason: "stop" }, false, agent.getMarkdownTheme());
const toolCell = () =>
	new agent.ToolExecutionComponent("read", "t1", { path: "x" }, { outputPad: 1 }, undefined, { invalidate() {} }, process.cwd());

/** The transcript's scroll box: its content lines and its placement on screen. */
function contentOf(tui) {
	const walk = (node) => {
		if (node.scrollContentLines) return node;
		for (const child of node.children ?? []) {
			const found = walk(child);
			if (found) return found;
		}
		return undefined;
	};
	return walk(tui.currentLayout.root);
}

/** The content row a screen row shows, or undefined when the screen row is outside the transcript. */
function contentRow(tui, screenRow) {
	const box = contentOf(tui);
	const row = screenRow - box.rect.y + (tui.getPrimaryScrollView()?.scrollTop ?? 0);
	return row >= 0 && row < box.scrollContentLines.length ? row : undefined;
}

/** The content rows pi's selection paints, with the columns it paints on each. */
function painted(tui) {
	const rows = [];
	for (const [screenRow, line] of tui.previousScreen.entries()) {
		const mark = /\x1b\[7m(.*?)\x1b\[27m/s.exec(line);
		if (!mark) continue;
		const content = contentRow(tui, screenRow);
		if (content === undefined) continue;
		const start = piTui.visibleWidth(piTui.stripTerminalSequences(line.slice(0, mark.index)));
		rows.push({ row: content, start, end: start + piTui.visibleWidth(mark[1]) });
	}
	return rows;
}

/** Content rows whose drawn line holds nothing but padding. */
function blank(tui) {
	const box = contentOf(tui);
	const scrollView = tui.getPrimaryScrollView();
	return box.scrollContentLines.flatMap((_, row) =>
		piTui.stripTerminalSequences(tui.getSelectionSourceLine({ row, col: 0, scrollView })).trim() === "" ? [row] : [],
	);
}

/**
 * Draw two frames with a settled layout. A forced render (`requestRender(true)`) drops pi's layout
 * for one frame, and that frame answers no content columns at all; the checks here are about what
 * draws once the layout is back.
 */
function draw(tui) {
	for (let pass = 0; pass < 2; pass++) {
		tui.requestRender();
		tui.doRender();
	}
}

/** Select content rows `first`..`last`, columns `colFrom`..`colTo`; return the copy. */
function select(tui, first, last, { colFrom = 0, colTo = Number.MAX_SAFE_INTEGER } = {}) {
	const scrollView = tui.getPrimaryScrollView();
	tui.selectionAnchor = { row: first, col: colFrom, scrollView };
	tui.selectionFocus = { row: last, col: colTo, boundary: true, scrollView };
	draw(tui);
	return tui.getActiveSelectionText();
}

/** Three clicks at one point: pi's line selection, from column 0 to the line's width. */
function tripleClick(tui, x, y) {
	for (let count = 0; count < 3; count++) {
		tui.handleMouseEvent({ x, y, button: 0, release: false });
		tui.handleMouseEvent({ x, y, button: 0, release: true });
	}
	draw(tui);
}

/** A drag from `from` to `to` in screen columns and rows, then a release. Returns the copy. */
function drag(tui, from, to) {
	tui.handleMouseEvent({ x: from[0], y: from[1], button: 0, release: false });
	tui.handleMouseEvent({ x: to[0], y: to[1], button: 32, release: false });
	draw(tui);
	const copy = tui.getActiveSelectionText();
	tui.handleMouseEvent({ x: to[0], y: to[1], button: 0, release: true });
	draw(tui);
	return copy;
}

const rowsOf = (rows) => rows.map((row) => row.row);

// ── the highlight paints a cell's padding rows ───────────────────────────────

await checkAsync("P1 a Markdown cell's paddingY rows are not highlighted", async () => {
	const leaks = [];
	for (const width of WIDTHS) {
		const { chat, tui } = await boot({ columns: width });
		chat.addChild(new piTui.Markdown("padded Y", 1, 1, mdTheme()));
		draw(tui);
		const last = contentOf(tui).scrollContentLines.length - 1;
		select(tui, 0, last, { colTo: width - 1 });
		const paintedBlanks = blank(tui).filter((row) => rowsOf(painted(tui)).includes(row));
		if (paintedBlanks.length > 0) leaks.push(`${width} cols: painted rows ${JSON.stringify(paintedBlanks)} of 0..${last}`);
	}
	assert.deepEqual(leaks, [], `a padding row holds no content:\n       ${leaks.join("\n       ")}`);
});

await checkAsync("P2 a tool cell's blank padding rows are not highlighted", async () => {
	const leaks = [];
	for (const width of WIDTHS) {
		const { chat, tui } = await boot({ columns: width });
		chat.addChild(toolCell());
		draw(tui);
		const last = contentOf(tui).scrollContentLines.length - 1;
		select(tui, 0, last);
		const paintedBlanks = blank(tui).filter((row) => rowsOf(painted(tui)).includes(row));
		if (paintedBlanks.length > 0) leaks.push(`${width} cols: painted rows ${JSON.stringify(paintedBlanks)} of 0..${last}`);
	}
	assert.deepEqual(leaks, [], `the box's padding rows hold no content:\n       ${leaks.join("\n       ")}`);
});

await checkAsync("P3 a drag that starts on the user box's padding row does not paint it", async () => {
	const leaks = [];
	for (const width of WIDTHS) {
		const { chat, tui } = await boot({ columns: width });
		chat.addChild(user("hello world"));
		draw(tui);
		// Content rows: 0 is the box's top margin, 1 and 3 its padding rows, 2 the text.
		const copy = drag(tui, [2, 1], [8, 2]);
		const rows = rowsOf(painted(tui));
		if (rows.includes(1) || rows.includes(3) || copy !== "hello") {
			leaks.push(`${width} cols: painted rows ${JSON.stringify(rows)}, copy ${JSON.stringify(copy)}`);
		}
		tui.clearTextSelection();
	}
	assert.deepEqual(leaks, [], `the box's padding rows are not content:\n       ${leaks.join("\n       ")}`);
});

// ── the copy keeps a cell's padding rows ────────────────────────────────────

await checkAsync("P4 a tool cell copies its text without the blank lines of its padding", async () => {
	const leaks = [];
	for (const width of WIDTHS) {
		const { chat, tui } = await boot({ columns: width });
		chat.addChild(toolCell());
		draw(tui);
		const last = contentOf(tui).scrollContentLines.length - 1;
		const copy = select(tui, 0, last);
		if (copy !== "read\n\n{\n  \"path\": \"x\"\n}") leaks.push(`${width} cols: ${JSON.stringify(copy)}`);
	}
	assert.deepEqual(leaks, [], `a whole cell copies as the cell copy path already copies it:\n       ${leaks.join("\n       ")}`);
});

await checkAsync("P5 a selection of only the user box's bar row copies and paints nothing", async () => {
	const leaks = [];
	for (const width of WIDTHS) {
		const { chat, tui } = await boot({ columns: width });
		chat.addChild(user("hello world"));
		draw(tui);
		tripleClick(tui, 8, 1);
		const copy = tui.getActiveSelectionText() ?? "";
		const rows = rowsOf(painted(tui));
		if (copy !== "" || rows.length > 0) leaks.push(`${width} cols: copy ${JSON.stringify(copy)}, painted rows ${JSON.stringify(rows)}`);
		tui.clearTextSelection();
	}
	assert.deepEqual(leaks, [], `the bar is chrome, not text:\n       ${leaks.join("\n       ")}`);
});

// ── the cell copy path, which already trims ─────────────────────────────────

await checkAsync("P6 y and V+y on a tool cell copy without its blank padding lines", async () => {
	const leaks = [];
	for (const width of WIDTHS) {
		const { chat, tui, modes, press } = await boot({ columns: width });
		const tool = toolCell();
		chat.addChild(tool);
		draw(tui);
		modes.setPath([tool], "session");
		draw(tui);
		press("y");
		await settle();
		if (copies.at(-1) !== "read\n\n{\n  \"path\": \"x\"\n}") leaks.push(`${width} cols, y: ${JSON.stringify(copies.at(-1))}`);
		press("V");
		press("y");
		await settle();
		if (copies.at(-1) !== "read\n\n{\n  \"path\": \"x\"\n}") leaks.push(`${width} cols, V+y: ${JSON.stringify(copies.at(-1))}`);
	}
	assert.deepEqual(leaks, [], `the cell copy path trims blank edges through plainText:\n       ${leaks.join("\n       ")}`);
});

// ── the cases that pass today, kept so a fix cannot break them ──────────────

await checkAsync("P7 an assistant cell copies clean and highlights only its text", async () => {
	const leaks = [];
	for (const width of WIDTHS) {
		const { chat, tui } = await boot({ columns: width });
		chat.addChild(assistant([{ type: "text", text: "alpha beta" }]));
		draw(tui);
		const last = contentOf(tui).scrollContentLines.length - 1;
		const copy = select(tui, 0, last, { colTo: width - 1 });
		if (copy !== "alpha beta") leaks.push(`${width} cols: copy ${JSON.stringify(copy)}`);
		const paintedBlanks = blank(tui).filter((row) => rowsOf(painted(tui)).includes(row));
		if (paintedBlanks.length > 0) leaks.push(`${width} cols: painted blank rows ${JSON.stringify(paintedBlanks)}`);
	}
	assert.deepEqual(leaks, [], leaks.join("\n       "));
});

await checkAsync("P8 a code block and a table copy their text and paint no blank row", async () => {
	const leaks = [];
	for (const width of WIDTHS) {
		for (const [label, text, expected] of [
			["code", "```ts\ndef alpha():\n    return beta\n```", "def alpha():\n    return beta"],
			["table", "| name | value |\n|---|---|\n| alpha | beta |", "name\tvalue\nalpha\tbeta"],
		]) {
			const { chat, tui } = await boot({ columns: width });
			chat.addChild(assistant([{ type: "text", text }]));
			draw(tui);
			const last = contentOf(tui).scrollContentLines.length - 1;
			const copy = select(tui, 0, last, { colTo: width - 1 });
			if (copy !== expected) leaks.push(`${width} cols, ${label}: copy ${JSON.stringify(copy)}`);
			const paintedBlanks = blank(tui).filter((row) => rowsOf(painted(tui)).includes(row));
			if (paintedBlanks.length > 0) leaks.push(`${width} cols, ${label}: painted blank rows ${JSON.stringify(paintedBlanks)}`);
		}
	}
	assert.deepEqual(leaks, [], leaks.join("\n       "));
});

await checkAsync("P9 a selection in either direction copies and paints the same", async () => {
	const leaks = [];
	for (const width of WIDTHS) {
		const { chat, tui } = await boot({ columns: width });
		chat.addChild(user("hello world"));
		chat.addChild(new piTui.Spacer(1));
		chat.addChild(assistant([{ type: "text", text: "reply" }]));
		draw(tui);
		const last = contentOf(tui).scrollContentLines.length - 1;
		const forward = select(tui, 0, last, { colTo: width - 1 });
		const forwardRows = JSON.stringify(painted(tui));
		tui.clearTextSelection();
		const scrollView = tui.getPrimaryScrollView();
		tui.selectionAnchor = { row: last, col: width - 1, boundary: true, scrollView };
		tui.selectionFocus = { row: 0, col: 0, scrollView };
		draw(tui);
		const backward = tui.getActiveSelectionText();
		if (forward !== backward) leaks.push(`${width} cols: forward ${JSON.stringify(forward)}, backward ${JSON.stringify(backward)}`);
		if (forwardRows !== JSON.stringify(painted(tui))) leaks.push(`${width} cols: painted rows differ`);
	}
	assert.deepEqual(leaks, [], `pi normalizes the bounds, so direction must not matter:\n       ${leaks.join("\n       ")}`);
});

await checkAsync("P10 a selection that starts in a cell's left margin skips it", async () => {
	const leaks = [];
	for (const width of WIDTHS) {
		const { chat, tui } = await boot({ columns: width });
		chat.addChild(user("hello world"));
		chat.addChild(new piTui.Spacer(1));
		chat.addChild(new piTui.Markdown("padded Y", 1, 1, mdTheme()));
		draw(tui);
		// Content rows 0..3 are the box, 4 the spacer, 5..7 the Markdown; the box's text is row 2.
		const box = select(tui, 2, 2, { colTo: width - 1 });
		const boxStart = painted(tui).find((mark) => mark.row === 2)?.start;
		if (box !== "hello world" || boxStart !== 4) leaks.push(`${width} cols: box copy ${JSON.stringify(box)} start ${boxStart}`);
		const markdown = select(tui, 6, 6, { colTo: width - 1 });
		const markdownStart = painted(tui).find((mark) => mark.row === 6)?.start;
		if (markdown !== "padded Y" || markdownStart !== 1) leaks.push(`${width} cols: markdown copy ${JSON.stringify(markdown)} start ${markdownStart}`);
	}
	assert.deepEqual(leaks, [], `a margin column holds no content:\n       ${leaks.join("\n       ")}`);
});

await checkAsync("P11 a blank line inside a paragraph copies as a blank line", async () => {
	const leaks = [];
	for (const width of WIDTHS) {
		const { chat, tui } = await boot({ columns: width });
		// paddingY 0, so the only blank row is the paragraph break itself.
		chat.addChild(new piTui.Markdown("alpha\n\nbeta", 1, 0, mdTheme()));
		draw(tui);
		const last = contentOf(tui).scrollContentLines.length - 1;
		const copy = select(tui, 0, last, { colTo: width - 1 });
		if (copy !== "alpha\n\nbeta") leaks.push(`${width} cols: copy ${JSON.stringify(copy)}`);
	}
	assert.deepEqual(leaks, [], `a blank line of the text is content, not padding:\n       ${leaks.join("\n       ")}`);
});

await checkAsync("P12 documents the blank lines a copy across two messages holds", async () => {
	const { chat, tui } = await boot({ columns: 40 });
	chat.addChild(user("first"));
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(assistant([{ type: "text", text: "reply" }]));
	draw(tui);
	const last = contentOf(tui).scrollContentLines.length - 1;
	const copy = select(tui, 0, last, { colTo: 39 });
	// The transcript's Spacer(1) plus the spacer the assistant message puts before its first
	// block. Both copy as empty lines, so the gap holds two blank lines. If a fix trims a cell's
	// own padding from the copy, this line changes: that is the point of the check.
	assert.equal(copy, "first\n\n\nreply", `the copy across two messages is ${JSON.stringify(copy)}`);
});

// ── a frame with no layout ──────────────────────────────────────────────────

await checkAsync("P13 the frame after a forced redraw paints the selection a settled frame paints", async () => {
	const leaks = [];
	for (const width of WIDTHS) {
		const { chat, tui } = await boot({ columns: width });
		chat.addChild(new piTui.Markdown("padded Y", 1, 1, mdTheme()));
		chat.addChild(user("hello world"));
		draw(tui);
		const last = contentOf(tui).scrollContentLines.length - 1;
		select(tui, 0, last, { colTo: width - 1 });
		const settled = painted(tui);
		tui.requestRender(true); // what a resize or an invalidate() does: pi drops currentLayout
		tui.doRender();
		const forced = painted(tui);
		if (JSON.stringify(forced) !== JSON.stringify(settled)) leaks.push(`${width} cols: the forced frame painted ${JSON.stringify(forced)} where the settled one painted ${JSON.stringify(settled)}`);
		draw(tui);
		if (JSON.stringify(painted(tui)) !== JSON.stringify(settled)) {
			leaks.push(`${width} cols: the highlight did not come back: ${JSON.stringify(painted(tui))}`);
		}
	}
	assert.deepEqual(leaks, [], `a frame without a layout paints nothing:\n       ${leaks.join("\n       ")}`);
});

finish("neo-pi padding");
