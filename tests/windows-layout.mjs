/**
 * `openLayout`: panes from a spec, a layout that covers the screen, a bar of one row under it, a
 * covering layout over another, and the log coming back by every path a layout can end.
 */

import assert from "node:assert/strict";
import { createReporter, jiti, src } from "./harness.mjs";
import { agent, api, bufferApi, chat, COLUMNS, ctrlW, ctx, dockBufs, editor, frame, heightOf, isDock, layoutApi, modes, notes, ownIds, ownWins, plain, press, promptFromTree, rectOf, reset, root, ROWS, screen, solid, terminal, treeRoot, tui, windowApi, winState } from "./support/windows.mjs";

const { check, finish } = createReporter();

const { registry } = await jiti.import(src("src/core/registry.ts"));
const { surfaces } = await jiti.import(src("src/host/surfaces.ts"));
/** The component pi's own mouse routing hands a press at a screen cell, if any. */
const clickAt = (x, y) => {
	const press = { type: "press", button: "left", x: 0, y: 0, screenX: x, screenY: y, width: 0, height: 0, shift: false, alt: false, ctrl: false };
	return tui.dispatchMouseToLayout(press)?.target.component;
};
/** A pane above, and a bar that names one row along the bottom. */
const barUnder = (main, bar) => ({ dir: "col", children: [{ buf: main }, { buf: bar, size: 1 }] });

check("openLayout opens a nested tree of panes with percentage sizes, and closing it puts the log back", () => {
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

check("a layout spec with an unknown buffer, a bad size or no children throws", () => {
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

check("leaving fullscreen closes a layout's windows and keeps its buffers", () => {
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

check("a covering layout takes every row of the screen, and the dock comes back with the log", () => {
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

check("the log comes back also after the host and the contexts of pi's buffers are gone, as at session_shutdown", () => {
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

check("i in a covering layout does nothing unless its context binds the prompt", () => {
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

check("pressing i where the context binds the prompt draws the dock, and escape covers it again", () => {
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

check("separators, ctrl+w, resizing and the mouse reach the last row of a covered screen", () => {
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

check("a message pi writes into the log waits in the log while a layout covers the screen", () => {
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

check("leaving fullscreen while a layout covers the screen gives pi its root back", () => {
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

for (const { when, painted, separators, above } of [
	{ when: "", painted: true, separators: true, above: ROWS - 2 },
	{ when: ", with separators off", painted: true, separators: false, above: ROWS - 1 },
	{ when: ", opened before pi paints a frame", painted: false, separators: true, above: ROWS - 2 },
]) {
	check(`a covering layout keeps a bar that names one row at exactly one row${when}`, () => {
		reset();
		if (painted) frame();
		const cover = layoutApi.openLayout(barUnder(solid("tree", "T"), solid("bar", "B")), { cover: "screen", ...(separators ? {} : { separators }) });
		frame();
		const [main, bar] = cover.wins().map(rectOf);
		if (!separators) assert.ok(!screen().includes("│") && !screen().includes("─"), "the layout drew separators it was told to leave out");
		assert.equal(bar.height, 1, "the bar is " + bar.height + " rows, not one");
		assert.equal(bar.y, ROWS - 1, "the bar is not on the screen's last row: " + bar.y);
		assert.equal(bar.width, COLUMNS, "the bar does not span the screen");
		assert.deepEqual([main.y, main.height], [0, above], "the pane above the bar did not take the rest of the screen");
		cover.close();
		frame();
	});
}

check("the bar keeps its row while the dock comes back over a covering layout and goes again", () => {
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

check("a terminal resize moves the pane that grows and no cell of the bar", () => {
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

check("a percentage in a covering layout is a share of the screen, the dock's rows included", () => {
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

check("a layout without cover leaves the dock and the log where they were", () => {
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

check("a covering layout gives the screen back when its panes' buffers are deleted", () => {
	reset();
	frame();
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

check("a covering layout puts the log back when its last pane closes by another path", () => {
	for (const path of ["winClose", "closeOtherWins"]) {
		reset();
		frame();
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

check("a covering layout on the msg buffer opens a window for the log rather than taking a dock window", () => {
	reset();
	frame();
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

check("a covering layout gives the screen back when the buffer it took the place of was deleted", () => {
	reset();
	frame();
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

check("closing a covering layout that shows the session buffer gives the screen back", () => {
	reset();
	frame();
	const layout = layoutApi.openLayout({ dir: "row", children: [{ buf: api.sessionBuf() }, { buf: solid("side", "S") }] }, { cover: "screen" });
	frame();
	assert.equal(winState().covers.size, 1, "the cover was not taken");
	layout.close();
	frame();
	assert.equal(winState().covers.size, 0, "the cover outlived close");
	assert.ok(frame().at(-1).includes("prompt"), "pi's prompt did not come back");
});

check("a covering layout closes the one that held the screen before it", () => {
	reset();
	frame();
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

check("a layout puts the session log back in a window it still has", () => {
	reset();
	frame();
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

check("closing a covering layout puts the log back in a tree window, never in a float", () => {
	reset();
	frame();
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

check("a refused covering layout leaves the one that holds the screen as it was", () => {
	reset();
	frame();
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

check("a covering layout that leaves fullscreen inside a WinClosed listener leaves no window or token behind", () => {
	reset();
	frame();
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

check("a covering layout that names a buffer a standing layout keeps open refuses before closing it", () => {
	reset();
	frame();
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

check("a covering layout takes the place of a standing one whose log lives in another window", () => {
	reset();
	frame();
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

check("a covering layout takes the place of a standing one whose first pane was closed", () => {
	for (const panes of [() => [{ buf: solid("tree", "C") }], () => [{ buf: api.sessionBuf() }, { buf: solid("bar", "D") }]]) {
		reset();
		frame();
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

finish("neo-pi windows layout");
