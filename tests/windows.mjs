/**
 * neo-pi's buffers and windows, against a real `TuiAltScreen` over a fake terminal: splits in
 * every direction, nested splits, resizing, closing a window while its buffer stays, deleting a
 * buffer, the last window, replacing the session buffer in its window, `ctrl+w` movement, the
 * current context following the current window, the error outside fullscreen, and leaving it.
 *
 * Leaving fullscreen, a root on another renderer, a window that fails to open, and a reload each
 * have a check of their own, and so does a second renderer-start listener.
 *
 * The tree is laid out by pi's own layout engine, so a window's size is read from the painted
 * frame: a buffer draws one character per column, and its count is the window's width.
 */

import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createReporter, jiti, loadExtension, PI, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
// Load a theme before pointing pi at an empty agent dir, where no custom theme exists.
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/neo-pi-windows-`);

const { check: test, checkAsync: testAsync, finish } = createReporter();
const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
const { neo } = await jiti.import(new URL("../src/api/neo.ts", import.meta.url).pathname);
// Not exported from the package yet: load the modules by path, as an extension would by name.
const windowApi = await jiti.import(new URL("../src/windows/windows.ts", import.meta.url).pathname);
const bufferApi = await jiti.import(new URL("../src/windows/buffers.ts", import.meta.url).pathname);
const { registry } = await jiti.import(new URL("../src/core/registry.ts", import.meta.url).pathname);
const { surfaces } = await jiti.import(new URL("../src/host/surfaces.ts", import.meta.url).pathname);
const layoutApi = await jiti.import(new URL("../src/windows/layout.ts", import.meta.url).pathname);
const mountApi = await jiti.import(new URL("../src/windows/mount.ts", import.meta.url).pathname);
const rendererStart = await jiti.import(new URL("../src/host/renderer.ts", import.meta.url).pathname);
const glassApi = await jiti.import(new URL("../src/ui/glass.ts", import.meta.url).pathname);
const logApi = await jiti.import(new URL("../src/log/index.ts", import.meta.url).pathname);
const stripModule = await jiti.import(new URL("../src/ui/action-strip.ts", import.meta.url).pathname);
const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);
/** A second copy of the extension, for the `/reload` check: pi re-evaluates every module. */
const reloadFactory = await loadExtension("src/extension/index.ts");
const reloadHandlers = new Map();

const COLUMNS = 60;
const ROWS = 14;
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
const tui = new piTui.TuiAltScreen(terminal);
tui.altScreenActive = true;

const chat = new piTui.Container();
const cells = [];
for (let i = 0; i < 3; i++) {
	const cell = new agent.UserMessageComponent(`message ${i}`);
	cells.push(cell);
	chat.addChild(cell);
	chat.addChild(new piTui.Spacer(1));
}
const doc = new piTui.Container();
doc.addChild(chat);
const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
/** The keys pi's main editor receives once neo-pi's listener lets them through. */
const typed = [];
/** pi's main editor, as far as the host is concerned: an action handler map and layout rows. */
const editor = {
	actionHandlers: new Map(),
	layoutText: () => [{ text: "prompt", hasCursor: true }],
	isShowingAutocomplete: () => false,
	render: () => ["prompt"],
	handleInput: (data) => typed.push(data),
	invalidate() {},
};
/** pi's dock slots: queued messages, the status line, widgets above, the prompt, widgets below, the footer. */
const pendingSlot = new piTui.Container();
const statusSlot = new piTui.Container();
const widgetsAboveSlot = new piTui.Container();
const widgetsBelowSlot = new piTui.Container();
const footerSlot = new piTui.Container();
/** The container pi's prompt sits in: a dialog takes its place, and the prompt comes back after. */
const editorSlot = new piTui.Container();
editorSlot.addChild(editor);
/**
 * pi's input dock (chat-viewport.js): what pi draws above the prompt, the prompt, and what it
 * draws below. The slots pi leaves empty when nothing is pending render no rows.
 */
const dock = new piTui.VStack([
	{ component: pendingSlot, shrink: 1, minSize: 0 },
	{ component: statusSlot, shrink: 1, minSize: 0 },
	{ component: widgetsAboveSlot, shrink: 1, minSize: 0 },
	{ component: editorSlot, shrink: 1, minSize: 1 },
	{ component: widgetsBelowSlot, shrink: 1, minSize: 0 },
	{ component: footerSlot, shrink: 1, minSize: 0 },
]);
/** pi's fullscreen root (chat-viewport.js): the transcript above, the dock below. */
const root = new piTui.VStack([
	{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
	{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
]);

let listener;
const notes = [];
const ctx = {
	mode: "tui",
	hasUI: true,
	ui: {
		theme,
		setStatus() {},
		setWidget: (_key, value) => typeof value === "function" && value(tui, {}),
		notify: (message) => notes.push(message),
		editor: async () => {},
		onTerminalInput: (fn) => {
			listener = fn;
			return () => (listener = undefined);
		},
	},
};
const handlers = new Map();
const factory = await loadExtension("src/extension/index.ts");
factory({ on: (name, fn) => handlers.set(name, fn), registerCommand() {}, registerEntryRenderer() {}, appendEntry() {} });
// After the factory installed the layout patch, as pi does when it mounts the TUI.
tui.setLayoutRoot(root);
tui.setFocus(editor);
await handlers.get("session_start")({}, ctx);

api.registerContext({ id: "tree", modes: { normal: true }, defaultMode: "normal" });
api.registerContext({ id: "side", modes: { normal: true }, defaultMode: "normal" });
api.registerContext({ id: "bar", modes: { normal: true }, defaultMode: "normal" });
const modes = api.getModes();

/** A buffer's context reaches the prompt only when its owner binds `focus.input` there. */
const promptFromTree = () =>
	api.setLayer({ source: "test.tree-prompt", priority: api.EXTENSION_PRIORITY, bindings: { "tree:normal": { i: "focus.input" } } });

/** Two passes: a pane learns its height from the previous layout pass, then draws at it. */
const frame = () => {
	tui.doRender();
	tui.doRender();
	return tui.previousScreen;
};
const press = (data) => {
	listener(data);
	return frame();
};
const ctrlW = (key) => {
	listener("\x17");
	return press(key);
};
const screen = () => frame().join("\n");
/** A row without the styling and hyperlink resets pi's compositor adds around it. */
const plain = (line) => line.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\]8;;\x07/g, "");
/** `openWin`, then the frame pi would paint before the next key arrives. */
const open = (buf, enter, config) => {
	const win = api.openWin(buf, enter, config);
	frame();
	return win;
};
const rowsWith = (ch) => frame().flatMap((line, row) => (line.includes(ch) ? [row] : []));
/** Each visible cell of a rendered row, with the escape sequence in front of it. */
function cellsOf(line) {
	const cells = [];
	let fg = "";
	for (const part of line.split(/(\x1b\[[0-9;]*m)/)) {
		if (part.startsWith("\x1b[")) {
			fg = part === "\x1b[0m" ? "" : part;
			continue;
		}
		for (const character of part.replace(/\x1b\]8;;\x07/g, "")) cells.push({ character, fg });
	}
	return cells;
}
/** The component pi's own mouse routing hands a press at a screen cell, if any. */
const clickAt = (x, y) => {
	const press = { type: "press", button: "left", x: 0, y: 0, screenX: x, screenY: y, width: 0, height: 0, shift: false, alt: false, ctrl: false };
	return tui.dispatchMouseToLayout(press)?.target.component;
};
/** How wide a window is: the most cells of its character on one row. */
const count = (ch) => Math.max(0, ...frame().map((line) => line.split(ch).length - 1));
/** A buffer that fills every row of its window with one character, so the frame shows its size. */
const solid = (context, ch) =>
	api.createBuf({ context, render: (width, height) => Array.from({ length: height }, () => ch.repeat(width)) });

/** The key neo-pi keeps its window state under on `globalThis`. */
const STATE_KEY = Symbol.for("pi.neo-pi.windows.v3");
/** neo-pi's own state, on `globalThis`: every open window, mounted or not. */
const winState = () => globalThis[STATE_KEY];
/** Where a window landed on the last painted frame. */
const rectOf = (win) => winState().mount.rects.get(win.view);
/** How many rows a window took on the last painted frame: 0 for one the frame gave no box. */
const heightOf = (win) => rectOf(win)?.height ?? 0;
/** The built-in buffers of pi's dock, top to bottom: what pi draws above the prompt, the prompt, and below. */
const dockBufs = () => [api.statusBuf(), api.promptBuf(), api.footerBuf()];
/** Whether a window shows one of the dock's buffers. */
const isDock = (win) => dockBufs().includes(win.buf);
/** The windows that are not the dock's, in layout order. */
const ownWins = () => api.listWins().filter((win) => !isDock(win));
const ownIds = () => ownWins().map((win) => win.id);
/** The window that shows `buf`, if any. */
const winOn = (buf) => api.listWins().find((win) => win.buf === buf);
/** The root neo-pi hands pi: the tree's own stack. */
const treeRoot = () => winState().tree.stack;
/** The float windows open now, in the order they were opened. */
const floatWins = () => winState().floats.map((entry) => entry.win);
/** The float entry of `win`, or undefined for a tree window. */
const floatEntry = (win) => winState().floats.find((entry) => entry.win === win);
/** Where a float drew on the last frame: its overlay's bounds, which are not a box of the layout. */
const floatRect = (win) => windowApi.rectOf(win);
/** The windows of the tree, in layout order: every window listWins names but the floats. */
const treeWins = () => api.listWins().filter((win) => !floatWins().includes(win));

/** Back to one mounted window and no buffers from an earlier check. */
function reset() {
	api.setCurrentWin(api.listWins()[0] ?? api.sessionBuf());
	tui.setLayoutRoot(undefined);
	delete globalThis[STATE_KEY];
	tui.setLayoutRoot(root);
	tui.setFocus(editor);
	// The dock as pi starts it: every slot empty, and the prompt in the one a dialog may take.
	for (const slot of [pendingSlot, statusSlot, widgetsAboveSlot, widgetsBelowSlot, footerSlot]) slot.clear();
	editorSlot.clear();
	editorSlot.addChild(editor);
}

test("the session log is window 1, in the built-in session buffer, and pi's root is the tree", () => {
	assert.ok(tui.layoutRoot !== root, "pi's own root is still the one pi draws");
	assert.equal(tui.layoutRoot, treeRoot(), "pi's root is not the tree's own stack");
	const [win] = api.listWins();
	assert.equal(api.listWins().length, 4, "the tree is not the session window and the three dock windows");
	assert.equal(win.id, 1);
	assert.equal(win.buf, api.sessionBuf());
	assert.equal(api.sessionBuf().id, 1);
	assert.equal(api.getCurrentWin().id, 1);
	assert.equal(modes.current().context, "session");
	assert.match(screen(), /message 0/);
	assert.ok(frame().at(-1).includes("prompt"), "the prompt is not the last row");
});

test("a split to the right shares the window area: same rows, half the columns", () => {
	const tree = solid("tree", "T");
	const win = open(tree, true, { split: "right" });
	assert.equal(ownWins().length, 2);
	assert.equal(api.getCurrentWin(), win);
	assert.equal(modes.current().context, "tree", "the buffer's context did not take over");
	assert.ok(tui.layoutRoot !== root, "the root was not wrapped around the tree");
	assert.match(screen(), /message 0/, "the session log left the left half");
	// The separator takes a column of the window area, so the window beside it has the rest.
	assert.equal(count("T"), COLUMNS / 2 - 1, "the new window is not the rest of the split");
	assert.deepEqual(rowsWith("T")[0], 0, "the new window does not start at the top");
	assert.ok(frame().at(-1).includes("prompt"), "the prompt is not the last row");
	const left = frame().map((line) => plain(line).slice(0, COLUMNS / 2)).join("\n");
	assert.ok(!left.includes("T"), "the new window spills into the left half");
});

test("a row wider than its window is cut at the window's edge, whatever the buffer returns", () => {
	reset();
	// A buffer that ignores the width it is given, as a buffer of its own content may.
	const overwide = api.createBuf({ context: "tree", render: () => Array.from({ length: ROWS }, () => "W".repeat(COLUMNS + 20)) });
	const win = open(overwide, true, { split: "left" });
	frame();
	// Its width is the left half less the separator's column, when separators are on.
	const width = rectOf(win).width;
	assert.ok(width > 0 && width <= COLUMNS / 2, "the wide window is not the left half");
	const rows = win.pane.render(width);
	assert.deepEqual(
		[...new Set(rows.map((line) => piTui.visibleWidth(line)))],
		[width],
		"the pane returned a row wider than its window",
	);
	// The log beside it keeps its own columns: no cell of the wide row is drawn there.
	const beside = frame().map((line) => plain(line).slice(width)).join("\n");
	assert.match(beside, /message 2/, "the session log left its columns");
	assert.ok(!beside.includes("W"), "the wide buffer drew into the window beside it");
});

test("a row that would move the cursor is drawn as spaces, so it cannot reach the next window", () => {
	reset();
	const moving = api.createBuf({ context: "tree", render: (_width, height) => Array.from({ length: height }, () => `${"x".repeat(10)}\r${"y".repeat(10)}`) });
	const win = open(moving, true, { split: "below", size: 4 });
	frame();
	const rows = win.pane.render(rectOf(win).width);
	assert.ok(
		!rows.some((line) => line.includes("\r")),
		"the pane returned a carriage return, which a terminal obeys",
	);
	const drawn = frame().map(plain);
	assert.ok(!drawn.some((line) => line.includes("\r")), "a carriage return reached the frame");
	const row = drawn.find((line) => line.includes("x"));
	assert.equal(row?.slice(10, 11), " ", "the carriage return was not drawn as a space");
});

test("a split below takes its own rows; above, left and right land on their side", () => {
	reset();
	const below = open(solid("tree", "B"), false, { split: "below", size: 4 });
	assert.equal(ownWins().length, 2);
	assert.equal(api.getCurrentWin().id, 1, "enter: false still made the window current");
	assert.ok(below.id > 1, "the new window took the session window's id");
	assert.deepEqual(rowsWith("B"), [ROWS - 5, ROWS - 4, ROWS - 3, ROWS - 2], "not the last four rows above the prompt");
	assert.match(screen(), /message 2/, "the session log left the top");

	reset();
	open(solid("tree", "A"), true, { split: "above", size: 3 });
	assert.deepEqual(rowsWith("A"), [0, 1, 2], "an above split is not at the top");

	reset();
	open(solid("tree", "L"), true, { split: "left" });
	assert.ok(plain(frame()[0]).startsWith("L".repeat(COLUMNS / 2 - 1) + "│"), "a left split is not on the left");
	assert.equal(count("L"), COLUMNS / 2 - 1);

	reset();
	frame(); // a percentage takes its share of a painted window
	open(solid("tree", "P"), true, { split: "right", size: "25%" });
	assert.equal(count("P"), COLUMNS / 4, "a percentage size did not take its share of the window");
});

test("splits nest: the second window splits along the other axis inside its own place", () => {
	reset();
	open(solid("tree", "T"), true, { split: "right" });
	const low = open(solid("side", "B"), true, { split: "below" });
	assert.equal(ownWins().length, 3);
	assert.equal(api.getCurrentWin(), low);
	const t = rowsWith("T");
	const b = rowsWith("B");
	assert.ok(t.length > 0 && b.length > 0, "a nested window is missing");
	assert.ok(Math.min(...b) > Math.max(...t), "the nested split is not below the right window");
	assert.equal(count("T"), COLUMNS / 2, "the nested split changed the outer width");
	assert.equal(count("B"), COLUMNS / 2, "the nested split changed the outer width");
});

test("two windows side by side are separated by a column of │, one cell of the area", () => {
	reset();
	const win = open(solid("tree", "T"), true, { split: "right" });
	frame();
	const rect = rectOf(win);
	const column = rect.x - 1;
	assert.equal(column, rectOf(api.listWins()[0]).x + rectOf(api.listWins()[0]).width, "the separator is not where the two windows meet");
	const between = frame().slice(rect.y, rect.y + rect.height).map(plain);
	assert.deepEqual(
		between.map((row) => row[column]),
		Array.from({ length: rect.height }, () => "│"),
		"the column between the windows is not one │ from top to bottom:\n" + between.join("\n"),
	);
	assert.equal(rect.width + 1 + rectOf(api.listWins()[0]).width, COLUMNS, "the windows and the separator do not fill the area");
	assert.equal(rect.height, ROWS - 1, "the separator changed the height of the windows");
});

test("a vertical separator runs through the blank row under the transcript, and goes with its window", () => {
	reset();
	widgetsAboveSlot.addChild(new piTui.Spacer(1));
	const win = open(solid("tree", "T"), true, { split: "right" });
	const under = () => {
		tui.requestRender();
		frame();
		tui.requestRender();
		const rect = rectOf(api.listWins()[0]);
		return plain(frame()[rect.y + rect.height]);
	};
	assert.equal(under().indexOf("│"), rectOf(win).x - 1, "the line stops above the blank row");
	statusSlot.addChild(new piTui.Text("Working", 0, 0));
	assert.ok(!under().includes("│"), "the line runs through a row with text");
	statusSlot.clear();
	api.winClose(win);
	assert.equal(under().trim(), "", "the line stays after its window closed");
	widgetsAboveSlot.clear();
	frame();
});

test("a frame that changes the height of a window draws its buffer, and the separators, at the new one", () => {
	reset();
	widgetsAboveSlot.addChild(new piTui.Spacer(1));
	// The rows say the height they were drawn for.
	const win = open(api.createBuf({ context: "tree", render: (width, height) => Array.from({ length: height }, () => String(height).padEnd(width)) }), true, { split: "right" });
	frame();
	const check = (when) => {
		// One pass: `frame` makes two, and the second would hide a late one.
		tui.requestRender();
		tui.doRender();
		const rows = tui.previousScreen.map(plain);
		const rect = rectOf(win);
		const drawn = rows.slice(rect.y, rect.y + rect.height);
		assert.deepEqual(drawn.map((row) => row.slice(rect.x).trim()), drawn.map(() => String(rect.height)), `${when}, the buffer drew at another height`);
		assert.ok(drawn.every((row) => row[rect.x - 1] === "│"), `${when}, the separator has another height`);
		return { height: rect.height, under: rows[rect.y + rect.height] };
	};
	const before = check("at rest");
	assert.equal(before.under.trim(), "│");
	widgetsAboveSlot.addChild(new piTui.Text("Working\non it", 0, 0));
	assert.equal(check("with two rows less").height, before.height - 2);
	widgetsAboveSlot.children.pop();
	assert.deepEqual(check("with two rows more"), before);
	widgetsAboveSlot.clear();
	api.winClose(win);
	frame();
});

test("separator: false opens a window with no line beside it, and its size is all its own", () => {
	reset();
	for (const [split, side] of [["right", "width"], ["below", "height"], ["left", "width"]]) {
		const log = api.listWins()[0];
		frame();
		const before = rectOf(log)[side];
		const win = open(solid("tree", "T"), false, { split, size: 3, separator: false });
		assert.equal(rectOf(win)[side], 3, split);
		assert.equal(rectOf(log)[side], before - 3, `${split}: the log gave up more than the window took`);
		assert.ok(!/[│─]/.test(frame().map(plain).join("")), `${split}: a line is drawn`);
		api.winClose(win);
	}
	assert.throws(() => api.openWin(solid("tree", "T"), false, { split: "right", separator: "no" }), /separator is true or false/);
});

test("a window beside an image keeps the row that holds the image's sequence", () => {
	reset();
	const image = "\x1b_Ga=T,f=100,q=2,C=1,c=4,r=2,i=77;QUJD\x1b\\";
	const cell = { render: () => [`▌ ${image}`, ""], invalidate() {} };
	const content = transcript.child;
	content.addChild(cell);
	const win = open(solid("tree", "T"), false, { split: "right" });
	try {
		tui.requestRender();
		const row = frame().find((line) => line.includes("\x1b_G"));
		assert.ok(row, "the image is not on the screen");
		const x = rectOf(win).x;
		assert.equal(plain(piTui.sliceByColumn(row, x, COLUMNS - x, true)), "T".repeat(rectOf(win).width));
		assert.equal(plain(piTui.sliceByColumn(row, x - 1, 1, true)), "│");
		assert.equal(piTui.visibleWidth(row), COLUMNS);
	} finally {
		content.removeChild(cell);
		api.winClose(win);
		frame();
	}
});

test("a glass float beside an image draws on the image's row, on the cell's own background", () => {
	reset();
	const image = "\x1b_Ga=T,f=100,q=2,C=1,c=4,r=2,i=78;QUJD\x1b\\";
	const cell = { render: (width) => [`\x1b[48;2;1;2;3m▌ ${image}${" ".repeat(width - 2)}\x1b[0m`, ""], invalidate() {} };
	const content = transcript.child;
	content.addChild(cell);
	const buf = api.createBuf({ context: "tree", render: (_width, height) => Array.from({ length: height }, () => glassApi.glass("┃")) });
	const win = api.openWin(buf, false, { float: { row: 0, col: COLUMNS - 1, width: 1, height: ROWS, glass: true } });
	try {
		tui.requestRender();
		const row = frame().find((line) => line.includes("\x1b_G"));
		assert.ok(row?.includes(image), "the image is gone");
		const last = piTui.sliceByColumn(row, COLUMNS - 1, 1, true);
		assert.equal(plain(last), "┃");
		assert.match(last, /48;2;1;2;3/);
		assert.equal(piTui.visibleWidth(row), COLUMNS);
	} finally {
		content.removeChild(cell);
		api.winClose(win);
		frame();
	}
});

test("a window opened below with a size keeps it when it is reopened or the terminal grows", () => {
	reset();
	const buf = solid("tree", "T");
	const small = open(buf, false, { split: "below", size: 3 });
	assert.equal(heightOf(small), 3);
	// In one turn: the log's rows are still those beside the small window.
	api.winClose(small);
	const win = open(buf, false, { split: "below", size: 5 });
	assert.equal(heightOf(win), 5, "after a reopen");
	terminal.rows = ROWS + 6;
	try {
		tui.requestRender(true);
		frame();
		assert.equal(heightOf(win), 5, "in a taller terminal");
	} finally {
		terminal.rows = ROWS;
		tui.requestRender(true);
		api.winClose(win);
		frame();
	}
});

test("two windows stacked are separated by a row of ─, one cell of the area", () => {
	reset();
	const win = open(solid("tree", "B"), true, { split: "below", size: 4 });
	frame();
	const rect = rectOf(win);
	const row = rect.y - 1;
	assert.equal(plain(frame()[row]), "─".repeat(COLUMNS), "the row between the windows is not one ─ across the area");
	assert.equal(rect.height, 4, "the separator took a row from the window that named its size");
	const above = rectOf(api.listWins()[0]);
	assert.equal(above.y + above.height + 1, rect.y, "the separator is not between the two windows");
});

test("a vertical separator joins the horizontal ones it meets with ├, ┤ and ┼", () => {
	reset();
	frame();
	const tree = solid("tree", "T");
	const aside = solid("side", "S");
	const layout = layoutApi.openLayout({
		dir: "row",
		children: [
			{ dir: "col", children: [{ buf: tree, size: 4 }, { buf: aside }] },
			{ dir: "col", children: [{ buf: aside, size: 5 }, { buf: tree }] },
			{ dir: "col", children: [{ buf: tree, size: 5 }, { buf: aside }] },
		],
	});
	frame();
	const rows = frame().map(plain);
	assert.equal(rows[0][19], "│", "the outer separators are not where the columns meet:\n" + rows.join("\n"));
	assert.equal(rows[0][39], "│", "the outer separators are not where the columns meet:\n" + rows.join("\n"));
	// The first column's own separator ends on the left of the first, the other two on its right.
	assert.equal(rows[4][19], "┤", "a separator ending on the vertical one's left is not ┤");
	assert.equal(rows[5][19], "├", "a separator ending on the vertical one's right is not ├");
	assert.equal(rows[5][39], "┼", "separators meeting from both sides are not ┼");
	layout.close();
});

test("a horizontal separator joins the vertical ones it meets with ┬ and ┴", () => {
	reset();
	frame();
	const tree = solid("tree", "T");
	const above = layoutApi.openLayout({
		dir: "col",
		children: [{ dir: "row", children: [{ buf: tree, size: 20 }, { buf: solid("side", "S") }] }, { buf: tree, size: 4 }],
	});
	frame();
	const row = frame().map(plain);
	assert.equal(row[7][20], "│", "the vertical separator does not reach the row above the other's:\n" + row.join("\n"));
	assert.equal(row[8][20], "┴", "a vertical separator ending above the horizontal one is not ┴");
	above.close();
	frame();
	const below = layoutApi.openLayout({
		dir: "col",
		children: [{ buf: tree, size: 4 }, { dir: "row", children: [{ buf: solid("side", "S"), size: 20 }, { buf: tree }] }],
	});
	frame();
	const next = frame().map(plain);
	assert.equal(next[4][20], "┬", "a vertical separator starting under the horizontal one is not ┬:\n" + next.join("\n"));
	assert.equal(next[5][20], "│");
	below.close();
});

test("the current window's edges take the accent colour, the other separators the muted one", () => {
	reset();
	const accent = theme.getFgAnsi("accent");
	const muted = theme.getFgAnsi("muted");
	const session = api.listWins()[0];
	const right = open(solid("tree", "A"), true, { split: "right", size: 20 });
	const middle = api.openWin(solid("side", "B"), true, { split: "right", win: session, size: 20 });
	frame();
	assert.deepEqual([rectOf(session).width, rectOf(middle).width, rectOf(right).width], [18, 20, 20], "the three windows do not share the row");
	const row = rectOf(middle).y + 1;
	const cells = cellsOf(frame()[row]);
	assert.equal(cells[18].character, "│", "the windows are not separated where they meet");
	assert.equal(cells[39].character, "│", "the windows are not separated where they meet");

	api.setCurrentWin(session);
	frame();
	const atSession = cellsOf(frame()[row]);
	assert.equal(atSession[18].fg, accent, "the separator at the current window's edge is not the accent colour");
	assert.equal(atSession[39].fg, muted, "a separator away from the current window is not muted");

	api.setCurrentWin(right);
	frame();
	const atRight = cellsOf(frame()[row]);
	assert.equal(atRight[18].fg, muted, "the separator the user left is not muted again");
	assert.equal(atRight[39].fg, accent, "the separator at the current window's edge is not the accent colour");
});

test("a layout turns separators off for itself, and the setting turns them off for every window", () => {
	reset();
	frame();
	assert.ok(!screen().includes("│"), "a single window drew a separator");
	const tree = solid("tree", "T");
	const aside = solid("side", "S");
	const layout = layoutApi.openLayout({ dir: "row", children: [{ buf: tree }, { buf: aside }] }, { separators: false });
	frame();
	assert.ok(!screen().includes("│"), "the layout drew separators it was told to leave out");
	assert.deepEqual(layout.wins().map((win) => rectOf(win).width), [COLUMNS / 2, COLUMNS / 2], "without separators the panes are not halves");
	layout.close();
	frame();

	const win = open(tree, true, { split: "right" });
	frame();
	assert.ok(screen().includes("│"), "a split drew no separator by default");
	assert.equal(rectOf(win).width, COLUMNS / 2 - 1, "the separator did not take a column of the area");
	windowApi.setWindowSeparators(false);
	frame();
	assert.ok(!screen().includes("│"), "the setting did not take the separators away");
	assert.equal(rectOf(win).width, COLUMNS / 2, "the window did not get the separator's column back");
	windowApi.setWindowSeparators(true);
	frame();
	assert.ok(screen().includes("│"), "the setting did not bring the separators back");
	assert.equal(rectOf(win).width, COLUMNS / 2 - 1, "the separator took no column back");
});

test("resizing and ctrl+w movement still land on the right window beside a separator", () => {
	reset();
	const win = open(solid("tree", "T"), true, { split: "right" });
	frame();
	const width = rectOf(win).width;
	ctrlW(">");
	assert.equal(rectOf(win).width, width + 1, "ctrl+w > did not widen the window by one cell");
	ctrlW("<");
	assert.equal(rectOf(win).width, width, "ctrl+w < did not narrow it back");
	ctrlW("h");
	assert.equal(api.getCurrentWin().id, 1, "ctrl+w h did not cross the separator to the window on the left");
	ctrlW("l");
	assert.equal(api.getCurrentWin(), win, "ctrl+w l did not come back across the separator");
	ctrlW("=");
	assert.equal(rectOf(win).width, COLUMNS / 2, "ctrl+w = did not even the two windows around the separator");
});

test("a mouse click on a separator reaches no window", () => {
	reset();
	const win = open(solid("tree", "T"), true, { split: "right" });
	frame();
	const rect = rectOf(win);
	const column = rect.x - 1;
	const row = rect.y + 1;
	assert.equal(plain(frame()[row])[column], "│", "the two windows do not meet at a separator");
	// pi dispatches a click to the deepest component of the frame that takes it: none of them is
	// a window's view, and the click is the separator's own.
	const views = new Set(api.listWins().map((one) => one.view));
	const pressed = clickAt(column, row);
	assert.ok(pressed !== undefined, "the click on the separator reached nothing at all");
	assert.ok(!views.has(pressed), "the click on the separator reached a window's view");
	const seen = [];
	const view = win.view;
	const real = view.handleMouse;
	view.handleMouse = function (event) {
		seen.push(event);
		return real?.call(this, event);
	};
	try {
		clickAt(column, row);
		assert.deepEqual(seen, [], "a click on the separator reached the window it borders");
		clickAt(rect.x + 1, row);
		assert.equal(seen.length, 1, "a click inside the window did not reach it");
	} finally {
		if (real === undefined) delete view.handleMouse;
		else view.handleMouse = real;
	}
});

test("resizing moves exactly the cells asked for, and = equalizes", () => {
	reset();
	open(solid("tree", "T"), true, { split: "right" });
	assert.equal(count("T"), 30);
	ctrlW(">");
	assert.equal(count("T"), 31, "ctrl+w > did not widen by one");
	ctrlW("<");
	assert.equal(count("T"), 30, "ctrl+w < did not narrow by one");
	ctrlW("=");
	assert.equal(count("T"), 30, "ctrl+w = changed an even split");

	reset();
	open(solid("tree", "B"), true, { split: "below", size: 4 });
	assert.equal(rowsWith("B").length, 4);
	ctrlW("+");
	assert.equal(rowsWith("B").length, 5, "ctrl+w + did not add a row");
	ctrlW("-");
	assert.equal(rowsWith("B").length, 4, "ctrl+w - did not take one away");
});

test("a terminal resize keeps a sized window's cells and moves the window that grows", () => {
	reset();
	frame();
	const win = open(solid("tree", "T"), true, { split: "left", size: 20 });
	assert.equal(count("T"), 20, "the named size did not hold");
	try {
		terminal.columns = COLUMNS - 20;
		frame();
		assert.equal(count("T"), 20, "the named size shrank with the terminal");
		assert.equal(rectOf(api.listWins()[1]).width, COLUMNS - 20 - 21, "the window beside it did not take the rest");
	} finally {
		terminal.columns = COLUMNS;
		frame();
	}
	assert.equal(count("T"), 20);
	api.setCurrentWin(api.listWins()[0]);
	assert.equal(api.listWins()[0], win, "the left window is not the first one");
});

test("a shorter terminal takes rows from the log, not from the dock's one-row windows, after ctrl+w =", () => {
	reset();
	const gap = new piTui.Spacer(1);
	widgetsAboveSlot.addChild(gap);
	try {
		tui.requestRender(true);
		frame();
		const status = winOn(api.statusBuf());
		assert.equal(heightOf(status), 1, "the status window did not draw the spacer");
		ctrlW("=");
		terminal.rows = ROWS - 5;
		tui.requestRender(true);
		frame();
		assert.equal(heightOf(status), 1, "the log kept rows the status window needed");
	} finally {
		terminal.rows = ROWS;
		widgetsAboveSlot.removeChild(gap);
		tui.requestRender(true);
		frame();
	}
});

test("closing a window leaves its buffer open", () => {
	reset();
	const tree = solid("tree", "T");
	open(tree, true, { split: "right" });
	ctrlW("c");
	assert.deepEqual(ownIds(), [1]);
	assert.equal(api.listWins().length, 4, "closing a window closed a dock window too");
	assert.equal(api.getCurrentWin().id, 1);
	assert.equal(modes.current().context, "session", "the context did not follow the surviving window");
	assert.ok(api.listBufs().includes(tree), "the buffer was deleted with its window");
	assert.match(screen(), /message 0/);
	assert.ok(!screen().includes("T"), "the window is still drawn");
	assert.equal(tui.layoutRoot, treeRoot(), "pi's root is not the tree's own stack");
});

test("deleting a buffer closes every window that showed it", () => {
	reset();
	const closed = [];
	const deleted = [];
	api.on("WinClosed", (win) => closed.push(win.id));
	api.on("BufDelete", (buf) => deleted.push(buf.id));
	const tree = solid("tree", "T");
	const one = open(tree, false, { split: "right" });
	const two = open(tree, false, { split: "below", win: one });
	api.bufDelete(tree);
	assert.deepEqual(closed, [one.id, two.id], "windows did not close in layout order");
	assert.deepEqual(deleted, [tree.id]);
	assert.deepEqual(ownIds(), [1]);
	assert.ok(!api.listBufs().includes(tree));
});

test("deleting the only window's buffer leaves it on the session log", () => {
	reset();
	// The dock windows close first, so the window left is the last one by any count.
	for (const buf of dockBufs()) assert.equal(api.winClose(winOn(buf)), true, `the window on buffer ${buf.id} did not close`);
	const tree = solid("tree", "T");
	const only = open(tree, true, { split: "right" });
	const session = api.listWins().find((win) => win.id === 1);
	api.winClose(session);
	assert.equal(api.listWins().length, 1, "closing one of two windows failed");
	assert.equal(api.getCurrentWin(), only);
	api.bufDelete(tree);
	assert.deepEqual(
		api.listWins().map((win) => win.id),
		[only.id],
		"the last window closed with its buffer",
	);
	assert.equal(only.buf, api.sessionBuf(), "the window does not show the session buffer");
	assert.match(screen(), /message 0/);
});

test("the last window refuses to close, and says so from the key", () => {
	reset();
	// The dock windows close like any window, and the session window is then the last one.
	for (const buf of dockBufs()) assert.equal(api.winClose(winOn(buf)), true, `the window on buffer ${buf.id} did not close`);
	assert.equal(api.listWins().length, 1);
	frame();
	assert.ok(tui.layoutRoot instanceof piTui.VStack && tui.layoutRoot !== root, "a tree of one window is not wrapped in a VStack of its own");
	assert.equal(api.winClose(api.getCurrentWin()), false);
	notes.length = 0;
	ctrlW("c");
	assert.equal(api.listWins().length, 1);
	assert.deepEqual(notes, ["neo-pi: the last window cannot close"]);
	assert.throws(() => api.bufDelete(api.sessionBuf()), /pi owns buffer 1, which cannot be deleted/);
	for (const buf of dockBufs()) assert.throws(() => api.bufDelete(buf), new RegExp(`pi owns buffer ${buf.id}, which cannot be deleted`), `built-in buffer ${buf.id} was deleted`);
	assert.ok(dockBufs().every((buf) => api.listBufs().includes(buf)), "a built-in buffer left the buffer list");
});

test("the session buffer can leave its window and come back", () => {
	reset();
	const tree = solid("tree", "T");
	const session = api.getCurrentWin();
	api.winSetBuf(session, tree);
	assert.equal(session.buf, tree);
	assert.ok(!screen().includes("message 0"), "the session log is still drawn");
	assert.equal(count("T"), COLUMNS, "the buffer does not fill the whole window");
	api.winSetBuf(session, api.sessionBuf());
	assert.equal(session.buf, api.sessionBuf());
	assert.match(screen(), /message 0/);
	assert.equal(tui.layoutRoot, treeRoot(), "pi's root is not the tree's own stack");

	const other = open(tree, true, { split: "right" });
	assert.throws(() => api.winSetBuf(other, api.sessionBuf()), /already shown in window 1/);
});

test("ctrl+w moves the current window by its place on screen, and cycles", () => {
	reset();
	const right = open(solid("tree", "T"), true, { split: "right" });
	ctrlW("h");
	assert.equal(api.getCurrentWin().id, 1);
	assert.equal(modes.current().context, "session");
	ctrlW("l");
	assert.equal(api.getCurrentWin(), right);
	assert.equal(modes.current().context, "tree");
	assert.equal(modes.current().mode, "normal", "the buffer's context did not bring its mode");

	const below = api.openWin(solid("side", "B"), true, { split: "below", win: right });
	ctrlW("k");
	assert.equal(api.getCurrentWin(), right, "ctrl+w k did not go up");
	ctrlW("j");
	assert.equal(api.getCurrentWin(), below, "ctrl+w j did not go down");
	// The next window in layout order is the status window, which is not focusable: the prompt's is next.
	ctrlW("w");
	assert.equal(api.getCurrentWin(), winOn(api.promptBuf()), "ctrl+w w did not cycle to the prompt window");
	// The prompt takes the keys in insert mode, so the cycle goes on from the footer by name.
	api.setCurrentWin(winOn(api.footerBuf()));
	ctrlW("w");
	assert.equal(api.getCurrentWin().id, 1, "ctrl+w w did not cycle to the first window");
});

test("the session window keeps pi's cell cursor and scrolling after a split", () => {
	reset();
	open(solid("tree", "T"), true, { split: "right" });
	ctrlW("h");
	assert.equal(modes.current().context, "session");
	assert.equal(tui.getPrimaryScrollView().child, doc, "pi's primary scroll view is not the transcript");
	tui.scrollBy(1); // pi's own scrolling, the one its viewport keys and the wheel use
	const first = modes.target();
	assert.ok(first instanceof agent.UserMessageComponent, "the cell cursor is not on a cell");
	press("k");
	assert.notEqual(modes.target(), first, "the cell cursor did not move after a split");
});

test("opening a window outside fullscreen fails with a clear error", () => {
	reset();
	const tree = solid("tree", "T");
	tui.setLayoutRoot(undefined);
	assert.throws(() => api.openWin(tree, true, { split: "right" }), /not in fullscreen mode/);
	assert.equal(api.listWins().length, 1, "windows survived leaving fullscreen");
});

test("leaving fullscreen closes every window but the session's, and keeps the buffers", () => {
	reset();
	const tree = solid("tree", "T");
	const right = open(tree, true, { split: "right" });
	const below = open(solid("side", "B"), true, { split: "below", win: right });
	const closed = [];
	api.on("WinClosed", (win) => closed.push(win));
	const dockWins = api.listWins().filter(isDock);
	tui.setLayoutRoot(undefined);
	assert.deepEqual(
		api.listWins().map((win) => win.id),
		[1],
		"a window outlived fullscreen",
	);
	assert.deepEqual(closed.filter((win) => !dockWins.includes(win)), [right, below], "the windows did not close in creation order");
	assert.ok(dockWins.every((win) => closed.includes(win)), "a dock window did not close with fullscreen");
	assert.equal(api.getCurrentWin().id, 1);
	assert.ok(api.listBufs().includes(tree), "the buffer was dropped with its window");
	assert.throws(() => api.winClose(right), new RegExp(`window ${right.id} is not open`), "a closed window handle still closed");

	// Back in fullscreen: pi mounts a new root with a new scroll view, and window 1 shows it.
	const again = new piTui.ScrollView(doc, { primary: true, follow: "end" });
	const nextRoot = new piTui.VStack([
		{ component: again, basis: 0, grow: 1, shrink: 1, minSize: 1 },
		{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
	]);
	tui.setLayoutRoot(nextRoot);
	assert.deepEqual(ownIds(), [1], "the session window is not window 1 any more");
	assert.deepEqual(api.listWins().map((win) => win.buf), [api.sessionBuf(), ...dockBufs()], "the mount did not bring fresh dock windows");
	assert.ok(dockWins.every((win) => !api.listWins().includes(win)), "a dock window of the last mount came back");
	assert.match(screen(), /message 0/);
	open(tree, true, { split: "below" });
	assert.equal(count("T"), COLUMNS, "the kept buffer does not fill a new window");
});

test("a window that fails to open leaves nothing behind", () => {
	reset();
	const tree = open(solid("tree", "T"), true, { split: "right" });
	const before = [...winState().wins.keys()];
	// pi has one transcript scroll view, so a second window on the session buffer cannot open.
	assert.throws(() => api.openWin(api.sessionBuf(), true, { split: "below" }), /already shown in window 1/);
	// One prompt, one status stack and one footer stack too: each built-in buffer has one window.
	for (const buf of dockBufs()) {
		assert.throws(() => api.openWin(buf, true, { split: "below" }), new RegExp(`already shown in window ${winOn(buf).id}`), `a second window opened on built-in buffer ${buf.id}`);
	}
	assert.deepEqual([...winState().wins.keys()], before, "the failed window stayed open");
	assert.deepEqual(ownIds(), [1, tree.id]);
	// The id the throw did not use goes to the next window that opens.
	assert.equal(api.openWin(solid("side", "B"), true, { split: "below" }).id, Math.max(...before) + 1);
});

test("leaving fullscreen after the session window closed closes the window that is left", () => {
	reset();
	const events = [];
	const stops = [
		api.on("WinEnter", (win) => events.push(`WinEnter ${win.id}`)),
		api.on("WinLeave", (win) => events.push(`WinLeave ${win.id}`)),
		api.on("WinClosed", (win) => events.push(`WinClosed ${win.id}`)),
		api.on("BufEnter", (buf) => events.push(`BufEnter ${buf.id}`)),
	];
	const tree = solid("tree", "T");
	const right = open(tree, true, { split: "right" });
	// The user gets rid of the session window: the last-window guard does not stand in the way.
	assert.equal(api.winClose(api.listWins().find((win) => win.id === 1)), true);
	assert.deepEqual(ownIds(), [right.id]);
	const dockIds = api.listWins().filter(isDock).map((win) => win.id);
	events.length = 0;

	tui.setLayoutRoot(undefined);

	const about = (event) => !dockIds.includes(Number(event.split(" ")[1])) || event.startsWith("BufEnter");
	assert.deepEqual(
		events.filter(about),
		[`WinLeave ${right.id}`, `WinClosed ${right.id}`, "WinEnter 1", "BufEnter 1"],
		"leaving fullscreen skipped the window events",
	);
	for (const id of dockIds) assert.ok(events.includes(`WinClosed ${id}`), `dock window ${id} did not close with fullscreen`);
	assert.deepEqual(
		api.listWins().map((win) => win.id),
		[1],
	);
	assert.deepEqual([...winState().wins.keys()], [1], "a window outlived fullscreen");
	assert.equal(api.getCurrentWin().id, 1);
	assert.equal(api.getCurrentWin().buf, api.sessionBuf());
	assert.ok(api.listBufs().includes(tree), "the buffer was dropped with its window");
	assert.throws(() => api.winClose(right), new RegExp(`window ${right.id} is not open`), "a closed window handle still closed");
	for (const stop of stops) stop();
});

test("each fullscreen cycle leaves no window behind", () => {
	reset();
	for (let cycle = 1; cycle <= 2; cycle++) {
		open(solid("tree", "T"), true, { split: "right" });
		api.winClose(api.listWins().find((win) => win.id === 1));
		tui.setLayoutRoot(undefined);
		assert.deepEqual([...winState().wins.keys()], [1], `fullscreen cycle ${cycle} left a window behind`);
		assert.equal(winState().sessionWin.id, 1, `fullscreen cycle ${cycle} lost the session window`);
		tui.setLayoutRoot(root);
		assert.deepEqual(ownIds(), [1], `fullscreen cycle ${cycle} did not mount window 1`);
		assert.deepEqual(api.listWins().map((win) => win.buf), [api.sessionBuf(), ...dockBufs()], `fullscreen cycle ${cycle} did not mount the dock windows`);
	}
});

test("the current window's buffer decides the context after insert and escape", () => {
	reset();
	const win = open(solid("tree", "T"), true, { split: "right" });
	assert.equal(modes.current().context, "tree");
	press("i");
	assert.equal(modes.current().context, "tree", "i reached the prompt from a context that did not bind it");
	const unbind = promptFromTree();
	press("i");
	assert.equal(modes.current().context, "input", "i did not reach the prompt");
	press("\x1b");
	assert.equal(modes.current().context, "tree", "escape fell back to the session context");
	// The listener's answer is undefined when the key reaches pi, as it must in a buffer's window.
	assert.equal(listener("j"), undefined, "a session key ran while the buffer's window was current");
	assert.equal(api.getCurrentWin(), win);

	// With the session window closed, no window command can bring the context back.
	assert.equal(api.winClose(api.listWins().find((w) => w.id === 1)), true);
	assert.equal(modes.current().context, "tree");
	press("i");
	assert.equal(modes.current().context, "input");
	press("\x1b");
	assert.equal(modes.current().context, "tree", "escape left the context on the session");
	assert.equal(listener("k"), undefined, "a session key ran while the buffer's window was current");
	unbind();
});

test("a root on another renderer closes the windows of the one it replaces", () => {
	reset();
	const closed = [];
	const off = api.on("WinClosed", (win) => closed.push(win.id));
	const tree = open(solid("tree", "T"), true, { split: "right" });
	const dockIds = api.listWins().filter(isDock).map((win) => win.id);
	const tui2 = new piTui.TuiAltScreen({ ...terminal, out: [] });
	tui2.altScreenActive = true;
	const transcript2 = new piTui.ScrollView(doc, { primary: true, follow: "end" });
	const root2 = new piTui.VStack([
		{ component: transcript2, basis: 0, grow: 1, shrink: 1, minSize: 1 },
		{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
	]);

	tui2.setLayoutRoot(root2);

	assert.deepEqual(closed.filter((id) => !dockIds.includes(id)), [tree.id], "the window on the old renderer did not close");
	assert.ok(dockIds.every((id) => closed.includes(id)), "a dock window of the old renderer did not close");
	assert.deepEqual(
		[...winState().wins.values()].filter((win) => !isDock(win)).map((win) => win.id),
		[1],
		"a window outlived its renderer",
	);
	assert.ok(dockIds.every((id) => !winState().wins.has(id)), "a dock window outlived its renderer");
	assert.equal(winState().mount.tui, tui2, "the new renderer did not take the tree");
	// The new renderer splits as the old one did.
	const next = Math.max(...winState().wins.keys()) + 1;
	const opened = api.openWin(solid("side", "B"), true, { split: "below" });
	assert.equal(opened.id, next);
	assert.deepEqual(ownIds(), [1, opened.id]);
	off();
});


test("bufRedraw requests a frame and repaints the window that shows the changed buffer", () => {
	reset();
	const rows = ["one"];
	const tree = api.createBuf({ context: "tree", render: (width, height) => rows.slice(0, height).map((row) => row.padEnd(width)) });
	open(tree, true, { split: "right" });
	assert.match(screen(), /one/);
	rows.push("two");
	assert.ok(!screen().includes("two"), "the frame picked up content nothing asked for");

	// Nothing else touches the screen: the buffer asks for its own frame.
	const request = tui.requestRender;
	let frames = 0;
	tui.requestRender = function (...args) {
		frames++;
		return request.apply(this, args);
	};
	try {
		bufferApi.bufRedraw(tree);
	} finally {
		tui.requestRender = request;
	}
	assert.equal(frames, 1, "bufRedraw did not request a frame");
	frame();
	assert.match(screen(), /two/, "the window was not repainted");

	api.bufDelete(tree);
	assert.throws(() => bufferApi.bufRedraw(tree), new RegExp(`buffer ${tree.id} is not open`), "a deleted buffer was redrawn");
});

test("winMove takes a window to each side of another, keeping its buffer and scroll", () => {
	const rows = Array.from({ length: 40 }, (_, index) => `row ${index}`);
	const cases = [
		["left", (rect) => rect.x === 0],
		["right", (rect) => rect.x + rect.width === COLUMNS],
		["above", (rect) => rect.y === 0],
		["below", (rect) => rect.y + rect.height === ROWS - 1],
	];
	for (const [side, landed] of cases) {
		reset();
		const log = api.createBuf({ context: "tree", render: (width) => rows.map((row) => row.padEnd(width)) });
		const win = open(log, false, { split: "right" });
		api.winScroll(win, 3);
		frame();
		const session = api.listWins().find((each) => each.id === 1);
		const closed = [];
		const off = api.on("WinClosed", (each) => closed.push(each.id));
		windowApi.winMove(win, { split: side, win: session });
		frame();
		off();
		assert.deepEqual(closed, [], `moving to the ${side} closed a window`);
		assert.equal(ownWins().length, 2, `moving to the ${side} changed the number of windows`);
		assert.equal(api.listWins().length, 5, `moving to the ${side} closed or opened a dock window`);
		assert.equal(win.buf, log, `moving to the ${side} changed the buffer`);
		assert.equal(win.view.scrollTop, 3, `moving to the ${side} lost the scroll position`);
		assert.ok(landed(rectOf(win)), `the window did not land ${side}: ${JSON.stringify(rectOf(win))}`);
		assert.match(screen(), /row 3/, `moving to the ${side} left the window blank`);
	}
});

test("ctrl+w H, J, K and L take the current window to the far edge of the screen", () => {
	const cases = [
		["H", "right", (rect) => rect.x === 0 && rect.height === ROWS - 1],
		["J", "above", (rect) => rect.y + rect.height === ROWS - 1 && rect.width === COLUMNS],
		["K", "below", (rect) => rect.y === 0 && rect.width === COLUMNS],
		["L", "left", (rect) => rect.x + rect.width === COLUMNS && rect.height === ROWS - 1],
	];
	for (const [key, from, far] of cases) {
		reset();
		const win = open(solid("tree", "T"), true, { split: from });
		const before = rectOf(win);
		assert.ok(!far(before), `the window is at the far edge already for ${key}: ${JSON.stringify(before)}`);
		ctrlW(key);
		frame();
		assert.equal(api.getCurrentWin(), win, `ctrl+w ${key} changed the current window`);
		assert.equal(ownWins().length, 2, `ctrl+w ${key} changed the number of windows`);
		assert.ok(far(rectOf(win)), `ctrl+w ${key} did not take the window to the far edge: ${JSON.stringify(rectOf(win))}`);
	}
});

test("a window taken to the far edge joins the screen's own split and evens it out", () => {
	reset();
	const tree = open(solid("tree", "T"), true, { split: "right" });
	const below = open(solid("side", "B"), true, { split: "below", win: tree });
	assert.equal(api.getCurrentWin(), below);
	ctrlW("H");
	frame();
	const wins = ownWins();
	assert.equal(wins.length, 3);
	assert.equal(wins[0], below, "the moved window is not the leftmost one");
	assert.deepEqual(
		wins.map((win) => rectOf(win).width),
		[COLUMNS / 3 - 1, COLUMNS / 3 - 1, COLUMNS / 3],
		"the screen's own split was not evened out around the separators",
	);
	assert.ok(
		wins.every((win) => rectOf(win).height === ROWS - 1),
		"a window is not at full height",
	);
});

/** A column of three windows right of the session window, away from the dock's own column. */
function columnOfThree() {
	const top = api.openWin(solid("bar", "T"), false, { split: "right" });
	frame();
	const a = api.openWin(solid("tree", "A"), false, { split: "below", win: top, size: 4 });
	frame();
	const b = api.openWin(solid("side", "B"), false, { split: "below", win: a, size: 2 });
	frame();
	const ids = () => api.listWins().filter((win) => [top, a, b].includes(win)).map((win) => win.id);
	return { top, a, b, ids };
}

test("ctrl+w r rotates the windows of the current split, sizes travelling with them", () => {
	reset();
	const { top, a, b, ids } = columnOfThree();
	assert.deepEqual(ids(), [top.id, a.id, b.id]);
	assert.deepEqual([rectOf(a).height, rectOf(b).height], [1, 2], "the split does not hold the rows the spec asked for");
	api.setCurrentWin(a);
	ctrlW("r");
	frame();
	assert.deepEqual(ids(), [b.id, top.id, a.id], "the windows did not rotate one place");
	assert.deepEqual(api.listWins().filter(isDock).map((win) => win.buf), dockBufs(), "the rotate moved a dock window");
	assert.equal(api.getCurrentWin(), a, "the rotate changed the current window");
	assert.deepEqual([rectOf(b).height, rectOf(a).height], [2, 1], "the sizes did not travel with the windows");
});

test("ctrl+w x exchanges the current window with the next one", () => {
	reset();
	const { top, a, b, ids } = columnOfThree();
	api.setCurrentWin(a);
	ctrlW("x");
	frame();
	assert.deepEqual(ids(), [top.id, b.id, a.id], "the current window did not trade places with the next one");
	assert.equal(api.getCurrentWin(), a, "the exchange changed the current window");
	assert.deepEqual([rectOf(b).height, rectOf(a).height], [2, 1], "the sizes did not travel with the windows");

	// The last window of a split exchanges with the first.
	ctrlW("x");
	frame();
	assert.deepEqual(ids(), [a.id, b.id, top.id], "the last window did not exchange with the first");
});

test("openLayout opens a nested tree of panes with percentage sizes, and closing it puts the log back", () => {
	reset();
	frame(); // a percentage takes its share of a painted frame
	const tree = solid("tree", "T");
	const preview = solid("side", "P");
	const layout = layoutApi.openLayout({
		dir: "row",
		children: [{ buf: tree, size: "30%" }, { dir: "col", children: [{ buf: preview }, { buf: api.sessionBuf(), size: "50%" }] }],
	});
	frame();
	const wins = layout.wins();
	const rects = wins.map(rectOf);
	assert.equal(wins.length, 3);
	assert.deepEqual(ownWins(), wins, "the panes are not the session window plus two new ones, in spec order");
	assert.equal(wins[0].id, 1, "the layout did not take the session window's place");
	assert.equal(wins[0].buf, tree);
	assert.equal(rects[0].width, 18, "30% of 60 columns is not the pane's width");
	assert.equal(rects[0].height, ROWS - 1, "the first pane is not at full height");
	assert.deepEqual([rects[1].width, rects[2].width], [41, 41], "the column did not take the rest of the row beside its separator");
	assert.deepEqual([rects[1].height, rects[2].height], [6, 6], "50% of the column's rows is not the log pane's height");
	assert.equal(rects[2].x, 19, "the column is not to the right of the first pane and its separator");
	// The log keeps following its end, and its pane is short: the last message is the one in view.
	assert.match(screen(), /message 2/, "the session log is not drawn in its pane");
	assert.equal(layout.focus(tree), wins[0], "focus did not find the pane showing the buffer");
	assert.equal(api.getCurrentWin(), wins[0]);
	assert.equal(modes.current().context, "tree");
	const elsewhere = api.createBuf({ context: "tree", render: () => [] });
	assert.throws(() => layout.focus(elsewhere), /shows no window on buffer/, "focus found a window the layout does not have");

	// The panes are ordinary windows: ctrl+w moves and resizes them afterwards.
	ctrlW(">");
	assert.equal(rectOf(wins[0]).width, 19, "ctrl+w > did not widen the pane the layout opened");

	layout.close();
	frame();
	assert.deepEqual(ownIds(), [1], "the layout's panes outlived the layout");
	assert.equal(api.listWins()[0].buf, api.sessionBuf(), "the session log did not come back to the place it left");
	assert.match(screen(), /message 0/);
	assert.ok(api.listBufs().includes(tree) && api.listBufs().includes(preview), "closing the layout deleted a buffer");
	assert.equal(tui.layoutRoot, treeRoot(), "pi's root is not the tree's own stack after the layout closed");
	layout.close(); // closing twice changes nothing
	frame();
	assert.deepEqual(ownIds(), [1]);
});

test("a layout spec with an unknown buffer, a bad size or no children throws", () => {
	reset();
	const tree = solid("tree", "T");
	const stranger = { id: 99, context: "tree", render: () => [] };
	assert.throws(() => layoutApi.openLayout({ dir: "row", children: [{ buf: stranger }] }), /buffer 99, which is not open/);
	assert.throws(() => layoutApi.openLayout({ dir: "row", children: [{ buf: tree, size: "abc" }] }), /percentage like "36%"/);
	assert.throws(() => layoutApi.openLayout({ dir: "row", children: [{ buf: tree, size: 0 }] }), /positive number of cells/);
	assert.throws(() => layoutApi.openLayout({ dir: "row", children: [] }), /non-empty children/);
	assert.throws(() => layoutApi.openLayout({ dir: "grid", children: [{ buf: tree }] }), /"row" or "col"/);
	assert.throws(() => layoutApi.openLayout({ nul: true }), /names buffer undefined/);
	const nowhere = api.createBuf({ context: "nowhere", render: () => [] });
	assert.throws(() => layoutApi.openLayout({ dir: "row", children: [{ buf: nowhere }] }), /context "nowhere", which is not registered/);
	assert.deepEqual(ownIds(), [1], "a bad spec opened a window");
	const mounted = winState().wins.size;
	assert.throws(() => api.openWin(tree, true, { split: "right", size: "wide" }), /openWin's size is a positive number of cells/);
	assert.equal(winState().wins.size, mounted, "a refused size left a window behind");
});

test("leaving fullscreen closes a layout's windows and keeps its buffers", () => {
	reset();
	const tree = solid("tree", "T");
	const preview = solid("side", "P");
	const layout = layoutApi.openLayout({
		dir: "row",
		children: [{ buf: tree, size: 20 }, { dir: "col", children: [{ buf: preview }, { buf: tree }] }],
	});
	frame();
	assert.equal(layout.wins().length, 3);
	const [, second, third] = layout.wins();
	const dockIds = api.listWins().filter(isDock).map((win) => win.id);
	const closed = [];
	const off = api.on("WinClosed", (win) => closed.push(win.id));
	tui.setLayoutRoot(undefined);
	off();
	assert.deepEqual(
		api.listWins().map((win) => win.id),
		[1],
		"a layout window outlived fullscreen",
	);
	assert.deepEqual(closed.filter((id) => !dockIds.includes(id)), [second.id, third.id], "the layout's windows did not close");
	assert.deepEqual(
		layout.wins().map((win) => win.id),
		[1],
		"only the window that took the log's place is left",
	);
	assert.ok(api.listBufs().includes(tree) && api.listBufs().includes(preview), "leaving fullscreen dropped a buffer");
	layout.close(); // the windows are gone: closing changes nothing
	assert.throws(() => layout.focus(tree), /no window on buffer/);
	assert.equal(winState().sessionWin.buf, api.sessionBuf(), "the session log did not come back");
});

test("a covering layout takes every row of the screen, and the dock comes back with the log", () => {
	reset();
	frame();
	const tree = solid("tree", "T");
	const cover = layoutApi.openLayout({ buf: tree }, { cover: "screen" });
	frame();
	assert.ok(!screen().includes("prompt"), "the dock is drawn under a layout that covers the screen");
	const rect = rectOf(cover.wins()[0]);
	assert.deepEqual([rect.x, rect.y, rect.width, rect.height], [0, 0, COLUMNS, ROWS], "the tree does not get every row of the screen");
	assert.ok(tui.layoutRoot !== root, "pi's own root is still the one pi draws");
	assert.match(screen(), /T{60}/, "the tree is not drawn over the whole width");
	assert.deepEqual(api.listWins().filter(isDock).map(heightOf), [0, 0, 0], "a dock window kept rows under a covering layout");

	cover.close();
	frame();
	assert.ok(frame().at(-1).includes("prompt"), "the dock did not come back with the log");
	assert.match(screen(), /message 0/);
	assert.equal(tui.layoutRoot, treeRoot(), "pi's root is not the tree's own stack after the cover closed");
});

test("the log comes back also after the host and the contexts of pi's buffers are gone, as at session_shutdown", () => {
	const { contexts } = registry();
	const session = contexts.get("session");
	const host = surfaces().api;
	for (const leave of [(layout) => layout.close(), (_layout, buf) => api.bufDelete(buf)]) {
		reset();
		frame();
		const tree = solid("tree", "T");
		const layout = layoutApi.openLayout({ buf: tree });
		contexts.delete("session");
		surfaces().api = undefined;
		try {
			leave(layout, tree);
		} finally {
			contexts.set("session", session);
			surfaces().api = host;
		}
		frame();
		assert.match(screen(), /message 0/);
		assert.ok(!/T{20}/.test(screen()), "the layout's buffer still shows");
	}
});

test("i in a covering layout does nothing unless its context binds the prompt", () => {
	reset();
	frame();
	const cover = layoutApi.openLayout({ buf: solid("tree", "T") }, { cover: "screen" });
	frame();
	press("i");
	assert.equal(modes.current().context, "tree", "i left the fullscreen buffer for the prompt");
	assert.ok(!screen().includes("prompt"), "i brought the dock over the fullscreen buffer");
	cover.close();
	frame();
});

test("pressing i where the context binds the prompt draws the dock, and escape covers it again", () => {
	reset();
	frame();
	const unbind = promptFromTree();
	const tree = solid("tree", "T");
	const cover = layoutApi.openLayout({ buf: tree }, { cover: "screen" });
	frame();
	assert.equal(modes.current().context, "tree");

	press("i");
	assert.equal(modes.current().context, "input", "i did not reach pi's prompt");
	assert.ok(frame().at(-1).includes("prompt"), "the prompt is not drawn while the user types into it");
	assert.equal(rectOf(cover.wins()[0]).height, ROWS - 1, "the tree did not give the dock its row");

	press("");
	assert.equal(modes.current().context, "tree", "escape did not go back to the window's context");
	assert.ok(!screen().includes("prompt"), "the dock stayed after the prompt lost the keys");
	assert.equal(rectOf(cover.wins()[0]).height, ROWS, "the tree did not take the dock's row back");
	cover.close();
	frame();
	unbind();
});

test("a dialog in the dock is drawn while a layout covers the screen, and a status line or a widget is not", () => {
	reset();
	frame();
	const cover = layoutApi.openLayout({ buf: solid("tree", "T") }, { cover: "screen" });
	frame();
	assert.ok(!screen().includes("prompt"), "the dock is drawn under a layout that covers the screen");

	// pi's status slot and an extension's widget: the dock is drawn whole, so either would bring
	// the prompt over the view. They wait until the layout closes.
	statusSlot.addChild(new piTui.Text("summarizing branch", 1, 0));
	widgetsAboveSlot.addChild(new piTui.Text("tasks widget", 1, 0));
	frame();
	assert.ok(!screen().includes("prompt"), "a status line or a widget brought the prompt over the covered screen");
	assert.ok(!screen().includes("tasks widget"), "a widget is drawn over the covered screen");
	assert.equal(rectOf(cover.wins()[0]).height, ROWS, "the tree gave rows to a status line or a widget");
	statusSlot.clear();
	widgetsAboveSlot.clear();
	frame();

	// A dialog: pi takes the prompt out of its slot and puts the dialog there.
	editorSlot.clear();
	editorSlot.addChild(new piTui.Text("Summarize the branch? Yes / No", 1, 0));
	frame();
	assert.match(screen(), /Summarize the branch\?/, "a dialog pi shows is not drawn over the covered screen");
	editorSlot.clear();
	editorSlot.addChild(editor);
	frame();
	assert.ok(!screen().includes("prompt"), "the dock stayed after the dialog closed");
	cover.close();
	frame();
});

test("a prompt hold hides the prompt's rows in the session and input contexts, and the editor keeps focus and keys", () => {
	reset();
	frame();
	const promptWin = winOn(api.promptBuf());
	const statusWin = winOn(api.statusBuf());
	const footerWin = winOn(api.footerBuf());
	statusSlot.addChild(new piTui.Text("status line", 1, 0));
	footerSlot.addChild(new piTui.Text("footer line", 1, 0));
	tui.requestRender();
	frame();
	assert.ok(screen().includes("prompt"), "the prompt is not drawn before the hold");
	assert.ok(screen().includes("status line"), "the status line is not drawn before the hold");
	assert.ok(screen().includes("footer line"), "the footer line is not drawn before the hold");

	const release = mountApi.holdPrompt("my-editor");
	frame();
	assert.ok(!screen().includes("prompt"), "the prompt still draws while held in the session context");
	assert.equal(heightOf(promptWin), 0, "the prompt window kept rows in the session context");
	assert.ok(screen().includes("status line"), "the status window stopped drawing while the prompt was held");
	assert.ok(screen().includes("footer line"), "the footer window stopped drawing while the prompt was held");
	assert.ok(heightOf(statusWin) > 0 && heightOf(footerWin) > 0, "a dock window lost its rows to the prompt hold");
	assert.equal(tui.getFocusedComponent(), editor, "the editor lost pi-tui focus while the prompt was held");

	press("i");
	assert.equal(modes.current().context, "input", "i did not reach the prompt");
	assert.ok(!screen().includes("prompt"), "the prompt draws in the input context while held");
	assert.equal(heightOf(promptWin), 0, "the prompt window kept rows in the input context");
	assert.equal(tui.getFocusedComponent(), editor, "the editor lost pi-tui focus in the input context");
	typed.length = 0;
	const consumed = listener("a");
	if (!consumed?.consume) editor.handleInput("a");
	frame();
	assert.equal(consumed, undefined, "the host consumed a typed key destined for the editor");
	assert.deepEqual(typed, ["a"], "the editor did not receive the typed key");
	assert.equal(modes.current().context, "input", "typing a key left the input context");

	release();
	frame();
	assert.ok(screen().includes("prompt"), "the prompt did not come back in the input context after release");
	assert.ok(heightOf(promptWin) > 0, "the prompt window got no rows back after release");
	press("\x1b");
	statusSlot.clear();
	footerSlot.clear();
	tui.requestRender();
	frame();
});

test("a prompt hold keeps pi's blank widget row between the transcript and the footer", () => {
	reset();
	frame();
	const statusWin = winOn(api.statusBuf());
	widgetsAboveSlot.addChild(new piTui.Spacer(1));
	const release = mountApi.holdPrompt("spacer");
	tui.requestRender();
	frame();
	const height = heightOf(statusWin);
	release();
	widgetsAboveSlot.clear();
	tui.requestRender();
	frame();
	assert.equal(height, 1, "the transcript sits flush on the footer while the prompt is held");
});

test("prompt holds by owner: two calls with one owner make one hold, and two owners stack", () => {
	reset();
	frame();
	const promptWin = winOn(api.promptBuf());
	const first = mountApi.holdPrompt("first");
	const again = mountApi.holdPrompt("first");
	frame();
	assert.equal(heightOf(promptWin), 0, "a prompt hold did not hide the prompt");

	first();
	frame();
	assert.ok(screen().includes("prompt"), "a second call with the same owner made a second hold");
	assert.ok(heightOf(promptWin) > 0, "the prompt window got no rows back after the owner released");
	again();
	frame();
	assert.ok(screen().includes("prompt"), "releasing the second call with the same owner changed the prompt again");

	const second = mountApi.holdPrompt("first");
	const third = mountApi.holdPrompt("second");
	frame();
	assert.equal(heightOf(promptWin), 0, "two owners did not hide the prompt");
	second();
	second();
	frame();
	assert.equal(heightOf(promptWin), 0, "releasing one of two owners restored the prompt");
	assert.ok(!screen().includes("prompt"), "the prompt drew after releasing one of two owners");
	third();
	frame();
	assert.ok(screen().includes("prompt"), "the prompt did not come back after the last owner released");
	assert.ok(heightOf(promptWin) > 0, "the prompt window got no rows back after the last release");
	third();
	frame();
	assert.ok(screen().includes("prompt"), "a second release of the same closure changed the prompt");
});

test("a dialog that takes the prompt's slot still draws while a prompt hold is active", () => {
	reset();
	frame();
	const promptWin = winOn(api.promptBuf());
	const release = mountApi.holdPrompt("dialog");
	editorSlot.clear();
	editorSlot.addChild(new piTui.Text("Answer the dialog? Yes / No", 1, 0));
	frame();
	assert.match(screen(), /Answer the dialog\?/, "a dialog in the prompt's slot is hidden by a prompt hold");
	assert.ok(heightOf(promptWin) > 0, "the prompt window gave the dialog no rows");
	assert.ok(!screen().includes("prompt"), "the editor drew while a dialog was in its slot");

	editorSlot.clear();
	editorSlot.addChild(editor);
	frame();
	assert.ok(!screen().includes("prompt"), "the editor returned to the dock while held");
	assert.equal(heightOf(promptWin), 0, "the prompt window kept rows after the dialog closed");

	release();
	frame();
	assert.ok(screen().includes("prompt"), "the prompt did not come back after release");
});

test("separators, ctrl+w, resizing and the mouse reach the last row of a covered screen", () => {
	reset();
	frame();
	const tree = solid("tree", "T");
	const aside = solid("side", "S");
	const cover = layoutApi.openLayout({ dir: "row", children: [{ buf: tree }, { buf: aside }] }, { cover: "screen" });
	frame();
	const [left, right] = cover.wins().map(rectOf);
	assert.deepEqual([left.y, left.height, right.y, right.height], [0, ROWS, 0, ROWS], "the panes do not use every row");
	const column = left.width;
	assert.deepEqual(
		[...new Set(frame().map(plain).map((row) => row[column]))],
		["│"],
		"the separator does not run from the first row of the screen to the last",
	);
	// Mouse routing reads the frame, so the last row of the screen is the separator's too, where
	// the dock's prompt used to be.
	const views = new Set(cover.wins().map((win) => win.view));
	for (const row of [0, ROWS - 1]) {
		const pressed = clickAt(column, row);
		assert.ok(pressed !== undefined, `a press on the separator at row ${row} reached nothing at all`);
		assert.ok(!views.has(pressed), `a press on the separator at row ${row} reached a window's view`);
	}
	ctrlW(">");
	assert.equal(rectOf(cover.wins()[0]).width, left.width + 1, "ctrl+w > did not widen the pane");
	ctrlW("l");
	assert.equal(api.getCurrentWin(), cover.wins()[1], "ctrl+w l did not cross the separator");
	assert.equal(modes.current().context, "side", "the buffer's context is not the current one");
	cover.close();
	frame();
});

test("a message pi writes into the log waits in the log while a layout covers the screen", () => {
	reset();
	frame();
	const cover = layoutApi.openLayout({ buf: solid("tree", "T") }, { cover: "screen" });
	frame();
	assert.ok(!screen().includes("prompt"), "the dock is drawn under a layout that covers the screen");
	// pi's showStatus, showError, showWarning and every notify append to the log's own container.
	const notice = new agent.UserMessageComponent("a background task finished");
	chat.addChild(notice);
	notes.length = 0;
	ctx.ui.notify("a background task finished", "info");
	frame();
	assert.deepEqual(notes, ["a background task finished"], "the notification did not reach pi");
	assert.ok(!screen().includes("a background task finished"), "the log came back over the tree with the message");
	assert.equal(rectOf(cover.wins()[0]).height, ROWS, "the tree gave up rows to the log");

	cover.close();
	frame();
	assert.match(screen(), /a background task finished/, "the log did not come back with the message");
	chat.removeChild(notice);
	frame();
});

test("leaving fullscreen while a layout covers the screen gives pi its root back", () => {
	reset();
	frame();
	const cover = layoutApi.openLayout({ buf: solid("tree", "T") }, { cover: "screen" });
	frame();
	const dockIds = api.listWins().filter(isDock).map((win) => win.id);
	const closed = [];
	const off = api.on("WinClosed", (win) => closed.push(win.id));
	tui.setLayoutRoot(undefined);
	off();
	assert.equal(winState().mount, undefined, "the mount outlived fullscreen");
	assert.deepEqual([...winState().covers], [], "the screen stayed taken after fullscreen ended");
	assert.deepEqual(closed.filter((id) => !dockIds.includes(id)), [], "the layout's only window closed");

	tui.setLayoutRoot(root);
	frame();
	assert.match(screen(), /message 0/, "the log did not come back to the screen");
	assert.ok(frame().at(-1).includes("prompt"), "the dock did not come back to the screen");
	assert.equal(tui.layoutRoot, treeRoot(), "pi's root is not the tree's own stack");
	// The handle the layout left behind changes nothing now.
	cover.close();
	frame();
	assert.match(screen(), /message 0/);
	assert.ok(frame().at(-1).includes("prompt"));
});

/** A pane above, and a bar that names one row along the bottom. */
const barUnder = (main, bar) => ({ dir: "col", children: [{ buf: main }, { buf: bar, size: 1 }] });

test("a covering layout keeps a bar that names one row at exactly one row", () => {
	reset();
	frame();
	const cover = layoutApi.openLayout(barUnder(solid("tree", "T"), solid("bar", "B")), { cover: "screen" });
	frame();
	const [main, bar] = cover.wins().map(rectOf);
	assert.equal(bar.height, 1, "the bar is " + bar.height + " rows, not one");
	assert.equal(bar.y, ROWS - 1, "the bar is not on the screen's last row: " + bar.y);
	assert.equal(bar.width, COLUMNS, "the bar does not span the screen");
	assert.deepEqual([main.y, main.height], [0, ROWS - 2], "the pane above the bar did not take the rest of the screen");
	cover.close();
	frame();
});

test("the bar keeps its row while the dock comes back over a covering layout and goes again", () => {
	reset();
	frame();
	const unbind = promptFromTree();
	const cover = layoutApi.openLayout(barUnder(solid("tree", "T"), solid("bar", "B")), { cover: "screen" });
	frame();
	press("i");
	const docked = cover.wins().map(rectOf);
	assert.equal(docked[1].height, 1, "the bar grew when the dock took a row");
	assert.equal(docked[1].y, ROWS - 2, "the bar is not above the dock: " + docked[1].y);
	assert.deepEqual([docked[0].y, docked[0].height], [0, ROWS - 3], "the pane above the bar did not give up the dock's rows");

	press("\x1b");
	const back = cover.wins().map(rectOf);
	assert.equal(back[1].height, 1, "the bar kept a row it borrowed when the dock left");
	assert.equal(back[1].y, ROWS - 1, "the bar is not back on the screen's last row: " + back[1].y);
	assert.deepEqual([back[0].y, back[0].height], [0, ROWS - 2], "the pane above the bar did not take the dock's rows back");
	cover.close();
	frame();
	unbind();
});

test("a terminal resize moves the pane that grows and no cell of the bar", () => {
	reset();
	frame();
	const cover = layoutApi.openLayout(barUnder(solid("tree", "T"), solid("bar", "B")), { cover: "screen" });
	frame();
	try {
		terminal.rows = ROWS + 4;
		frame();
		const taller = cover.wins().map(rectOf);
		assert.equal(taller[1].height, 1, "the bar grew with the terminal");
		assert.equal(taller[1].y, ROWS + 3, "the bar is not on the taller screen's last row: " + taller[1].y);
		assert.equal(taller[0].height, ROWS + 2, "the pane above the bar did not take the taller screen's rows");

		terminal.rows = ROWS - 4;
		frame();
		const shorter = cover.wins().map(rectOf);
		assert.equal(shorter[1].height, 1, "the bar shrank with the terminal");
		assert.equal(shorter[1].y, ROWS - 5, "the bar is not on the shorter screen's last row: " + shorter[1].y);
		assert.equal(shorter[0].height, ROWS - 6, "the pane above the bar did not give up the shorter screen's rows");
	} finally {
		terminal.rows = ROWS;
		frame();
	}
	cover.close();
	frame();
});

test("a covering layout with separators off keeps the bar's row too", () => {
	reset();
	frame();
	const cover = layoutApi.openLayout(barUnder(solid("tree", "T"), solid("bar", "B")), { cover: "screen", separators: false });
	frame();
	const [main, bar] = cover.wins().map(rectOf);
	assert.ok(!screen().includes("│") && !screen().includes("─"), "the layout drew separators it was told to leave out");
	assert.equal(bar.height, 1, "the bar is " + bar.height + " rows, not one");
	assert.equal(bar.y, ROWS - 1, "the bar is not on the screen's last row: " + bar.y);
	assert.deepEqual([main.y, main.height], [0, ROWS - 1], "the pane above the bar did not take the rest of the screen");
	cover.close();
	frame();
});

test("a covering layout opened before pi paints a frame still gives the bar one row", () => {
	reset();
	const cover = layoutApi.openLayout(barUnder(solid("tree", "T"), solid("bar", "B")), { cover: "screen" });
	frame();
	const [main, bar] = cover.wins().map(rectOf);
	assert.equal(bar.height, 1, "the bar is " + bar.height + " rows, not one");
	assert.equal(bar.y, ROWS - 1, "the bar is not on the screen's last row: " + bar.y);
	assert.deepEqual([main.y, main.height], [0, ROWS - 2], "the pane above the bar did not take the rest of the screen");
	cover.close();
	frame();
});

test("a percentage in a covering layout is a share of the screen, the dock's rows included", () => {
	reset();
	frame();
	// pi's session window is a row shorter than the screen while the dock is up.
	assert.equal(rectOf(api.listWins()[0]).height, ROWS - 1);
	const cover = layoutApi.openLayout({ dir: "col", children: [{ buf: solid("tree", "T"), size: "50%" }, { buf: solid("side", "S") }] }, { cover: "screen" });
	frame();
	const [half, rest] = cover.wins().map(rectOf);
	assert.equal(half.height, ROWS / 2, "half the screen's rows are not half of it, dock included: " + half.height);
	assert.equal(rest.height, ROWS / 2 - 1, "the pane under it did not take the rest");
	cover.close();
	frame();
});

test("a layout without cover leaves the dock and the log where they were", () => {
	reset();
	frame();
	const tree = solid("tree", "T");
	const layout = layoutApi.openLayout({ dir: "row", children: [{ buf: tree }, { buf: api.sessionBuf() }] });
	frame();
	assert.ok(frame().at(-1).includes("prompt"), "a layout without cover took the dock's rows");
	assert.equal(rectOf(layout.wins()[0]).height, ROWS - 1, "the pane is not above the dock");
	assert.match(screen(), /message 0/, "the log left its pane");
	layout.close();
	frame();
	assert.equal(tui.layoutRoot, treeRoot(), "pi's root is not the tree's own stack");
});

// ─────────────────── pi's dock as three built-in buffers ───────────────────

test("a mount builds the session, status, prompt and footer windows in one column, top to bottom", () => {
	reset();
	frame();
	const wins = api.listWins();
	assert.deepEqual(wins.map((win) => win.id), [1, 2, 3, 4], "the mount did not open windows 1 to 4");
	assert.deepEqual(wins.map((win) => win.buf), [api.sessionBuf(), ...dockBufs()], "the windows are not in the default tree's order");
	assert.deepEqual(dockBufs().map((buf) => buf.id), [2, 3, 4], "the built-in dock buffers are not 2, 3 and 4");
	assert.deepEqual(dockBufs().map((buf) => buf.context), ["status", "input", "footer"], "a dock buffer names another context");
	assert.deepEqual(wins.map((win) => win.focusable), [true, false, true, false], "only the session and prompt windows take ctrl+w");
	const tree = winState().tree;
	assert.equal(tree.kind, "split", "the default tree is not a split");
	assert.equal(tree.dir, "col", "the default tree does not stack its windows");
	assert.deepEqual(tree.children.map((child) => child.sizing.basis), [0, "auto", "auto", "auto"], "the dock windows do not size to their content");
	// Empty slots render no rows, so the session window takes all but the prompt's row.
	assert.deepEqual(wins.map(heightOf), [ROWS - 1, 0, 1, 0], "the default tree's heights are off");
	assert.equal(rectOf(wins[2]).y, ROWS - 1, "the prompt is not the last row");
	assert.equal(rectOf(wins[2]).width, COLUMNS, "the prompt does not span the screen");
});

test("an empty status or footer takes no row, and a filled one takes the rows it draws", () => {
	reset();
	frame();
	const [session, status, prompt, footer] = api.listWins();
	assert.deepEqual([status, footer].map(heightOf), [0, 0], "an empty status or footer took a row");
	assert.ok(!screen().includes("─"), "a separator stands next to an empty dock window");

	// pi asks for a frame after it fills a slot, and the layout measures the slot again then.
	statusSlot.addChild(new piTui.Text("status line", 1, 0));
	footerSlot.addChild(new piTui.Text("footer line", 1, 0));
	tui.requestRender();
	frame();
	assert.deepEqual([session, status, prompt, footer].map(heightOf), [ROWS - 3, 1, 1, 1], "the dock windows did not take their content's rows");
	assert.deepEqual([status, prompt, footer].map((win) => rectOf(win).y), [ROWS - 3, ROWS - 2, ROWS - 1], "the dock windows are out of order");
	assert.match(plain(frame()[ROWS - 3]), /status line/, "the status window does not draw pi's status slot");
	assert.match(plain(frame()[ROWS - 1]), /footer line/, "the footer window does not draw pi's footer slot");

	statusSlot.clear();
	footerSlot.clear();
	tui.requestRender();
	frame();
	assert.deepEqual([session, status, prompt, footer].map(heightOf), [ROWS - 1, 0, 1, 0], "an emptied slot kept its row");
});

test("a mount with pi's editor held back still splits the dock at the prompt's entry", () => {
	tui.setLayoutRoot(undefined);
	delete globalThis[STATE_KEY];
	// pi paints its first frame before an extension fills the editor slot, and one can hold the
	// stock editor back until session_start. pi's editor container names the prompt's entry while
	// the slot is empty.
	editorSlot.clear();
	statusSlot.addChild(new piTui.Text("status line", 1, 0));
	const modeKey = Symbol.for("pi-neo-pi/interactive-mode.v1");
	globalThis[modeKey] = { editorContainer: editorSlot };
	const warn = console.warn;
	const warned = [];
	console.warn = (...args) => warned.push(args.join(" "));
	try {
		tui.setLayoutRoot(root);
		tui.setFocus(editor);
	} finally {
		console.warn = warn;
		delete globalThis[modeKey];
	}
	assert.deepEqual(warned, [], "the dock with an empty prompt slot warned");
	assert.equal(api.promptBuf().component, editorSlot, "the prompt view is not pi's editor container");
	assert.deepEqual(api.listWins().map((win) => win.buf), [api.sessionBuf(), ...dockBufs()], "the mount did not build the four windows");
	// The editor lands in its slot after the mount, as pi's session_start does.
	editorSlot.addChild(editor);
	tui.requestRender();
	frame();
	assert.deepEqual(api.listWins().map(heightOf), [ROWS - 2, 1, 1, 0], "the dock windows did not take their content's rows");
	assert.match(plain(frame()[ROWS - 2]), /status line/, "the status window does not draw the entries above the prompt's");
	assert.match(plain(frame()[ROWS - 1]), /prompt/, "the prompt window does not draw pi's editor container");
	statusSlot.clear();
});

test("the prompt window moves above the session window and keeps its own height", () => {
	reset();
	frame();
	const session = api.listWins()[0];
	const prompt = winOn(api.promptBuf());
	windowApi.winMove(prompt, { split: "above", win: session });
	frame();
	assert.equal(api.listWins()[0], prompt, "the prompt window is not first in layout order");
	assert.deepEqual([rectOf(prompt).y, rectOf(prompt).height], [0, 1], "the prompt window is not one row at the top");
	assert.match(plain(frame()[0]), /prompt/, "the top row does not draw pi's prompt");
	// No separator sits next to a dock window, so the session window starts on the next row.
	assert.deepEqual([rectOf(session).y, rectOf(session).height], [1, ROWS - 1], "the session window does not take the rows under the prompt");
	assert.ok(!screen().includes("─"), "a separator stands next to the moved prompt window");
	assert.match(screen(), /message 2/, "the session log left the screen");
});

test("with the prompt window closed, a dialog in its slot is drawn below the tree until it closes", () => {
	reset();
	frame();
	const prompt = winOn(api.promptBuf());
	assert.equal(api.winClose(prompt), true, "the prompt window did not close");
	frame();
	assert.ok(!winOn(api.promptBuf()), "a window still shows the prompt buffer");
	assert.ok(!screen().includes("prompt"), "the prompt is drawn with no window and no need for it");
	assert.equal(heightOf(api.listWins()[0]), ROWS, "the session window did not take the prompt's row");

	// A dialog: pi takes the prompt out of its slot and puts the dialog there.
	editorSlot.clear();
	editorSlot.addChild(new piTui.Text("Summarize the branch? Yes / No", 1, 0));
	frame();
	assert.match(plain(frame().at(-1)), /Summarize the branch\?/, "the dialog is not drawn below the tree");
	assert.equal(heightOf(api.listWins()[0]), ROWS - 1, "the session window did not give the dialog its row");

	editorSlot.clear();
	editorSlot.addChild(editor);
	frame();
	assert.ok(!screen().includes("Summarize the branch"), "the dialog stayed after it closed");
	assert.ok(!screen().includes("prompt"), "the prompt came back with no window to show it");
	assert.equal(heightOf(api.listWins()[0]), ROWS, "the session window did not take the row back");
});

test("ctrl+w w and ctrl+w j skip a window that is not focusable, and naming one still makes it current", () => {
	reset();
	const a = open(solid("tree", "A"), false, { split: "right" });
	const b = open(solid("side", "B"), false, { split: "right", win: a, focusable: false });
	assert.equal(a.focusable, true, "a window opened without focusable is not focusable");
	assert.equal(b.focusable, false, "openWin did not take focusable: false");
	assert.equal(api.getCurrentWin().id, 1);
	ctrlW("w");
	assert.equal(api.getCurrentWin(), a, "ctrl+w w did not go to the next window");
	ctrlW("w");
	assert.notEqual(api.getCurrentWin(), b, "ctrl+w w stopped at a window that is not focusable");
	assert.equal(api.getCurrentWin(), winOn(api.promptBuf()), "ctrl+w w did not skip the window and the status window to the prompt");

	api.winSetConfig(b, { focusable: true });
	assert.equal(b.focusable, true, "winSetConfig did not make the window focusable");
	api.setCurrentWin(a);
	ctrlW("w");
	assert.equal(api.getCurrentWin(), b, "ctrl+w w skipped a window winSetConfig made focusable");
	api.winSetConfig(a, { focusable: false });
	api.setCurrentWin(a);
	assert.equal(api.getCurrentWin(), a, "setCurrentWin refused a window that is not focusable");

	// ctrl+w j from the session window passes the empty status window and lands on the prompt.
	api.setCurrentWin(api.listWins()[0]);
	ctrlW("j");
	assert.equal(api.getCurrentWin(), winOn(api.promptBuf()), "ctrl+w j did not land on the prompt window");
	assert.equal(modes.current().context, "input", "the prompt window did not make the input context current");
	press("\x1b");
	assert.equal(modes.current().context, "session", "escape in the prompt did not go back to the session context");
});

test("ctrl+w J lands above the dock windows, and ctrl+w L leaves them the full width", () => {
	reset();
	const win = open(solid("tree", "T"), true, { split: "right" });
	ctrlW("J");
	frame();
	assert.deepEqual(api.listWins().slice(-3).map((each) => each.buf), dockBufs(), "the moved window landed among or below the dock windows");
	assert.equal(api.listWins().at(-4), win, "the moved window is not right above the dock windows");
	const rect = rectOf(win);
	assert.equal(rect.y + rect.height, ROWS - 1, "the moved window does not end above the prompt");
	assert.equal(rect.width, COLUMNS, "the moved window does not span the screen");
	assert.ok(frame().at(-1).includes("prompt"), "the prompt is not the last row");

	ctrlW("L");
	frame();
	const right = rectOf(win);
	assert.equal(right.x + right.width, COLUMNS, "ctrl+w L did not take the window to the right edge");
	assert.equal(right.y + right.height, ROWS - 1, "ctrl+w L took the window into the dock's rows");
	assert.equal(rectOf(winOn(api.promptBuf())).width, COLUMNS, "the prompt window lost the full width");
	assert.deepEqual(api.listWins().slice(-3).map((each) => each.buf), dockBufs(), "ctrl+w L moved a dock window");
});

test("ctrl+w J, K, H and L keep the dock at the edges when the log is the only body window", () => {
	for (const key of ["J", "K", "H", "L"]) {
		reset();
		statusSlot.addChild(new piTui.Text("status line", 1, 0));
		footerSlot.addChild(new piTui.Text("footer line", 1, 0));
		tui.requestRender();
		frame();
		ctrlW(key);
		frame();
		const wins = api.listWins();
		assert.deepEqual(wins.map((win) => win.buf), [api.sessionBuf(), ...dockBufs()], `ctrl+w ${key} moved the log or a dock window`);
		const session = rectOf(wins[0]);
		assert.deepEqual([session.y, session.height, session.width], [0, ROWS - 3, COLUMNS], `ctrl+w ${key} did not keep the log above the dock at full width: ${JSON.stringify(session)}`);
		assert.deepEqual(dockBufs().map((buf) => rectOf(winOn(buf)).width), [COLUMNS, COLUMNS, COLUMNS], `ctrl+w ${key} squeezed the dock windows`);
		assert.deepEqual(dockBufs().map((buf) => rectOf(winOn(buf)).height), [1, 1, 1], `ctrl+w ${key} lost a dock window's row`);
	}
});

test("ctrl+w J, K, H and L stay between the dock windows at the head and at the tail", () => {
	for (const key of ["J", "K", "H", "L"]) {
		reset();
		statusSlot.addChild(new piTui.Text("status line", 1, 0));
		footerSlot.addChild(new piTui.Text("footer line", 1, 0));
		tui.requestRender();
		frame();
		const session = api.listWins()[0];
		windowApi.winMove(winOn(api.promptBuf()), { split: "above", win: session });
		frame();
		assert.deepEqual(api.listWins().map((win) => win.buf), [api.promptBuf(), api.sessionBuf(), api.statusBuf(), api.footerBuf()], "moving the prompt above the log did not put it at the head");
		api.setCurrentWin(session);
		ctrlW(key);
		frame();
		const wins = api.listWins();
		assert.deepEqual(wins.map((win) => win.buf), [api.promptBuf(), api.sessionBuf(), api.statusBuf(), api.footerBuf()], `ctrl+w ${key} moved the log out from between the dock windows`);
		assert.deepEqual(dockBufs().map((buf) => rectOf(winOn(buf)).width), [COLUMNS, COLUMNS, COLUMNS], `ctrl+w ${key} squeezed a dock window`);
		assert.deepEqual(dockBufs().map((buf) => rectOf(winOn(buf)).height), [1, 1, 1], `ctrl+w ${key} lost a dock window's row`);
		assert.equal(rectOf(winOn(api.sessionBuf())).width, COLUMNS, `ctrl+w ${key} did not keep the log's full width`);
	}
});

test("no separator stands next to a dock window, and two other windows in the column still get one", () => {
	reset();
	statusSlot.addChild(new piTui.Text("status line", 1, 0));
	footerSlot.addChild(new piTui.Text("footer line", 1, 0));
	tui.requestRender();
	frame();
	assert.ok(!screen().includes("─"), "a separator stands next to a dock window");
	assert.deepEqual(api.listWins().map(heightOf), [ROWS - 3, 1, 1, 1], "the filled dock windows do not take one row each");

	const below = open(solid("tree", "B"), false, { split: "below" });
	frame();
	const rows = frame().map(plain);
	const lines = rows.flatMap((row, index) => (row === "─".repeat(COLUMNS) ? [index] : []));
	assert.equal(lines.length, 1, "the column does not hold exactly one separator:\n" + rows.join("\n"));
	const session = rectOf(api.listWins()[0]);
	assert.equal(lines[0], session.y + session.height, "the separator is not between the session window and the new one");
	const rect = rectOf(below);
	assert.equal(rect.y - 1, lines[0], "the new window does not start under the separator");
	// The status window follows the new window with no separator between them.
	assert.equal(rectOf(winOn(api.statusBuf())).y, rect.y + rect.height, "a separator stands between the new window and the status window");
	assert.equal(rectOf(winOn(api.footerBuf())).y, ROWS - 1, "the footer is not the last row");
});

await testAsync("a reload puts the context back on the current window's buffer", async () => {
	reset();
	const win = open(solid("tree", "T"), true, { split: "right" });
	frame();
	assert.equal(api.getModes().current().context, "tree");

	// pi's /reload: the modules are re-evaluated and the extension starts a new host.
	reloadFactory({
		on: (name, fn) => reloadHandlers.set(name, fn),
		registerCommand() {},
		registerEntryRenderer() {},
		appendEntry() {},
	});
	await reloadHandlers.get("session_start")({}, ctx);

	assert.deepEqual(ownIds(), [1, win.id], "the reload dropped the windows");
	assert.deepEqual(api.listWins().filter(isDock).map((w) => w.buf), dockBufs(), "the reload dropped the dock windows");
	frame();
	assert.equal(api.getModes().current().context, "tree", "the reload left the context on the session");

	// Naming the window that is already current puts its buffer's context back.
	api.getModes().focus("session");
	frame();
	assert.equal(api.getModes().current().context, "session");
	api.setCurrentWin(win);
	assert.equal(api.getModes().current().context, "tree", "naming the current window did not restore its context");
});

test("renderer-start listeners add up instead of replacing each other", () => {
	const calls = [];
	const stopA = rendererStart.onRendererStart(() => calls.push("A"));
	const stopB = rendererStart.onRendererStart(() => calls.push("B"));
	tui.start();
	assert.deepEqual(calls, ["A", "B"], "a renderer-start listener replaced the other");
	stopA();
	calls.length = 0;
	tui.start();
	assert.deepEqual(calls, ["B"], "a stopped listener still ran");
	stopB();
});

test("a buffer's mouse hook gets events in its window's cells, and a press it takes makes the window current", () => {
	reset();
	const seen = [];
	let take = true;
	const buf = api.createBuf({
		context: "tree",
		render: (width, height) => Array.from({ length: height }, () => "M".repeat(width)),
		mouse(event) {
			seen.push({ type: event.type, x: event.x, y: event.y });
			return take;
		},
	});
	const win = open(buf, false, { split: "right" });
	assert.equal(api.getCurrentWin().id, 1, "the window opened current");
	const rect = rectOf(win);
	const press = { type: "press", button: "left", x: 0, y: 0, screenX: rect.x + 2, screenY: rect.y + 3, width: 0, height: 0, shift: false, alt: false, ctrl: false };
	assert.equal(tui.dispatchMouseToLayout(press)?.target.component, win.pane, "pi did not route the press to the buffer's pane");
	assert.deepEqual(seen, [{ type: "press", x: 2, y: 3 }], "the hook did not get the press in the window's cells");
	assert.equal(api.getCurrentWin().id, win.id, "a press the buffer took did not make its window current");

	// A buffer that declines leaves the event to pi, and the current window stays where it is.
	api.setCurrentWin(api.listWins()[0]);
	take = false;
	assert.equal(tui.dispatchMouseToLayout(press)?.target.component === win.pane, false, "a declined press was still the pane's");
	assert.equal(api.getCurrentWin().id, 1, "a declined press made the window current");
	reset();
});

test("a buffer that draws more rows than its window gets window cells, and the row it drew under the pointer", () => {
	reset();
	const seen = [];
	const buf = api.createBuf({
		context: "tree",
		render: (width) => Array.from({ length: 60 }, (_, row) => `row ${row}`.padEnd(width)),
		mouse(event) {
			seen.push({ y: event.y, row: event.row, height: event.height });
			return true;
		},
	});
	const win = open(buf, false, { split: "right" });
	api.winScroll(win, 5);
	frame();
	const rect = rectOf(win);
	const drawn = plain(frame()[rect.y + 2]).slice(rect.x).trim();
	const press = { type: "press", button: "left", x: 0, y: 0, screenX: rect.x + 1, screenY: rect.y + 2, width: 0, height: 0, shift: false, alt: false, ctrl: false };
	tui.dispatchMouseToLayout(press);
	assert.deepEqual(seen, [{ y: 2, row: 7, height: rect.height }], "the hook did not get the window's cell and the drawn row");
	assert.equal(drawn, "row 7", "the row under the pointer is not the one the event names");
	reset();
});

test("while a dialog of pi's has the focus, a buffer's hook gets no event and its window does not become current", () => {
	reset();
	const seen = [];
	const buf = api.createBuf({
		context: "tree",
		render: (width, height) => Array.from({ length: height }, () => "D".repeat(width)),
		mouse(event) {
			seen.push(event.type);
			return true;
		},
	});
	const win = open(buf, false, { split: "right" });
	const dialog = { render: () => ["Summarize branch?"], invalidate() {}, handleInput() {} };
	tui.setFocus(dialog);
	const rect = rectOf(win);
	const press = { type: "press", button: "left", x: 0, y: 0, screenX: rect.x + 1, screenY: rect.y + 1, width: 0, height: 0, shift: false, alt: false, ctrl: false };
	assert.equal(tui.dispatchMouseToLayout(press)?.target.component, win.pane, "the press fell through to pi under the dialog");
	assert.deepEqual(seen, [], "the hook got a press while the dialog had the focus");
	assert.equal(api.getCurrentWin().id, 1, "the press made the window current under the dialog");
	assert.equal(tui.getFocusedComponent(), dialog, "the press took the focus from the dialog");
	tui.setFocus(editor);
	tui.dispatchMouseToLayout(press);
	assert.deepEqual(seen, ["press"], "the hook got nothing once the dialog closed");
	reset();
});

test("a buffer without a mouse hook leaves every event to pi, and one that throws is reported once", () => {
	reset();
	const plainWin = open(solid("tree", "P"), false, { split: "right" });
	const rect = rectOf(plainWin);
	const press = { type: "press", button: "left", x: 0, y: 0, screenX: rect.x + 1, screenY: rect.y + 1, width: 0, height: 0, shift: false, alt: false, ctrl: false };
	assert.notEqual(tui.dispatchMouseToLayout(press)?.target.component, plainWin.pane, "a buffer with no hook took the press");
	reset();

	// The log reports a message once per process, so an earlier check's failure would hide this one.
	logApi.clearLog();
	const before = notes.length;
	const broken = open(api.createBuf({ context: "tree", render: (width, height) => Array.from({ length: height }, () => "B".repeat(width)), mouse: () => { throw new Error("boom"); } }), false, { split: "right" });
	const at = rectOf(broken);
	const hit = { ...press, screenX: at.x + 1, screenY: at.y + 1 };
	assert.notEqual(tui.dispatchMouseToLayout(hit)?.target.component, broken.pane, "a hook that threw kept the press");
	tui.dispatchMouseToLayout(hit);
	const told = notes.slice(before).filter((line) => line.includes("mouse event"));
	assert.equal(told.length, 1, "a throwing hook was not reported exactly once: " + JSON.stringify(notes.slice(before)));
	assert.throws(() => api.createBuf({ context: "tree", render: () => [], mouse: 1 }), /mouse hook must be a function/);
	reset();
});


// ── Float windows ─────────────────────────────────────────────────────────────────────────────

test("a float window opens outside the tree and draws its buffer as one overlay", () => {
	reset();
	const win = api.openWin(solid("tree", "F"), false, { float: { anchor: "top-left", row: 2, col: 3, width: 10, height: 3 } });
	frame();
	assert.equal(api.listWins().at(-1).id, win.id, "the float is not the last window in listWins");
	assert.deepEqual(floatWins(), [win], "the float is not in the float list");
	assert.ok(!treeWins().includes(win), "the float is a leaf of the tree");
	assert.deepEqual(rowsWith("F"), [2, 3, 4], "the float did not draw the rows its row asked for");
	assert.equal(count("F"), 10, "the float did not draw the columns its width asked for");
	assert.equal(plain(frame()[2]).slice(3, 13), "F".repeat(10), "the float is not at its column");
	assert.deepEqual(floatRect(win), { x: 3, y: 2, width: 10, height: 3 }, "rectOf is not the float's drawn bounds");
	assert.ok(!windowApi.bodyWins().includes(win), "bodyWins counts a float as a body window");
});

test("a float's height auto takes the rows its buffer draws, and its rows are fitted as a pane fits them", () => {
	reset();
	const loose = api.createBuf({ context: "tree", render: () => ["0123456789abcdef", "x\r\ny"] });
	const win = api.openWin(loose, false, { float: { anchor: "bottom-right", width: 6, height: "auto" } });
	frame();
	assert.deepEqual(floatRect(win), { x: COLUMNS - 6, y: ROWS - 2, width: 6, height: 2 }, "an auto float is not as tall as the rows it drew");
	assert.deepEqual([...win.view.render(6)].map(plain), ["012345", "x y"], "the float did not fit its rows as a pane fits them");
	assert.equal(plain(frame()[ROWS - 2]).slice(COLUMNS - 6), "012345", "the fitted row is not on the frame");
});

test("a float marked glass blends the rows behind it", () => {
	reset();
	const glassed = api.createBuf({ context: "tree", render: () => [glassApi.glass("GLASS")] });
	api.openWin(glassed, false, { float: { anchor: "top-left", width: 8, height: 1, glass: true } });
	const rows = frame();
	assert.ok(!rows.join("\n").includes("tui:glass"), "the glass marker leaked to the frame");
	assert.ok(plain(rows[0]).includes("GLASS"), "the glass float did not draw its row");
});

test("window functions treat a float as a window outside the tree", () => {
	reset();
	const buf = api.createBuf({ context: "tree", render: () => ["FLOAT"] });
	const win = api.openWin(buf, false, { float: { anchor: "center", width: 20, height: 1 } });
	const other = api.createBuf({ context: "side", render: () => ["OTHER"] });
	frame();
	// setCurrentWin works on a float, and its buffer's context becomes current.
	api.setCurrentWin(win);
	assert.equal(api.getCurrentWin().id, win.id, "setCurrentWin did not make the float current");
	assert.equal(api.getModes().current().context, "tree", "the float's buffer's context did not become current");
	// winSetBuf changes what the float draws.
	api.winSetBuf(win, other);
	frame();
	assert.match(screen(), /OTHER/, "winSetBuf did not change what the float draws");
	assert.equal(win.buf, other);
	assert.equal(tui.getFocusedComponent(), win.view, "winSetBuf on the current float moved pi-tui's focus back to the editor");
	// winMove needs a place in the tree: it throws for a float, and the float stays current.
	assert.throws(() => windowApi.winMove(win, { split: "left" }), /is a float/);
	assert.equal(api.getCurrentWin().id, win.id, "a refused winMove changed the current window");
	// resizeCurrent does nothing for a float.
	windowApi.resizeCurrent("row", 1);
	frame();
	assert.equal(floatRect(win).width, 20, "resizeCurrent resized a float");
	// The last-window guard counts the tree's body windows only: a float never stands in for them.
	assert.equal(api.winClose(api.listWins()[0]), false, "a float stood in for the last body window");
	// winClose always closes a float, even the only window on its buffer, and emits WinClosed.
	const closed = [];
	const off = api.on("WinClosed", (each) => closed.push(each));
	assert.equal(api.winClose(win), true, "winClose refused a float");
	off();
	assert.deepEqual(closed, [win], "closing a float emitted no WinClosed");
	assert.ok(!api.listWins().includes(win), "the closed float stayed in listWins");
	assert.deepEqual(floatWins(), [], "the closed float stayed in the float list");
	assert.ok(api.listBufs().includes(other), "closing a float deleted its buffer");
	assert.notEqual(api.getCurrentWin()?.id, win.id, "the closed float stayed current");
});

test("winSetConfig moves and resizes a float, and names a float's config only for a float", () => {
	reset();
	const buf = api.createBuf({ context: "tree", render: () => ["CFG"] });
	const win = api.openWin(buf, false, { float: { anchor: "top-left", width: 6, height: 1 } });
	frame();
	assert.deepEqual(floatRect(win), { x: 0, y: 0, width: 6, height: 1 }, "the float did not open where its anchor asked");
	api.winSetConfig(win, { float: { anchor: "bottom-right", width: 8 } });
	frame();
	assert.deepEqual(floatRect(win), { x: COLUMNS - 8, y: ROWS - 1, width: 8, height: 1 }, "winSetConfig did not move and widen the float");
	assert.throws(() => api.winSetConfig(api.listWins()[0], { float: { width: 3 } }), /is not a float/);
	assert.throws(() => api.openWin(buf, false, { float: { anchor: "nowhere" } }), /anchor/);
	assert.throws(() => api.openWin(buf, false, { float: { width: 0 } }), /positive number of cells/);
});

test("a float's layout places it each frame, and false hides it for that frame", () => {
	reset();
	let hidden = false;
	const buf = api.createBuf({ context: "tree", render: () => ["LAYOUT"] });
	const win = api.openWin(buf, false, {
		float: { anchor: "top-left", row: 1, height: 1, layout: (columns) => (hidden ? false : { width: Math.max(10, Math.floor(columns / 3)) }) },
	});
	frame();
	const wide = Math.floor(COLUMNS / 3);
	assert.equal(floatRect(win).width, wide, "the layout's width did not place the float");
	assert.match(screen(), /LAYOUT/);
	hidden = true;
	frame();
	assert.equal(tui.hasOverlay(), false, "a hidden float stayed in pi-tui's overlay stack");
	assert.ok(!screen().includes("LAYOUT"), "a hidden float still drew");
	assert.equal(floatRect(win), undefined, "a hidden float reported bounds");
	hidden = false;
	frame();
	assert.ok(tui.hasOverlay(), "the float did not come back");
	assert.equal(floatRect(win).width, wide, "the float did not come back at the layout's width");
	assert.match(screen(), /LAYOUT/);
});

test("a focusable float that its layout hides at first takes pi-tui's focus on the frame it shows", () => {
	reset();
	let shown = false;
	const buf = api.createBuf({ context: "side", render: () => ["SHOWN LATER"] });
	const win = api.openWin(buf, true, { float: { anchor: "center", width: 12, height: 1, layout: () => (shown ? {} : false) } });
	frame();
	assert.equal(api.getCurrentWin().id, win.id, "the float did not become current");
	assert.equal(tui.getFocusedComponent(), editor, "a float its layout hid took pi-tui's focus");
	assert.ok(!screen().includes("SHOWN LATER"), "a float its layout hid drew");
	shown = true;
	frame();
	assert.ok(screen().includes("SHOWN LATER"), "the float did not show");
	assert.equal(tui.getFocusedComponent(), win.view, "the float did not take pi-tui's focus on the frame it showed");
	api.setCurrentWin(api.listWins()[0]);
	frame();
	assert.equal(tui.getFocusedComponent(), editor, "leaving the float did not take pi-tui's focus back");
});

test("ctrl+w w visits a focusable float and ctrl+w h, j, k and l pass it over", () => {
	reset();
	const aside = open(solid("side", "T"), true, { split: "right" });
	frame();
	// A focusable float between the two windows' columns, and one that ctrl+w passes over.
	const near = api.openWin(solid("bar", "F"), false, { float: { anchor: "top-left", row: 0, col: 29, width: 2, height: 2 } });
	const quiet = api.openWin(solid("bar", "Q"), false, { float: { anchor: "bottom-left", width: 4, height: 1, focusable: false } });
	frame();
	assert.deepEqual(floatRect(near), { x: 29, y: 0, width: 2, height: 2 }, "the float is not where its row and column asked");
	assert.equal(api.getModes().current().mode, "normal", "the test's context is not in normal mode");
	api.setCurrentWin(aside);
	ctrlW("h");
	assert.equal(api.getCurrentWin().id, 1, "ctrl+w h landed on a float");
	ctrlW("l");
	assert.equal(api.getCurrentWin().id, aside.id, "ctrl+w l landed on a float");
	ctrlW("k");
	assert.equal(api.getCurrentWin().id, aside.id, "ctrl+w k landed on a float");
	ctrlW("j");
	assert.equal(api.getCurrentWin().id, winOn(api.promptBuf()).id, "ctrl+w j did not move down to the prompt window");
	// Cycling from the footer window, whose context takes normal keys: the next focusable window in
	// layout order is the focusable float.
	api.setCurrentWin(winOn(api.footerBuf()));
	ctrlW("w");
	assert.equal(api.getCurrentWin().id, near.id, "ctrl+w w did not visit the focusable float");
	// From the float, the next focusable is window 1: the float that takes no focus is skipped.
	ctrlW("w");
	assert.equal(api.getCurrentWin().id, 1, "ctrl+w w stopped at a float that is not focusable");
	api.setCurrentWin(quiet);
	assert.equal(api.getCurrentWin().id, quiet.id, "setCurrentWin did not reach a float that is not focusable");
});

test("closing a capturing overlay gives pi-tui's focus back to the prompt, not to a float that is not current", () => {
	reset();
	// The timeline pane as its extension opens it: a focusable float that is nobody's current window.
	const rail = api.openWin(solid("bar", "R"), false, { float: { anchor: "top-right", width: 2, height: 2 } });
	frame();
	assert.equal(api.getCurrentWin().id, 1, "the float became the current window");
	assert.ok(tui.getFocusedComponent() === editor, "a float that is not current took pi-tui's focus");
	// pi-tui's transcript search: a capturing overlay that takes the keys and closes on its own.
	const box = { render: () => ["SEARCH"], handleInput() {}, invalidate() {} };
	const search = tui.showOverlay(box, { anchor: "top-right", width: 8 });
	assert.equal(tui.getFocusedComponent(), box, "the search overlay did not take pi-tui's focus");
	search.hide();
	assert.ok(tui.getFocusedComponent() === editor, "closing the overlay handed pi-tui's focus to a float that is not current");
	const routed = listener("j");
	assert.equal(routed?.consume, true, "a key reached the float instead of the session after the overlay closed");
	frame();
	assert.equal(api.getCurrentWin().id, 1, "the key landed in the float's window");
	assert.equal(floatRect(rail).width, 2, "the float is not where it was opened");
});

test("entering a focusable float routes its context's keys, and leaving it gives pi-tui's focus back", () => {
	reset();
	const ran = [];
	const unbound = [];
	const undoContext = api.registerContext({ id: "float.ctx", modes: { normal: true }, defaultMode: "normal" });
	const undoCommand = api.registerCommand("test.floatKey", { description: "Float key", run: () => ran.push("float") });
	const undoSurface = api.registerSurface({
		context: "float.ctx",
		owns: () => false,
		unbound: (event) => {
			unbound.push(event.data);
			return true;
		},
	});
	const undoLayer = api.setLayer({ source: "test.float-keys", priority: api.EXTENSION_PRIORITY, bindings: { "float.ctx:normal": { x: "test.floatKey" } } });
	try {
		const buf = api.createBuf({ context: "float.ctx", render: () => ["KEYS"] });
		const win = api.openWin(buf, true, { float: { anchor: "center", width: 20, height: 1 } });
		frame();
		assert.equal(api.getCurrentWin().id, win.id, "openWin with enter did not make the float current");
		assert.equal(api.getModes().current().context, "float.ctx", "the float's buffer's context did not become current");
		assert.equal(tui.getFocusedComponent(), win.view, "pi-tui's focus is not on the float's overlay");
		press("x");
		assert.deepEqual(ran, ["float"], "the float's context did not route its key");
		// An unbound key goes through the context surface's unbound hook, as for any window.
		const routed = listener("z");
		frame();
		assert.equal(routed?.consume, true, "an unbound key reached pi from the float");
		assert.deepEqual(unbound, ["z"], "the context surface's unbound hook got no key");
		// Leaving the float for the session window gives pi-tui's focus back to the prompt.
		api.setCurrentWin(api.listWins()[0]);
		frame();
		assert.equal(tui.getFocusedComponent(), editor, "leaving the float did not take pi-tui's focus back");
		assert.equal(api.getModes().current().context, "session", "the session window's context did not become current");
		press("x");
		assert.deepEqual(ran, ["float"], "the key still reached the float's context after leaving");
		// A float that ctrl+w passes over never takes pi-tui's focus, though setCurrentWin reaches it.
		const quiet = api.openWin(api.createBuf({ context: "float.ctx", render: () => ["QUIET"] }), true, {
			float: { anchor: "center", width: 10, height: 1, focusable: false },
		});
		frame();
		assert.equal(api.getCurrentWin().id, quiet.id, "setCurrentWin did not reach a float that is not focusable");
		assert.equal(api.getModes().current().context, "float.ctx", "a float that takes no focus did not make its context current");
		assert.equal(tui.getFocusedComponent(), editor, "a float that takes no focus took pi-tui's focus");
	} finally {
		undoLayer();
		undoSurface();
		undoCommand();
		undoContext();
	}
});

test("a float's buffer gets the mouse in its own cells, and a press it takes makes the float current", () => {
	reset();
	const seen = [];
	const buf = api.createBuf({
		context: "tree",
		render: (_width, height) => Array.from({ length: height }, () => "MOUSE"),
		mouse: (event) => {
			seen.push({ type: event.type, x: event.x, y: event.y, row: event.row, width: event.width, height: event.height });
			return event.type === "press";
		},
	});
	const win = api.openWin(buf, false, { float: { anchor: "top-left", row: 1, col: 2, width: 10, height: 2 } });
	frame();
	const press = { type: "press", button: "left", x: 0, y: 0, screenX: 4, screenY: 2, width: 0, height: 0, shift: false, alt: false, ctrl: false };
	const hit = tui.dispatchMouseToOverlay(press);
	assert.equal(hit.hit, true, "the press missed the float");
	assert.deepEqual(seen, [{ type: "press", x: 2, y: 1, row: 1, width: 10, height: 2 }], "the hook did not get the float's own cells");
	assert.equal(api.getCurrentWin().id, win.id, "a press the buffer took did not make the float current");
	// A current: false return takes the event and leaves the current window where it is.
	const other = api.openWin(api.createBuf({ context: "side", render: () => ["STILL"], mouse: () => ({ current: false }) }), false, {
		float: { anchor: "bottom-left", width: 6, height: 1 },
	});
	frame();
	const at = floatRect(other);
	tui.dispatchMouseToOverlay({ ...press, screenX: at.x + 1, screenY: at.y });
	assert.equal(api.getCurrentWin().id, win.id, "a float that takes the event without wanting it became current");
});

// ── Component buffers ─────────────────────────────────────────────────────────────────────────

/** A live component that fills its width with `ch`, draws `rows` rows, and records its mouse events. */
function liveComponent(ch, rows) {
	return {
		seen: [],
		invalidated: 0,
		render(width) {
			return Array.from({ length: rows }, () => ch.repeat(width));
		},
		handleMouse(event) {
			this.seen.push({ type: event.type, x: event.x, y: event.y });
			return { handled: true };
		},
		invalidate() {
			this.invalidated++;
		},
	};
}

test("a component buffer is its window's own layout child, and pi routes the mouse to the component", () => {
	reset();
	const component = liveComponent("C", 40);
	const buf = api.createBuf({ context: "tree", component });
	assert.equal(buf.kind, "component");
	assert.equal(buf.owner, "caller");
	const win = open(buf, false, { split: "right" });
	assert.equal(win.view, component, "the window's view is not the buffer's component");
	assert.equal(win.pane, undefined, "a component buffer's window got a pane");
	const rect = rectOf(win);
	assert.ok(rect && rect.width > 0, "the component has no box in the frame");
	assert.deepEqual(rowsWith("C").length, rect.height, "the component was not clipped to its window's rows");
	assert.equal(count("C"), rect.width, "the component was not drawn at its window's width");
	assert.equal(clickAt(rect.x + 2, rect.y + 1), component, "pi did not route the press to the component itself");
	assert.deepEqual(component.seen, [{ type: "press", x: 2, y: 1 }], "the component did not get the press in its own cells");
	assert.equal(api.getCurrentWin().id, win.id, "a press the component took did not make its window current");
	const before = component.invalidated;
	bufferApi.bufRedraw(buf);
	assert.ok(component.invalidated > before, "bufRedraw did not invalidate the component");
	reset();
});

test("a component buffer shows in one window at a time, and bufDelete closes it", () => {
	reset();
	const buf = api.createBuf({ context: "tree", component: liveComponent("K", 2) });
	const win = open(buf, false, { split: "right" });
	assert.throws(() => api.openWin(buf, false, { split: "below" }), new RegExp(`already shown in window ${win.id}`));
	assert.throws(() => api.openWin(buf, false, { float: { width: 4, height: 2 } }), new RegExp(`already shown in window ${win.id}`));
	const other = open(solid("tree", "O"), false, { split: "below" });
	assert.throws(() => api.winSetBuf(other, buf), new RegExp(`already shown in window ${win.id}`));
	assert.equal(other.buf.kind, "lines", "a refused winSetBuf changed the window's buffer");
	api.bufDelete(buf);
	assert.ok(!api.listWins().includes(win), "bufDelete left the component's window open");
	assert.ok(!api.listBufs().includes(buf), "bufDelete left the buffer");
	assert.throws(() => api.createBuf({ context: "tree", component: {} }), /needs a pi-tui component/);
	assert.throws(() => api.createBuf({ context: "tree", component: liveComponent("X", 1), render: () => [] }), /not both/);
	reset();
});

test("a component buffer in a float draws in the overlay and takes the overlay's mouse events", () => {
	reset();
	const component = liveComponent("Q", 5);
	const buf = api.createBuf({ context: "tree", component });
	const win = api.openWin(buf, false, { float: { anchor: "top-left", row: 1, col: 2, width: 6, height: 2 } });
	frame();
	assert.deepEqual(rowsWith("Q"), [1, 2], "the float did not cut the component at its height");
	assert.equal(count("Q"), 6, "the float did not draw the component at its width");
	const press = { type: "press", button: "left", x: 0, y: 0, screenX: 4, screenY: 2, width: 0, height: 0, shift: false, alt: false, ctrl: false };
	const hit = tui.dispatchMouseToOverlay(press);
	assert.equal(hit.result?.handled, true, "the component's result did not reach pi");
	assert.deepEqual(component.seen, [{ type: "press", x: 2, y: 1 }], "the component did not get the float's cells");
	assert.equal(api.getCurrentWin().id, win.id, "a press the component took did not make the float current");
	reset();
});

test("while a dialog of pi's has the focus, a component buffer in a split gets no mouse event", () => {
	reset();
	const component = liveComponent("G", 40);
	const win = open(api.createBuf({ context: "tree", component }), false, { split: "right" });
	const dialog = { render: () => ["Summarize branch?"], invalidate() {}, handleInput() {} };
	tui.setFocus(dialog);
	const rect = rectOf(win);
	const press = { type: "press", button: "left", x: 0, y: 0, screenX: rect.x + 1, screenY: rect.y + 1, width: 0, height: 0, shift: false, alt: false, ctrl: false };
	assert.ok(tui.dispatchMouseToLayout(press)?.handled, "the press fell through to pi under the dialog");
	assert.deepEqual(component.seen, [], "the component got a press while the dialog had the focus");
	assert.equal(api.getCurrentWin().id, 1, "the press made the window current under the dialog");
	assert.equal(tui.getFocusedComponent(), dialog, "the press took the focus from the dialog");
	tui.setFocus(editor);
	tui.dispatchMouseToLayout(press);
	assert.deepEqual(component.seen, [{ type: "press", x: 1, y: 1 }], "the component got nothing once the dialog closed");
	reset();
});

test("a layout that names a component buffer twice throws before it opens a window", () => {
	reset();
	const a = api.createBuf({ context: "tree", component: liveComponent("A", 2) });
	const b = api.createBuf({ context: "tree", component: liveComponent("B", 2) });
	const before = [...winState().wins.keys()];
	assert.throws(() => api.openLayout({ dir: "row", children: [{ buf: a }, { buf: b }, { buf: a }] }), /component buffer \d+ in one window/);
	assert.deepEqual([...winState().wins.keys()], before, "the failed layout left a window behind");
	assert.equal(winState().sessionWin.buf, api.sessionBuf(), "the failed layout changed the target's buffer");
	const shown = open(b, false, { split: "right" });
	assert.throws(() => api.openLayout({ dir: "row", children: [{ buf: a }, { buf: b }] }), new RegExp(`already shown in window ${shown.id}`));
	assert.equal(winState().sessionWin.buf, api.sessionBuf(), "the refused layout changed the target's buffer");
	reset();
});

test("a state from before component buffers gains kind and owner, and keeps pi's views", () => {
	reset();
	const s = winState();
	const line = api.createBuf({ context: "tree", render: () => [] });
	const views = { status: s.status.component, prompt: s.prompt.component, footer: s.footer.component };
	const transcriptView = s.session.component;
	for (const buf of [s.session, s.status, s.prompt, s.footer, line]) {
		delete buf.kind;
		delete buf.owner;
		delete buf.component;
	}
	s.mount.transcript = transcriptView;
	s.mount.views = views;
	assert.equal(api.sessionBuf().kind, "component");
	assert.equal(api.sessionBuf().component, transcriptView, "the session buffer lost pi's transcript");
	assert.equal(api.promptBuf().component, views.prompt, "the prompt buffer lost pi's prompt view");
	assert.equal(api.promptBuf().owner, "pi");
	assert.equal(line.kind, "lines");
	assert.equal(line.owner, "caller");
	delete s.mount.transcript;
	delete s.mount.views;
	reset();
});

test("an action strip in a float takes a hover, then a press and release that pick the chip", () => {
	reset();
	const { ActionStrip } = stripModule;
	const picked = [];
	const strip = new ActionStrip([{ label: "alpha" }, { label: "beta" }], "test cell", theme, (action) => picked.push(action?.label));
	const buf = api.createBuf({ context: "tree", component: strip });
	const win = api.openWin(buf, false, { float: { anchor: "top-left", row: 3, col: 0, width: strip.width, height: 2 } });
	frame();
	const betaX = plain(frame()[3]).indexOf("beta");
	assert.ok(betaX > 0, "the strip did not draw its chips");
	// pi-tui's parsed mouse events count cells from 0. Button 35 is a move with no button held.
	const raw = (release, button) => ({ button, x: betaX, y: 3, release });
	tui.handleMouseEvent(raw(false, 35));
	assert.equal(strip.selected, 1, "the hover did not select the chip under the pointer");
	tui.handleMouseEvent(raw(false, 0));
	assert.equal(api.getCurrentWin().id, win.id, "the press did not make the float current");
	tui.handleMouseEvent(raw(true, 0));
	assert.deepEqual(picked, ["beta"], "the press and release did not pick the chip under the pointer");
	reset();
});

test("pi's buffers cannot leave the tree for a float", () => {
	reset();
	for (const buf of [api.sessionBuf(), ...dockBufs()]) {
		assert.equal(buf.owner, "pi");
		assert.throws(() => api.openWin(buf, false, { float: { width: 4, height: 2 } }), /only the tree lays out/);
	}
	reset();
});

test("bufDelete closes every float on the buffer", () => {
	reset();
	const buf = api.createBuf({ context: "tree", render: () => ["BYE"] });
	const one = api.openWin(buf, false, { float: { anchor: "top-left", row: 0, col: 0, width: 5, height: 1 } });
	const two = api.openWin(buf, false, { float: { anchor: "top-left", row: 2, col: 0, width: 5, height: 1 } });
	frame();
	assert.deepEqual(floatWins(), [one, two], "the floats are not both open");
	const closed = [];
	const deleted = [];
	const off = api.on("WinClosed", (each) => closed.push(each));
	const offBuf = api.on("BufDelete", (each) => deleted.push(each));
	api.bufDelete(buf);
	off();
	offBuf();
	assert.deepEqual(closed, [one, two], "bufDelete did not close every float on the buffer");
	assert.deepEqual(deleted, [buf], "bufDelete did not emit BufDelete");
	assert.deepEqual(floatWins(), [], "a float outlived its buffer");
	assert.ok(!api.listWins().includes(one), "a closed float stayed in listWins");
	assert.ok(!api.listBufs().includes(buf), "the buffer was not deleted");
});

test("a float outlives leaving fullscreen and the next mount attaches its overlay again", () => {
	reset();
	const buf = api.createBuf({ context: "tree", render: () => ["FLOATING"] });
	const win = api.openWin(buf, false, { float: { anchor: "center", width: 12, height: 1 } });
	frame();
	assert.match(screen(), /FLOATING/);
	assert.ok(win.view !== undefined, "the float has no view while a mount exists");
	const closed = [];
	const off = api.on("WinClosed", (each) => closed.push(each));
	tui.setLayoutRoot(undefined);
	assert.equal(winState().mount, undefined, "the mount outlived fullscreen");
	assert.equal(tui.hasOverlay(), false, "the float stayed on the renderer after leaving fullscreen");
	assert.equal(win.view, undefined, "a float kept its view without a mount");
	assert.ok(api.listWins().includes(win), "leaving fullscreen closed the float");
	assert.ok(!closed.includes(win), "leaving fullscreen closed the float");
	tui.setLayoutRoot(root);
	frame();
	off();
	assert.ok(win.view !== undefined, "the next mount did not attach the float again");
	assert.match(screen(), /FLOATING/, "the float did not draw on the next mount");
	assert.deepEqual(floatRect(win), { x: Math.floor((COLUMNS - 12) / 2), y: Math.floor((ROWS - 1) / 2), width: 12, height: 1 }, "the float did not come back where it was");
});

test("while a dialog of pi's has the focus, a float's hook gets no event and the float does not become current", () => {
	reset();
	const seen = [];
	const buf = api.createBuf({
		context: "tree",
		render: (_width, height) => Array.from({ length: height }, () => "FLOAT"),
		mouse: (event) => {
			seen.push(event.type);
			return true;
		},
	});
	const win = api.openWin(buf, false, { float: { anchor: "top-left", row: 1, col: 2, width: 10, height: 2 } });
	frame();
	const dialog = { render: () => ["Summarize branch?"], invalidate() {}, handleInput() {} };
	tui.setFocus(dialog);
	const at = { x: 0, y: 0, screenX: 3, screenY: 2, width: 0, height: 0, shift: false, alt: false, ctrl: false };
	tui.dispatchMouseToOverlay({ ...at, type: "move", button: "none" });
	assert.deepEqual(seen, [], "the hook got a move while the dialog had the focus");
	tui.dispatchMouseToOverlay({ ...at, type: "press", button: "left" });
	assert.deepEqual(seen, [], "the hook got a press while the dialog had the focus");
	assert.equal(api.getCurrentWin().id, 1, "the press made the float current under the dialog");
	assert.equal(tui.getFocusedComponent(), dialog, "the press took the focus from the dialog");
	tui.setFocus(editor);
	tui.dispatchMouseToOverlay({ ...at, type: "press", button: "left" });
	assert.deepEqual(seen, ["press"], "the hook got nothing once the dialog closed");
	assert.equal(api.getCurrentWin(), win, "the press did not make the float current once the dialog closed");
	reset();
});

test("winSetConfig keeps a float's focusable in sync and drops focus when it turns false", () => {
	reset();
	const buf = api.createBuf({ context: "tree", render: () => ["CFG"] });
	const win = api.openWin(buf, true, { float: { anchor: "top-left", width: 6, height: 1 } });
	frame();
	assert.equal(tui.getFocusedComponent(), win.view, "the float did not open with pi-tui's focus");
	api.winSetConfig(win, { focusable: false });
	assert.equal(win.focusable, false, "winSetConfig did not make the float non-focusable");
	assert.equal(floatEntry(win).config.focusable, false, "winSetConfig did not keep focusable in the float's config");
	assert.equal(tui.getFocusedComponent(), editor, "a current float made non-focusable kept pi-tui's focus");
	api.winSetConfig(win, { float: { width: 9 } });
	assert.equal(win.focusable, false, "a later float update turned focusable back on");
	frame();
	assert.equal(floatRect(win).width, 9, "the float update did not resize the float");
	api.winSetConfig(win, { focusable: true });
	assert.equal(floatEntry(win).config.focusable, true, "winSetConfig did not keep true focusable in the float's config");
	api.winSetConfig(win, { float: { width: 7 } });
	assert.equal(win.focusable, true, "a later float update lost focusable");
	assert.throws(() => api.winSetConfig(win, { float: null }), /a float's config is an object/);
});

test("ctrl+w H, J, K and L do nothing to a float and report no error", () => {
	reset();
	const win = api.openWin(api.createBuf({ context: "tree", render: () => ["EDGE"] }), true, {
		float: { anchor: "center", width: 6, height: 1 },
	});
	frame();
	notes.length = 0;
	for (const key of ["H", "J", "K", "L"]) {
		ctrlW(key);
		assert.equal(api.getCurrentWin(), win, `ctrl+w ${key} changed the current window on a float`);
	}
	assert.deepEqual(notes, [], "moving a float to an edge reported an error: " + JSON.stringify(notes));
	assert.throws(() => windowApi.winMove(win, { split: "left" }), /is a float/);
});

test("a float's invalidate hook runs when pi-tui invalidates its overlay", () => {
	reset();
	let calls = 0;
	const buf = api.createBuf({ context: "tree", render: () => ["INV"], invalidate: () => calls++ });
	api.openWin(buf, false, { float: { anchor: "top-left", width: 6, height: 1 } });
	frame();
	tui.invalidate();
	assert.equal(calls, 1, "pi-tui invalidating the renderer did not run the float buffer's invalidate hook");
	bufferApi.bufRedraw(buf);
	assert.equal(calls, 2, "bufRedraw did not run the float buffer's invalidate hook");
	assert.throws(
		() => api.createBuf({ context: "tree", render: () => [], invalidate: 1 }),
		/invalidate hook must be a function/,
	);
});

test("a refused TUI mode switch leaves floats below another overlay", () => {
	reset();
	const buf = api.createBuf({ context: "tree", render: () => ["F".repeat(10)] });
	api.openWin(buf, false, { float: { anchor: "top-left", row: 0, col: 0, width: 10, height: 1 } });
	frame();
	const dialog = { render: () => ["D".repeat(10)], invalidate() {}, handleInput() {} };
	const other = tui.showOverlay(dialog, { anchor: "top-left", row: 0, col: 0, width: 10, height: 1 });
	try {
		assert.match(plain(frame()[0]).slice(0, 10), /^D+$/, "the other overlay did not draw above the float");
		const fake = {
			renderer: {
				mode: "fullscreen",
				overlayStack: tui.overlayStack,
				get hasOverlayEntries() {
					return tui.hasOverlayEntries;
				},
			},
		};
		const switched = agent.InteractiveMode.prototype.switchTuiMode.call(fake, "regular");
		assert.equal(switched, false, "the switch with another overlay open unexpectedly succeeded");
		assert.equal(tui.hasOverlay(), true, "the float came off the overlay stack on a refused switch");
		assert.match(plain(frame()[0]).slice(0, 10), /^D+$/, "the refused switch put the float above the other overlay");
	} finally {
		other.hide();
	}
	reset();
});

test("a current float hidden by its layout gives pi-tui focus back and takes it again when it shows", () => {
	reset();
	let shown = true;
	const buf = api.createBuf({ context: "side", render: () => ["HIDE"] });
	const win = api.openWin(buf, true, {
		float: { anchor: "center", width: 10, height: 1, layout: () => (shown ? {} : false) },
	});
	frame();
	assert.equal(tui.getFocusedComponent(), win.view, "the float did not take pi-tui's focus");
	shown = false;
	frame();
	assert.equal(api.getCurrentWin(), win, "hiding the float changed the current window");
	assert.equal(tui.getFocusedComponent(), editor, "a hidden current float kept pi-tui's focus");
	shown = true;
	frame();
	assert.equal(tui.getFocusedComponent(), win.view, "the float did not take pi-tui's focus again when it showed");
});

test("a float comes off pi-tui's overlay stack before a TUI mode switch, refused or not", () => {
	reset();
	const buf = api.createBuf({ context: "tree", render: () => ["SWITCH"] });
	api.openWin(buf, false, { float: { anchor: "center", width: 10, height: 1 } });
	frame();
	assert.equal(tui.hasOverlay(), true, "the float did not show");
	let overlayWhenChecked;
	const fake = {
		renderer: {
			mode: "fullscreen",
			get hasOverlayEntries() {
				overlayWhenChecked = tui.hasOverlay();
				return true;
			},
		},
	};
	const switched = agent.InteractiveMode.prototype.switchTuiMode.call(fake, "regular");
	assert.equal(switched, false, "the fake switch unexpectedly succeeded");
	assert.equal(overlayWhenChecked, false, "switchTuiMode saw the float in pi-tui's overlay stack");
	assert.equal(tui.hasOverlay(), true, "the float did not come back after the refused switch");
	assert.match(screen(), /SWITCH/, "the restored float did not draw");
});

test("a float is off the renderer after a successful TUI mode switch and keeps its window", () => {
	reset();
	const buf = api.createBuf({ context: "tree", render: () => ["SWITCHED"] });
	const win = api.openWin(buf, false, { float: { anchor: "center", width: 10, height: 1 } });
	frame();
	const modeKey = Symbol.for("pi-neo-pi/interactive-mode.v1");
	const fake = {
		renderer: tui,
		options: { tuiMode: "fullscreen" },
		fullscreenLayoutRoot: root,
		onRightClickPaste: undefined,
		settingsManager: {
			getFullscreenCopyOnSelect: () => false,
			getFullscreenWheelScrollLines: () => undefined,
			getShowTerminalProgress: () => false,
		},
		handleCtrlZ() {},
		themeController: { rebindTui() {} },
		rebindExtensionTerminalInputListeners() {},
		session: {},
		mountInteractiveTui: agent.InteractiveMode.prototype.mountInteractiveTui,
	};
	globalThis[modeKey] = { ui: createInteractiveTuiReference(() => fake.renderer) };
	let overlayWhenChecked;
	const descriptor = Object.getOwnPropertyDescriptor(tui, "hasOverlayEntries");
	Object.defineProperty(tui, "hasOverlayEntries", {
		configurable: true,
		get() {
			overlayWhenChecked = tui.hasOverlay();
			return overlayWhenChecked;
		},
	});
	try {
		const switched = agent.InteractiveMode.prototype.switchTuiMode.call(fake, "regular", false, false);
		assert.equal(switched, true, "the switch did not succeed");
		assert.equal(overlayWhenChecked, false, "switchTuiMode saw the float in pi-tui's overlay stack");
		assert.notEqual(fake.renderer, tui, "the switch did not build a new renderer");
		assert.equal(tui.hasOverlay(), false, "the float stayed on the old renderer");
		// Regular mode has no mount: the float window keeps its buffer with no view, and draws nothing.
		assert.ok(api.listWins().includes(win), "the float window closed with the switch");
		assert.equal(win.view, undefined, "the float kept a view in regular mode");
	} finally {
		if (descriptor) Object.defineProperty(tui, "hasOverlayEntries", descriptor);
		else delete tui.hasOverlayEntries;
		delete globalThis[modeKey];
		fake.renderer?.stop?.({ preserveScreen: true });
	}
});

/** A component that draws `count` rows of `label`. */
const locateRows = (label, count) => ({
	render: (width) => Array.from({ length: count }, (_, row) => `${label} ${row}`.padEnd(width)),
	invalidate() {},
});

/** A separate renderer: a container with a marker below one lead row, above a scroll view. */
function locateFixture() {
	const terminal = { columns: 20, rows: 8, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
	const view = new piTui.TuiAltScreen(terminal);
	view.altScreenActive = true;
	const container = new piTui.Container();
	container.addChild(locateRows("lead", 1));
	const marker = locateRows("marker", 2);
	container.addChild(marker);
	const tall = locateRows("tall", 10);
	const doc = new piTui.Container();
	doc.addChild(tall);
	const transcript = new piTui.ScrollView(doc, { primary: true });
	const layoutRoot = new piTui.VStack([
		{ component: container, basis: 3, grow: 0, shrink: 1, minSize: 0 },
		{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
	]);
	// Assign the root directly: the patched setLayoutRoot would adopt it as a neo-pi mount.
	view.layoutRoot = layoutRoot;
	view.doRender();
	return { view, marker, tall, transcript };
}

/** Run `fn` with no mount, so `frameRect` reads a renderer's completed frame. */
function withoutMount(fn) {
	const saved = winState().mount;
	winState().mount = undefined;
	try {
		return fn();
	} finally {
		winState().mount = saved;
	}
}

test("frameRect reports a component inside a container on its screen rows", () => {
	withoutMount(() => {
		const { view, marker } = locateFixture();
		assert.deepEqual(neo.ui.frameRect(marker, view), { x: 0, y: 1, width: 20, height: 2 }, "frameRect missed the marker's span inside the container");
	});
});

test("frameRect reports a component scrolled partly out of a scroll view at its screen row", () => {
	withoutMount(() => {
		const { view, tall, transcript } = locateFixture();
		transcript.scrollTo(4);
		view.doRender();
		const rect = neo.ui.frameRect(tall, view);
		assert.ok(rect, "frameRect lost the scrolled component");
		assert.equal(rect.y, -1, "frameRect clipped the scrolled component instead of reporting its screen row");
		assert.equal(rect.height, 10, "frameRect cut the scrolled component's height to the viewport");
	});
});

test("frameRect returns undefined without a layout", () => {
	withoutMount(() => {
		const terminal = { columns: 20, rows: 8, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
		const bare = new piTui.TuiAltScreen(terminal);
		const marker = locateRows("marker", 1);
		assert.equal(neo.ui.frameRect(marker, bare), undefined, "frameRect found a rect with no layout");
		assert.equal(neo.ui.frameRect(marker), undefined, "frameRect found a rect with no layout and no renderer");
	});
});

test("frameRect reads the frame being drawn over a stale currentLayout", () => {
	const saved = winState().mount;
	try {
		const { view, tall, transcript } = locateFixture();
		const staleRoot = view.currentLayout.root;
		transcript.scrollTo(4);
		view.doRender();
		const frameRoot = view.currentLayout.root;
		view.currentLayout = { root: staleRoot };
		winState().mount = { frameRoot };
		const rect = neo.ui.frameRect(tall, view);
		assert.ok(rect, "frameRect lost the component");
		assert.equal(rect.y, -1, "frameRect read the stale currentLayout instead of the frame being drawn");
	} finally {
		winState().mount = saved;
	}
});

// ─────────────────── a move or close of the only window in the tree ───────────────────

test("a move of the only window in the tree leaves the tree standing, with or without a float", () => {
	reset();
	// Closing the dock's windows is ordinary: the log is the whole tree then.
	for (const win of api.listWins().filter(isDock)) api.winClose(win);
	frame();
	assert.deepEqual(treeWins().map((win) => win.id), [1], "the log is not the only window in the tree");
	// `ctrl+w` opens the hint float while the sequence is pending, and a float is no place in the tree.
	ctrlW("H");
	assert.ok(winState().tree !== undefined, "ctrl+w H left the tree with no window");
	assert.deepEqual(treeWins().map((win) => win.id), [1], "ctrl+w H closed or duplicated the only window");
	assert.deepEqual(floatWins(), [], "the hint float stayed behind");
	// The tree still holds its window: a split finds the place it takes.
	open(solid("tree", "T"), true, { split: "right" });
	assert.equal(ownWins().length, 2, "a split after the move found no window to open beside");
	// A caller's float does not stand in for a second window either.
	reset();
	for (const win of api.listWins().filter(isDock)) api.winClose(win);
	frame();
	const float = open(solid("side", "F"), false, { float: { anchor: "top-right", width: 4, height: 2 } });
	windowApi.winMove(treeWins()[0], { split: "left" });
	assert.ok(winState().tree !== undefined, "winMove left the tree with no window");
	assert.deepEqual(treeWins().map((win) => win.id), [1], "winMove closed or duplicated the only window in the tree");
	assert.ok(floatWins().includes(float), "winMove closed the float");
});

test("the last window in the tree does not close while a float is open", () => {
	reset();
	for (const win of api.listWins().filter(isDock)) api.winClose(win);
	frame();
	const float = open(solid("side", "F"), false, { float: { anchor: "top-right", width: 4, height: 2 } });
	// The log alone in the tree shows pi's status view, which the body guard does not count.
	api.winSetBuf(treeWins()[0], api.statusBuf());
	frame();
	assert.equal(api.winClose(treeWins()[0]), false, "the only window in the tree closed while a float stayed open");
	assert.ok(winState().tree !== undefined, "the refused close took the tree away");
	assert.equal(api.getCurrentWin()?.id, 1, "the refused close lost the current window");
	assert.ok(floatWins().includes(float), "the refused close closed the float");
	// The same through ctrl+w c: the key warns, and nothing moves.
	api.setCurrentWin(treeWins()[0]);
	notes.length = 0;
	ctrlW("c");
	assert.ok(winState().tree !== undefined, "ctrl+w c took the tree away");
	assert.equal(api.getCurrentWin()?.id, 1, "ctrl+w c lost the current window");
	assert.ok(notes.some((note) => note.includes("the last window cannot close")), "ctrl+w c did not warn about the last window");
});

finish("neo-pi windows");
