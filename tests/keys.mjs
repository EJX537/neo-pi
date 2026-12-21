/** neo-pi host + defaults: contexts at pi's editor, leader, escape, swallowing, overlays, neo-pi.json. */
import assert from "node:assert/strict";
import {  mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consumer, createReporter, jiti, loadExtension, needsConsumers } from "./harness.mjs";

// neo-pi.json is read from pi's agent dir; point it at a scratch one.
const agentDir = mkdtempSync(join(tmpdir(), "neo-pi-test-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const { check: test, checkAsync, finish } = createReporter();
const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
const patchApi = await jiti.import(new URL("../src/patch/index.ts", import.meta.url).pathname);
const agent = await jiti.import("@earendil-works/pi-coding-agent");
const registryApi = await jiti.import(new URL("../src/core/registry.ts", import.meta.url).pathname);

const calls = [];
const statuses = new Map();
/** The which-key hint's non-focusable float window, read as rows and placement, as the suite read its overlay. */
const hint = () => {
	const state = globalThis[Symbol.for("pi.neo-pi.windows.v3")];
	const entry = state?.floats.find((float) => float.win.buf.context === "hint");
	if (!entry) return undefined;
	return {
		component: { render: (width) => entry.win.buf.render(width, 20) },
		options: { anchor: entry.config.anchor, nonCapturing: entry.win.focusable === false },
	};
};
/** The shortcut menu's float entry, read from the window state. */
const helpFloat = () => globalThis[Symbol.for("pi.neo-pi.windows.v3")]?.floats.find((float) => float.win.buf.context === "neo-pi.help");
const editor = {
	actionHandlers: new Map([["app.session.tree", () => calls.push("tree")]]),
	onEscape: () => calls.push("interrupt"),
	autocomplete: false,
	isShowingAutocomplete() {
		return this.autocomplete;
	},
	// pi's editor draws its cursor from this; the host wraps it to hide the cursor (editor-cursor.ts).
	layoutText: () => [{ text: "", hasCursor: true }],
};
const dialog = {};
const tui = {
	mode: "fullscreen",
	focused: editor,
	getFocusedComponent() {
		return this.focused;
	},
	setFocus(c) {
		this.focused = c;
	},
	// pi's fullscreen renderer draws the jump-to-latest pill from this (jump-hint.ts).
	scrollToEndIndicator: () => " ↓ Jump to latest message · Ctrl+End ",
	scrollBy: (n) => calls.push(`scroll ${n}`),
	scrollToTop: () => calls.push("top"),
	scrollToBottom: () => calls.push("bottom"),
	scrollToPrompt: (d) => calls.push(`prompt ${d}`),
	toggleSearch: () => calls.push("search"),
	getPrimaryScrollView: () => ({ viewportHeight: 20 }),
	requestRender: () => {},
};

let listener;
const handlers = new Map();
const commands = new Map();
let idle = true;
const ctx = {
	mode: "tui",
	hasUI: true,
	isIdle: () => idle,
	shutdown: () => calls.push("shutdown"),
	ui: {
		theme: { fg: (_c, s) => s, bold: (s) => s, getFgAnsi: () => "" },
		setStatus: (k, v) => (v === undefined ? statuses.delete(k) : statuses.set(k, v)),
		// Only captureTui's probe: a factory (handed the fake TUI), then its removal.
		setWidget: (k, v) => {
			assert.equal(k, "pi-patch.capture-tui", "neo-pi must not show widgets");
			if (typeof v === "function") v(tui, {});
		},
		notify: (m) => calls.push(`notify ${m}`),
		editor: async (_title, text) => calls.push(`editor ${text.split("\n")[0]}`),
		onTerminalInput: (fn) => {
			listener = fn;
			return () => (listener = undefined);
		},
	},
};

const factory = await loadExtension("src/extension/index.ts");
/** pi's stand-in: `on` gives back the removal pi gives back, so a teardown can call it. */
const mainPi = {
	on: (name, fn) => {
		handlers.set(name, fn);
		return () => {
			if (handlers.get(name) === fn) handlers.delete(name);
		};
	},
	registerCommand: (name, c) => commands.set(name, c),
	registerEntryRenderer() {},
	appendEntry() {},
};
factory(mainPi);
await handlers.get("session_start")({}, ctx);

const press = (data) => {
	calls.length = 0;
	return listener(data);
};
const consumed = (r) => r?.consume === true;
const at = () => api.getModes().current();

test("starts in session:normal with no problems", () => {
	assert.deepEqual(at(), { context: "session", mode: "normal" });
	assert.equal(statuses.get("neo-pi"), "NORMAL · session");
	assert.deepEqual(calls.filter((c) => c.startsWith("notify")), []);
});

// j/k, gg/GG move the cell cursor; this fake TUI has no transcript, so test-neo-pi-focus.mjs
// covers them. Here: the scroll keys, and that the sequences are consumed.
test("ctrl+e/ctrl+y scroll; gg and GG are sequences; a single G does nothing", () => {
	assert.ok(consumed(press("\x05")));
	assert.deepEqual(calls, ["scroll 1"]);
	assert.ok(consumed(press("\x19")));
	assert.deepEqual(calls, ["scroll -1"]);
	assert.ok(consumed(press("\x1b[71;2u")), "kitty shift+g starts the sequence");
	assert.ok(hint(), "one G alone waits for the next key");
	press("j"); // a different key drops the pending G
	assert.equal(hint(), undefined);
	assert.ok(consumed(press("g")));
	assert.ok(consumed(press("g")));
});

test("arrow keys are bound in the session, so they do not reach pi", () => {
	assert.ok(consumed(press("\x1b[B")));
	assert.ok(consumed(press("\x1b[A")));
});

test("unbound typing keys are swallowed, unbound arrows and chords pass", () => {
	assert.ok(consumed(press("z")));
	assert.ok(consumed(press("\x1b[32;2u")), "kitty shift+space types a space");
	assert.ok(consumed(press("\x1b[13;2u")), "kitty shift+enter inserts a newline");
	assert.ok(consumed(press("\x7f")), "backspace edits");
	assert.equal(press("\x1b[1;5A"), undefined, "ctrl+up reaches pi (previous prompt)");
	assert.equal(press("\x03"), undefined);
	assert.equal(press("\x1b[57376u"), undefined, "kitty F13 reaches pi");
	assert.equal(press("\x1b[6;20;10t"), undefined, "pi's cell-size reply reaches pi");
});

test("escape in session does nothing while the agent is idle", () => {
	assert.ok(consumed(press("\x1b")));
	assert.deepEqual(calls, []);
});

test("escape in session stops the agent while it works", () => {
	idle = false;
	assert.ok(consumed(press("\x1b")));
	assert.deepEqual(calls, ["interrupt"]);
	idle = true;
});

test("leader opens a right-side overlay hint; space c cancels", () => {
	press(" ");
	assert.equal(statuses.get("neo-pi"), "NORMAL · session · space", "pending keys show in the indicator");
	const { component, options } = hint();
	assert.equal(options.anchor, "right-center");
	assert.equal(options.nonCapturing, true);
	assert.ok(component.render(80).some((l) => l.includes("Cancel")));
	press("c");
	assert.deepEqual(calls, ["interrupt"]);
	assert.equal(hint(), undefined, "the hint stayed after the key ran");
});

test("space q quits pi", () => {
	press(" ");
	assert.ok(hint().component.render(80).some((l) => l.includes("Quit pi")));
	press("q");
	assert.deepEqual(calls, ["shutdown"]);
	assert.equal(hint(), undefined, "the hint stayed after the key ran");
});

test("i focuses the prompt in insert; keys type there; leader does not apply", () => {
	press("i");
	assert.deepEqual(at(), { context: "input", mode: "insert" });
	assert.equal(statuses.get("neo-pi"), "INSERT · input");
	assert.equal(press("j"), undefined);
	assert.equal(press(" "), undefined);
	assert.equal(hint(), undefined, "a hint showed while typing in the prompt");
});

test("escape with autocomplete open reaches pi", () => {
	editor.autocomplete = true;
	assert.equal(press("\x1b"), undefined);
	assert.equal(at().context, "input");
	editor.autocomplete = false;
});

test("escape in the prompt returns to session without interrupting", () => {
	assert.ok(consumed(press("\x1b")));
	assert.deepEqual(calls, []);
	assert.deepEqual(at(), { context: "session", mode: "normal" });
});

test("a paste in session goes to the prompt in insert", () => {
	assert.equal(press("\x1b[200~hello\x1b[201~"), undefined);
	assert.deepEqual(at(), { context: "input", mode: "insert" });
	press("\x1b");
});

test("steps aside while a dialog has focus, and in regular mode", () => {
	tui.focused = dialog;
	assert.equal(press("j"), undefined);
	tui.focused = editor;
	tui.mode = "regular";
	assert.equal(press("j"), undefined);
	assert.ok(!statuses.has("neo-pi"), "no mode shown in regular mode");
	tui.mode = "fullscreen";
	assert.deepEqual(calls, []);
	press("\x1b");
	assert.equal(statuses.get("neo-pi"), "NORMAL · session", "shown again back in fullscreen");
});

test("an extension context with its own surface takes over at its component", () => {
	const panel = { name: "panel" };
	const seen = [];
	const off = [
		api.registerContext({ id: "agents", modes: { normal: true }, defaultMode: "normal" }),
		api.registerCommand("agents.stop", { description: "Stop", run: () => seen.push("stop") }),
		api.setLayer({ source: "agents", priority: api.EXTENSION_PRIORITY, bindings: { "agents:normal": { x: "agents.stop" } } }),
		api.registerSurface({ context: "agents", owns: (c) => c === panel, focus: (h) => h.tui.setFocus(panel), unbound: () => true }),
	];
	tui.focused = panel;
	press("x");
	assert.deepEqual(seen, ["stop"]);
	assert.equal(at().context, "agents");
	press(" ");
	press("t");
	assert.deepEqual(calls, ["tree"], "global leader applies in the extension's normal mode");
	tui.focused = editor;
	press("j");
	assert.equal(at().context, "session", "focus back on the editor follows to session");
	for (const dispose of off) dispose();
});

test("both picker targets resolve, and neo-pi layers on neither", () => {
	assert.equal(typeof patchApi.original(patchApi.showTreeSelector), "function");
	assert.equal(typeof patchApi.original(patchApi.showSessionSelector), "function");
	assert.deepEqual(patchApi.owners(patchApi.showTreeSelector), [], "the extensions replacing the pickers own the layers");
	assert.deepEqual(patchApi.owners(patchApi.showSessionSelector), []);
});

test("a layer on showTreeSelector replaces pi's tree picker, and next opens it", () => {
	const shown = [];
	// pi's method, on the little state its first step reads: an empty transcript stops it early.
	const mode = {
		sessionManager: { getTree: () => [], getLeafId: () => null },
		settingsManager: { getTreeFilterMode: () => "default" },
		showStatus: (message) => shown.push(message),
	};
	const open = (id) => agent.InteractiveMode.prototype.showTreeSelector.call(mode, id);
	const off = patchApi.patch(patchApi.showTreeSelector, {
		owner: "session-tree",
		around(next, initialSelectedId) {
			if (initialSelectedId === "fallback") return next(initialSelectedId);
			shown.push(`own picker ${initialSelectedId}`);
		},
	});
	assert.ok(off, "the target resolves");
	open("entry-1");
	assert.deepEqual(shown, ["own picker entry-1"], "pi's picker stays closed");
	shown.length = 0;
	open("fallback");
	assert.deepEqual(shown, ["No entries in session"], "next ran pi's own picker");
	off();
	shown.length = 0;
	open("entry-2");
	assert.deepEqual(shown, ["No entries in session"], "pi's method alone once the layer goes");
});

test("a layer on showSessionSelector replaces pi's session picker, and next opens it", () => {
	const container = { children: [], clear() { this.children = []; }, addChild(child) { this.children.push(child); } };
	const focused = [];
	const mode = {
		sessionManager: { getCwd: () => "/tmp", getCustomSessionDir: () => undefined, getSessionFile: () => "/tmp/session.jsonl" },
		ui: { setFocus: (component) => focused.push(component), requestRender() {}, terminal: { rows: 24, columns: 80 } },
		editorContainer: container,
		editor: { prompt: true },
		disposeActiveSelector() {},
		// pi's own selector swap, on the little state above.
		showSelector(create) {
			return agent.InteractiveMode.prototype.showSelector.call(this, create);
		},
	};
	const open = () => agent.InteractiveMode.prototype.showSessionSelector.call(mode);
	let replace = true;
	const off = patchApi.patch(patchApi.showSessionSelector, {
		owner: "session-resume",
		around(next) {
			if (replace) return;
			return next();
		},
	});
	assert.ok(off, "the target resolves");
	open();
	assert.deepEqual(container.children, [], "pi's picker stays closed");
	replace = false;
	open();
	assert.ok(container.children[0] instanceof agent.SessionSelectorComponent, "next opened pi's session picker");
	assert.equal(focused.at(-1), container.children[0], "and gave it pi's focus");
	container.children[0].cancelLoads();
	off();
});

test("pi's tree picker makes the tree context current, and its keys reach the picker", () => {
	const picker = Object.create(agent.TreeSelectorComponent.prototype);
	tui.focused = picker;
	assert.equal(press("i"), undefined, "i reaches the picker instead of focusing the prompt");
	assert.deepEqual(at(), { context: "tree", mode: "picker" });
	assert.equal(statuses.get("neo-pi"), "PICKER · tree", "the indicator names the picker");
	assert.equal(press(" "), undefined, "space, the leader elsewhere, reaches the picker");
	assert.equal(press("j"), undefined, "and so do the motion keys");
	tui.focused = editor;
	press("j");
	assert.deepEqual(at(), { context: "session", mode: "normal" }, "closing the picker follows the focus back");
	assert.equal(statuses.get("neo-pi"), "NORMAL · session");
});

test("pi's session picker makes the resume context current, and its keys reach the picker", () => {
	const picker = Object.create(agent.SessionSelectorComponent.prototype);
	tui.focused = picker;
	assert.equal(press("q"), undefined);
	assert.deepEqual(at(), { context: "resume", mode: "picker" });
	assert.equal(statuses.get("neo-pi"), "PICKER · resume");
	tui.focused = editor;
	press("j");
	assert.deepEqual(at(), { context: "session", mode: "normal" });
});

test("a child context of tree resolves a key bound on tree, and passes the rest to the picker", () => {
	const picker = Object.create(agent.TreeSelectorComponent.prototype);
	const seen = [];
	const off = [
		api.registerContext({ id: "tree.node", parent: "tree", modes: { picker: true }, defaultMode: "picker" }),
		api.registerCommand("tree.fold", { description: "Fold", run: () => seen.push("fold") }),
		api.setLayer({ source: "session-tree", priority: api.EXTENSION_PRIORITY, bindings: { "tree:picker": { z: "tree.fold" } } }),
	];
	tui.focused = picker;
	api.getModes().focus("tree.node");
	press("z");
	assert.deepEqual(seen, ["fold"], "the parent's binding applies in the child");
	assert.equal(press("q"), undefined, "an unbound key still reaches pi's picker");
	assert.equal(at().context, "tree.node");
	tui.focused = editor;
	press("j");
	for (const dispose of off) dispose();
});

test("both picker contexts carry labels, and the help menu browses them", () => {
	assert.deepEqual(api.getModes().labels({ context: "tree", mode: "picker" }), { context: "tree", mode: "PICKER" });
	assert.deepEqual(api.getModes().labels({ context: "resume", mode: "picker" }), { context: "resume", mode: "PICKER" });
	const positions = api.getModes().positions().map((position) => `${position.context}:${position.mode}`);
	assert.ok(positions.includes("tree:picker") && positions.includes("resume:picker"), positions.join(" "));
});

test("a malformed extension layer is reported; keys keep working, dialogs untouched", () => {
	const off = api.setLayer({ source: "broken-ext", priority: 50, aliases: { leader: 5 }, bindings: { "*:normal": null } });
	press("\x05");
	assert.ok(calls.includes("scroll 1"));
	assert.ok(calls.some((c) => c.includes("broken-ext: bindings")));
	tui.focused = dialog;
	assert.equal(press("\x03"), undefined);
	tui.focused = editor;
	off();
	api.getModes().report("keys", [], true); // forget its problems, so later checks start clean
});

test("focus with an off mode throws without moving", () => {
	assert.throws(() => api.getModes().focus("input", "normal"), /not on/); // off by default
	assert.deepEqual(at(), { context: "session", mode: "normal" });
	assert.equal(statuses.get("neo-pi"), "NORMAL · session");
});

test("a child context without its own surface is served by its parent's", () => {
	const seen = [];
	const off = [
		api.registerContext({ id: "session.probe", parent: "session", modes: { normal: true }, defaultMode: "normal" }),
		api.registerCommand("cell.act", { description: "Act", run: () => seen.push("act") }),
		api.setLayer({ source: "cells", priority: 50, bindings: { "session.probe:normal": { p: "cell.act" } } }),
	];
	api.getModes().focus("session.probe");
	press("p");
	assert.deepEqual(seen, ["act"]);
	press("\x05");
	assert.ok(calls.includes("scroll 1"), "parent bindings apply");
	assert.equal(at().context, "session.probe");
	api.getModes().back();
	for (const dispose of off) dispose();
});

test("focus returning to the editor goes back to where the cursor came from", () => {
	const panel = {};
	const off = [
		api.registerContext({ id: "agents2", modes: { normal: true }, defaultMode: "normal" }),
		api.registerSurface({ context: "agents2", owns: (c) => c === panel }),
	];
	press("i");
	tui.focused = panel;
	press("x");
	assert.equal(at().context, "agents2");
	tui.focused = editor;
	press("j");
	assert.deepEqual(at(), { context: "input", mode: "insert" }, "came from the prompt, returns to it");
	press("\x1b");
	for (const dispose of off) dispose();
});

await checkAsync("an async command that rejects is reported", async () => {
	const off = [
		api.registerCommand("later", { description: "", run: async () => { throw new Error("late"); } }),
		api.setLayer({ source: "t2", priority: 50, bindings: { "session:normal": { L: "later" } } }),
	];
	assert.ok(consumed(press("L")));
	await new Promise((r) => setTimeout(r, 0));
	assert.ok(calls.includes("notify neo-pi: late"));
	for (const dispose of off) dispose();
});

test("a throwing command notifies instead of escaping into pi", () => {
	const off = [
		api.registerCommand("boom", { description: "", run: () => { throw new Error("boom"); } }),
		api.setLayer({ source: "t", priority: 50, bindings: { "session:normal": { Q: "boom" } } }),
	];
	assert.ok(consumed(press("Q")));
	assert.deepEqual(calls, ["notify neo-pi: boom"]);
	for (const dispose of off) dispose();
});

await checkAsync("neo-pi.json rebinds, removes, renames the leader, and reports bad entries", async () => {
	writeFileSync(
		join(agentDir, "neo-pi.json"),
		JSON.stringify({
			aliases: { leader: "," },
			modes: { input: { normal: true } },
			bindings: { "session:normal": { j: null, J: "session.scroll.down", q: "nope.missing" } },
		}),
	);
	calls.length = 0;
	await commands.get("neo-pi").handler("reload", ctx);
	assert.ok(calls.some((c) => c.includes('unknown command "nope.missing"')));
	press("J");
	assert.deepEqual(calls, ["scroll 1"]);
	assert.ok(consumed(press("j")));
	assert.deepEqual(calls, [], "j is unbound now, and swallowed");
	press(",");
	press("c");
	assert.deepEqual(calls, ["interrupt"]);
});

test("with normal on in the prompt, escape goes insert → normal → session", () => {
	press("i");
	press("\x1b");
	assert.deepEqual(at(), { context: "input", mode: "normal" });
	assert.ok(consumed(press("z")), "normal mode in the prompt keeps keys from typing");
	press("\x1b");
	assert.deepEqual(at(), { context: "session", mode: "normal" });
});

await checkAsync("/neo-pi shows the report", async () => {
	calls.length = 0;
	await commands.get("neo-pi").handler("", ctx);
	assert.deepEqual(calls, ["editor Contexts"]);
});

await checkAsync("an extension that draws the mode claims the indicator, and neo-pi leaves the status empty", async () => {
	const release = api.claimIndicator();
	assert.ok(!statuses.has("neo-pi"), "the claim empties the status line at once");
	press("i");
	assert.ok(!statuses.has("neo-pi"), "a mode change keeps it empty while the claim holds");
	press("\x1b");
	press("\x1b");
	release();
	assert.equal(statuses.get("neo-pi"), "NORMAL · session", "releasing the claim shows the mode again");
	// A claim that was already withdrawn takes nothing away from the one that holds the indicator.
	const first = api.claimIndicator();
	const second = api.claimIndicator();
	first();
	assert.ok(!statuses.has("neo-pi"), "the newer claim still holds it");
	second();
	assert.equal(statuses.get("neo-pi"), "NORMAL · session");
});

await checkAsync("input-enhanced's frame claims the indicator and draws the mode itself", async () => {
	needsConsumers();
	const frame = await jiti.import(consumer("input-enhanced/api.ts"));
	const { installModeSegment } = await jiti.import(consumer("input-enhanced/mode.ts"));
	const repaints = [];
	const repaint = () => repaints.push(1);
	// Where the segment sits in the frame is input-enhanced's business (test-input-enhanced.mjs).
	// Here: the claim on the indicator, and that the segment follows neo-pi's state.
	installModeSegment();
	frame.setFrameMounted(repaint);
	try {
		assert.ok(!statuses.has("neo-pi"), "mounting the frame moves the indicator off the status line at once");
		press("i");
		const segment = frame.segmentRegistry().segments.get("neo-pi");
		assert.equal(segment.render(ctx.ui.theme), "INSERT · input", "the same text the status entry showed");
		assert.ok(repaints.length > 0, "a mode change repaints the frame");
		press("\x1b"); // neo-pi.json above switched normal on in the prompt
		assert.equal(segment.render(ctx.ui.theme), "NORMAL · input");
		press("\x1b");
		assert.equal(segment.render(ctx.ui.theme), "NORMAL · session");
		frame.setFrameMounted(undefined, () => {});
		assert.ok(frame.isFrameMounted(), "an unmount with a stale repaint is ignored");
	} finally {
		// Leave the session as later tests expect it, even after a failed assertion.
		frame.setFrameMounted(undefined, repaint);
		for (let i = 0; i < 3 && at().context !== "session"; i++) press("\x1b");
	}
	assert.equal(statuses.get("neo-pi"), "NORMAL · session", "unmounting moves it back to the status line");
});

await checkAsync("a subscriber sees state changes and survives a host restart", async () => {
	const seen = [];
	const off = api.subscribe((s) => seen.push(s ? `${s.modeLabel}@${s.position.context}` : "none"));
	press("i");
	press("\x1b");
	press("\x1b");
	await handlers.get("session_start")({}, ctx);
	press("i");
	off();
	assert.deepEqual(seen, ["NORMAL@session", "INSERT@input", "NORMAL@input", "NORMAL@session", "none", "NORMAL@session", "INSERT@input"]);
	press("\x1b");
	press("\x1b");
});

test("input:normal: vi motions on the prompt when switched on", () => {
	const ops = [];
	Object.assign(editor, {
		state: { lines: ["hello", "world"], cursorLine: 0, cursorCol: 2 },
		moveCursor: (l, c) => ops.push(`move ${l},${c}`),
		moveWordForwards: () => ops.push("w"),
		moveWordBackwards: () => ops.push("b"),
		moveToLineStart: () => ops.push("0"),
		moveToLineEnd: () => ops.push("$"),
		deleteToEndOfLine: () => ops.push("D"),
		undo: () => ops.push("u"),
		// `x` edits the lines itself, as one undo step.
		getText() {
			return this.state.lines.join("\n");
		},
		exitHistoryBrowsing: () => {},
		pushUndoSnapshot: () => ops.push("x"),
		segment: (text) => [...text].map((segment) => ({ segment })),
	});
	press("i");
	press("\x1b");
	assert.deepEqual(at(), { context: "input", mode: "normal" }, "neo-pi.json switched normal on in input");
	for (const k of ["h", "l", "w", "b", "0", "$", "x", "D", "u"]) press(k);
	assert.deepEqual(ops, ["move 0,-1", "move 0,1", "w", "b", "0", "$", "x", "D", "u"]);
	assert.equal(editor.state.lines[0], "helo", "x deleted the character under the cursor");
	editor.state.cursorCol = 4; // at the end of "helo"
	ops.length = 0;
	for (const k of ["l", "x", "D"]) press(k);
	assert.deepEqual(ops, [], "l, x and D stay on the line at its end");
	editor.state.cursorCol = 0;
	press("h");
	assert.deepEqual(ops, [], "h stays on the line at its start");
	editor.state.cursorCol = 5;
	press("a");
	assert.deepEqual(ops, [], "a at the line end appends in place");
	assert.deepEqual(at(), { context: "input", mode: "insert" });
	press("\x1b");
	press("A");
	assert.deepEqual(at(), { context: "input", mode: "insert" });
	assert.equal(ops.at(-1), "$");
	press("\x1b");
	press("i");
	assert.deepEqual(at(), { context: "input", mode: "insert" }, "i inserts in place, overriding *:normal");
	press("\x1b");
	press("\x1b");
	assert.equal(at().context, "session");
});

await checkAsync("neo-pi starts alone, from a tree that holds no other extension", async () => {
	const { cpSync, mkdirSync, readdirSync, realpathSync, symlinkSync } = await import("node:fs");
	const root = mkdtempSync(join(tmpdir(), "neo-pi-alone-"));
	const extensions = join(root, "extensions");
	mkdirSync(extensions);
	// neo-pi alone: no input-enhanced, no dynamic-bash-cell, no shared packages beside it.
	const source = new URL("..", import.meta.url).pathname;
	// The sources and the manifest: not this checkout's dependencies, tests or history.
	const copy = (to) => {
		for (const part of ["src", "package.json"]) cpSync(join(source, part), join(to, part), { recursive: true });
	};
	copy(join(extensions, "neo-pi"));
	symlinkSync(join(source, "node_modules"), join(extensions, "node_modules"));
	assert.deepEqual(readdirSync(extensions).sort(), ["neo-pi", "node_modules"], "nothing to fall back on");
	const INSTANCE = Symbol.for("neo-pi.instance.v1");
	const claimed = globalThis[INSTANCE];
	const aloneEntry = join(extensions, "neo-pi/src/extension/index.ts");
	// The copy lives in another directory, which the one-copy guard refuses while this process
	// holds the real one.
	await assert.rejects(
		jiti.import(aloneEntry, { default: true }),
		/neo-pi is already loaded from .*; refusing a second copy from /,
		"a second copy from another directory is refused",
	);
	// A /reload shuts the live copy down and releases its claim before the reloaded copy loads.
	await handlers.get("session_shutdown")({ reason: "reload" });
	assert.equal(globalThis[INSTANCE], undefined, "session_shutdown with reason reload releases the claim");
	// A copy whose later import throws must not keep its claim for the next copy.
	const failing = join(root, "failing");
	copy(failing);
	const failingEntry = join(failing, "src/extension/index.ts");
	const failingIndex = readFileSync(failingEntry, "utf8");
	const guardImport = failingIndex.split("\n").find((line) => line.includes('"./guard.ts"'));
	assert.ok(guardImport, "the entry imports guard");
	writeFileSync(failingEntry, failingIndex.replace(guardImport, `${guardImport}\nimport "./throws.ts";`));
	writeFileSync(join(failing, "src/extension/throws.ts"), 'throw new Error("boom");\n');
	await assert.rejects(jiti.import(failingEntry, { default: true }), /boom/, "the failing copy throws");
	assert.equal(globalThis[INSTANCE], undefined, "a copy whose later import throws leaves no claim");
	const alone = await jiti.import(aloneEntry, { default: true });
	assert.equal(globalThis[INSTANCE], realpathSync(join(extensions, "neo-pi")), "the loaded copy claims its own directory");
	// While that copy is live, another directory is still refused.
	await assert.rejects(
		jiti.import(new URL("../src/extension/index.ts", import.meta.url).pathname, { default: true }),
		/refusing a second copy from /,
		"a second copy beside the live one is refused",
	);
	const local = new Map();
	alone({
		on: (n, fn) => {
			local.set(n, fn);
			return () => {
				if (local.get(n) === fn) local.delete(n);
			};
		},
		registerCommand: () => {},
		registerEntryRenderer() {},
		appendEntry() {},
	});
	await local.get("session_start")({}, ctx);
	await new Promise((r) => setTimeout(r, 10)); // the config load settles
	assert.equal(statuses.get("neo-pi"), "NORMAL · session");
	local.get("session_shutdown")();
	// Put the real claim back and reload the real copy, as a /reload does, before the rest runs on it.
	globalThis[INSTANCE] = claimed;
	await handlers.get("session_shutdown")();
	factory(mainPi);
	await handlers.get("session_start")({}, ctx); // back to the real copy for the rest
});

test("<leader> ? opens the shortcut menu in a float; its keys come from the keymap and it runs nothing", () => {
	const text = () => helpFloat().win.buf.render(60, 40).join("\n");
	const cursorRow = () => text().split("\n").find((line) => line.includes("❯ ")) ?? "";
	const layersBefore = registryApi.registry().layers.size;
	press(","); // neo-pi.json above renamed the leader to ","
	press("?");
	const entry = helpFloat();
	assert.ok(entry, "menu opened as a float window");
	assert.equal(entry.config.anchor, "center");
	assert.equal(entry.config.width, 60, "the frame keeps its width");
	assert.equal(entry.config.height, "auto", "the float is as tall as the frame's rows");
	assert.equal(entry.win.focusable, true, "the float is focusable");
	assert.equal(api.getCurrentWin(), entry.win, "the float is the current window");
	assert.deepEqual(at(), { context: "neo-pi.help", mode: "normal" }, "the menu's context is current");
	assert.equal(statuses.get("neo-pi"), "NORMAL · shortcuts");
	assert.match(text(), /NORMAL · session/);
	assert.match(text(), /, +› /, "the leader is a submenu");
	assert.match(text(), /i +Prompt \(insert\)/);
	assert.ok(cursorRow().startsWith("│❯ "), "the cursor starts on the first row");

	// The scroll keys move the cursor to the leader's row, and enter opens its submenu.
	for (let i = 0; i < 40 && !/, +›/.test(cursorRow()); i++) assert.ok(consumed(press("\x1b[B")), "down moves the cursor");
	assert.match(cursorRow(), /, +› /, "down reached the leader's row");
	press("\r");
	assert.match(text(), /session › ,/, "enter opens the submenu");
	assert.match(text(), /c +Cancel/);
	assert.match(text(), /\? +All shortcuts/);
	assert.ok(cursorRow().startsWith("│❯ "), "the cursor starts at the top of the submenu");

	calls.length = 0;
	press("c"); // a lone key runs nothing
	press("\r"); // and neither does enter on a leaf
	assert.deepEqual(calls, []);

	press("\x7f");
	assert.match(text(), /, +› /, "backspace goes up");
	assert.doesNotMatch(text(), /session › ,/, "the breadcrumb is gone");
	press("\t");
	assert.match(text(), /VISUAL · session/, "tab moves to the next context or mode");
	assert.equal(helpFloat().win, entry.win, "the menu stays open");
	press("\x1b[Z");
	assert.match(text(), /NORMAL · session/, "shift+tab goes back");

	for (const line of helpFloat().win.buf.render(40, 40)) assert.ok(line.replace(/\x1b\[[0-9;]*m/g, "").length <= 40);

	// esc closes the menu: the buffer goes, and so do the context, the commands and the layer.
	press("\x1b");
	assert.equal(helpFloat(), undefined, "esc closed the float");
	const reg = registryApi.registry();
	assert.ok(!reg.contexts.has("neo-pi.help"), "the menu's context is unregistered");
	assert.ok(!reg.layers.has("neo-pi.help"), "the menu's layer is removed");
	assert.equal(reg.layers.size, layersBefore, "the layer count is back to where it was");
	assert.equal(reg.commands.has("help.close"), false, "the menu's commands are removed");
	assert.equal(api.listBufs().some((buf) => buf.context === "neo-pi.help"), false, "the menu's buffer is deleted");
	assert.deepEqual(at(), { context: "session", mode: "normal" }, "the cursor goes back to where the menu opened");

	// A second open registers everything once more, and ctrl+w c closes it through the window's close path.
	press(",");
	press("?");
	assert.ok(helpFloat(), "the menu opens again");
	assert.match(text(), /NORMAL · session/);
	assert.equal(registryApi.registry().layers.size, layersBefore + 1, "a second open does not stack layers");
	press("\t");
	assert.doesNotMatch(text(), /NORMAL · session/, "tab still works after reopening");
	press("\x17");
	press("c");
	assert.equal(helpFloat(), undefined, "ctrl+w c closed the float");
	assert.ok(!registryApi.registry().contexts.has("neo-pi.help"), "ctrl+w c unregistered the context");
	assert.ok(!registryApi.registry().layers.has("neo-pi.help"), "ctrl+w c removed the layer");
	assert.equal(api.listWins().some((win) => win.buf.context === "neo-pi.help"), false, "no window of the menu stays open");
	assert.deepEqual(at(), { context: "session", mode: "normal" });
});

test("the shortcut menu gives the keys back to the window that was current before it opened", () => {
	const buf = api.createBuf({ context: "session", render: () => ["before"] });
	const before = api.openWin(buf, true, { float: { anchor: "top-left", width: 10, height: 1 } });
	assert.equal(api.getCurrentWin(), before);
	press(",");
	press("?");
	assert.equal(api.getCurrentWin(), helpFloat().win, "the menu's float is the current window");
	press("q");
	assert.equal(helpFloat(), undefined, "q closes the menu");
	assert.equal(api.getCurrentWin(), before, "the window that was current before the menu is current again");
	assert.deepEqual(at(), { context: "session", mode: "normal" });
	api.bufDelete(buf);
	assert.equal(api.getCurrentWin(), undefined, "the probe window closed");
});

test("the shortcut menu needs fullscreen, and says so instead of opening a float", () => {
	tui.mode = "regular";
	calls.length = 0;
	api.getModes().run("help.shortcuts");
	tui.mode = "fullscreen";
	assert.deepEqual(calls, ["notify neo-pi: the shortcut menu needs fullscreen mode"]);
	assert.equal(helpFloat(), undefined, "no float opened outside fullscreen");
});

await checkAsync("a pending sequence is dropped after the timeout; each key restarts it; 0 waits forever", async () => {
	const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
	// A probe sequence: "q q" scrolls to the top in this fake TUI.
	writeFileSync(join(agentDir, "neo-pi.json"), JSON.stringify({ timeout: 60, bindings: { "session:normal": { "q q": "session.top" } } }));
	await commands.get("neo-pi").handler("reload", ctx);
	press("q");
	assert.ok(hint(), "pending: the hint shows");
	await sleep(40);
	press("x"); // not part of any sequence: drops q at once
	press("q");
	await sleep(40);
	assert.ok(hint(), "still pending before the timeout");
	await sleep(40);
	assert.equal(hint(), undefined, "the hint goes when the sequence times out");
	press("q");
	assert.deepEqual(calls, [], "a q after the timeout starts over instead of finishing q q");
	press("q");
	assert.deepEqual(calls, ["top"], "q q within the timeout still works");

	// The leader alone waits forever by default; once past it, the sequence timeout applies.
	const leader = ",";
	writeFileSync(join(agentDir, "neo-pi.json"), JSON.stringify({ timeout: 60, aliases: { leader } }));
	await commands.get("neo-pi").handler("reload", ctx);
	const off = api.setLayer({ source: "t.deep", priority: 50, bindings: { "*:normal": { "<leader> z z": "nop" } } });
	press(leader);
	await sleep(120);
	assert.ok(hint(), "the leader's hint stays open past the sequence timeout");
	press("z");
	await sleep(120);
	assert.equal(hint(), undefined, "after the leader, the sequence timeout applies");
	off();

	writeFileSync(join(agentDir, "neo-pi.json"), JSON.stringify({ timeout: 0, leaderTimeout: 60, aliases: { leader } }));
	await commands.get("neo-pi").handler("reload", ctx);
	press(leader);
	await sleep(120);
	assert.equal(hint(), undefined, "a leader timeout drops the leader");
	press("g");
	await sleep(120);
	assert.ok(hint(), "timeout 0 waits forever");
	press("\x1b");
	writeFileSync(join(agentDir, "neo-pi.json"), "{}");
	await commands.get("neo-pi").handler("reload", ctx);
});

await checkAsync("neo-pi.ts: code config with helpers and the full api, over neo-pi.json, undone on reload", async () => {
	const apiPath = new URL("../src/api/index.ts", import.meta.url).pathname;
	const ran = [];
	globalThis.__modesTestRan = ran;
	writeFileSync(join(agentDir, "neo-pi.json"), JSON.stringify({ bindings: { "session:normal": { Z: "session.top" } } }));
	writeFileSync(
		join(agentDir, "neo-pi.ts"),
		`import type { Config } from ${JSON.stringify(apiPath)};
		export default (m: Config): void => {
			m.set({ timeout: 2000 });
			m.map("session:normal", "Z", "session.bottom"); // code wins over neo-pi.json
			m.map("session:normal", "Y", () => { globalThis.__modesTestRan.push("inline"); }, "Inline thing");
			m.registerContext({ id: "user.ctx", modes: { normal: true }, defaultMode: "normal" });
			m.registerCommand("user.named", { description: "Named", run: () => { globalThis.__modesTestRan.push("named"); } });
			m.map("session:normal", "X", "user.named");
			if (!m.modes()) throw new Error("the host should be running");
		};`,
	);
	calls.length = 0;
	await commands.get("neo-pi").handler("reload", ctx);
	assert.deepEqual(calls.filter((c) => c.startsWith("notify neo-pi:") && !c.includes("reloaded")), [], "no problems");
	press("Z");
	assert.deepEqual(calls, ["bottom"], "neo-pi.ts overrides neo-pi.json");
	press("Y");
	press("X");
	assert.deepEqual(ran, ["inline", "named"]);
	assert.ok(api.getModes().help().some((n) => n.label === "Inline thing"), "inline commands carry their description");
	assert.ok(api.getModes().positions().some((p) => p.context === "user.ctx"));
	press("g");
	await new Promise((r) => setTimeout(r, 1200));
	assert.ok(hint(), "m.set({ timeout: 2000 }) outlasts the 1000 ms default");
	press("\x1b");

	// Edit the file: the old registrations go, the new ones apply.
	writeFileSync(join(agentDir, "neo-pi.ts"), `export default (m: any): void => { m.map("session:normal", "Y", "session.top"); };`);
	await commands.get("neo-pi").handler("reload", ctx);
	press("Y");
	assert.deepEqual(calls, ["top"], "the edit is read anew");
	assert.ok(!api.getModes().positions().some((p) => p.context === "user.ctx"), "the removed context is gone");
	ran.length = 0;
	press("X");
	assert.deepEqual(ran, [], "the removed binding and command are gone");
	press("Z");
	assert.deepEqual(calls, ["top"], "neo-pi.json's binding is back once code stops overriding it");

	// A config that throws is reported, and nothing it registered stays.
	writeFileSync(
		join(agentDir, "neo-pi.ts"),
		`export default (m: any): void => { m.registerContext({ id: "half", modes: { normal: true }, defaultMode: "normal" }); throw new Error("boom in config"); };`,
	);
	calls.length = 0;
	await commands.get("neo-pi").handler("reload", ctx);
	assert.ok(calls.some((c) => c.includes("neo-pi.ts: boom in config")), "the throw is reported");
	assert.ok(!api.getModes().positions().some((p) => p.context === "half"), "its registrations are undone");

	const { rmSync } = await import("node:fs");
	rmSync(join(agentDir, "neo-pi.ts"));
	writeFileSync(join(agentDir, "neo-pi.json"), "{}");
	await commands.get("neo-pi").handler("reload", ctx);
	delete globalThis.__modesTestRan;
});

await checkAsync("<leader> r reloads the neo-pi config, then pi", async () => {
	const order = [];
	const submit = editor.onSubmit;
	editor.onSubmit = (t) => order.push(t);
	Object.assign(editor, { getText: () => "", setText() {}, getCursor: () => ({ line: 0, col: 0 }) });
	const notify = ctx.ui.notify;
	ctx.ui.notify = (m, l) => {
		if (m.startsWith("neo-pi: reloaded")) order.push("neo-pi config");
		return notify(m, l);
	};
	try {
		press(" ");
		press("r");
		await new Promise((r) => setTimeout(r, 50));
		assert.deepEqual(order, ["neo-pi config", "/reload"]);
	} finally {
		editor.onSubmit = submit;
		ctx.ui.notify = notify;
	}
});

test("<leader> R resumes, M opens scoped models; the prompt's draft survives", () => {
	const submitted = [];
	let text = "half-typed draft";
	Object.assign(editor, {
		getText: () => text,
		setText: (t) => (text = t),
		getCursor: () => ({ line: 0, col: 4 }),
		state: { cursorLine: 0, cursorCol: 0 },
		// pi clears the prompt before handling a slash command.
		onSubmit: (t) => {
			submitted.push(t);
			text = "";
		},
	});
	editor.actionHandlers.set("app.session.resume", () => submitted.push("resume"));
	const leader = " "; // neo-pi.json was reset above, so the leader is space again
	press(leader);
	press("M");
	press(leader);
	press("R");
	assert.deepEqual(submitted, ["/scoped-models", "resume"]);
	assert.equal(text, "half-typed draft", "the draft is restored");
	assert.deepEqual(editor.state, { cursorLine: 0, cursorCol: 4 }, "with its cursor");
	delete editor.onSubmit;
});

test("session_shutdown clears the host and status", () => {
	handlers.get("session_shutdown")();
	assert.equal(api.getModes(), undefined);
	assert.equal(listener, undefined);
	assert.ok(!statuses.has("neo-pi"));
});

finish("neo-pi");
