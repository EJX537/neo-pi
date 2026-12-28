/**
 * The lines between windows: where one stands, how two meet, their colour, and that keys and clicks
 * land on the right window beside one.
 */

import assert from "node:assert/strict";
import { createReporter } from "./harness.mjs";
import { api, COLUMNS, ctrlW, frame, layoutApi, open, piTui, plain, rectOf, reset, ROWS, screen, solid, statusSlot, theme, tui, widgetsAboveSlot, windowApi } from "./support/windows.mjs";

const { check, finish } = createReporter();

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

check("two windows side by side are separated by a column of │, one cell of the area", () => {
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

check("a vertical separator runs through the blank row under the transcript, and goes with its window", () => {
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

check("separator: false opens a window with no line beside it, and its size is all its own", () => {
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

check("two windows stacked are separated by a row of ─, one cell of the area", () => {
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

check("a vertical separator joins the horizontal ones it meets with ├, ┤ and ┼", () => {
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

check("a horizontal separator joins the vertical ones it meets with ┬ and ┴", () => {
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

check("the current window's edges take the accent colour, the other separators the muted one", () => {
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

check("a layout turns separators off for itself, and the setting turns them off for every window", () => {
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

check("resizing and ctrl+w movement still land on the right window beside a separator", () => {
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

check("a mouse click on a separator reaches no window", () => {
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

finish("neo-pi windows separators");
