/**
 * What a window draws and what the mouse does in it: rows cut and cleaned to the window, images,
 * a buffer's mouse hook, and component buffers.
 */

import assert from "node:assert/strict";
import { createReporter, jiti, src } from "./harness.mjs";
import { api, bufferApi, COLUMNS, count, editor, frame, notes, open, piTui, plain, rectOf, reset, ROWS, rowsWith, screen, solid, theme, transcript, tui, widgetsAboveSlot, winState } from "./support/windows.mjs";

const { check, finish } = createReporter();

const paneModule = await jiti.import(src("src/windows/pane.ts"));
const logApi = await jiti.import(src("src/log/index.ts"));
const stripModule = await jiti.import(src("src/ui/action-strip.ts"));
/** The component pi's own mouse routing hands a press at a screen cell, if any. */
const clickAt = (x, y) => {
	const press = { type: "press", button: "left", x: 0, y: 0, screenX: x, screenY: y, width: 0, height: 0, shift: false, alt: false, ctrl: false };
	return tui.dispatchMouseToLayout(press)?.target.component;
};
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

check("a row wider than its window is cut at the window's edge, whatever the buffer returns", () => {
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

check("a row that would move the cursor is drawn as spaces, so it cannot reach the next window", () => {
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

check("a frame that changes the height of a window draws its buffer, and the separators, at the new one", () => {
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

check("a window beside an image keeps the row that holds the image's sequence", () => {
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

check("bufRedraw requests a frame and repaints the window that shows the changed buffer", () => {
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

check("a buffer's mouse hook gets events in its window's cells, and a press it takes makes the window current", () => {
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

check("a buffer that draws more rows than its window gets window cells, and the row it drew under the pointer", () => {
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

check("while a dialog of pi's has the focus, a buffer's hook gets no event and its window does not become current", () => {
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

check("a buffer without a mouse hook leaves every event to pi, and one that throws is reported once", () => {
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

check("a component buffer is its window's own layout child, and pi routes the mouse to the component", () => {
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

check("a component buffer shows in one window at a time, and bufDelete closes it", () => {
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

check("a component buffer in a float draws in the overlay and takes the overlay's mouse events", () => {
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

check("while a dialog of pi's has the focus, a component buffer in a split gets no mouse event", () => {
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

check("a layout that names a component buffer twice throws before it opens a window", () => {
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

check("a state from before component buffers gains kind and owner, and keeps pi's views", () => {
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

check("an action strip in a float takes a hover, then a press and release that pick the chip", () => {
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

check("a pane turns every line break in a row into a space", () => {
	const pane = new paneModule.Pane({ id: 99, context: "tree", render: () => ["a\nb\r\nc"] }, 1, () => {});
	const [row] = pane.render(20);
	assert.ok(!/[\r\n]/.test(row), `a row still holds a line break: ${JSON.stringify(row)}`);
	assert.equal(row, "a b c", "each line break, a CRLF included, did not become one space");
});

finish("neo-pi windows buffers");
