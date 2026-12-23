/**
 * A selection keeps its text when the view moves under it. Three things move it: the terminal
 * resizes and every row rewraps, the transcript scrolls, and streamed output grows the transcript.
 * pi's own fullscreen selection is kept in scroll-content rows, so scrolling and growth already
 * leave it on its text; a resize does not, and neo-pi maps the points through the source text of
 * the components that drew them. The keyboard caret is kept as a place in its message for the same
 * reason. A drag past either edge of the view is pi's own auto-scroll, locked in here.
 *
 * Every case drives the real renderer with an unforced render (`tui.requestRender()`), which is
 * what a terminal resize and a key both ask for.
 */
import assert from "node:assert/strict";
import {  mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { consumer, CONSUMERS, createReporter, jiti, loadExtension, PI, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/neo-pi-select-keep-`);
const { check, checkAsync, finish } = createReporter();

const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
/** The copy layer on its own, for the places a selection is mapped through. */
const copy = await jiti.import(new URL("../src/copy/index.ts", import.meta.url).pathname);

/** A fullscreen pi with neo-pi loaded, a transcript to fill, and no flash on copy. */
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
	const tui = new piTui.TuiAltScreen(terminal, false, undefined, { copyOnSelect: false });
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
	/** A neo-pi key. */
	const press = (data) => {
		const result = listener(data);
		frame();
		return result;
	};
	/** A key that pi's viewport handles itself (a scroll), then the frame it asks for. */
	const key = (data) => {
		tui.handleTerminalInput(data);
		return frame();
	};
	const plain = () => frame().map((line) => piTui.stripTerminalSequences(line));
	/** What a terminal resize does: new columns, and an unforced render. */
	const resize = (columns) => {
		terminal.columns = columns;
		tui.requestRender();
	};
	return { chat, tui, transcript, terminal, modes: api.getModes(), press, key, frame, plain, notes, resize };
}

const user = (text) => new agent.UserMessageComponent(text);
const assistant = (blocks) =>
	new agent.AssistantMessageComponent({ role: "assistant", content: blocks, stopReason: "stop" }, false, agent.getMarkdownTheme());
/** Screen rows drawn in reverse video: what pi's selection highlights. */
const marked = (frame) => frame.flatMap((line, row) => (/\x1b\[7m/.test(line) ? [row] : []));
/** The plain text of the rows a selection highlights. */
const highlighted = (frame) => {
	const rows = marked(frame);
	return rows.map((row) => piTui.stripTerminalSequences(frame[row] ?? "").trim()).join("\n");
};
/** Drag from one screen row to another, and release. */
const drag = (tui, from, to) => {
	tui.handleMouseEvent({ x: from.x, y: from.y, button: 0, release: false });
	tui.handleMouseEvent({ x: to.x, y: to.y, button: 32, release: false });
	tui.handleMouseEvent({ x: to.x, y: to.y, button: 0, release: true });
};
/** Per highlighted row, the display columns the selection covers. */
const runs = (frame) =>
	frame.flatMap((line, row) => {
		const at = line.indexOf("\x1b[7m");
		if (at < 0) return [];
		const start = piTui.visibleWidth(line.slice(0, at));
		const rest = line.slice(at + 4);
		const endAt = rest.indexOf("\x1b[27m");
		return [[row, start, start + piTui.visibleWidth(rest.slice(0, endAt < 0 ? undefined : endAt))]];
	});

// ── the terminal resizes ─────────────────────────────────────────────────────

await checkAsync("a mouse selection copies the same text after the terminal narrows and widens", async () => {
	const { chat, tui, frame, plain, resize } = await boot({ columns: 40, rows: 16 });
	chat.addChild(user("alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi"));
	tui.requestRender(true);
	frame();
	drag(tui, { x: 2, y: 1 }, { x: 12, y: 2 });
	const before = tui.getActiveSelectionText();
	assert.equal(before, "lpha beta gamma delta epsilon zeta eta theta io", `the drag takes two rows: ${JSON.stringify(before)}`);

	resize(20);
	frame();
	const narrow = tui.getActiveSelectionText();
	const rows = marked(frame()).map((row) => plain()[row].trim());
	assert.equal(narrow, before, "the same characters are selected at the narrower width");
	assert.ok(rows.join(" ").includes("lpha beta gamma"), `the highlight is on that text: ${JSON.stringify(rows)}`);
	assert.ok(!rows.join(" ").includes("second"), "nothing outside the selection is highlighted");
	const bounds = tui.getSelectionBounds();
	assert.ok(bounds && bounds.end.row > bounds.start.row, `the selection still spans rows: ${JSON.stringify(bounds && [bounds.start.row, bounds.end.row])}`);

	resize(40);
	frame();
	assert.equal(tui.getActiveSelectionText(), before, "widening back selects the same characters again");
});

await checkAsync("the keyboard visual range keeps its text across the same resize", async () => {
	const { chat, modes, press, tui, frame, resize } = await boot({ columns: 40, rows: 14 });
	chat.addChild(user("alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi"));
	chat.addChild(user("second message here"));
	tui.requestRender(true);
	frame();
	modes.setPath([chat.children[0]], "session");
	for (const key of ["l", "v", "j", "l", "l"]) press(key);
	const before = tui.getActiveSelectionText();
	assert.equal(before, "alpha beta gamma delta epsilon zeta eta", `the range covers two rows: ${JSON.stringify(before)}`);

	resize(20);
	frame();
	frame();
	assert.equal(tui.getActiveSelectionText(), before, "the narrow frame selects the same characters");
	assert.ok(!tui.getActiveSelectionText().includes("kappa"), "the range stops where it stopped before");

	resize(40);
	frame();
	frame();
	assert.equal(tui.getActiveSelectionText(), before, "the wide frame selects them again");
	assert.deepEqual(modes.current(), { context: "session.message", mode: "visual" }, "the caret is still in its message");
});

await checkAsync("an end that cannot be mapped keeps its start and stays a selection", async () => {
	const { chat, tui, frame, plain, resize, modes } = await boot({ columns: 44, rows: 20 });
	// A message above the selection rewraps on the narrower terminal, which moves the selection down.
	chat.addChild(user("a fairly long first sentence that takes more rows when the terminal narrows"));
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("selected alpha beta gamma delta"));
	chat.addChild(new piTui.Spacer(1));
	const reply = assistant([{ type: "text", text: "one two three" }]);
	chat.addChild(reply);
	tui.requestRender(true);
	frame();
	const screen = plain();
	const first = screen.findIndex((line) => line.includes("selected alpha"));
	const last = screen.findIndex((line) => line.includes("one two"));
	drag(tui, { x: 2, y: first }, { x: 10, y: last });
	assert.ok(tui.getActiveSelectionText().includes("alpha"), "the drag covers both messages");
	const start = tui.getSelectionBounds().start;
	const end = tui.getSelectionBounds().end;
	assert.ok(end.row > start.row, `the end is below the start: ${start.row}..${end.row}`);

	// The reply leaves the transcript while the terminal narrows, and a spacer of its height takes
	// its place. The component the end was mapped through is gone, and only the start can be read.
	const height = modes.contentSpan(reply).height;
	chat.removeChild(reply);
	chat.addChild(new piTui.Spacer(height));
	resize(30);
	frame();
	frame();

	const bounds = tui.getSelectionBounds();
	assert.ok(bounds, "the selection is kept, not dropped");
	assert.ok(bounds.start.row > start.row, `the start follows its text down: ${bounds.start.row} > ${start.row}`);
	assert.ok(bounds.end.row >= bounds.start.row, `the ends keep their order: ${bounds.start.row}..${bounds.end.row}`);
	assert.ok(bounds.end.row <= 20, `the end stays inside the content: ${bounds.end.row}`);
	const copyText = tui.getActiveSelectionText();
	assert.ok(copyText && copyText.includes("alpha"), `the start is still selected: ${JSON.stringify(copyText)}`);
});

await checkAsync("an anchor that cannot be mapped is clamped into the content too", async () => {
	const { chat, tui, frame, plain, resize } = await boot({ columns: 20, rows: 24 });
	// A reply tall enough at the narrow width that the drag starts low in it, and a message below.
	chat.addChild(user("above words"));
	const reply = assistant([{ type: "text", text: "alpha one beta two gamma three delta four epsilon five zeta six eta seven theta eight iota nine" }]);
	chat.addChild(reply);
	chat.addChild(user("selected bottom marker"));
	tui.requestRender(true);
	frame();
	const screen = plain();
	const press = screen.findIndex((line) => line.includes("theta eight"));
	const release = screen.findIndex((line) => line.includes("selected bottom"));
	assert.ok(press > 0 && release > press, `the messages are drawn: ${press}..${release}`);
	drag(tui, { x: 1, y: press }, { x: 10, y: release });
	const before = tui.getActiveSelectionText();
	assert.ok(before.includes("theta eight") && before.includes("selected"), `the drag covers both messages: ${JSON.stringify(before)}`);

	// The message the drag started in leaves the transcript while the terminal widens, so its place
	// resolves no more. What is left is shorter than the row the anchor had, and that row lies past
	// the last content row unless the anchor is clamped like any other end.
	chat.removeChild(reply);
	resize(60);
	frame();
	frame();

	const bounds = tui.getSelectionBounds();
	assert.ok(bounds, "the selection is kept, not dropped");
	// The transcript's content rows: a row the selection holds past them is a row no component drew.
	const content = tui.getPrimaryScrollView().contentHeight;
	assert.ok(
		bounds.start.row < content && bounds.end.row < content,
		`both ends stay inside the ${content} rows that are left: ${bounds.start.row}..${bounds.end.row}`,
	);
	const copyText = tui.getActiveSelectionText();
	assert.equal(copyText, "bottom marker", "the end that is left keeps its text, from where the drag reached it");
});

// ── a table ──────────────────────────────────────────────────────────────────

await checkAsync("a table selection keeps its highlight on the table when the terminal narrows", async () => {
	const { chat, tui, frame, plain, resize, modes } = await boot({ columns: 46, rows: 30 });
	chat.addChild(
		assistant([
			{ type: "text", text: "A table follows after a fairly long sentence that wraps when narrow:" },
			{ type: "text", text: "| name | value |\n|---|---|\n| alpha | beta |" },
		]),
	);
	tui.requestRender(true);
	frame();
	const screen = plain();
	const header = screen.findIndex((line) => line.includes("name"));
	const alpha = screen.findIndex((line) => line.includes("alpha"));
	drag(tui, { x: 2, y: header }, { x: 20, y: alpha });
	assert.equal(tui.getActiveSelectionText(), "name\tvalue\nalpha\tbeta", "the drag copies the two table rows");

	resize(24);
	frame();
	const narrow = plain();
	const rows = marked(frame()).map((row) => narrow[row]);
	// The prose above the table rewraps onto two more rows, so the table starts lower.
	const tableTop = narrow.findIndex((line) => line.includes("┌"));
	const tableBottom = narrow.findIndex((line) => line.includes("└"));
	assert.ok(tableTop > 2, `the table moved down: ${tableTop}`);
	for (const row of marked(frame())) {
		assert.ok(row >= tableTop && row <= tableBottom, `row ${row} is inside the table ${JSON.stringify(narrow[row])}`);
		assert.ok(/[│├]/.test(narrow[row]), `row ${row} is a table row: ${JSON.stringify(narrow[row])}`);
	}
	assert.ok(rows.length >= 2, `two table rows are highlighted: ${JSON.stringify(rows)}`);
	assert.equal(tui.getActiveSelectionText(), "name\tvalue\nalpha\tbeta", "and the copy is still the table's two rows");
	assert.equal(modes.focusables().filter((cell) => cell.constructor.name === "TableBlock").length, 1, "the table is still the table");
});

await checkAsync("a drag selects the same block of table cells in every direction, after one, two or three clicks", async () => {
	const { chat, tui, frame, plain } = await boot({ columns: 46, rows: 30 });
	chat.addChild(assistant([{ type: "text", text: "| name | value |\n|---|---|\n| alpha | beta |\n| gamma | delta |" }]));
	tui.requestRender(true);
	frame();
	const screen = plain();
	const at = (text) => {
		const y = screen.findIndex((line) => line.includes(text));
		return { x: screen[y].indexOf(text) + 1, y };
	};
	const send = (button, point, release = false) => {
		tui.handleMouseEvent({ ...point, button, release });
		frame();
	};
	const corners = [["alpha", "delta"], ["delta", "alpha"], ["gamma", "beta"], ["beta", "gamma"]];
	for (const clicks of [1, 2, 3]) {
		for (const [from, to] of corners) {
			tui.clearTextSelection();
			tui.lastClick = undefined;
			for (let click = 1; click < clicks; click++) {
				send(0, at(from));
				send(0, at(from), true);
			}
			send(0, at(from));
			send(32, at(to));
			assert.equal(tui.getActiveSelectionText(), "alpha\tbeta\ngamma\tdelta", `${clicks} clicks, ${from} to ${to}`);
			// Back over the start and out again: the anchor changes ends each time.
			send(32, at(from));
			send(32, at(to));
			assert.equal(tui.getActiveSelectionText(), "alpha\tbeta\ngamma\tdelta", `${clicks} clicks, ${from} to ${to}, twice`);
			send(0, at(to), true);
			const lit = marked(frame()).map((row) => screen[row]).filter((line) => /alpha|gamma/.test(line));
			assert.equal(lit.length, 2, "both rows are highlighted");
		}
	}
});

await checkAsync("a focusable float beside a table leaves a drag in it a block of cells, tied to the transcript", async () => {
	const { chat, tui, frame, plain } = await boot({ columns: 46, rows: 20 });
	const { neo } = await jiti.import(new URL("../src/api/neo.ts", import.meta.url).pathname);
	chat.addChild(assistant([{ type: "text", text: "| name | value |\n|---|---|\n| alpha | beta |\n| gamma | delta |" }]));
	tui.requestRender(true);
	frame();
	const buf = neo.windows.createBuf({ context: "session", render: () => Array(10).fill("|") });
	for (const entered of [false, true]) {
		const win = neo.windows.openWin(buf, entered, { float: { layout: (columns) => ({ row: 0, col: columns - 1, width: 1, height: 10 }) } });
		tui.requestRender(true);
		frame();
		const screen = plain();
		const at = (text) => {
			const y = screen.findIndex((line) => line.includes(text));
			return { x: screen[y].indexOf(text) + 1, y };
		};
		assert.equal(tui.hasOverlay(), true, "the float is an overlay to pi");
		drag(tui, at("alpha"), at("delta"));
		assert.equal(tui.getActiveSelectionText(), "alpha\tbeta\ngamma\tdelta");
		assert.ok(tui.selectionAnchor.scrollView, "the selection moves with the transcript");
		tui.clearTextSelection();
		neo.windows.winClose(win);
		frame();
	}
});

await checkAsync("a block of table cells is highlighted without the lines between its rows and its columns", async () => {
	const { chat, tui, frame, plain } = await boot({ columns: 46, rows: 20 });
	chat.addChild(assistant([{ type: "text", text: "| a | b | c |\n|---|---|---|\n| one\\|x | `two` | three |\n| four | five \u2502 y | six |" }]));
	tui.requestRender(true);
	frame();
	const at = (text) => {
		const y = plain().findIndex((line) => line.includes(text));
		return { x: plain()[y].indexOf(text), y };
	};
	drag(tui, at("one"), at("six"));
	const screen = frame();
	/** The characters of a row that are drawn in reverse video. */
	const lit = (line) => {
		let on = false;
		let out = "";
		for (const part of line.replace(/\x1b\]8;;\x07/g, "").split(/(\x1b\[[\d;]*m)/)) {
			const sgr = /^\x1b\[([\d;]*)m$/.exec(part);
			if (!sgr) out += on ? part : part.replace(/[^\u2502]/g, "").replace(/\u2502/g, "#");
			else if (sgr[1] === "7") on = true;
			else if (sgr[1] === "" || sgr[1] === "0" || sgr[1] === "27") on = false;
		}
		return out.replace(/ +/g, " ");
	};
	const row = at("one").y;
	assert.equal(lit(screen[row]), "# one|x # two # three #", "the borders stay as they are, the cells are lit");
	assert.equal(lit(screen[row + 1]), "", "and so is the line between the rows");
	assert.equal(lit(screen[row + 2]), "# four # five \u2502 y # six #", "a \u2502 a cell holds is its text");
	assert.deepEqual(screen.map((line) => piTui.stripTerminalSequences(line)), plain(), "the row's text does not move");
	assert.equal(tui.getActiveSelectionText(), "one|x\ttwo\tthree\nfour\tfive \u2502 y\tsix");
});

// ── what pi already gets right ───────────────────────────────────────────────

await checkAsync("a drag past the bottom edge scrolls the view and keeps extending", async () => {
	const { chat, tui, frame } = await boot({ columns: 40, rows: 10 });
	for (let index = 0; index < 10; index++) chat.addChild(user(`message ${index}`));
	tui.requestRender(true);
	frame();
	tui.getPrimaryScrollView().scrollTo(0, { disableFollow: true });
	tui.requestRender();
	frame();
	const view = tui.getPrimaryScrollView();
	assert.equal(view.scrollTop, 0, "the view starts at the top");
	tui.handleMouseEvent({ x: 2, y: 1, button: 0, release: false });
	const anchor = tui.selectionAnchor.row;
	tui.handleMouseEvent({ x: 2, y: 8, button: 32, release: false });
	// The pointer stays past the bottom edge: pi scrolls a line every 50 ms and extends with it.
	await new Promise((resolve) => setTimeout(resolve, 260));
	frame();
	assert.ok(view.scrollTop > 0, `the view scrolled: ${view.scrollTop}`);
	const bounds = tui.getSelectionBounds();
	assert.ok(bounds && bounds.end.row > anchor, `the selection extended down: ${bounds && bounds.end.row} > ${anchor}`);
	const text = tui.getActiveSelectionText();
	assert.ok(text && text.split("\n").length > 2, `the selection grew with the view: ${JSON.stringify(text)}`);
	tui.handleMouseEvent({ x: 2, y: 8, button: 0, release: true });
});

await checkAsync("a drag past the top edge scrolls the view back and keeps extending", async () => {
	const { chat, tui, frame } = await boot({ columns: 40, rows: 10 });
	for (let index = 0; index < 10; index++) chat.addChild(user(`message ${index}`));
	tui.requestRender(true);
	frame();
	const view = tui.getPrimaryScrollView();
	view.scrollTo(12, { disableFollow: true });
	tui.requestRender();
	frame();
	const top = view.scrollTop;
	assert.ok(top > 0, `the view starts scrolled down: ${top}`);
	tui.handleMouseEvent({ x: 2, y: 5, button: 0, release: false });
	const anchor = tui.selectionAnchor.row;
	tui.handleMouseEvent({ x: 2, y: 0, button: 32, release: false });
	await new Promise((resolve) => setTimeout(resolve, 260));
	frame();
	assert.ok(view.scrollTop < top, `the view scrolled up: ${view.scrollTop} < ${top}`);
	const bounds = tui.getSelectionBounds();
	assert.ok(bounds && bounds.start.row < anchor, `the selection extended up: ${bounds && bounds.start.row} < ${anchor}`);
	const text = tui.getActiveSelectionText();
	assert.ok(text && text.split("\n").length > 2, `the selection grew with the view: ${JSON.stringify(text)}`);
	tui.handleMouseEvent({ x: 2, y: 0, button: 0, release: true });
});

await checkAsync("streamed output that grows the transcript leaves a selection on its text", async () => {
	const { chat, tui, frame, plain } = await boot({ columns: 40, rows: 8 });
	for (let index = 0; index < 3; index++) chat.addChild(user(`message ${index}`));
	tui.requestRender(true);
	frame();
	const row = plain().findIndex((line) => line.includes("message 1"));
	drag(tui, { x: 2, y: row }, { x: 10, y: row });
	const before = tui.getActiveSelectionText();
	assert.equal(before, "essage 1", "the drag covers part of the second message");
	for (let index = 3; index < 9; index++) chat.addChild(user(`message ${index}`));
	tui.requestRender();
	frame();
	assert.equal(tui.getPrimaryScrollView().isFollowingEnd, true, "the view followed the new output");
	assert.equal(tui.getActiveSelectionText(), before, "the selection still covers the same text");
});

await checkAsync("a selection keeps its content columns and blank rows as the reply streams", async () => {
	const { chat, tui, frame, plain } = await boot({ columns: 46, rows: 20 });
	chat.addChild(user("question"));
	const reply = assistant([{ type: "text", text: "first paragraph alpha beta gamma\n\nsecond paragraph delta epsilon" }]);
	chat.addChild(reply);
	tui.requestRender(true);
	frame();
	const screen = plain();
	const first = screen.findIndex((line) => line.includes("first paragraph"));
	const second = screen.findIndex((line) => line.includes("second paragraph"));
	drag(tui, { x: 3, y: first }, { x: 20, y: second });
	const text = "first paragraph alpha beta gamma\n\nsecond paragraph delta epsilon";
	const before = runs(frame());
	const copyBefore = tui.getActiveSelectionText();
	assert.equal(before.length, 2, `the drag highlights the two paragraphs and not the blank row: ${JSON.stringify(before)}`);
	for (const [row, start, end] of before) {
		assert.ok(start >= 1 && end <= 45, `row ${row} is highlighted inside the message's padding: ${start}..${end}`);
	}
	// A streamed row lands below the selection, but it is laid out on the frame the selection is
	// painted onto: read through the layout of the frame before, the walk stops at the document and
	// every row falls back to the whole width, blank row included.
	for (let index = 0; index < 4; index++) {
		reply.updateContent({ role: "assistant", content: [{ type: "text", text: `${text} and more${index} words${index}` }], stopReason: "stop" }, true);
		tui.requestRender();
		const after = runs(frame());
		assert.deepEqual(after, before, `frame ${index} highlights the same rows and columns`);
		assert.equal(tui.getActiveSelectionText(), copyBefore, "the copy still holds the same characters");
	}
});

finish("neo-pi select keep");
