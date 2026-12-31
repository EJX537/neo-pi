/**
 * pi's dock as windows: the status, prompt and footer buffers, holds on the prompt, dialogs in its
 * slot, and the dock staying at the edges when other windows move.
 */

import assert from "node:assert/strict";
import { createReporter, jiti, src } from "./harness.mjs";
import { api, bufferApi, COLUMNS, ctrlW, dockBufs, editor, editorSlot, footerSlot, frame, heightOf, layoutApi, modes, open, piTui, plain, press, rectOf, reset, root, ROWS, screen, send, solid, STATE_KEY, statusSlot, tui, typed, widgetsAboveSlot, windowApi, winOn, winState } from "./support/windows.mjs";

const { check, finish } = createReporter();

const mountApi = await jiti.import(src("src/windows/mount.ts"));

check("a dialog in the dock is drawn while a layout covers the screen, and a status line or a widget is not", () => {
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

	// A dialog: pi takes the prompt out of its slot and puts the dialog there. It draws alone: the
	// footer, the status line and the widget stay under the layout.
	footerSlot.addChild(new piTui.Text("footer line", 1, 0));
	editorSlot.clear();
	editorSlot.addChild(new piTui.Text("Summarize the branch? Yes / No", 1, 0));
	frame();
	assert.match(screen(), /Summarize the branch\?/, "a dialog pi shows is not drawn over the covered screen");
	assert.doesNotMatch(screen(), /summarizing branch|tasks widget|footer line/, "a dialog brought the rest of the dock over the covered screen");
	assert.equal(rectOf(cover.wins()[0]).height, ROWS - 1, "the tree gave rows to more than the dialog");
	statusSlot.clear();
	widgetsAboveSlot.clear();
	footerSlot.clear();
	editorSlot.clear();
	editorSlot.addChild(editor);
	frame();
	assert.ok(!screen().includes("prompt"), "the dock stayed after the dialog closed");
	cover.close();
	frame();
});

check("a prompt hold hides the prompt's rows in the session and input contexts, and the editor keeps focus and keys", () => {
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
	const consumed = send("a");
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

check("a prompt hold keeps pi's blank widget row between the transcript and the footer", () => {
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

check("prompt holds by owner: two calls with one owner make one hold, and two owners stack", () => {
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

check("a dialog that takes the prompt's slot still draws while a prompt hold is active", () => {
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

check("a mount builds the session, status, prompt and footer windows in one column, top to bottom", () => {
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

check("an empty status or footer takes no row, and a filled one takes the rows it draws", () => {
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

check("a mount with pi's editor held back still splits the dock at the prompt's entry", () => {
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

check("the prompt window moves above the session window and keeps its own height", () => {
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

check("with the prompt window closed, a dialog in its slot is drawn below the tree until it closes", () => {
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

check("ctrl+w w and ctrl+w j skip a window that is not focusable, and naming one still makes it current", () => {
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

check("ctrl+w J lands above the dock windows, and ctrl+w L leaves them the full width", () => {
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

check("ctrl+w J, K, H and L keep the dock at the edges when the log is the only body window", () => {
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

check("ctrl+w J, K, H and L stay between the dock windows at the head and at the tail", () => {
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

check("no separator stands next to a dock window, and two other windows in the column still get one", () => {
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

check('a `size: "auto"` window takes its content\'s rows, keeps them under ctrl+w =, and is no body window', () => {
	reset();
	frame();
	const session = api.listWins()[0];
	const line = open(solid("tree", "L"), false, { split: "below", win: session, size: 1 });
	frame();
	windowApi.winClose(line);
	let rows = ["one line"];
	const buf = bufferApi.createBuf({ context: "tree", render: () => rows });
	const auto = open(buf, false, { split: "below", win: session, size: "auto", separator: false });
	frame();
	assert.equal(heightOf(auto), 1);
	windowApi.equalize();
	frame();
	assert.equal(heightOf(auto), 1, "ctrl+w = stretched the content-sized window");
	assert.equal(windowApi.winClose(session), false, "the content-sized window stood in for the log");
	rows = [];
	bufferApi.bufRedraw(buf);
	frame();
	assert.equal(heightOf(auto), 0, "a window that draws nothing kept a row");
});

finish("neo-pi windows dock");
