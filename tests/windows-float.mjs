/**
 * Float windows: placement, `layout`, focus and key routing, the mouse, `bufDelete`, and floats
 * across a TUI mode switch and a new mount.
 */

import assert from "node:assert/strict";
import { createReporter, jiti, PI, src } from "./harness.mjs";
import { agent, api, bufferApi, COLUMNS, count, ctrlW, dockBufs, editor, floatEntry, floatRect, floatWins, frame, notes, open, piTui, plain, press, reset, root, ROWS, rowsWith, screen, send, solid, transcript, treeWins, tui, windowApi, winOn, winState } from "./support/windows.mjs";

const { check, finish } = createReporter();

const glassApi = await jiti.import(src("src/ui/glass.ts"));
const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);

check("a glass float beside an image draws on the image's row, on the cell's own background", () => {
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

check("a float window opens outside the tree and draws its buffer as one overlay", () => {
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

check("a float's height auto takes the rows its buffer draws, and its rows are fitted as a pane fits them", () => {
	reset();
	const loose = api.createBuf({ context: "tree", render: () => ["0123456789abcdef", "x\r\ny"] });
	const win = api.openWin(loose, false, { float: { anchor: "bottom-right", width: 6, height: "auto" } });
	frame();
	assert.deepEqual(floatRect(win), { x: COLUMNS - 6, y: ROWS - 2, width: 6, height: 2 }, "an auto float is not as tall as the rows it drew");
	assert.deepEqual([...win.view.render(6)].map(plain), ["012345", "x y"], "the float did not fit its rows as a pane fits them");
	assert.equal(plain(frame()[ROWS - 2]).slice(COLUMNS - 6), "012345", "the fitted row is not on the frame");
});

check("a float marked glass blends the rows behind it", () => {
	reset();
	const glassed = api.createBuf({ context: "tree", render: () => [glassApi.glass("GLASS")] });
	api.openWin(glassed, false, { float: { anchor: "top-left", width: 8, height: 1, glass: true } });
	const rows = frame();
	assert.ok(!rows.join("\n").includes("tui:glass"), "the glass marker leaked to the frame");
	assert.ok(plain(rows[0]).includes("GLASS"), "the glass float did not draw its row");
});

check("window functions treat a float as a window outside the tree", () => {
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

check("winSetConfig moves and resizes a float, and names a float's config only for a float", () => {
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

check("a float's layout places it each frame, and false hides it for that frame", () => {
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

check("a focusable float that its layout hides at first takes pi-tui's focus on the frame it shows", () => {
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

check("ctrl+w w visits a focusable float and ctrl+w h, j, k and l pass it over", () => {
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

check("closing a capturing overlay gives pi-tui's focus back to the prompt, not to a float that is not current", () => {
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
	const routed = send("j");
	assert.equal(routed?.consume, true, "a key reached the float instead of the session after the overlay closed");
	frame();
	assert.equal(api.getCurrentWin().id, 1, "the key landed in the float's window");
	assert.equal(floatRect(rail).width, 2, "the float is not where it was opened");
});

check("entering a focusable float routes its context's keys, and leaving it gives pi-tui's focus back", () => {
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
		const routed = send("z");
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

check("a float's buffer gets the mouse in its own cells, and a press it takes makes the float current", () => {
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

check("pi's buffers cannot leave the tree for a float", () => {
	reset();
	for (const buf of [api.sessionBuf(), ...dockBufs()]) {
		assert.equal(buf.owner, "pi");
		assert.throws(() => api.openWin(buf, false, { float: { width: 4, height: 2 } }), /only the tree lays out/);
	}
	reset();
});

check("bufDelete closes every float on the buffer", () => {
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

check("a float outlives leaving fullscreen and the next mount attaches its overlay again", () => {
	reset();
	const buf = api.createBuf({ context: "tree", render: () => ["FLOATING"] });
	const win = api.openWin(buf, false, { float: { anchor: "center", width: 12, height: 1 } });
	frame();
	assert.match(screen(), /FLOATING/);
	assert.equal(tui.hasOverlay(), true, "the float did not show");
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
	assert.equal(tui.hasOverlay(), true, "the next mount put no overlay on the renderer");
	assert.ok(win.view !== undefined, "the next mount did not attach the float again");
	assert.match(screen(), /FLOATING/, "the float did not draw on the next mount");
	assert.deepEqual(floatRect(win), { x: Math.floor((COLUMNS - 12) / 2), y: Math.floor((ROWS - 1) / 2), width: 12, height: 1 }, "the float did not come back where it was");
});

check("while a dialog of pi's has the focus, a float's hook gets no event and the float does not become current", () => {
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

check("winSetConfig keeps a float's focusable in sync and drops focus when it turns false", () => {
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

check("ctrl+w H, J, K and L do nothing to a float and report no error", () => {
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

check("a float's invalidate hook runs when pi-tui invalidates its overlay", () => {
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

check("a refused TUI mode switch leaves floats below another overlay", () => {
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

check("a current float hidden by its layout gives pi-tui focus back and takes it again when it shows", () => {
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

check("a float comes off pi-tui's overlay stack before a TUI mode switch, refused or not", () => {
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

check("a float is off the renderer after a successful TUI mode switch and keeps its window", () => {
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

finish("neo-pi windows float");
