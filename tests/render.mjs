/**
 * The neo-pi host against pi's changing renderer: the tint and pi's jump-to-latest label on the
 * renderer pi builds when /settings changes the TUI mode, a host that starts when pi starts in
 * regular mode, the prompt's cursor outside fullscreen, the per-frame span index, a Box's
 * padding, and a report when a private pi method is missing.
 *
 * Real pi components under pi-tui's real fullscreen renderer; pi's `switchTuiMode` is modelled
 * on the same component tree, with a new renderer and the same extension-facing proxy.
 */
import assert from "node:assert/strict";
import {  mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createReporter, jiti, loadExtension, PI, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/neo-pi-render-`);
const { checkAsync: test, finish } = createReporter();
const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);
const { focusTints } = await jiti.import(new URL("../src/host/focus.ts", import.meta.url).pathname);
const { locate } = await jiti.import(new URL("../src/host/locate.ts", import.meta.url).pathname);

const COLUMNS = 40;
const ROWS = 12;
const PILL = " ↓ Jump to latest message · Ctrl+End ";
const tints = focusTints(theme, undefined);

// One extension instance for the whole file, as pi loads it: /reload runs session_shutdown and
// session_start again on the same handlers.
const handlers = new Map();
const factory = await loadExtension("src/extension/index.ts");
/** pi's stand-in: `on` gives back the removal pi gives back, so a teardown can call it. */
factory({
	on: (name, fn) => {
		handlers.set(name, fn);
		return () => {
			if (handlers.get(name) === fn) handlers.delete(name);
		};
	},
	registerCommand() {},
	registerEntryRenderer() {},
	appendEntry() {},
});

const terminal = () => ({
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
});

function altScreen(io, { pill = true } = {}) {
	const tui = new piTui.TuiAltScreen(io, false, undefined, pill ? { scrollToEndIndicator: () => PILL } : {});
	tui.altScreenActive = true;
	return tui;
}

const strip = (lines) => lines.map((line) => piTui.stripTerminalSequences(line));
/** Screen rows carrying `bg`. */
const rowsWith = (screen, bg) => screen.flatMap((line, row) => (line.includes(bg) ? [row] : []));

/**
 * A fullscreen session over `cells` user messages, as pi mounts it. `start` picks the renderer
 * pi has at session start; `switchRenderer` models InteractiveMode.switchTuiMode.
 */
async function open({ cells = 6, start = "fullscreen", pill = true, focused, render = true } = {}) {
	const io = terminal();
	const chat = new piTui.Container();
	const list = [];
	for (let i = 0; i < cells; i++) {
		const cell = new agent.UserMessageComponent(`message ${i}\nsecond line ${i}`);
		list.push(cell);
		chat.addChild(cell);
		chat.addChild(new piTui.Spacer(1));
	}
	const doc = new piTui.Container();
	doc.addChild(chat);
	const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
	const editor = focused ?? new agent.CustomEditor(altScreen(io), { borderColor: (s) => s, selectList: {} }, { matches: () => false });
	editor.focused = true;
	const root = new piTui.VStack([
		{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
		{ component: editor, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
	]);
	const mount = (tui, component) => {
		if (piTui.isViewportTUI(tui)) tui.setLayoutRoot(component);
		else tui.addChild(component);
	};
	let current = start === "regular" ? new piTui.TuiMainScreen(io, false, undefined) : altScreen(io, { pill });
	mount(current, root);
	current.setFocus(editor);
	// One proxy for the process, exactly as InteractiveMode builds it.
	const tuiProxy = createInteractiveTuiReference(() => current);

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
	await handlers.get("session_start")({}, ctx);
	const frame = () => {
		current.doRender();
		return current.mode === "fullscreen" ? current.previousScreen : [];
	};
	const send = (data) => listener?.(data);
	const press = (data) => {
		const result = send(data);
		frame();
		return result;
	};
	/** pi's switchTuiMode: same component tree, a new renderer, the same proxy. */
	const switchRenderer = () => {
		const previous = current;
		previous.stop({ preserveScreen: true });
		previous.setFocus(null);
		if (piTui.isViewportTUI(previous)) previous.setLayoutRoot(undefined);
		previous.clear();
		const next = previous.mode === "fullscreen" ? new piTui.TuiMainScreen(io, false, undefined) : altScreen(io, { pill });
		mount(next, root);
		next.setFocus(editor);
		current = next;
		next.start(); // pi's start renders before the next key arrives
		frame();
		return next;
	};
	if (render) frame();
	return {
		chat,
		cells: list,
		document: doc,
		editor,
		ctx,
		frame,
		notes,
		/** The running host; a fixture that starts in regular mode has none until it switches. */
		get modes() {
			return api.getModes();
		},
		press,
		send,
		switchRenderer,
		transcript,
		get tui() {
			return current;
		},
		/** Screen rows of a cell. */
		rowsOf(cell) {
			const span = this.modes.contentSpan(cell);
			const top = this.modes.viewport().top;
			return span === undefined ? [] : Array.from({ length: span.height }, (_, i) => span.top - top + i);
		},
		showsCursor: () => {
			const e = editor;
			const rows =
				typeof e.layoutRows === "function"
					? (() => {
							const layout = e.getVisualLayout(36);
							const cursorRow = e.findCurrentVisualLine(layout);
							return e.layoutRows(layout, 0, layout.rows.length, cursorRow);
						})()
					: e.layoutText(36);
			return rows.some((line) => line.cursorPos !== undefined);
		},
		/** End the session and stop the renderer, so no scheduled frame outlives the test. */
		close() {
			handlers.get("session_shutdown")({}, ctx);
			current.stop({ preserveScreen: true });
		},
		/** The last layout pi built, for `locate`. */
		layout: () => current.currentLayout?.root,
		/** The rows the focus tint covers on the current frame. */
		tinted: (bg = tints.focus.ansi(theme.colors.userMessageBg)) => rowsWith(frame(), bg),
	};
}

function elapsed(step, count) {
	const start = performance.now();
	for (let i = 0; i < count; i++) step();
	return (performance.now() - start) / count;
}

await test("the focus tint follows the renderer pi builds when /settings changes the TUI mode", async () => {
	const s = await open({ cells: 6 });
	try {
		assert.ok(s.tinted().length > 0, "the cursor's cell is tinted on the first renderer");
		const cell = s.modes.target();
		s.switchRenderer(); // fullscreen -> regular
		assert.equal(s.tui.mode, "regular");
		s.switchRenderer(); // regular -> fullscreen: a fresh TuiAltScreen
		assert.equal(s.tui.mode, "fullscreen");
		const rows = s.tinted();
		assert.ok(rows.length > 0, "the tint is painted on the new renderer");
		const view = s.modes.viewport();
		assert.deepEqual(rows, s.rowsOf(cell).filter((row) => row < view.height), "on the cursor's cell");
	} finally {
		s.close();
	}
});

await test("pi's jump-to-latest label is replaced again on the new renderer", async () => {
	const s = await open({ cells: 6 });
	try {
		s.switchRenderer();
		const next = s.switchRenderer();
		assert.match(piTui.stripTerminalSequences(next.scrollToEndIndicator()), /Jump to latest message · G G \/ end/, "the new renderer carries the modal keys");
		s.press("g");
		s.press("g");
		const frame = s.frame();
		const pill = frame.map((line) => piTui.stripTerminalSequences(line)).find((line) => line.includes("Jump to latest"));
		assert.match(pill ?? "", /G G \/ end/, "and the painted pill names them");
		assert.doesNotMatch(pill ?? "", /Ctrl/, "pi's own key is gone");
	} finally {
		s.close();
	}
});

await test("keys keep working after a switch, and /reload keeps the tint and the label", async () => {
	const s = await open({ cells: 6 });
	try {
		s.switchRenderer();
		s.switchRenderer();
		s.press("k");
		assert.equal(s.modes.target(), s.cells[4], "k moved the cursor on the new renderer");
		await handlers.get("session_shutdown")({}, s.ctx);
		await handlers.get("session_start")({}, s.ctx);
		assert.ok(s.tinted().length > 0, "the tint is back after /reload");
		assert.match(piTui.stripTerminalSequences(s.tui.scrollToEndIndicator()), /G G \/ end/, "and so is the label");
	} finally {
		s.close();
	}
});

await test("a painted frame and a keypress cost time linear in the transcript size", async () => {
	const small = await open({ cells: 250 });
	const at250 = { frame: elapsed(() => small.frame(), 10), key: elapsed(() => small.send("k"), 10) };
	small.close();
	const big = await open({ cells: 1000 });
	const at1000 = { frame: elapsed(() => big.frame(), 10), key: elapsed(() => big.send("k"), 10) };
	big.close();
	const f = (n) => n.toFixed(2);
	console.log(`       250 cells: frame=${f(at250.frame)}ms keypress=${f(at250.key)}ms`);
	console.log(`      1000 cells: frame=${f(at1000.frame)}ms keypress=${f(at1000.key)}ms`);
	// Within one 60 Hz frame. The quadratic walk this guards against took 32 ms here; a tighter
	// bound measures the machine's load, not the code.
	assert.ok(at1000.frame < 16, `a frame at 1000 cells stays under 16ms: ${f(at1000.frame)}ms`);
	assert.ok(at1000.key < 16, `a keypress at 1000 cells stays under 16ms: ${f(at1000.key)}ms`);
	// Four times the cells is four times the work; the square would be sixteen.
	assert.ok(at1000.frame < at250.frame * 10, `frames scale with the cells, not their square: ${f(at1000.frame / at250.frame)}x`);
});

await test("a cell inside a padded Box is located at its padded row and column", async () => {
	const s = await open({ cells: 2 });
	try {
		const box = new piTui.Box(2, 1);
		const first = new piTui.Text("FIRSTMARK", 0, 0);
		const second = new piTui.Text("SECONDMARKER", 0, 0);
		box.addChild(first);
		box.addChild(second);
		s.chat.addChild(box);
		s.tui.requestRender(true);
		const screen = strip(s.frame());
		const rowOf = (mark) => screen.findIndex((line) => line.includes(mark));
		const root = s.layout();
		const boxRect = locate(root, box).rect;
		for (const [name, component, mark] of [["first", first, "FIRSTMARK"], ["second", second, "SECONDMARKER"]]) {
			const at = locate(root, component);
			assert.equal(at.rect.y, rowOf(mark), `${name}: the padding row above is counted`);
			assert.equal(at.rect.x, boxRect.x + 2, `${name}: the padding columns are counted`);
			assert.equal(at.rect.width, boxRect.width - 4, `${name}: the tint stops at the padding`);
		}
		s.modes.setPath([first]);
		const tinted = s.tinted(tints.focus.ansi(undefined));
		assert.ok(tinted.includes(rowOf("FIRSTMARK")), "the tint covers the component's row");
		assert.ok(!tinted.includes(rowOf("SECONDMARKER")), "and not the next component's");
	} finally {
		s.close();
	}
});

await test("the host starts when pi started in regular mode and /settings switches to fullscreen", async () => {
	const s = await open({ cells: 4, start: "regular" });
	try {
		assert.equal(api.getModes(), undefined, "nothing runs while pi is in regular mode");
		s.switchRenderer();
		const modes = api.getModes();
		assert.ok(modes, "the first fullscreen renderer started the host");
		assert.deepEqual(modes.current(), { context: "session", mode: "normal" });
		assert.ok(s.tinted().length > 0, "the tint is painted");
		s.press("k");
		assert.equal(s.modes.target(), s.cells[2], "and keys reach the session");
	} finally {
		s.close();
	}
});

await test("the prompt shows its cursor whenever the TUI is not fullscreen", async () => {
	const s = await open({ cells: 3 });
	try {
		s.editor.setText("hello");
		assert.equal(s.modes.current().context, "session");
		assert.equal(s.showsCursor(), false, "one cursor: the prompt's hides in the session");
		s.switchRenderer();
		assert.equal(s.tui.mode, "regular");
		assert.equal(s.showsCursor(), true, "regular mode is the typing UI: the caret is visible");
		s.switchRenderer();
		assert.equal(s.showsCursor(), false, "and hides again in the session");
	} finally {
		s.close();
	}
});

await test("a missing scrollToEndIndicator is reported once, and pi keeps working", async () => {
	const s = await open({ cells: 4, pill: false });
	try {
		const reported = s.notes.filter((note) => note.includes("scrollToEndIndicator"));
		assert.equal(reported.length, 1, `reported once: ${JSON.stringify(s.notes)}`);
		s.switchRenderer();
		s.switchRenderer();
		assert.equal(s.notes.filter((note) => note.includes("scrollToEndIndicator")).length, 1, "still once");
		s.press("k");
		assert.equal(s.modes.target(), s.cells[2], "keys still reach the session");
	} finally {
		s.close();
	}
});

await test("a missing Editor layout is reported, and nothing else breaks", async () => {
	// An editor pi mounts and draws with, but whose private prompt layout is gone.
	const bare = { actionHandlers: new Map(), render: () => [""], invalidate() {} };
	const s = await open({ cells: 3, focused: bare });
	try {
		assert.equal(s.notes.filter((note) => note.includes("no prompt layout")).length, 1, `reported once: ${JSON.stringify(s.notes)}`);
		s.press("k");
		assert.equal(s.modes.target(), s.cells[1], "keys still reach the session");
	} finally {
		s.close();
	}
});

// Last: the restored method is no longer wrapped by the slot neo-pi/patch keeps on the class.
await test("a missing TuiAltScreen.applySearchHighlights is reported, and pi keeps working", async () => {
	const highlight = piTui.TuiAltScreen.prototype.applySearchHighlights;
	delete piTui.TuiAltScreen.prototype.applySearchHighlights;
	// The slot neo-pi/patch keeps for the class outlives a session; forget it too, so this class
	// looks like one whose method moved (otherwise patch() finds the slot and says nothing).
	globalThis[Symbol.for("pi-patch.registry.v2")].get(piTui.TuiAltScreen.prototype)?.delete("applySearchHighlights");
	let s;
	try {
		// No frame before the method is back: pi's own doRender calls it.
		s = await open({ cells: 3, render: false });
	} finally {
		piTui.TuiAltScreen.prototype.applySearchHighlights = highlight;
	}
	try {
		assert.equal(s.notes.filter((note) => note.includes("applySearchHighlights")).length, 1, `reported once: ${JSON.stringify(s.notes)}`);
		assert.deepEqual(rowsWith(s.frame(), tints.focus.ansi(theme.colors.userMessageBg)), [], "no tint without the method");
		s.press("k");
		assert.equal(s.modes.target(), s.cells[1], "keys still reach the session");
	} finally {
		s.close();
	}
});

finish("neo-pi render");
