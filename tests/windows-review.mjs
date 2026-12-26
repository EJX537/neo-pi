/**
 * Regressions from the windows review, against a real `TuiAltScreen` over a fake terminal: a
 * covering layout's screen token when its panes go by another path than `Layout.close`, a row a
 * pane draws with two line breaks in it, the session log coming back when the layout's first
 * window closed first, where the cursor goes when the current window closes, and the splits the
 * pending set keeps after they leave the tree.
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
process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/neo-pi-windows-review-`);

const { check: test, checkAsync: testAsync, finish } = createReporter();
const here = (path) => new URL(path, import.meta.url).pathname;
const api = await jiti.import(here("../src/api/index.ts"));
// Not exported from the package yet: load the modules by path, as an extension would by name.
const bufferApi = await jiti.import(here("../src/windows/buffers.ts"));
const layoutApi = await jiti.import(here("../src/windows/layout.ts"));
const paneModule = await jiti.import(here("../src/windows/pane.ts"));
const windowApi = await jiti.import(here("../src/windows/windows.ts"));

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
for (let index = 0; index < 3; index++) {
	chat.addChild(new agent.UserMessageComponent(`message ${index}`));
	chat.addChild(new piTui.Spacer(1));
}
const doc = new piTui.Container();
doc.addChild(chat);
const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
/** pi's main editor, as far as the host is concerned: an action handler map and layout rows. */
const editor = {
	actionHandlers: new Map(),
	layoutText: () => [{ text: "prompt", hasCursor: true }],
	isShowingAutocomplete: () => false,
	render: () => ["prompt"],
	invalidate() {},
	getText: () => "",
	getCursor: () => ({ line: 0, col: 0 }),
	setText() {},
	onSubmit() {},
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
/** pi's input dock (chat-viewport.js), and its root: the transcript above, the dock below. */
const dock = new piTui.VStack([
	{ component: pendingSlot, shrink: 1, minSize: 0 },
	{ component: statusSlot, shrink: 1, minSize: 0 },
	{ component: widgetsAboveSlot, shrink: 1, minSize: 0 },
	{ component: editorSlot, shrink: 1, minSize: 1 },
	{ component: widgetsBelowSlot, shrink: 1, minSize: 0 },
	{ component: footerSlot, shrink: 1, minSize: 0 },
]);
const root = new piTui.VStack([
	{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
	{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
]);

let listener;
const notes = [];
const ui = {
	theme,
	setStatus() {},
	// neo-pi captures the TUI through this factory; pi's own `setWidget` does the same.
	setWidget: (_key, value) => typeof value === "function" && value(tui, {}),
	notify: (message, type) => notes.push({ message, type }),
	editor: async () => {},
	select: async () => undefined,
	input: async () => undefined,
	onTerminalInput: (fn) => {
		listener = fn;
		return () => (listener = undefined);
	},
};
const handlers = new Map();
const factory = await loadExtension("src/extension/index.ts");
factory({ on: (name, fn) => handlers.set(name, fn), registerCommand() {}, registerEntryRenderer() {}, appendEntry() {} });
// After the factory installed the layout patch, as pi does when it mounts the TUI.
tui.setLayoutRoot(root);
tui.setFocus(editor);
await handlers.get("session_start")({}, { mode: "tui", hasUI: true, ui, cwd: process.cwd() });

api.registerContext({ id: "tree", modes: { normal: true }, defaultMode: "normal" });
api.registerContext({ id: "side", modes: { normal: true }, defaultMode: "normal" });
api.registerContext({ id: "bar", modes: { normal: true }, defaultMode: "normal" });

/** Two passes: a pane learns its height from the previous layout pass, then draws at it. */
const frame = () => {
	tui.doRender();
	tui.doRender();
	return tui.previousScreen;
};
const plain = (line) => line.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\]8;;\x07/g, "");
const screen = () => frame().map(plain).join("\n");
/** A buffer that fills every row of its window with one character, so the frame shows its size. */
const solid = (context, ch) =>
	api.createBuf({ context, render: (width, height) => Array.from({ length: height }, () => ch.repeat(width)) });

/** neo-pi's own state, on `globalThis`: every open window, mounted or not. */
const STATE_KEY = Symbol.for("pi.neo-pi.windows.v3");
const winState = () => globalThis[STATE_KEY];
/** The built-in buffers: the session log and pi's dock, which cannot be deleted. */
const builtIn = () => [api.sessionBuf(), api.statusBuf(), api.promptBuf(), api.footerBuf()];
/** The built-in buffers of pi's dock, top to bottom. */
const dockBufs = () => builtIn().slice(1);
/** The windows that are not the dock's, in layout order. */
const ownWins = () => api.listWins().filter((win) => !dockBufs().includes(win.buf));

/** Back to one mounted window on the session log, and no buffers from an earlier check. */
function reset() {
	for (const buf of api.listBufs()) if (!builtIn().includes(buf)) api.bufDelete(buf);
	tui.setLayoutRoot(undefined);
	delete globalThis[STATE_KEY];
	tui.setLayoutRoot(root);
	tui.setFocus(editor);
	// The dock as pi starts it: every slot empty, and the prompt in the one a dialog may take.
	for (const slot of [pendingSlot, statusSlot, widgetsAboveSlot, widgetsBelowSlot, footerSlot]) slot.clear();
	editorSlot.clear();
	editorSlot.addChild(editor);
	frame();
}

// ─────────────────── a covering layout whose panes go by bufDelete ───────────────────

test("a covering layout gives the screen back when its panes' buffers are deleted", () => {
	reset();
	const treeBuf = solid("tree", "T");
	const barBuf = api.createBuf({ context: "bar", render: (width) => ["B".repeat(width)] });
	layoutApi.openLayout({ dir: "col", children: [{ buf: treeBuf }, { buf: barBuf, size: 1 }] }, { cover: "screen" });
	assert.ok(!screen().includes("prompt"), "the covering layout did not hide the dock");
	bufferApi.bufDelete(treeBuf);
	bufferApi.bufDelete(barBuf);
	assert.equal(winState().covers.size, 0, "the screen token outlived the layout's panes");
	assert.ok(api.listWins().some((win) => win.buf === api.sessionBuf()), "no window shows the session buffer");
	assert.ok(frame().at(-1).includes("prompt"), "pi's prompt did not come back");
});

// ──────── a covering layout whose last pane closes by ctrl+w c or ctrl+w o ────────

test("a covering layout puts the log back when its last pane closes by another path", () => {
	for (const path of ["winClose", "closeOtherWins"]) {
		reset();
		const other = api.openWin(solid("side", "O"), false, { split: "right", size: 14 });
		frame();
		const layout = layoutApi.openLayout({ buf: solid("tree", "T") }, { cover: "screen" });
		frame();
		assert.equal(winState().covers.size, 1, `${path}: the cover was not taken`);
		if (path === "winClose") api.winClose(layout.wins()[0]);
		else {
			api.setCurrentWin(other);
			windowApi.closeOtherWins();
		}
		frame();
		assert.equal(layout.wins().length, 0, `${path}: a pane of the layout is still open`);
		assert.equal(winState().covers.size, 0, `${path}: the cover outlived the layout's panes`);
		assert.ok(api.listWins().some((win) => win.buf === api.sessionBuf()), `${path}: no window shows the session buffer`);
		assert.match(screen(), /message 0/, `${path}: the screen does not show the session log`);
		const again = layoutApi.openLayout({ buf: solid("side", "S") }, { cover: "screen" });
		assert.equal(again.wins().length, 1, `${path}: openLayout could not find a live window`);
		again.close();
	}
});

test("a covering layout on the msg buffer opens a window for the log rather than taking a dock window", () => {
	reset();
	const msg = solid("msg", "M");
	windowApi.setAutoBuffer(msg);
	frame();
	const layout = layoutApi.openLayout({ buf: msg }, { cover: "screen" });
	frame();
	api.winClose(layout.wins()[0]);
	frame();
	assert.equal(winState().covers.size, 0, "the cover outlived the layout's pane");
	for (const dock of dockBufs()) {
		assert.ok(api.listWins().some((win) => win.buf === dock), `dock buffer ${dock.context} lost its window`);
	}
	assert.ok(api.listWins().some((win) => win.buf === api.sessionBuf()), "no window shows the session buffer");
	assert.match(screen(), /message 0/, "the screen does not show the session log");
	windowApi.setAutoBuffer(undefined);
	bufferApi.bufDelete(msg);
});

test("a covering layout gives the screen back when the buffer it took the place of was deleted", () => {
	reset();
	const taken = solid("side", "W");
	const side = api.openWin(taken, false, { split: "right", size: 14 });
	frame();
	const layout = layoutApi.openLayout({ buf: solid("tree", "T") }, { cover: "screen", win: side });
	frame();
	bufferApi.bufDelete(taken);
	api.winClose(layout.wins()[0]);
	frame();
	assert.equal(winState().covers.size, 0, "a failed restore kept the screen");
	assert.ok(frame().at(-1).includes("prompt"), "pi's prompt did not come back");
});

test("closing a covering layout that shows the session buffer gives the screen back", () => {
	reset();
	const layout = layoutApi.openLayout({ dir: "row", children: [{ buf: api.sessionBuf() }, { buf: solid("side", "S") }] }, { cover: "screen" });
	frame();
	assert.equal(winState().covers.size, 1, "the cover was not taken");
	layout.close();
	frame();
	assert.equal(winState().covers.size, 0, "the cover outlived close");
	assert.ok(frame().at(-1).includes("prompt"), "pi's prompt did not come back");
});

// ─────────────────── a covering layout opened over another ───────────────────

test("a covering layout closes the one that held the screen before it", () => {
	reset();
	const first = solid("tree", "T");
	const firstBar = api.createBuf({ context: "bar", render: (width) => ["B".repeat(width)] });
	const second = solid("side", "S");
	const secondBar = api.createBuf({ context: "bar", render: (width) => ["C".repeat(width)] });
	const closed = [];
	const off = api.on("WinClosed", (win) => closed.push(win.buf));
	const under = layoutApi.openLayout({ dir: "col", children: [{ buf: first }, { buf: firstBar, size: 1 }] }, { cover: "screen" });
	const over = layoutApi.openLayout({ dir: "col", children: [{ buf: second }, { buf: secondBar, size: 1 }] }, { cover: "screen" });
	off();
	assert.deepEqual(closed, [firstBar], "the first layout's own window did not close, so its owner was not told");
	assert.deepEqual(under.wins().map((win) => win.buf), [second], "the first layout still holds a pane");
	assert.deepEqual(ownWins().map((win) => win.buf), [second, secondBar], "the two layouts' panes are mixed");
	assert.equal(winState().covers.size, 1, "the first layout kept its screen token");
	const rows = screen().split("\n");
	assert.ok(!rows.some((row) => row.includes("T") || row.includes("B")), "the first layout is still drawn");
	over.close();
	assert.equal(winState().covers.size, 0, "the screen stayed taken");
	assert.equal(api.listWins()[0].buf, api.sessionBuf(), "the log did not come back");
});

// ───────────────────────── a pane row with two line breaks in it ─────────────────────────

test("a pane turns every line break in a row into a space", () => {
	const pane = new paneModule.Pane({ id: 99, context: "tree", render: () => ["a\nb\r\nc"] }, 1, () => {});
	const [row] = pane.render(20);
	assert.ok(!/[\r\n]/.test(row), `a row still holds a line break: ${JSON.stringify(row)}`);
	assert.equal(row, "a b c", "each line break, a CRLF included, did not become one space");
});

// ───────────── closing a layout whose first window had already closed ─────────────

test("a layout puts the session log back in a window it still has", () => {
	reset();
	const left = solid("tree", "L");
	const right = solid("side", "R");
	const layout = layoutApi.openLayout({ dir: "row", children: [{ buf: left }, { buf: right }] });
	frame();
	const [target] = layout.wins();
	assert.equal(api.getCurrentWin(), target, "the layout's first window is not the current one");
	assert.equal(api.winClose(target), true, "the layout's first window did not close");
	frame();
	layout.close();
	const wins = api.listWins();
	assert.ok(wins.some((win) => win.buf === api.sessionBuf()), "no window shows the session buffer");
	assert.match(screen(), /message 0/, "the screen does not show the session log");
});

// ─────────────────── where the cursor goes when the current window closes ───────────────────

test("closing the current window leaves the cursor on the window that takes its place", () => {
	reset();
	api.openWin(solid("tree", "A"), true, { split: "right" });
	frame();
	api.openWin(solid("side", "B"), true, { split: "right" });
	frame();
	api.openWin(solid("bar", "C"), true, { split: "right" });
	frame();
	const order = ownWins();
	const closed = api.getCurrentWin();
	const at = order.indexOf(closed);
	assert.ok(at > 0, "the current window is the first one, so it has no neighbour before it");
	assert.equal(api.winClose(closed), true, "the current window did not close");
	frame();
	assert.equal(api.getCurrentWin()?.id, order[at - 1].id, "the cursor did not stay on the closed window's neighbour");
});

// ─────────────────── splits that leave the tree and the pending set ───────────────────

test("a split that leaves the tree leaves the pending set with it", () => {
	reset();
	const s = winState();
	// A layout opened before a frame has measured the window it takes: its splits wait for one.
	s.mount.rects.clear();
	for (let round = 0; round < 3; round++) {
		const layout = layoutApi.openLayout({ dir: "row", children: [{ buf: solid("tree", "P") }, { buf: solid("side", "Q") }] });
		layout.close();
	}
	assert.ok(s.pending.size > 0, "no split was left waiting for a frame, so there is nothing to settle");
	frame();
	assert.equal(s.pending.size, 0, "the pending set kept splits that left the tree");
});

test("leaving fullscreen drops the splits that were waiting for a frame", () => {
	reset();
	const s = winState();
	// A layout opened before a frame has measured the window it takes: its splits wait for one.
	s.mount.rects.clear();
	const layout = layoutApi.openLayout({ dir: "row", children: [{ buf: solid("tree", "P") }, { buf: solid("side", "Q") }] });
	layout.close();
	assert.ok(s.pending.size > 0, "no split was left waiting for a frame, so there is nothing to drop");
	tui.setLayoutRoot(undefined);
	assert.equal(s.pending.size, 0, "the pending set outlived the tree fullscreen left behind");
	tui.setLayoutRoot(root);
	tui.setFocus(editor);
	frame();
});

// ─────────────────── a layout that closes while a float is current ───────────────────

test("closing a covering layout puts the log back in a tree window, never in a float", () => {
	reset();
	const one = solid("tree", "A");
	const two = solid("tree", "B");
	const floatBuf = solid("bar", "F");
	const layout = layoutApi.openLayout({ dir: "row", children: [{ buf: one }, { buf: two }] }, { cover: "screen" });
	frame();
	const panes = layout.wins();
	assert.equal(panes.length, 2, "the layout did not open its two panes");
	// Another path closes the window the layout took the place of: its pane, and the place, are gone.
	api.winClose(panes[0]);
	frame();
	// A body window stays for the log, and a float is the current window when the layout closes.
	api.openWin(solid("side", "X"), false, { split: "right" });
	frame();
	const floatWin = api.openWin(floatBuf, true, { float: { anchor: "top-right", width: 6, height: 3 } });
	frame();
	assert.equal(api.getCurrentWin(), floatWin, "the float is not the current window");
	layout.close();
	assert.equal(winState().covers.size, 0, "the screen stayed taken");
	assert.equal(floatWin.buf, floatBuf, "the log went into the float");
	assert.ok(
		api.listWins().some((win) => win.buf === api.sessionBuf() && win !== floatWin),
		"the log came back in no window",
	);
});

// ─────────────────── a layout that is refused over a covering one ───────────────────

test("a refused covering layout leaves the one that holds the screen as it was", () => {
	reset();
	const one = solid("tree", "A");
	const bar = solid("bar", "B");
	const under = layoutApi.openLayout({ dir: "row", children: [{ buf: one }, { buf: bar }] }, { cover: "screen" });
	frame();
	const closed = [];
	const off = api.on("WinClosed", (win) => closed.push(win));
	// A dock buffer's component is already shown in its own window: the layout refuses it.
	assert.throws(
		() => layoutApi.openLayout({ dir: "row", children: [{ buf: api.statusBuf() }, { buf: one }] }, { cover: "screen" }),
		/already shown in window/,
		"a layout showing a dock buffer did not refuse",
	);
	assert.throws(
		() => layoutApi.openLayout({ dir: "row", children: [{ buf: one, size: "101%" }] }, { cover: "screen" }),
		/percentage/,
		"a layout with a size over 100% did not refuse",
	);
	off();
	assert.deepEqual(closed, [], "a refused layout closed a window");
	assert.equal(winState().covers.size, 1, "a refused layout gave the screen back");
	assert.deepEqual(under.wins().map((win) => win.buf), [one, bar], "a refused layout moved the standing panes");
	// A layout showing the buffer the standing one keeps takes its place, as it did before.
	const over = layoutApi.openLayout({ dir: "row", children: [{ buf: api.sessionBuf() }, { buf: bar }] }, { cover: "screen" });
	frame();
	assert.equal(winState().covers.size, 1, "the new covering layout did not take the screen");
	assert.deepEqual(over.wins().map((win) => win.buf), [api.sessionBuf(), bar], "the new layout's panes are not the ones it asked for");
	over.close();
	assert.equal(winState().covers.size, 0, "the screen stayed taken");
	assert.equal(api.listWins()[0].buf, api.sessionBuf(), "the log did not stay in its window");
});

test("a covering layout that leaves fullscreen inside a WinClosed listener leaves no window or token behind", () => {
	reset();
	layoutApi.openLayout({ dir: "row", children: [{ buf: solid("tree", "A") }, { buf: solid("bar", "B") }] }, { cover: "screen" });
	frame();
	// A listener that leaves fullscreen while another covering layout closes, as a teardown would.
	const off = api.on("WinClosed", () => tui.setLayoutRoot(undefined));
	assert.throws(
		() => layoutApi.openLayout({ dir: "row", children: [{ buf: solid("tree", "C") }, { buf: solid("bar", "D") }] }, { cover: "screen" }),
		/left fullscreen/,
		"a layout built a tree with no mount",
	);
	off();
	assert.equal(winState().covers.size, 0, "a screen token outlived the mount");
	assert.deepEqual(api.listWins().map((win) => win.id), [1], "a window outlived fullscreen");
	// Back in fullscreen, the tree is the log alone, as any leave leaves it.
	tui.setLayoutRoot(root);
	tui.setFocus(editor);
	frame();
	assert.equal(api.listWins()[0].buf, api.sessionBuf(), "the log is not the window that is left");
});

test("a covering layout that names a buffer a standing layout keeps open refuses before closing it", () => {
	reset();
	// The status window closes, so its buffer can go in the window the layout takes the place of:
	// closing the layout then keeps the log's pane, the last window of the body.
	api.winClose(api.listWins().find((win) => win.buf === api.statusBuf()));
	frame();
	const under = layoutApi.openLayout({ dir: "row", children: [{ buf: api.statusBuf() }, { buf: api.sessionBuf() }] }, { cover: "screen" });
	frame();
	const panes = under.wins();
	assert.equal(panes.length, 2, "the layout did not open its two panes");
	const closed = [];
	const off = api.on("WinClosed", (win) => closed.push(win));
	assert.throws(
		() => layoutApi.openLayout({ dir: "col", children: [{ buf: solid("tree", "X") }, { buf: api.sessionBuf() }] }, { cover: "screen" }),
		/already shown in window/,
		"a layout named the log, which the standing layout keeps in a pane",
	);
	off();
	assert.deepEqual(closed, [], "a refused layout closed a window");
	assert.equal(winState().covers.size, 1, "a refused layout gave the screen back");
	assert.deepEqual(under.wins().map((win) => win.buf), [api.statusBuf(), api.sessionBuf()], "a refused layout moved the standing panes");
	under.close();
	assert.equal(winState().covers.size, 0, "the screen stayed taken");
});

test("a covering layout takes the place of a standing one whose log lives in another window", () => {
	reset();
	const win = api.openWin(solid("tree", "T"), true, { split: "right" });
	frame();
	api.winClose(api.listWins().find((each) => each.buf === api.sessionBuf()));
	api.winSetBuf(win, api.sessionBuf());
	frame();
	layoutApi.openLayout({ dir: "row", children: [{ buf: solid("tree", "A") }, { buf: solid("bar", "B") }] }, { cover: "screen" });
	frame();
	const pane = solid("tree", "C");
	const over = layoutApi.openLayout({ dir: "row", children: [{ buf: pane }, { buf: solid("bar", "D") }] }, { cover: "screen" });
	frame();
	assert.equal(over.wins()[0], win, "the new layout did not take the window that held the log");
	assert.equal(winState().covers.size, 1, "one layout does not hold the screen");
	over.close();
	assert.equal(win.buf, api.sessionBuf(), "the log did not come back in its window");
});

test("a covering layout takes the place of a standing one whose first pane was closed", () => {
	for (const panes of [() => [{ buf: solid("tree", "C") }], () => [{ buf: api.sessionBuf() }, { buf: solid("bar", "D") }]]) {
		reset();
		const under = layoutApi.openLayout({ dir: "row", children: [{ buf: solid("tree", "A") }, { buf: solid("bar", "B") }] }, { cover: "screen" });
		frame();
		assert.equal(api.winClose(under.wins()[0]), true, "the first pane did not close");
		frame();
		const over = layoutApi.openLayout({ dir: "row", children: panes() }, { cover: "screen" });
		frame();
		assert.equal(winState().covers.size, 1, "one layout does not hold the screen");
		over.close();
		assert.equal(winState().covers.size, 0, "the screen stayed taken");
		assert.equal(api.listWins().filter((each) => each.buf === api.sessionBuf()).length, 1, "the log is not back in one window");
	}
});

finish("windows-review");
