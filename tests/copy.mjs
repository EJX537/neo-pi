/**
 * neo-pi copy: what a fullscreen selection copies and highlights, under pi-tui's real fullscreen
 * renderer with real pi components. One pipeline serves pi's mouse drag, `y` in a message and
 * `V`+`y` over cells, so the three agree. Also the caret bugs a review found around it: a copy
 * that lost its indentation, a caret that outlived its message, a double-width character cut in
 * half, word motions inside CJK words, and `$`/`0` on the wrong row of a wrapped paragraph.
 *
 * The first tests drive keys through neo-pi's host; the later ones read the pipeline directly,
 * with a stand-in screen for pi's fullscreen selection.
 */
import assert from "node:assert/strict";
import {  mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consumer, CONSUMERS, createReporter, jiti, loadExtension, needsConsumers, PI, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/neo-pi-copy-`);
const { check, checkAsync, finish } = createReporter();

const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
const { clipboard } = await jiti.import(new URL("../src/defaults/visual.ts", import.meta.url).pathname);
const copies = [];
clipboard.write = async (text) => void copies.push(text);
const lastCopy = () => copies.at(-1);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

/** The copy protocol and text model, shared with neo-pi-code-cell's blocks and neo-pi's tables. */
const piCopy = await jiti.import(new URL("../src/copy/protocol/index.ts", import.meta.url).pathname);
/** The copy layer on its own, for the tests that read it without keys. */
const { installCopy } = await jiti.import(new URL("../src/copy/index.ts", import.meta.url).pathname);
installCopy();
/** neo-pi owns the layer on AssistantMessageComponent.updateContent, and splits fences and tables itself. */
const { installBlocks, markdownFields } = await jiti.import(new URL("../src/blocks/index.ts", import.meta.url).pathname);
/** The block layer watches the session for the UI it reports a failure to; these checks have none. */
installBlocks();

/** A fullscreen pi with neo-pi-code-cell and neo-pi loaded, and a transcript to fill. */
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
	const cellHandlers = new Map();
	if (CONSUMERS !== undefined) {
		const cellFactory = await loadExtension(consumer("neo-pi-code-cell/index.ts"));
		cellFactory({ on: (name, fn) => cellHandlers.set(name, fn), registerCommand() {}, registerEntryRenderer() {} });
		cellHandlers.get("session_start")({}, ctx);
	}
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
	return { chat, tui, modes: api.getModes(), press, frame, plain, notes, handlers };
}

const user = (text) => new agent.UserMessageComponent(text);
const assistant = (blocks) =>
	new agent.AssistantMessageComponent({ role: "assistant", content: blocks, stopReason: "stop" }, false, agent.getMarkdownTheme());
/** Screen rows drawn in reverse video: what pi's selection highlights. */
const marked = (frame) => frame.flatMap((line, row) => (/\x1b\[7m/.test(line) ? [row] : []));
const at = (point) => (point ? { row: point.row, col: point.col } : point);

// ── the caret and `y` in a message ────────────────────────────────────────────

await checkAsync("V1 y in a message copies the highlighted text, code indentation kept", async () => {
	needsConsumers();
	const { chat, modes, press, tui, frame } = await boot({ rows: 24 });
	chat.addChild(
		assistant([
			{ type: "text", text: "here is code:" },
			{ type: "text", text: "```ts\ndef alpha():\n    return beta\n    return gamma\n```" },
		]),
	);
	tui.requestRender(true);
	frame();
	modes.setPath([modes.focusables().find((cell) => cell.constructor.name === "CodeBlock")], "session");
	for (const key of ["l", "g", "g", "v", "G", "G"]) press(key);
	const highlighted = tui.getActiveSelectionText();
	press("y");
	await settle();
	assert.equal(lastCopy(), highlighted, "the copy and the highlight are the same text");
	assert.match(lastCopy(), /\n    return beta/, "the code keeps its indentation");
});

await checkAsync("V2 removing the caret's message clears the highlight and leaves for the session", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 24 });
	const first = user("first message");
	chat.addChild(first);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("second message"));
	tui.requestRender(true);
	frame();
	modes.setPath([first], "session");
	press("l");
	chat.removeChild(first);
	chat.removeChild(chat.children[0]);
	tui.requestRender(true);
	frame();
	assert.equal(tui.selectionAnchor, undefined, `no selection left behind: ${JSON.stringify(at(tui.selectionAnchor))}`);
	assert.deepEqual(marked(frame()), [], "no highlight row left on the screen");
	assert.equal(modes.current().context, "session", "the caret left for the session with its message");
});

await checkAsync("probe16: with its message gone, the caret selects nothing and leaves for the session", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 20 });
	const first = user("first message");
	chat.addChild(first);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("second message"));
	tui.requestRender(true);
	frame();
	modes.setPath([first], "session");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "f", "the caret is in the message first");
	chat.removeChild(first);
	chat.removeChild(chat.children[0]);
	tui.requestRender(true);
	frame();
	assert.equal(tui.getActiveSelectionText(), undefined, "nothing is selected");
	assert.equal(modes.current().context, "session", "the caret left for the session with its message");
});

await checkAsync("V3 after the caret's message shrinks, the caret clamps into it and copies what it covers", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 24 });
	const reply = assistant([{ type: "text", text: "line one\n\nline two\n\nline three" }]);
	chat.addChild(reply);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("tail alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu"));
	tui.requestRender(true);
	frame();
	modes.setPath([reply], "session");
	press("l");
	press("G");
	press("G");
	assert.equal(tui.getActiveSelectionText(), "l", "the caret starts in the message");
	reply.updateContent({ role: "assistant", content: [{ type: "text", text: "short" }], stopReason: "stop" }, false);
	tui.requestRender(true);
	frame();
	// The frame pi has no layout for keeps the caret; the frame after it clamps the caret to its rows.
	frame();
	const span = modes.contentSpan(reply);
	const anchor = tui.selectionAnchor;
	assert.ok(anchor && anchor.row >= span.top && anchor.row < span.top + span.height, `inside the message: anchor ${JSON.stringify(at(anchor))}, span ${JSON.stringify(span)}`);
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" }, "the caret stays in the message it shrank in");
	press("v");
	press("y");
	await settle();
	assert.equal(lastCopy(), "s", `the clamped caret copies the shortened message: ${JSON.stringify(lastCopy())}`);
});

await checkAsync("V4 the double-width character under the caret stays drawn and whole", async () => {
	const { chat, modes, press, tui, frame, plain } = await boot({ rows: 24 });
	const wide = user("😀 done here");
	chat.addChild(wide);
	tui.requestRender(true);
	frame();
	modes.setPath([wide], "session");
	press("l"); // the emoji is the content's first character
	const row = modes.contentSpan(wide).top + 1;
	const width = (index) => piTui.visibleWidth(piTui.stripTerminalSequences(frame()[index] ?? ""));
	assert.ok(plain()[row].includes("😀"), `the emoji is drawn: ${JSON.stringify(plain()[row])}`);
	assert.equal(width(row), 40, "the row keeps all 40 cells");
	press("0");
	assert.ok(plain()[row].includes("😀"), `still drawn after 0: ${JSON.stringify(plain()[row])}`);
	assert.equal(tui.getActiveSelectionText(), "😀", "the caret selects the whole character");
});

await checkAsync("V5 and probe9: w and b cross CJK words by display column", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 20 });
	chat.addChild(user("表格 内容 测试"));
	tui.requestRender(true);
	frame();
	modes.setPath([modes.focusables().at(-1)], "session");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "表", "the caret starts on 表");
	press("w");
	assert.equal(tui.getActiveSelectionText(), "内", `w reaches 内, got ${JSON.stringify(tui.getActiveSelectionText())}`);
	press("w");
	assert.equal(tui.getActiveSelectionText(), "测");
	press("b");
	assert.equal(tui.getActiveSelectionText(), "内", "b goes back a word");
	press("b");
	assert.equal(tui.getActiveSelectionText(), "表");
	press("$");
	assert.equal(tui.getActiveSelectionText(), "试", "$ reaches the last character, on its last cell");
});

await checkAsync("V6 $ and 0 act on the whole logical line of a wrapped paragraph", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 24 });
	chat.addChild(user("alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi"));
	tui.requestRender(true);
	frame();
	modes.setPath([modes.focusables().at(-1)], "session");
	press("l");
	press("$");
	assert.equal(tui.getActiveSelectionText(), "i", `$ reaches the last character xi, got ${JSON.stringify(tui.getActiveSelectionText())}`);
	press("0");
	assert.equal(tui.getActiveSelectionText(), "a", "0 goes back to the paragraph's first row");
});

await checkAsync("V7 and probe14: a ZWJ emoji does not hide the end of its line", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 20 });
	chat.addChild(user(`👨‍👩‍👧${"x".repeat(36)}`));
	tui.requestRender(true);
	frame();
	modes.setPath([modes.focusables().at(-1)], "session");
	press("l");
	press("v");
	press("0");
	press("$");
	const text = tui.getActiveSelectionText() ?? "";
	const xs = text.split("x").length - 1;
	assert.equal(xs, 36, `all 36 x's selectable, got ${xs}: ${JSON.stringify(text)}`);
});

await checkAsync("V8 the caret survives an update of its own message, and keeps walking it", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 20 });
	const reply = assistant([{ type: "text", text: "alpha" }]);
	chat.addChild(reply);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("tail"));
	tui.requestRender(true);
	frame();
	modes.setPath([reply], "session");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "a", "the caret is in the message");
	// pi streams: the reply grows, and the frame that follows has no layout to read it from.
	reply.updateContent({ role: "assistant", content: [{ type: "text", text: "alpha\n\nbeta" }], stopReason: "stop" }, true);
	tui.requestRender(true);
	frame();
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" }, "the caret stays in the message that grew");
	frame();
	press("j");
	assert.equal(tui.getActiveSelectionText(), "b", "and still walks it: j reaches the second line");
});

await checkAsync("V9 a new cell above the caret's message leaves the caret in it", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 20 });
	const reply = assistant([{ type: "text", text: "alpha" }]);
	chat.addChild(reply);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("tail"));
	tui.requestRender(true);
	frame();
	modes.setPath([reply], "session");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "a", "the caret is in the message");
	// A tool result, or any new cell, arrives above while the caret is inside the reply.
	const before = modes.contentSpan(reply).top;
	chat.children.splice(0, 0, user("a new message above"), new piTui.Spacer(1));
	tui.requestRender(true);
	frame();
	frame();
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" }, "the caret stays in its message");
	const span = modes.contentSpan(reply);
	assert.ok(span.top > before, "the message moved down");
	assert.ok(tui.selectionAnchor.row >= span.top && tui.selectionAnchor.row < span.top + span.height, "the selection moved down with it");
	assert.equal(tui.getActiveSelectionText(), "a", "still on the same character");
});

await checkAsync("V10 h and l step one character over double-width text", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 20 });
	chat.addChild(user("表格内容"));
	tui.requestRender(true);
	frame();
	modes.setPath([modes.focusables().at(-1)], "session");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "表", "the caret starts on 表");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "格", "one l leaves the first character");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "内", "each l moves a whole character");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "容");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "容", "l stops on the last character");
	press("h");
	assert.equal(tui.getActiveSelectionText(), "内", "h goes back a whole character");
	press("h");
	assert.equal(tui.getActiveSelectionText(), "格");
	press("h");
	assert.equal(tui.getActiveSelectionText(), "表");
});

await checkAsync("probe11: V and y on a code block copy its code, not its chrome", async () => {
	needsConsumers();
	const { chat, modes, press, tui, frame } = await boot({ rows: 24 });
	chat.addChild(
		assistant([
			{ type: "text", text: "intro line" },
			{ type: "text", text: "```ts\ndef alpha():\n    return beta\n```" },
		]),
	);
	tui.requestRender(true);
	frame();
	const block = modes.focusables().find((cell) => cell.constructor.name === "CodeBlock");
	modes.setPath([block], "session");
	press("V");
	press("y");
	await settle();
	assert.equal(lastCopy(), "def alpha():\n    return beta", `the code alone: ${JSON.stringify(lastCopy())}`);
});

// ── tables inside a message ──────────────────────────────────────────────────

/** The text the highlight shows over columns `columns` of a content row, as pi cuts it. */
const highlighted = (tui, row, columns) => {
	const line = tui.getSelectionSourceLine({ row, col: 0, scrollView: tui.getSelectionBounds().start.scrollView });
	const cut = columns ?? tui.getSelectionColumns(line, row, tui.getSelectionBounds());
	return piTui.stripTerminalSequences(piTui.sliceByColumn(line, cut.start, Math.max(0, cut.end - cut.start), true)).trimEnd();
};

/** An assistant message with a table in it, on the table's own cell. */
async function tableBoot() {
	const booted = await boot({ columns: 46, rows: 30 });
	booted.chat.addChild(
		assistant([
			{ type: "text", text: "A table follows:" },
			{ type: "text", text: "| name | value |\n|---|---|\n| alpha | beta |" },
		]),
	);
	booted.tui.requestRender(true);
	booted.frame();
	booted.modes.setPath([booted.modes.focusables().find((cell) => cell.constructor.name === "TableBlock")], "session");
	return booted;
}

await checkAsync("a caret in a table cell copies the characters it highlights, not the whole TSV row", async () => {
	const { modes, press, tui, frame } = await tableBoot();
	press("l");
	press("w"); // from the left border onto the header's first cell
	press("v");
	press("l");
	const bounds = tui.getSelectionBounds();
	const range = tui.getActiveSelectionText();
	assert.equal(range, highlighted(tui, bounds.start.row), "the range is what the highlight shows");
	assert.ok(range.length > 0 && !range.includes("\t"), `a part of one cell: ${JSON.stringify(range)}`);
	press("y");
	await settle();
	assert.equal(lastCopy(), range, "the copy is the highlighted characters");
});

await checkAsync("a drag from prose into a table copies only the rows it highlights", async () => {
	const { tui, frame, plain } = await tableBoot();
	const screen = plain();
	const prose = screen.findIndex((line) => line.includes("A table follows"));
	const alpha = screen.findIndex((line) => line.includes("alpha"));
	tui.handleMouseEvent({ x: 3, y: prose, button: 0, release: false });
	tui.handleMouseEvent({ x: 8, y: alpha, button: 32, release: false });
	const bounds = tui.getSelectionBounds();
	const rows = [];
	for (let row = bounds.start.row; row <= bounds.end.row; row++) rows.push(highlighted(tui, row));
	const copy = tui.getActiveSelectionText();
	assert.equal(copy, rows.join("\n"), "the copy is the highlighted rows");
	assert.ok(!copy.includes("beta") && !copy.includes("\t"), `no cell outside the selection: ${JSON.stringify(copy)}`);
	tui.handleMouseEvent({ x: 8, y: alpha, button: 0, release: true });
});

await checkAsync("a table's border rows hold no content, so the caret cannot land on them", async () => {
	const { modes, press, tui, frame } = await tableBoot();
	press("l");
	const drawn = (row) => highlighted(tui, row, { start: 0, end: 40 }).trimStart();
	assert.ok(drawn(tui.selectionAnchor.row).startsWith("│"), `the caret rests on a cell row: ${JSON.stringify(drawn(tui.selectionAnchor.row))}`);
	// Walking the message up and down, the caret never stops on a border row of the table.
	const border = /^[┌├└]/;
	for (const key of ["k", "k", "k", "j", "j", "j", "j", "j", "j"]) {
		press(key);
		assert.ok(!border.test(drawn(tui.selectionAnchor.row)), `after ${key}: ${JSON.stringify(drawn(tui.selectionAnchor.row))}`);
	}

	const { TableBlock } = await jiti.import(new URL("../src/blocks/table.ts", import.meta.url).pathname);
	const { splitFences } = await jiti.import(new URL("../src/blocks/fences.ts", import.meta.url).pathname);
	const mdTheme = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	const block = new TableBlock(new piTui.Markdown("", 1, 0, mdTheme));
	block.update(splitFences("| a | b |\n|---|---|\n| one | two |")[0].data);
	const topBorder = block[piCopy.SELECTION_COLUMNS](0, block.render(30));
	assert.ok(topBorder.end <= topBorder.first, `a border row reports no content columns: ${JSON.stringify(topBorder)}`);
});

await checkAsync("the wider double-click window applies to table presses only", async () => {
	const { chat, tui, frame, plain } = await boot({ columns: 44, rows: 20 });
	const mdTheme = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	chat.addChild(new piTui.Markdown("some plain prose words here for the test", 0, 0, mdTheme));
	tui.requestRender(true);
	frame();
	const row = plain().findIndex((line) => line.includes("prose"));
	const col = plain()[row].indexOf("prose");
	const click = () => {
		tui.handleMouseEvent({ x: col, y: row, button: 0, release: false });
		tui.handleMouseEvent({ x: col, y: row, button: 0, release: true });
	};
	click();
	await new Promise((resolve) => setTimeout(resolve, 600));
	click();
	assert.notEqual(tui.selectionGranularity, "word", "a click 600 ms later starts a new selection, as pi's 500 ms interval says");
});

// ── the copy pipeline, without keys ──────────────────────────────────────────

/** A stand-in for pi's fullscreen selection around `document`'s rendered lines. */
function stand(document, lines, width) {
	const scrollView = {};
	const screen = Object.create(piTui.TuiAltScreen.prototype);
	Object.assign(screen, {
		currentLayout: { root: { component: {}, children: [{ component: {}, scrollView, scrollContentLines: lines, children: [{ component: document, children: [] }] }] } },
		previousScreen: [],
	});
	const select = (from, to) => {
		screen.selectionAnchor = { ...from, scrollView };
		screen.selectionFocus = { ...to, scrollView, boundary: true };
		return screen.getActiveSelectionText();
	};
	return { screen, scrollView, lines, width, select };
}

/** Render `component` on its own and copy whatever it drew. */
function drawn(component, width) {
	const document = new piTui.Container();
	document.addChild(component);
	const lines = document.render(width);
	return { ...stand(document, lines, width), plain: lines.map((line) => piTui.stripTerminalSequences(line).trimEnd()) };
}

await checkAsync("a component that declares its own rows copies source text, and chrome copies as drawn", async () => {
	/** Draws `source` one word per row; every row sits in one unit, so a copy joins them back. */
	class Wrapped {
		constructor(source) {
			this.source = source;
		}
		render() {
			return this.source.split(" ");
		}
		invalidate() {}
		[piCopy.SELECTION_ROWS]() {
			const unit = piCopy.plainUnit(this.source);
			return this.source.split(" ").map(() => ({ unit, col: 0 }));
		}
	}
	const document = new piTui.Container();
	const nested = new piTui.Container();
	nested.addChild(new Wrapped("one two three"));
	document.addChild(new piTui.Text("plain", 0, 0));
	document.addChild(nested);
	document.addChild(new piTui.Text("tail", 0, 0));
	const lines = document.render(20);
	assert.deepEqual(lines.map((line) => piTui.stripTerminalSequences(line).trimEnd()), ["plain", "one", "two", "three", "tail"]);
	const screen = stand(document, lines, 20);
	assert.equal(screen.select({ row: 1, col: 0 }, { row: 3, col: 5 }), "one two three", "the rows join back into the source");
	assert.equal(screen.select({ row: 1, col: 1 }, { row: 2, col: 2 }), "ne tw", "a run of rows copies as one piece of the source");
	assert.equal(screen.select({ row: 0, col: 0 }, { row: 0, col: 5 }), "plain", "rows without a source copy as drawn");
});

await checkAsync("code, Markdown and table blocks copy source text through the selection", async () => {
	needsConsumers();
	const { CodeBlock } = await jiti.import(consumer("neo-pi-code-cell/code-block.ts"));
	const { TableBlock } = await jiti.import(new URL("../src/blocks/table.ts", import.meta.url).pathname);
	const { splitFences } = await jiti.import(new URL("../src/blocks/fences.ts", import.meta.url).pathname);
	const mdTheme = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	const settingsDir = mkdtempSync(join(tmpdir(), "neo-pi-copy-mode-"));
	const previous = process.cwd();
	mkdirSync(join(settingsDir, ".pi"));
	const setMode = (mode) => writeFileSync(join(settingsDir, ".pi", "settings.json"), JSON.stringify({ neoPi: { copyMarkdown: mode } }));
	// A session names its project at session_start; this test is the session here.
	const { setCopyCwd: nameProject } = await jiti.import(new URL("../src/copy/settings.ts", import.meta.url).pathname);
	nameProject(settingsDir);
	process.chdir(settingsDir);
	try {
		setMode("rendered");

		const fields = markdownFields(new piTui.Markdown("", 1, 0, mdTheme));
		const code = new CodeBlock({ code: "", lang: "", fields });
		code.update({ code: "if (x) {\n\treturn alpha + beta + gamma + delta;\n}", lang: "ts", fields });
		const codeView = drawn(code, 30);
		assert.ok(codeView.plain.length > 4, `the long line wraps: ${JSON.stringify(codeView.plain)}`);
		const whole = codeView.select({ row: 1, col: 0 }, { row: codeView.plain.length - 1, col: 29 });
		assert.equal(whole, "if (x) {\n\treturn alpha + beta + gamma + delta;\n}", JSON.stringify(whole));

		// Only the code highlights: not the language rule, not the line numbers or the bar.
		const bounds = codeView.screen.getSelectionBounds();
		const header = codeView.screen.getSelectionColumns(codeView.lines[0], 0, bounds);
		assert.ok(header.end <= header.start, `the language row selects nothing: ${JSON.stringify(header)}`);
		const codeCol = piTui.stripTerminalSequences(codeView.lines[1]).indexOf("if");
		assert.equal(codeView.screen.getSelectionColumns(codeView.lines[1], 1, bounds).start, codeCol, "a code row starts after the gutter");
		const wrapped = piTui.stripTerminalSequences(codeView.lines[3]);
		assert.ok(codeView.screen.getSelectionColumns(codeView.lines[3], 3, bounds).start >= wrapped.indexOf("│") + 1, "a wrapped row skips the gutter too");
		assert.ok(!/typescript|ts ─|^\s*\d+ │/m.test(whole), `no chrome in the copy: ${JSON.stringify(whole)}`);

		const prose = new piTui.Markdown("A paragraph with **bold words** that wraps across several rows here.\n\n- first item that also wraps around\n- second", 1, 0, mdTheme);
		const p1 = drawn(prose, 24);
		assert.ok(p1.plain.length >= 6, JSON.stringify(p1.plain));
		const all = p1.select({ row: 0, col: 0 }, { row: p1.plain.length - 1, col: 23 });
		assert.equal(all, "A paragraph with bold words that wraps across several rows here.\n\n- first item that also wraps around\n- second", JSON.stringify(all));

		setMode("source");
		const raw = p1.select({ row: 0, col: 0 }, { row: p1.plain.length - 1, col: 23 });
		assert.equal(raw, "A paragraph with **bold words** that wraps across several rows here.\n\n- first item that also wraps around\n- second", JSON.stringify(raw));
		const boldRow = p1.plain.findIndex((line) => line.includes("bold"));
		const boldCol = p1.plain[boldRow].indexOf("bold");
		assert.equal(p1.select({ row: boldRow, col: boldCol }, { row: boldRow, col: boldCol + 4 }), "**bold", "a word boundary takes the syntax around it");

		const quote = new piTui.Markdown("> quoted text long enough to wrap twice here\n> second\n\n1. one [link](https://x.y/z) item", 1, 0, mdTheme);
		const q = drawn(quote, 24);
		const quoteAll = (row) => q.select({ row: 0, col: 0 }, { row, col: 23 });
		assert.equal(quoteAll(q.plain.length - 1), "> quoted text long enough to wrap twice here\n> second\n\n1. one [link](https://x.y/z) item");
		setMode("rendered");
		assert.equal(quoteAll(q.plain.length - 1), "quoted text long enough to wrap twice here\nsecond\n\n1. one link item");

		// Tokens that draw lines the raw text doesn't have copy as rendered in source mode, never misaligned.
		setMode("source");
		const nested = new piTui.Markdown("> outer\n> > inner text here\n> back", 1, 0, mdTheme);
		const n = drawn(nested, 30);
		assert.equal(n.select({ row: 0, col: 0 }, { row: 3, col: 29 }), "outer\n\ninner text here\nback");
		assert.equal(n.select({ row: 2, col: 0 }, { row: 2, col: 29 }), "inner text here", "a row copies its own text");
		const boxed = new piTui.Markdown("| name | value |\n|---|---|\n| alpha | beta |", 1, 0, mdTheme);
		const b = drawn(boxed, 36);
		const bRows = b.select({ row: 0, col: 0 }, { row: 99, col: 0 }).split("\n").filter(Boolean);
		assert.equal(b.select({ row: 0, col: 0 }, { row: 4, col: 35 }), bRows.map((line) => line.trim()).join("\n"), "an inline table copies as drawn");
		setMode("rendered");

		const table = new TableBlock(new piTui.Markdown("", 1, 0, mdTheme));
		table.update(splitFences("| a | b |\n|---|---|\n| one | two |\n| three | four |")[0].data);
		const t = drawn(table, 30);
		const last = t.plain.length - 1;
		assert.equal(t.select({ row: 0, col: 0 }, { row: last, col: 29 }), "a\tb\none\ttwo\nthree\tfour", "a table copies as TSV");
		setMode("source");
		assert.equal(t.select({ row: 0, col: 0 }, { row: last, col: 29 }), "| a | b |\n|---|---|\n| one | two |\n| three | four |", "and as Markdown rows in source mode");
		setMode("rendered");
	} finally {
		process.chdir(previous);
	}
});

await checkAsync("source mode copies a link's Markdown whether or not pi prints its target after it", async () => {
	const base = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	const dir = mkdtempSync(join(tmpdir(), "neo-pi-copy-links-"));
	mkdirSync(join(dir, ".pi"));
	writeFileSync(join(dir, ".pi", "settings.json"), JSON.stringify({ neoPi: { copyMarkdown: "source" } }));
	const { setCopyCwd } = await jiti.import(new URL("../src/copy/settings.ts", import.meta.url).pathname);
	const previous = process.cwd();
	setCopyCwd(dir);
	process.chdir(dir);
	try {
		const source = "see [the file](src/a.ts) and [site](https://x.y/z) end of a line that wraps around here";
		// pi ≥1.11 prints ` (target)` after a link it cannot open, and after every link with showLinkUrls.
		for (const theme of [base, { ...base, showLinkUrls: true }]) {
			const d = drawn(new piTui.Markdown(source, 1, 0, theme), 30);
			assert.equal(d.select({ row: 0, col: 0 }, { row: d.plain.length - 1, col: 29 }), source, JSON.stringify(d.plain));
			const row = d.plain.findIndex((line) => line.includes("site"));
			const col = d.plain[row].indexOf("site");
			assert.equal(d.select({ row, col }, { row, col: col + 4 }), "[site](https://x.y/z)", "a word selection takes the link's syntax");
		}
	} finally {
		process.chdir(previous);
	}
});

await checkAsync("the copy mode comes from neoPi, and cellActions.copyMarkdown still works as a fallback", async () => {
	const mdTheme = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	const project = mkdtempSync(join(tmpdir(), "neo-pi-copy-legacy-"));
	const global = mkdtempSync(join(tmpdir(), "neo-pi-copy-global-"));
	mkdirSync(join(project, ".pi"));
	const previousCwd = process.cwd();
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.chdir(project);
	process.env.PI_CODING_AGENT_DIR = global;
	(await jiti.import(new URL("../src/copy/settings.ts", import.meta.url).pathname)).setCopyCwd(project);
	// `bold` on a row of its own, so the two modes differ: source keeps the markers.
	const markdown = () => new piTui.Markdown("a **bold** word", 1, 0, mdTheme);
	const text = () => {
		const view = drawn(markdown(), 40);
		const row = view.plain.findIndex((line) => line.includes("bold"));
		const col = view.plain[row].indexOf("bold");
		return view.select({ row, col }, { row, col: col + 4 });
	};
	try {
		assert.equal(text(), "bold", "the default is rendered");
		writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ cellActions: { copyMarkdown: "source" } }));
		assert.equal(text(), "**bold**", "the older cellActions key is read");
		writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ cellActions: { copyMarkdown: "source" }, neoPi: { copyMarkdown: "rendered" } }));
		assert.equal(text(), "bold", "neoPi wins over cellActions");
		writeFileSync(join(project, ".pi", "settings.json"), "{}");
		writeFileSync(join(global, "settings.json"), JSON.stringify({ neoPi: { copyMarkdown: "source" } }));
		assert.equal(text(), "**bold**", "the global file is read too");
		writeFileSync(join(global, "settings.json"), JSON.stringify({ neoPi: { copyMarkdown: "nonsense" } }));
		assert.equal(text(), "bold", "an unknown value falls back to rendered");
	} finally {
		process.chdir(previousCwd);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
	}
});

await checkAsync("the project settings file comes from the session cwd, not process.cwd()", async () => {
	const { setCopyCwd } = await jiti.import(new URL("../src/copy/settings.ts", import.meta.url).pathname);
	const start = mkdtempSync(join(tmpdir(), "neo-pi-cwd-start-"));
	const session = mkdtempSync(join(tmpdir(), "neo-pi-cwd-session-"));
	mkdirSync(join(start, ".pi"));
	mkdirSync(join(session, ".pi"));
	// The file under process.cwd() asks for source mode; the session's asks for rendered.
	writeFileSync(join(start, ".pi", "settings.json"), JSON.stringify({ neoPi: { copyMarkdown: "source" } }));
	writeFileSync(join(session, ".pi", "settings.json"), JSON.stringify({ neoPi: { copyMarkdown: "rendered" } }));
	const mdTheme = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	const bold = () => {
		const view = drawn(new piTui.Markdown("a **bold** word", 1, 0, mdTheme), 40);
		const row = view.plain.findIndex((line) => line.includes("bold"));
		const col = view.plain[row].indexOf("bold");
		return view.select({ row, col }, { row, col: col + 4 });
	};
	const previous = process.cwd();
	process.chdir(start);
	try {
		setCopyCwd(session);
		assert.equal(bold(), "bold", "the session's file applies, not the one under process.cwd()");
		setCopyCwd(undefined);
		assert.equal(bold(), "bold", "an untrusted project reads no project file");
		setCopyCwd(start);
		assert.equal(bold(), "**bold**", "a named directory is read");
	} finally {
		setCopyCwd(undefined);
		process.chdir(previous);
	}
});

await checkAsync("rows behind unknown chrome are placed in their text, or not at all", async () => {
	const rendered = ["", "▍", "▍ ❯ first line that", "▍   wraps", "▍", "▍   second", "▍"];
	const places = piCopy.placeByText(rendered, "first line that wraps\n\nsecond", 8);
	assert.ok(places, "placed");
	const all = rendered.map((_, line) => ({ line, start: 0, end: 30 }));
	assert.equal(piCopy.copyRows(piCopy.layRows(rendered, places), all, "rendered"), "first line that wraps\n\nsecond");
	assert.equal(piCopy.placeByText(["▍ ❯ **bold**"], "bold", 8), undefined, "text drawn differently is not placed");
});

await checkAsync("a cell's rows are not decorated, so a copy reads its source", async () => {
	const { TableBlock } = await jiti.import(new URL("../src/blocks/table.ts", import.meta.url).pathname);
	const { splitFences } = await jiti.import(new URL("../src/blocks/fences.ts", import.meta.url).pathname);
	const mdTheme = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	const table = new TableBlock(new piTui.Markdown("", 1, 0, mdTheme));
	table.update(splitFences("| a | b |\n|---|---|\n| one | two |")[0].data);
	const own = table.render(30);
	assert.ok(!own.some((line) => piTui.stripTerminalSequences(line).includes("⋯")), "no chip is drawn on the cell");
	const document = new piTui.Container();
	document.addChild(table);
	const lines = document.render(30);
	const screen = stand(document, lines, 30);
	assert.equal(screen.select({ row: 0, col: 0 }, { row: lines.length - 1, col: 29 }), "a\tb\none\ttwo");
	// An extension that draws its own overlay reports it, and the copy still reads the cell's rows.
	const decorated = [own[0].slice(0, -1) + "x", ...own.slice(1)];
	piCopy.noteDecorated(decorated, own);
	assert.equal(piCopy.undecorated(decorated), own);
});

await checkAsync("a selection skips a component's paddingX, in the copy and the highlight", async () => {
	const document = new piTui.Container();
	document.addChild(new piTui.Text("flush", 0, 0));
	document.addChild(new piTui.Text("padded text", 2, 0));
	const lines = document.render(20);
	assert.deepEqual(lines.map((line) => piTui.stripTerminalSequences(line).trimEnd()), ["flush", "  padded text"]);
	const screen = stand(document, lines, 20);
	assert.equal(screen.select({ row: 0, col: 0 }, { row: 1, col: 20 }), "flush\npadded text");
	const bounds = screen.screen.getSelectionBounds();
	assert.deepEqual(screen.screen.getSelectionColumns(lines[1], 1, bounds), { start: 2, end: 18 }, "content coordinates");
	assert.deepEqual(screen.screen.getSelectionColumns(lines[0], 0, bounds), { start: 0, end: 20 }, "no padding, no clamp");
	// pi draws with screen coordinates: the scroll box at x 3, y 5, scrolled to the top.
	const onScreen = (point) => ({ ...point, row: point.row + 5, col: point.col + 3 });
	const painted = { start: onScreen(bounds.start), end: onScreen(bounds.end) };
	assert.deepEqual(screen.screen.getSelectionColumns(" ".repeat(3) + lines[1], 6, painted, 3, 23), { start: 5, end: 21 }, "screen coordinates");
});

await checkAsync("a component's own content columns leave its chrome unselected", async () => {
	// A bar and marker before the text, like tool-display's user message; a bar-only row has no content.
	class Barred {
		render() {
			return ["▍", "▍ ❯ first", "▍   second", "▍"];
		}
		invalidate() {}
		[piCopy.SELECTION_COLUMNS](line, rendered) {
			return line === 0 || line === 3 ? { first: 0, end: 0 } : { first: 4, end: rendered[line].length };
		}
	}
	const document = new piTui.Container();
	document.addChild(new Barred());
	const lines = document.render(20);
	const screen = stand(document, lines, 20);
	screen.select({ row: 0, col: 0 }, { row: 3, col: 20 });
	assert.deepEqual(screen.screen.getSelectionColumns(lines[1], 1, screen.screen.getSelectionBounds()), { start: 4, end: 9 });
	const blank = screen.screen.getSelectionColumns(lines[0], 0, screen.screen.getSelectionBounds());
	assert.ok(blank.end <= blank.start, `bar-only row selects nothing: ${JSON.stringify(blank)}`);
	assert.ok(!screen.screen.getActiveSelectionText().includes("▍"), "no bar in the copy");
});

await checkAsync("a non-capturing overlay does not take a selection press off the transcript", async () => {
	const screen = Object.create(piTui.TuiAltScreen.prototype);
	const seen = [];
	Object.assign(screen, {
		overlayStack: [{ options: { nonCapturing: true } }],
		terminal: { rows: 10, columns: 40 },
		previousScreen: [],
		currentLayout: undefined,
		stopSelectionAutoScroll() {},
		requestRender() {},
		getSelectionPoint: (event) => {
			seen.push(screen.hasOverlay());
			return { row: event.y, col: event.x };
		},
		getWordSelection: () => undefined,
		getClickCount: () => 1,
		getLineSelection: (point) => ({ start: point, end: point }),
	});
	assert.equal(screen.hasOverlay(), true, "outside a press pi's answer stands");
	screen.handleSelectionMouseEvent({ x: 1, y: 1, button: 0, release: false });
	assert.ok(seen.length > 0 && seen.every((value) => value === false), JSON.stringify(seen));
	seen.length = 0;
	screen.overlayStack = [{ options: {} }];
	screen.handleSelectionMouseEvent({ x: 1, y: 1, button: 0, release: false });
	assert.ok(seen.length > 0 && seen.every((value) => value === true), "a modal overlay still counts");
	assert.equal(screen.hasOverlay(), true);
});

await checkAsync("disposing one copy install keeps another install's table press hook", async () => {
	const PRESS = Symbol.for("pi-copy/table-press");
	const first = await jiti.import(new URL("../src/copy/index.ts", import.meta.url).pathname);
	const second = await jiti.import(new URL("../src/copy/index.ts", import.meta.url).pathname);
	const disposeFirst = first.installCopy();
	const disposeSecond = second.installCopy();
	disposeFirst();
	assert.equal(typeof globalThis[PRESS], "function", "the surviving install keeps its hook");
	disposeSecond();
	assert.equal(globalThis[PRESS], undefined, "the last install clears it");
});

await checkAsync("a source installed on a pi class answers for its subclasses, and comes off again", async () => {
	const { installCopy: install } = await jiti.import(new URL("../src/copy/index.ts", import.meta.url).pathname);
	const dispose = install();
	// A renderer subclasses pi's own class; the source on pi's prototype is the one it inherits.
	class Plain extends piTui.Markdown {}
	const view = drawn(new Plain("a **bold** word", 1, 0, themeModule.getMarkdownTheme()), 40);
	const row = view.plain.findIndex((line) => line.includes("bold"));
	const col = view.plain[row].indexOf("bold");
	assert.equal(typeof piTui.Markdown.prototype[piCopy.SELECTION_ROWS], "function", "the source is a method on pi's prototype");
	assert.equal(view.select({ row, col }, { row, col: col + 4 }), "bold", "and the subclass reads source text through it");
	dispose();
	assert.equal(piTui.Markdown.prototype[piCopy.SELECTION_ROWS], undefined, "the install takes its own source off");
});

finish("neo-pi copy");
