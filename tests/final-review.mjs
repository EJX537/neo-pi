/**
 * neo-pi: the defects a review of the fix batch found. The caret leaves a vanished message and
 * visual mode when a config layer switched normal off in the session; the cell list follows a
 * message that rebuilds a block as a new object drawing the same rows; and a live slot scrolled out
 * of view does not walk the whole transcript on every frame.
 */

import assert from "node:assert/strict";
import {  mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childOutputOf, createReporter, jiti, loadExtension, PI, src, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "neo-pi-final-review-"));
const api = await jiti.import(src("src/api/index.ts"));
const liveModule = await jiti.import(src("src/live/index.ts"));
const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);

const { checkAsync, finish } = createReporter();

/** pi's fullscreen screen with a transcript and a prompt, and neo-pi started on it. */
async function boot({ columns = 80, rows = 24 } = {}) {
	const terminal = { columns, rows, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
	const tui = new piTui.TuiAltScreen(terminal, false, undefined, { scrollToEndIndicator: () => " v " });
	tui.altScreenActive = true;
	const chat = new piTui.Container();
	const doc = new piTui.Container();
	doc.addChild(chat);
	const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
	const editor = new agent.CustomEditor(tui, { borderColor: (s) => s, selectList: {} }, { matches: () => false });
	tui.setLayoutRoot(
		new piTui.VStack([
			{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
			{ component: editor, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
		]),
	);
	tui.setFocus(editor);
	editor.actionHandlers = new Map();
	const tuiProxy = createInteractiveTuiReference(() => tui);
	let listener;
	const notes = [];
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
			custom: async () => undefined,
			onTerminalInput: (fn) => {
				listener = fn;
				return () => (listener = undefined);
			},
		},
	};
	const handlers = new Map();
	const factory = await loadExtension("src/extension/index.ts");
	factory({ on: (name, fn) => (handlers.set(name, fn), () => {}), registerCommand() {}, registerEntryRenderer() {}, appendEntry() {} });
	await handlers.get("session_start")({}, ctx);
	const frame = () => {
		tui.doRender();
		return tui.previousScreen;
	};
	const press = (data) => {
		try {
			return listener(data);
		} finally {
			frame();
		}
	};
	return { chat, doc, tui, modes: api.getModes(), press, frame, notes };
}

const reply = (text) =>
	new agent.AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }, false, agent.getMarkdownTheme());
const SESSION_NORMAL_OFF = { source: "final-review.user", priority: 100, override: true, modes: { session: { normal: false } } };
const CLEAR_LAYER = { source: "final-review.user", priority: 100, override: true };
const errors = (notes) => notes.filter(([level]) => level === "error" || level === "warning").filter(([, message]) => !/default mode/.test(message));

// ── the caret with normal off in the session ───────────────────────────────

await checkAsync("the caret leaves a vanished message when normal is off in the session", async () => {
	const { chat, tui, modes, press, notes, frame } = await boot();
	const message = reply("a reply that will go away");
	chat.addChild(message);
	tui.requestRender(true);
	frame();
	modes.setPath([message], "session");
	press("\x1b");
	press("l");
	assert.equal(modes.current().context, "session.message", "the caret entered the message");
	api.setLayer(SESSION_NORMAL_OFF);
	try {
		notes.length = 0;
		chat.removeChild(message);
		tui.requestRender(true);
		frame();
		frame();
		assert.deepEqual(errors(notes), [], "leaving reported an error");
		assert.equal(modes.current().context, "session", "the caret stayed in the context of a message that left");
	} finally {
		api.setLayer(CLEAR_LAYER);
	}
});

await checkAsync("escape from visual inside a message leaves it when normal is off in the session", async () => {
	const { chat, tui, modes, press, notes, frame } = await boot();
	const message = reply("a reply to read");
	chat.addChild(message);
	tui.requestRender(true);
	frame();
	modes.setPath([message], "session");
	press("\x1b");
	press("l");
	press("v");
	api.setLayer({ ...SESSION_NORMAL_OFF, modes: { session: { normal: false }, "session.message": { normal: false } } });
	try {
		notes.length = 0;
		press("\x1b");
		assert.deepEqual(errors(notes), [], "escape reported an error");
		// The session opens in the first mode that is on there, which the config left as visual.
		assert.equal(modes.current().context, "session", "escape did not leave the message");
	} finally {
		api.setLayer(CLEAR_LAYER);
	}
});

// ── the cell list after a block is rebuilt with the same rows ──────────────

await checkAsync("a hidden thinking block rebuilt with the same rows is the block the cell list names", async () => {
	const { chat, tui, modes, frame } = await boot();
	const content = [
		{ type: "thinking", thinking: "the alias map is built from the loader" },
		{ type: "text", text: "I read the loader and the alias map it builds." },
	];
	const message = new agent.AssistantMessageComponent({ role: "assistant", content, stopReason: "endTurn" }, true, agent.getMarkdownTheme());
	chat.addChild(message);
	tui.requestRender(true);
	frame();
	const before = modes.focusables(undefined, "session").slice();
	assert.equal(before.length, 2, "the reply is two blocks");
	// What pi does at the end of a turn: the same content, built again. pi-tui ≤1.10 kept the
	// message's rows record here, which was the cached-cell-list hazard; 1.11 rebuilds the record
	// because a block inside it is new. Either way the list must name only the cells now drawn.
	message.updateContent({ role: "assistant", content, stopReason: "endTurn" }, false);
	tui.requestRender(true);
	frame();
	const after = modes.focusables(undefined, "session");
	assert.equal(after.length, 2, "the rebuilt reply is two blocks");
	for (const cell of after) {
		assert.ok(modes.contentSpan(cell), `a cell the list names is no longer drawn: ${cell.constructor.name}`);
	}
});

// ── a live slot out of view ────────────────────────────────────────────────

await checkAsync("a live slot scrolled out of view does not walk the transcript on every frame", async () => {
	const { chat, tui, doc, frame } = await boot({ columns: 120, rows: 40 });
	class LiveCell {
		render(width) {
			const text = liveModule.live("final-review-slot", liveModule.spinner(() => {}));
			return [`  ${text} running the probe`.slice(0, Math.max(1, width))];
		}
		invalidate() {}
	}
	chat.addChild(new LiveCell());
	for (let index = 0; index < 1000; index++) {
		chat.addChild(new agent.UserMessageComponent(`turn ${index}: the exporter keeps the table default when the flag is unset.`));
		chat.addChild(new piTui.Spacer(1));
	}
	tui.requestRender(true);
	frame();
	frame();
	assert.ok(childOutputOf(doc.childLines).length > 1000, "the slot is far out of view");
	// Count the rows tested for a live marker: a frame tests the screen's 40, a scan of the cached
	// rows tests every row of the transcript.
	const MARK = "\x1b_pi-live";
	const includes = String.prototype.includes;
	let tested = 0;
	String.prototype.includes = function (search, position) {
		if (search === MARK) tested++;
		return includes.call(this, search, position);
	};
	try {
		for (let index = 0; index < 5; index++) frame();
	} finally {
		String.prototype.includes = includes;
		liveModule.dropLive("final-review-slot");
	}
	assert.ok(tested < 1000, `5 frames tested ${tested} rows for a live marker: the transcript was scanned`);
});

finish("neo-pi final review");
