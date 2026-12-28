/**
 * Attached rows below a transcript cell: attach, growth, close, a removed cell, cursor motions
 * skipping the rows, the scroll view keeping growing rows in view, and the cursor marker.
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createReporter, jiti, loadExtension, needsPi, PI, piAtLeast, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(PI + "/@earendil-works/pi-coding-agent/dist/index.js");
const themeModule = await import(PI + "/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js");
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(tmpdir() + "/neo-pi-attach-");
const { check, finish } = createReporter();
/** A check of drawn rows, which need pi-tui 1.11. */
const test = (name, fn) =>
	check(name, () => {
		needsPi("1.11.0");
		fn();
	});
const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
const attach = await jiti.import(new URL("../src/host/attach.ts", import.meta.url).pathname);
const { isCell } = await jiti.import(new URL("../src/defaults/cells.ts", import.meta.url).pathname);

const COLUMNS = 40;
const ROWS = 12;
const terminal = {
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
const tui = new piTui.TuiAltScreen(terminal, false, undefined);
tui.altScreenActive = true;

const chat = new piTui.Container();
const cells = [];
for (let i = 0; i < 6; i++) {
	const cell = new agent.UserMessageComponent("message " + i + "\nsecond line " + i);
	cells.push(cell);
	chat.addChild(cell);
	chat.addChild(new piTui.Spacer(1));
}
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
const frame = () => {
	tui.doRender();
	return tui.previousScreen;
};
frame();

const { createInteractiveTuiReference } = await import(PI + "/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js");
const tuiProxy = createInteractiveTuiReference(() => tui);
let listener;
const notes = [];
const ctx = {
	mode: "tui",
	hasUI: true,
	ui: {
		theme,
		setStatus() {},
		setWidget: (_k, v) => typeof v === "function" && v(tuiProxy, {}),
		notify: (m) => notes.push(m),
		editor: async () => {},
		onTerminalInput: (fn) => {
			listener = fn;
			return () => (listener = undefined);
		},
	},
};
const handlers = new Map();
const factory = await loadExtension("src/extension/index.ts");
factory({
	on: (n, fn) => {
		handlers.set(n, fn);
		return () => {
			if (handlers.get(n) === fn) handlers.delete(n);
		};
	},
	registerCommand() {},
	registerEntryRenderer() {},
	appendEntry() {},
});
await handlers.get("session_start")({}, ctx);
frame();
const modes = api.getModes();
const press = (data) => {
	const r = listener(data);
	frame();
	return r;
};
const view = () => tui.getPrimaryScrollView();
/** A component whose rows are plain strings padded to the width it is rendered at. */
class Box {
	constructor(rows) {
		this.rows = rows;
		this.widths = [];
		this.cached = undefined;
	}
	render(width) {
		this.widths.push(width);
		if (this.cached && this.cached.rows === this.rows && this.cached.width === width) return this.cached.lines;
		const lines = this.rows.map((line) => line.padEnd(width).slice(0, width));
		this.cached = { rows: this.rows, width, lines };
		return lines;
	}
	invalidate() {}
}
const screenText = () => frame().map((line) => piTui.stripTerminalSequences(line));
const topOf = (component) => modes.contentSpan(component)?.top;
const closeAll = [];
const attachmentOf = (cell) => attach.liveAttachments().find((each) => each.cell === cell && each.slot === undefined);

if (!piAtLeast("1.11.0")) {
	check("before pi 1.11 attachBelow draws nothing and its close does nothing", () => {
		const component = new Box(["unsupported rows"]);
		const handle = attach.attachBelow(cells[4], component);
		tui.requestRender();
		frame();
		assert.equal(topOf(component), undefined);
		assert.equal(component.widths.length, 0, "the component is not rendered");
		assert.equal(attachmentOf(cells[4]), undefined);
		handle.close();
		frame();
	});
}

test("attach draws the component's rows directly after the cell's rows, at the transcript width", () => {
	const cell = cells[4];
	const next = cells[5];
	const nextBefore = topOf(next);
	const cellBefore = modes.contentSpan(cell);
	const component = new Box(["editor row 1", "editor row 2"]);
	const handle = attach.attachBelow(cell, component);
	closeAll.push(handle);
	tui.requestRender();
	frame();
	const cellAfter = modes.contentSpan(cell);
	const span = modes.contentSpan(component);
	assert.ok(span, "the attached component has a span in the transcript");
	assert.equal(component.widths.at(-1), COLUMNS, "rendered at the transcript's width");
	assert.equal(cellAfter.top, cellBefore.top, "the cell keeps its place");
	assert.equal(span.top, cellAfter.top + cellAfter.height, "the rows follow the cell's last row");
	assert.equal(span.height, 2);
	assert.equal(topOf(next), nextBefore + 2, "later cells move down");
	const rows = screenText();
	const at = span.top - modes.viewport().top;
	assert.match(rows[at], /editor row 1/);
	assert.match(rows[at + 1], /editor row 2/);
	assert.equal(isCell(component), false, "isCell does not answer true for the attached component");
	assert.ok(!modes.focusables().includes(component), "the cell walk does not list the attached component");
	handle.close();
	tui.requestRender();
	frame();
});

test("j and k move between cells, skipping the attached rows", () => {
	const cell = cells[1];
	const component = new Box(["inline editor"]);
	const handle = attach.attachBelow(cell, component);
	closeAll.push(handle);
	modes.setPath([cell]);
	tui.requestRender();
	frame();
	press("j");
	assert.equal(modes.target(), cells[2], "j goes to the next cell, not the attached rows");
	press("k");
	assert.equal(modes.target(), cell, "k goes to the cell above, not the attached rows");
	assert.ok(!modes.focusables().includes(component));
	handle.close();
	tui.requestRender();
	frame();
});

test("the component's rows can grow and later cells move down with them", () => {
	const cell = cells[4];
	const next = cells[5];
	const baseline = topOf(next);
	const component = new Box(["grow 0", "grow 1"]);
	const handle = attach.attachBelow(cell, component);
	closeAll.push(handle);
	tui.requestRender();
	frame();
	assert.equal(modes.contentSpan(component).height, 2);
	component.rows = ["grow 0", "grow 1", "grow 2", "grow 3"];
	tui.requestRender();
	frame();
	const span = modes.contentSpan(component);
	assert.equal(span.height, 4, "the rows grew");
	assert.equal(topOf(next), baseline + 4, "the next cell moved down by the extra rows");
	const rows = screenText();
	const at = span.top - modes.viewport().top;
	assert.match(rows[at + 3], /grow 3/);
	handle.close();
	tui.requestRender();
	frame();
	assert.equal(topOf(next), baseline, "closing restores the next cell's place");
});

test("close removes the rows and is harmless twice; a second attach replaces the first", () => {
	const cell = cells[4];
	const first = new Box(["first attachment"]);
	const second = new Box(["second attachment"]);
	const firstHandle = attach.attachBelow(cell, first);
	closeAll.push(firstHandle);
	tui.requestRender();
	frame();
	assert.ok(topOf(first) !== undefined);
	const secondHandle = attach.attachBelow(cell, second);
	closeAll.push(secondHandle);
	tui.requestRender();
	frame();
	assert.equal(topOf(first), undefined, "a second attach replaces the first");
	assert.ok(topOf(second) !== undefined, "only one attachment exists per cell");
	firstHandle.close();
	tui.requestRender();
	frame();
	assert.ok(topOf(second) !== undefined, "the replaced handle's close does nothing");
	secondHandle.close();
	secondHandle.close();
	tui.requestRender();
	frame();
	assert.equal(topOf(second), undefined, "close removes the rows");
	assert.equal(attachmentOf(cell), undefined);
});

test("a slot stands beside the other rows on a cell, and rows that do not reveal leave the view", () => {
	const cell = cells[4];
	const band = new Box(["the band"]);
	const other = new Box(["the editor"]);
	const bandHandle = attach.attachBelow(cell, band, { slot: "band", reveal: false });
	const otherHandle = attach.attachBelow(cell, other);
	closeAll.push(bandHandle, otherHandle);
	frame();
	assert.equal(topOf(band), topOf(other) + 1, "rows without a slot come first");
	const listed = () => attach.attachments().filter((each) => each.cell === cell).map(({ component, slot }) => [component, slot]);
	assert.deepEqual(listed(), [[band, "band"], [other, undefined]]);
	const next = new Box(["the next band"]);
	const nextHandle = attach.attachBelow(cell, next, { slot: "band", reveal: false });
	closeAll.push(nextHandle);
	frame();
	assert.equal(topOf(band), undefined, "the same slot replaces");
	assert.ok(topOf(other) !== undefined, "and leaves the other rows");
	nextHandle.close();
	otherHandle.close();
	assert.deepEqual(listed(), [], "closed rows are not listed");
	view().scrollTo(0, { disableFollow: true });
	frame();
	const far = attach.attachBelow(cells[5], band, { slot: "band", reveal: false });
	closeAll.push(far);
	frame();
	assert.equal(view().scrollTop, 0, "the view stays");
	far.close();
	frame();
});

test("an attachment ends when its cell leaves the transcript", () => {
	const cell = new agent.UserMessageComponent("temporary message");
	chat.addChild(cell);
	tui.requestRender(true);
	frame();
	const component = new Box(["temporary rows"]);
	const handle = attach.attachBelow(cell, component);
	closeAll.push(handle);
	tui.requestRender();
	frame();
	assert.ok(topOf(component) !== undefined);
	chat.removeChild(cell);
	tui.requestRender(true);
	frame();
	assert.equal(topOf(component), undefined, "the rows are gone with the cell");
	assert.equal(attachmentOf(cell), undefined, "the attachment ended");
	handle.close();
	frame();
	assert.equal(topOf(component), undefined, "closing the ended handle does nothing");
});

test("the scroll view keeps attached rows in view while they grow", () => {
	const cell = cells[0];
	const current = view();
	current.scrollTo(0, { disableFollow: true });
	tui.requestRender();
	frame();
	const component = new Box(["visible 0", "visible 1"]);
	const handle = attach.attachBelow(cell, component);
	closeAll.push(handle);
	tui.requestRender();
	frame();
	const before = modes.contentSpan(component);
	assert.ok(before.top >= current.scrollTop && before.top + before.height <= current.scrollTop + current.viewportHeight);
	component.rows = Array.from({ length: current.viewportHeight + 4 }, (_, i) => "growing " + i);
	tui.requestRender();
	terminal.out.length = 0;
	frame();
	assert.equal(terminal.out.length, 1, "growing rows writes one frame, at the settled scroll position");
	const span = modes.contentSpan(component);
	const v = modes.viewport();
	assert.equal(v.top, current.scrollTop);
	assert.ok(span.top + span.height <= v.top + v.height, "the last grown row is in view");
	assert.ok(span.top + span.height > v.top, "the rows are not scrolled off above");
	const rows = screenText();
	const last = "growing " + (component.rows.length - 1);
	assert.ok(rows.some((line) => line.includes(last)), "the last row is drawn");
	handle.close();
	tui.requestRender();
	frame();
});

test("rows attached at the end from a scrolled-up view follow the end, open and closed", () => {
	const current = view();
	const atEnd = () => current.scrollTop === current.contentHeight - current.viewportHeight;
	const added = [];
	const stream = (text) => {
		const cell = new agent.UserMessageComponent(text);
		added.push(cell);
		chat.addChild(cell);
		frame();
	};
	current.scrollTo(0, { disableFollow: true });
	frame();
	const handle = attach.attachBelow(chat, new Box(["", "edit"]));
	closeAll.push(handle);
	frame();
	assert.ok(current.isFollowingEnd && atEnd(), "opening at the end follows it");
	stream("streamed while open\nx\ny");
	assert.ok(current.isFollowingEnd && atEnd(), "output while the rows are open stays in view");
	handle.close();
	frame();
	stream("streamed after close\nx\ny\nz");
	assert.ok(current.isFollowingEnd && atEnd(), "output after the rows close stays in view");
	for (const cell of added) chat.removeChild(cell);
	frame();
});

test("attach draws below a thinking block wrapped in a MouseRegion", () => {
	const reply = new agent.AssistantMessageComponent(
		{ role: "assistant", content: [{ type: "thinking", thinking: "pondering it" }, { type: "text", text: "the answer" }], stopReason: "stop" },
		false,
		agent.getMarkdownTheme(),
	);
	chat.addChild(reply);
	tui.requestRender(true);
	frame();
	const [thinking, answer] = modes.focusables().slice(-2);
	const component = new Box(["below thinking"]);
	const handle = attach.attachBelow(thinking, component);
	closeAll.push(handle);
	try {
		tui.requestRender();
		frame();
		const thinkingSpan = modes.contentSpan(thinking);
		const span = modes.contentSpan(component);
		assert.ok(span, "the attachment drew rows under the wrapped thinking block");
		assert.equal(span.top, thinkingSpan.top + thinkingSpan.height, "the rows follow the block's last row");
		assert.equal(component.widths.at(-1), COLUMNS, "rendered at the transcript's width");
		assert.ok(topOf(answer) >= span.top + span.height, "the next block moved below the attachment");
		const rows = screenText();
		const at = span.top - modes.viewport().top;
		assert.match(rows[at], /below thinking/);
		assert.ok(attachmentOf(thinking), "the attachment stays live");
	} finally {
		handle.close();
		chat.removeChild(reply);
		tui.requestRender(true);
		frame();
	}
});

test("an unchanged attachment keeps the container's wrapped record", () => {
	const component = new Box(["stable row"]);
	const handle = attach.attachBelow(cells[2], component);
	closeAll.push(handle);
	tui.requestRender();
	frame();
	const first = chat.childLines;
	assert.ok(first, "the chat has a wrapped record");
	tui.requestRender();
	frame();
	assert.equal(chat.childLines, first, "two frames with no change return the same record");
	handle.close();
	tui.requestRender();
	frame();
});

test("moving the cursor to a cell with attached rows shows those rows", () => {
	const cell = cells[4];
	const component = new Box(["moved 0", "moved 1", "moved 2", "moved 3"]);
	const handle = attach.attachBelow(cell, component);
	closeAll.push(handle);
	tui.requestRender();
	frame();
	const current = view();
	current.scrollTo(0, { disableFollow: true });
	tui.requestRender();
	frame();
	assert.ok(!screenText().some((line) => line.includes("moved 0")), "the rows are off screen");
	modes.setPath([cell]);
	tui.requestRender();
	frame();
	const rows = screenText();
	for (const line of component.rows) assert.ok(rows.some((row) => row.includes(line)), line + " is in view");
	handle.close();
	tui.requestRender();
	frame();
});

test("moving the cursor to a cell shows rows in a slot, and leaves rows that do not reveal", () => {
	for (const reveal of [true, false]) {
		for (const slot of ["b", undefined]) {
			const component = new Box(["row 0", "row 1", "row 2", "row 3"]);
			const handle = attach.attachBelow(cells[4], component, { slot, reveal });
			closeAll.push(handle);
			frame();
			modes.setPath([cells[0]]);
			view().scrollTo(0, { disableFollow: true });
			frame();
			modes.setPath([cells[4]]);
			frame();
			assert.equal(screenText().some((row) => row.includes("row 3")), reveal, `slot ${slot}, reveal ${reveal}`);
			handle.close();
			frame();
		}
	}
});

test("attaching to a slot again keeps the order of the slots", () => {
	const b = new Box(["slot b"]);
	closeAll.push(attach.attachBelow(cells[4], new Box(["slot a"]), { slot: "a" }), attach.attachBelow(cells[4], b, { slot: "b" }));
	const a = new Box(["slot a again"]);
	closeAll.push(attach.attachBelow(cells[4], a, { slot: "a" }));
	frame();
	assert.equal(topOf(b), topOf(a) + 1);
	for (const handle of closeAll) handle.close();
	frame();
});

test("a CURSOR_MARKER in the attached rows places the hardware cursor there", () => {
	const cell = cells[4];
	const marked = "  abc" + piTui.CURSOR_MARKER + "def";
	const component = {
		render(width) {
			return ["editor first row".padEnd(width), marked.padEnd(width)];
		},
		invalidate() {},
	};
	const handle = attach.attachBelow(cell, component);
	closeAll.push(handle);
	tui.requestRender();
	terminal.out.length = 0;
	frame();
	const span = modes.contentSpan(component);
	const v = modes.viewport();
	assert.ok(span, "the marked component is laid out");
	const screenRow = span.top + 1 - v.top;
	assert.equal(piTui.stripTerminalSequences(frame()[screenRow]).trimEnd(), "  abcdef");
	const output = terminal.out.at(-1) ?? "";
	const moves = [...output.matchAll(/\x1b\[(\d+);(\d+)H/g)];
	const last = moves.at(-1);
	assert.ok(last, "the frame moved the hardware cursor");
	assert.equal(Number(last[1]), screenRow + 1, "the cursor row is the marker's row");
	assert.equal(Number(last[2]), 6, "the cursor column is the marker's column");
	assert.ok(!output.includes(piTui.CURSOR_MARKER), "the marker does not reach the terminal");
	handle.close();
	tui.requestRender();
	frame();
});

test("attachments on different cells coexist and close independently", () => {
	const first = new Box(["first cell rows"]);
	const second = new Box(["second cell rows"]);
	const firstHandle = attach.attachBelow(cells[1], first);
	const secondHandle = attach.attachBelow(cells[3], second);
	closeAll.push(firstHandle, secondHandle);
	tui.requestRender();
	frame();
	assert.ok(topOf(first) !== undefined, "the first cell has its rows");
	assert.ok(topOf(second) !== undefined, "the second cell has its rows");
	firstHandle.close();
	tui.requestRender();
	frame();
	assert.equal(topOf(first), undefined, "the first attachment is gone");
	assert.ok(topOf(second) !== undefined, "the second attachment stays");
	secondHandle.close();
	tui.requestRender();
	frame();
	assert.equal(topOf(second), undefined);
});

check("outside fullscreen attachBelow does nothing and its close does nothing", () => {
	for (const handle of closeAll) handle.close();
	handlers.get("session_shutdown")({}, ctx);
	const component = new Box(["outside rows"]);
	const handle = attach.attachBelow(cells[0], component);
	handle.close();
	frame();
	assert.ok(!screenText().some((line) => line.includes("outside rows")));
	assert.equal(attachmentOf(cells[0]), undefined);
});

finish("neo-pi attach");

