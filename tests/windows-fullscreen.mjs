/**
 * Windows across the life of a mount: outside fullscreen, leaving it, another renderer, a window that
 * fails to open, and a `/reload`. The reload starts a second host, so its check is the last one.
 */

import assert from "node:assert/strict";
import { createReporter, jiti, loadExtension, src } from "./harness.mjs";
import { api, COLUMNS, count, ctx, doc, dock, dockBufs, editor, frame, isDock, layoutApi, modes, open, ownIds, piTui, press, promptFromTree, reset, root, screen, send, solid, terminal, tui, winOn, winState } from "./support/windows.mjs";

const { check, checkAsync, finish } = createReporter();

const rendererStart = await jiti.import(src("src/host/renderer.ts"));
/** A second copy of the extension, for the `/reload` check: pi re-evaluates every module. */
const reloadFactory = await loadExtension("src/extension/index.ts");
const reloadHandlers = new Map();

check("opening a window outside fullscreen fails with a clear error", () => {
	reset();
	const tree = solid("tree", "T");
	tui.setLayoutRoot(undefined);
	assert.throws(() => api.openWin(tree, true, { split: "right" }), /not in fullscreen mode/);
	assert.equal(api.listWins().length, 1, "windows survived leaving fullscreen");
});

check("leaving fullscreen closes every window but the session's, and keeps the buffers", () => {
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

check("a window that fails to open leaves nothing behind", () => {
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

check("leaving fullscreen after the session window closed closes the window that is left", () => {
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

check("each fullscreen cycle leaves no window behind", () => {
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

check("the current window's buffer decides the context after insert and escape", () => {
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
	assert.equal(send("j"), undefined, "a session key ran while the buffer's window was current");
	assert.equal(api.getCurrentWin(), win);

	// With the session window closed, no window command can bring the context back.
	assert.equal(api.winClose(api.listWins().find((w) => w.id === 1)), true);
	assert.equal(modes.current().context, "tree");
	press("i");
	assert.equal(modes.current().context, "input");
	press("\x1b");
	assert.equal(modes.current().context, "tree", "escape left the context on the session");
	assert.equal(send("k"), undefined, "a session key ran while the buffer's window was current");
	unbind();
});

check("a root on another renderer closes the windows of the one it replaces", () => {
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

check("renderer-start listeners add up instead of replacing each other", () => {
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

check("leaving fullscreen drops the splits that were waiting for a frame", () => {
	reset();
	frame();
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

await checkAsync("a reload puts the context back on the current window's buffer", async () => {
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

finish("neo-pi windows fullscreen");
