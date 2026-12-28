/**
 * The tiled windows: splits in every direction, their sizes, closing and moving them, and the `ctrl+w`
 * keys. A size is read from the painted frame.
 */

import assert from "node:assert/strict";
import { createReporter } from "./harness.mjs";
import { agent, api, COLUMNS, count, ctrlW, doc, dockBufs, floatWins, frame, heightOf, isDock, layoutApi, modes, notes, open, ownIds, ownWins, piTui, plain, press, rectOf, reset, root, ROWS, rowsWith, screen, solid, terminal, treeRoot, treeWins, tui, widgetsAboveSlot, windowApi, winOn, winState } from "./support/windows.mjs";

const { check, finish } = createReporter();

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

check("the session log is window 1, in the built-in session buffer, and pi's root is the tree", () => {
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

check("a split to the right shares the window area: same rows, half the columns", () => {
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

check("a split below takes its own rows; above, left and right land on their side", () => {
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

check("splits nest: the second window splits along the other axis inside its own place", () => {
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

check("a window opened below with a size keeps it when it is reopened or the terminal grows", () => {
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

check("resizing moves exactly the cells asked for, and = equalizes", () => {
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

check("a terminal resize keeps a sized window's cells and moves the window that grows", () => {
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

check("a shorter terminal takes rows from the log, not from the dock's one-row windows, after ctrl+w =", () => {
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

check("closing a window leaves its buffer open", () => {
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

check("deleting a buffer closes every window that showed it", () => {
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

check("deleting the only window's buffer leaves it on the session log", () => {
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

check("the last window refuses to close, and says so from the key", () => {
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

check("the session buffer can leave its window and come back", () => {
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

check("ctrl+w moves the current window by its place on screen, and cycles", () => {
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

check("the session window keeps pi's cell cursor and scrolling after a split", () => {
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

check("winMove takes a window to each side of another, keeping its buffer and scroll", () => {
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

check("ctrl+w H, J, K and L take the current window to the far edge of the screen", () => {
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

check("a window taken to the far edge joins the screen's own split and evens it out", () => {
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

check("ctrl+w r rotates the windows of the current split, sizes travelling with them", () => {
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

check("ctrl+w x exchanges the current window with the next one", () => {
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

check("a move of the only window in the tree leaves the tree standing, with or without a float", () => {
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

check("the last window in the tree does not close while a float is open", () => {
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

check("closing the current window leaves the cursor on the window that takes its place", () => {
	reset();
	frame();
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

check("a split that leaves the tree leaves the pending set with it", () => {
	reset();
	frame();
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

finish("neo-pi windows tree");
