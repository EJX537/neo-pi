/**
 * The keys review: defects an adversarial review found in the caret, the live slots and the
 * pointer. Each check fails without its fix.
 *
 * - enter inside a one-fence reply folds the fence, as shift+enter does.
 * - a caret whose message leaves the transcript leaves for the session with it.
 * - $ stops at the start of a final double-width character, not inside it.
 * - a live slot whose cell left the transcript is dropped, and a cell scrolled out of view keeps
 *   its slot.
 * - a pointer move over a cell renders nothing, and a right-click opens the cell menu.
 * - leaving visual mode lands on a mode that is on, after a reload switched normal off.
 *
 * Run: node tests/test-neo-pi-keys-review.mjs
 */
import assert from "node:assert/strict";
import {  mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consumer, CONSUMERS, createReporter, jiti, loadExtension, needsConsumers, PI, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(PI + "/@earendil-works/pi-coding-agent/dist/index.js");
const themeModule = await import(PI + "/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js");
// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "neo-pi-keys-review-"));

const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
const live = await jiti.import(new URL("../src/live/index.ts", import.meta.url).pathname);
const { state: liveState } = await jiti.import(new URL("../src/live/state.ts", import.meta.url).pathname);
const { state: actionState } = await jiti.import(new URL("../src/actions/state.ts", import.meta.url).pathname);
const { checkAsync, finish } = createReporter();

/** A fullscreen pi with neo-pi and neo-pi-code-cell loaded, a transcript to fill, and its keys. */
async function boot({ columns = 60, rows = 24 } = {}) {
	const terminal = { columns, rows, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
	const tui = new piTui.TuiAltScreen(terminal, false, undefined, { scrollToEndIndicator: () => " v " });
	tui.altScreenActive = true;
	const chat = new piTui.Container();
	const doc = new piTui.Container();
	doc.addChild(chat);
	const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
	const editor = new agent.CustomEditor(tui, { borderColor: (s) => s, selectList: {} }, { matches: () => false });
	const root = new piTui.VStack([
		{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
		{ component: editor, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
	]);
	tui.setLayoutRoot(root);
	tui.setFocus(editor);
	editor.actionHandlers = new Map();
	const { createInteractiveTuiReference } = await import(
		PI + "/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js"
	);
	const tuiProxy = createInteractiveTuiReference(() => tui);
	let listener;
	const notes = [];
	const opened = [];
	const ctx = {
		mode: "tui",
		hasUI: true,
		cwd: process.cwd(),
		ui: {
			theme,
			setStatus() {},
			setWidget: (_key, value) => typeof value === "function" && value(tuiProxy, {}),
			notify: (message, level) => notes.push([level ?? "info", message]),
			editor: async () => {},
			custom: async (_factory, options) => (opened.push(options), undefined),
			onTerminalInput: (fn) => {
				listener = fn;
				return () => (listener = undefined);
			},
		},
	};
	const cellHandlers = new Map();
	if (CONSUMERS !== undefined) {
		const cellFactory = await loadExtension(consumer("neo-pi-code-cell/index.ts"));
		cellFactory({ on: (name, fn) => cellHandlers.set(name, fn), registerCommand() {} });
		cellHandlers.get("session_start")({}, ctx);
	}
	const handlers = new Map();
	const factory = await loadExtension("src/extension/index.ts");
	factory({ on: (name, fn) => handlers.set(name, fn), registerCommand() {}, registerEntryRenderer() {}, appendEntry() {} });
	await handlers.get("session_start")({}, ctx);
	const frame = () => {
		tui.doRender();
		return tui.previousScreen;
	};
	const press = (data) => {
		let result;
		try {
			result = listener(data);
		} finally {
			frame();
		}
		return result;
	};
	const plain = () => frame().map((line) => piTui.stripTerminalSequences(line));
	const move = (x, y) =>
		tui.dispatchMouseToLayout({
			type: "move",
			button: "none",
			x,
			y,
			screenX: x,
			screenY: y,
			width: columns,
			height: rows,
			shift: false,
			alt: false,
			ctrl: false,
		});
	return { chat, doc, transcript, terminal, tui, editor, ui: ctx.ui, modes: api.getModes(), press, frame, plain, move, notes, opened };
}

const mdTheme = () => agent.getMarkdownTheme();
const reply = (text) =>
	new agent.AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }, false, mdTheme());
/** A fence, written from an escape so this file holds none of its own. */
const fence = "\u0060".repeat(3) + "js\n" + Array.from({ length: 30 }, (_, i) => "const v" + i + " = " + i + ";").join("\n") + "\n" + "\u0060".repeat(3);

// ── the caret's enter, and the message it lives in ───────────────────────────

await checkAsync("enter inside a one-fence reply folds the fence, as shift+enter does", async () => {
	needsConsumers();
	const { chat, tui, modes, press, plain, notes, frame } = await boot();
	const message = reply(fence);
	chat.addChild(message);
	tui.requestRender(true);
	frame();
	modes.setPath([message], "session");
	press("\x1b");
	press("l");
	assert.equal(modes.current().context, "session.message", "the caret entered the reply");
	notes.length = 0;
	const before = plain().join("\n");
	press("\r");
	assert.deepEqual(notes, [], "enter found the fence's toggle");
	assert.notEqual(plain().join("\n"), before, "the fence folded");
});

await checkAsync("a caret whose message leaves the transcript leaves for the session", async () => {
	const { chat, tui, modes, press, frame, notes } = await boot();
	const first = reply("first reply text");
	const second = reply("second reply text");
	chat.addChild(first);
	chat.addChild(second);
	tui.requestRender(true);
	frame();
	modes.setPath([first], "session");
	press("l");
	assert.equal(modes.current().context, "session.message");
	// A compaction or a new session replaces the transcript under the caret.
	chat.clear();
	chat.addChild(second);
	second.invalidate();
	tui.requestRender(true);
	frame();
	assert.equal(modes.current().context, "session", "the caret left with its message");
	notes.length = 0;
	press("j");
	press("k");
	assert.deepEqual(notes, [], "the session's motions still run");
});

await checkAsync("$ stops at the start of a final double-width character", async () => {
	const { chat, tui, modes, press, plain, frame } = await boot();
	const message = reply("wide: \u4f60\u597d");
	chat.addChild(message);
	tui.requestRender(true);
	frame();
	modes.setPath([message], "session");
	press("l");
	press("$");
	const line = plain().find((candidate) => candidate.includes("\u597d"));
	assert.ok(line, "the frame drew the wide text");
	/** The display column a character starts at; a string index counts UTF-16 code units. */
	const column = (text) => piTui.visibleWidth(line.slice(0, line.indexOf(text)));
	assert.equal(tui.selectionAnchor.col, column("\u597d"), "$ put the caret on the character, not inside it");
	press("h");
	assert.equal(tui.selectionAnchor.col, column("\u4f60"), "h steps over the character, not through it");
});

// ── live slots ───────────────────────────────────────────────────────────────

/** A cell that draws a live spinner and renders again on every frame. */
const liveCell = (id) => ({
	render() {
		return ["row " + live.live(id, live.spinner(() => {}))];
	},
	invalidate() {},
});

await checkAsync("a live slot leaves with its cell, and a cell that comes back animates again", async () => {
	const { chat, tui, frame } = await boot();
	const keep = liveCell("review:keep");
	const gone = liveCell("review:gone");
	chat.addChild(keep);
	chat.addChild(gone);
	tui.requestRender(true);
	frame();
	assert.ok(liveState.slots.has("review:keep") && liveState.slots.has("review:gone"), "both cells registered their slot");
	chat.removeChild(gone);
	tui.requestRender(true);
	frame();
	assert.ok(liveState.slots.has("review:keep"), "a cell still drawn keeps its slot");
	assert.equal(liveState.slots.has("review:gone"), false, "a cell that left the transcript gives its slot up");
	chat.addChild(gone);
	tui.requestRender(true);
	frame();
	assert.ok(liveState.slots.has("review:gone"), "the cell that came back animates again");
	assert.ok(live.placedSlots().some((spot) => spot.id === "review:gone"));
});

await checkAsync("a slot scrolled out of view is kept, and animates when scrolled back", async () => {
	const { chat, transcript, tui, frame } = await boot();
	// A cell that keeps its lines: once off screen it renders no more, and cannot register again.
	let cached;
	const tall = {
		render() {
			return (cached ??= Array.from({ length: 30 }, (_, i) =>
				i === 0 ? "head " + live.live("review:top", live.spinner(() => {})) : "line " + i,
			));
		},
		invalidate() {},
	};
	chat.addChild(tall);
	tui.requestRender(true);
	frame();
	assert.ok(liveState.slots.has("review:top"), "the slot was registered");
	assert.ok(!live.placedSlots().some((spot) => spot.id === "review:top"), "its row is off screen");
	transcript.scrollTo(0, { disableFollow: true });
	tui.requestRender();
	frame();
	assert.ok(liveState.slots.has("review:top"), "an off-screen cell keeps its slot");
	assert.ok(live.placedSlots().some((spot) => spot.id === "review:top"), "it animates when scrolled back");
});

// ── the pointer ──────────────────────────────────────────────────────────────

await checkAsync("a pointer move over a cell renders nothing", async () => {
	const { chat, tui, modes, frame, move } = await boot();
	const tool = new agent.ToolExecutionComponent("bash", "review-move", { command: "echo hi" }, {}, undefined, tui, process.cwd());
	tool.updateResult({ toolCallId: "review-move", content: [{ type: "text", text: "out" }] });
	chat.addChild(tool);
	tui.requestRender(true);
	frame();
	let renders = 0;
	const proto = agent.ToolExecutionComponent.prototype;
	Object.defineProperty(tool, "render", {
		configurable: true,
		writable: true,
		value: function (width) {
			renders++;
			return proto.render.call(this, width);
		},
	});
	const span = modes.contentSpan(tool);
	for (const x of [5, 57, 58, 59]) {
		renders = 0;
		move(x, span.top + 2);
		assert.equal(renders, 0, "a move at x=" + x + " rendered the cell");
	}
});

await checkAsync("a right-click in fullscreen opens the cell's menu and draws no chip", async () => {
	const { chat, tui, ui, modes, frame, plain } = await boot();
	actionState.ui = ui;
	const cell = new agent.UserMessageComponent("clickable cell");
	chat.addChild(cell);
	tui.requestRender(true);
	frame();
	const row = modes.contentSpan(cell).top;
	assert.ok(!plain().some((line) => line.includes("⋯")), "no chip appears on any cell");
	tui.handleMouseEvent({ x: 5, y: row, button: 2, release: false });
	frame();
	frame();
	const menu = api.listWins().find((win) => win.buf.context === "menu.cell");
	assert.ok(menu, "the right-click opened the cell's menu float");
	assert.equal(api.getCurrentWin(), menu, "the menu float did not take the keys");
	assert.equal(api.rectOf(menu)?.y, row + 1, "the menu opens under the pointer row");
	assert.ok(!plain().some((line) => line.includes("⋯")), "the right-click draws no chip");
	tui.handleMouseEvent({ x: 5, y: row, button: 2, release: true });
	frame();
});

// ── leaving visual mode ──────────────────────────────────────────────────────

await checkAsync("leaving visual mode lands on a mode that is on, after a reload switched normal off", async () => {
	const { editor, modes, press, notes } = await boot();
	api.setLayer({ source: "review.user", priority: 100, override: true, modes: { input: { normal: true } } });
	editor.setText("hello world");
	editor.state = { lines: ["hello world"], cursorLine: 0, cursorCol: 0 };
	press("i");
	press("\x1b");
	assert.deepEqual(modes.current(), { context: "input", mode: "normal" });
	press("v");
	assert.deepEqual(modes.current(), { context: "input", mode: "visual" });
	api.setLayer({ source: "review.user", priority: 100, override: true, modes: { input: { normal: false } } });
	notes.length = 0;
	press("\x1b");
	assert.equal(modes.current().context, "input");
	assert.notEqual(modes.current().mode, "visual", "escape left visual mode");
	assert.deepEqual(notes.filter(([level]) => level === "error"), [], "no error was reported");
	api.setLayer({ source: "review.user", priority: 100, override: true, modes: { input: { normal: true } } });
});

finish("neo-pi keys review");

