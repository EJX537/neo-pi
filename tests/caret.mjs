/**
 * The caret inside a message: it stays on content, steps by whole characters over wide text, follows its
 * message when that grows, shrinks or moves, and leaves for the session when the message goes.
 */

import assert from "node:assert/strict";
import { createReporter } from "./harness.mjs";
import { api, assistant, boot, captureCopies, marked, piTui, reply, user } from "./support/session.mjs";

const { checkAsync, finish } = createReporter();

const { lastCopy, settle } = await captureCopies();
const at = (point) => (point ? { row: point.row, col: point.col } : point);
const SESSION_NORMAL_OFF = { source: "final-review.user", priority: 100, override: true, modes: { session: { normal: false } } };
const CLEAR_LAYER = { source: "final-review.user", priority: 100, override: true };
const errors = (notes) => notes.filter(([level]) => level === "error" || level === "warning").filter(([, message]) => !/default mode/.test(message));

await checkAsync("removing the caret's message clears the highlight and leaves for the session", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 24 });
	const first = user("first message");
	chat.addChild(first);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("second message"));
	tui.requestRender(true);
	frame();
	modes.setPath([first], "session");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "f", "the caret is in the message first");
	chat.removeChild(first);
	chat.removeChild(chat.children[0]);
	tui.requestRender(true);
	frame();
	assert.equal(tui.getActiveSelectionText(), undefined, "nothing is selected");
	assert.equal(tui.selectionAnchor, undefined, `no selection left behind: ${JSON.stringify(at(tui.selectionAnchor))}`);
	assert.deepEqual(marked(frame()), [], "no highlight row left on the screen");
	assert.equal(modes.current().context, "session", "the caret left for the session with its message");
});

await checkAsync("after the caret's message shrinks, the caret clamps into it and copies what it covers", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 24 });
	const reply = assistant([{ type: "text", text: "line one\n\nline two\n\nline three" }]);
	chat.addChild(reply);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("tail alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu"));
	tui.requestRender(true);
	frame();
	modes.setPath([reply], "session");
	press("l");
	press("G");
	press("G");
	assert.equal(tui.getActiveSelectionText(), "l", "the caret starts in the message");
	reply.updateContent({ role: "assistant", content: [{ type: "text", text: "short" }], stopReason: "stop" }, false);
	tui.requestRender(true);
	frame();
	// The frame pi has no layout for keeps the caret; the frame after it clamps the caret to its rows.
	frame();
	const span = modes.contentSpan(reply);
	const anchor = tui.selectionAnchor;
	assert.ok(anchor && anchor.row >= span.top && anchor.row < span.top + span.height, `inside the message: anchor ${JSON.stringify(at(anchor))}, span ${JSON.stringify(span)}`);
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" }, "the caret stays in the message it shrank in");
	press("v");
	press("y");
	await settle();
	assert.equal(lastCopy(), "s", `the clamped caret copies the shortened message: ${JSON.stringify(lastCopy())}`);
});

await checkAsync("the double-width character under the caret stays drawn and whole", async () => {
	const { chat, modes, press, tui, frame, plain } = await boot({ rows: 24 });
	const wide = user("😀 done here");
	chat.addChild(wide);
	tui.requestRender(true);
	frame();
	modes.setPath([wide], "session");
	press("l"); // the emoji is the content's first character
	const row = modes.contentSpan(wide).top + 1;
	const width = (index) => piTui.visibleWidth(piTui.stripTerminalSequences(frame()[index] ?? ""));
	assert.ok(plain()[row].includes("😀"), `the emoji is drawn: ${JSON.stringify(plain()[row])}`);
	assert.equal(width(row), 40, "the row keeps all 40 cells");
	press("0");
	assert.ok(plain()[row].includes("😀"), `still drawn after 0: ${JSON.stringify(plain()[row])}`);
	assert.equal(tui.getActiveSelectionText(), "😀", "the caret selects the whole character");
});

await checkAsync("w and b cross CJK words by display column", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 20 });
	chat.addChild(user("表格 内容 测试"));
	tui.requestRender(true);
	frame();
	modes.setPath([modes.focusables().at(-1)], "session");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "表", "the caret starts on 表");
	press("w");
	assert.equal(tui.getActiveSelectionText(), "内", `w reaches 内, got ${JSON.stringify(tui.getActiveSelectionText())}`);
	press("w");
	assert.equal(tui.getActiveSelectionText(), "测");
	press("b");
	assert.equal(tui.getActiveSelectionText(), "内", "b goes back a word");
	press("b");
	assert.equal(tui.getActiveSelectionText(), "表");
	press("$");
	assert.equal(tui.getActiveSelectionText(), "试", "$ reaches the last character, on its last cell");
});

await checkAsync("$ and 0 act on the whole logical line of a wrapped paragraph", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 24 });
	chat.addChild(user("alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi"));
	tui.requestRender(true);
	frame();
	modes.setPath([modes.focusables().at(-1)], "session");
	press("l");
	press("$");
	assert.equal(tui.getActiveSelectionText(), "i", `$ reaches the last character xi, got ${JSON.stringify(tui.getActiveSelectionText())}`);
	press("0");
	assert.equal(tui.getActiveSelectionText(), "a", "0 goes back to the paragraph's first row");
});

await checkAsync("a ZWJ emoji does not hide the end of its line", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 20 });
	chat.addChild(user(`👨‍👩‍👧${"x".repeat(36)}`));
	tui.requestRender(true);
	frame();
	modes.setPath([modes.focusables().at(-1)], "session");
	press("l");
	press("v");
	press("0");
	press("$");
	const text = tui.getActiveSelectionText() ?? "";
	const xs = text.split("x").length - 1;
	assert.equal(xs, 36, `all 36 x's selectable, got ${xs}: ${JSON.stringify(text)}`);
});

await checkAsync("the caret survives an update of its own message, and keeps walking it", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 20 });
	const reply = assistant([{ type: "text", text: "alpha" }]);
	chat.addChild(reply);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("tail"));
	tui.requestRender(true);
	frame();
	modes.setPath([reply], "session");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "a", "the caret is in the message");
	// pi streams: the reply grows, and the frame that follows has no layout to read it from.
	reply.updateContent({ role: "assistant", content: [{ type: "text", text: "alpha\n\nbeta" }], stopReason: "stop" }, true);
	tui.requestRender(true);
	frame();
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" }, "the caret stays in the message that grew");
	frame();
	press("j");
	assert.equal(tui.getActiveSelectionText(), "b", "and still walks it: j reaches the second line");
});

await checkAsync("a new cell above the caret's message leaves the caret in it", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 20 });
	const reply = assistant([{ type: "text", text: "alpha" }]);
	chat.addChild(reply);
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(user("tail"));
	tui.requestRender(true);
	frame();
	modes.setPath([reply], "session");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "a", "the caret is in the message");
	// A tool result, or any new cell, arrives above while the caret is inside the reply.
	const before = modes.contentSpan(reply).top;
	chat.children.splice(0, 0, user("a new message above"), new piTui.Spacer(1));
	tui.requestRender(true);
	frame();
	frame();
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" }, "the caret stays in its message");
	const span = modes.contentSpan(reply);
	assert.ok(span.top > before, "the message moved down");
	assert.ok(tui.selectionAnchor.row >= span.top && tui.selectionAnchor.row < span.top + span.height, "the selection moved down with it");
	assert.equal(tui.getActiveSelectionText(), "a", "still on the same character");
});

await checkAsync("h and l step one character over double-width text", async () => {
	const { chat, modes, press, tui, frame } = await boot({ rows: 20 });
	chat.addChild(user("表格内容"));
	tui.requestRender(true);
	frame();
	modes.setPath([modes.focusables().at(-1)], "session");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "表", "the caret starts on 表");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "格", "one l leaves the first character");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "内", "each l moves a whole character");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "容");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "容", "l stops on the last character");
	press("h");
	assert.equal(tui.getActiveSelectionText(), "内", "h goes back a whole character");
	press("h");
	assert.equal(tui.getActiveSelectionText(), "格");
	press("h");
	assert.equal(tui.getActiveSelectionText(), "表");
});

await checkAsync("a caret whose message leaves the transcript leaves for the session", async () => {
	const { chat, tui, modes, press, frame, notes } = await boot({ columns: 60, rows: 24 });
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
	const { chat, tui, modes, press, plain, frame } = await boot({ columns: 60, rows: 24 });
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

await checkAsync("leaving visual mode lands on a mode that is on, after a reload switched normal off", async () => {
	const { editor, modes, press, notes } = await boot({ columns: 60, rows: 24 });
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

await checkAsync("the caret leaves a vanished message when normal is off in the session", async () => {
	const { chat, tui, modes, press, notes, frame } = await boot({ columns: 80, rows: 24 });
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
	const { chat, tui, modes, press, notes, frame } = await boot({ columns: 80, rows: 24 });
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

finish("neo-pi caret");
