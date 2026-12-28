/**
 * neo-pi counts: digits before a key in normal and visual modes repeat or place its motion, as in
 * vim. `3j` walks three cells, `2G G` goes to the second, `2w` moves the caret two words, `2x`
 * deletes two characters as one undo step, and the indicator shows the count while it is typed.
 * Insert mode types digits. Real pi components under pi-tui's fullscreen renderer, keys through
 * neo-pi's host.
 */

import assert from "node:assert/strict";
import { createReporter } from "./harness.mjs";
import { api, boot, captureCopies, user } from "./support/session.mjs";

const { checkAsync, finish } = createReporter();
const { lastCopy, settle } = await captureCopies();

/** Five one-line user messages, the cursor on the first. */
async function fiveCells() {
	const booted = await boot({ rows: 30 });
	const cells = [1, 2, 3, 4, 5].map((n) => user(`message ${n}`));
	for (const cell of cells) booted.chat.addChild(cell);
	booted.redraw();
	booted.modes.setPath([cells[0]], "session");
	return { ...booted, cells };
}

await checkAsync("3j walks three cells, and a count past the end stops on the last", async () => {
	const { modes, press, cells } = await fiveCells();
	press("3");
	press("j");
	assert.equal(modes.target("session"), cells[3]);
	press("9");
	press("j");
	assert.equal(modes.target("session"), cells[4], "stops at the last cell");
	press("2");
	press("k");
	assert.equal(modes.target("session"), cells[2]);
});

await checkAsync("a count before G G or g g goes to that cell", async () => {
	const { modes, press, cells } = await fiveCells();
	press("2");
	press("G");
	press("G");
	assert.equal(modes.target("session"), cells[1]);
	press("4");
	press("g");
	press("g");
	assert.equal(modes.target("session"), cells[3]);
	press("G");
	press("G");
	assert.equal(modes.target("session"), cells[4], "no count: the last cell");
});

await checkAsync("V with a count selects that many cells", async () => {
	const { modes, press, cells } = await fiveCells();
	press("V");
	press("2");
	press("j");
	press("y");
	await settle();
	assert.equal(lastCopy(), "message 1\n\nmessage 2\n\nmessage 3");
	assert.equal(modes.target("session"), cells[2]);
});

await checkAsync("the indicator shows the count and the keys while they are typed", async () => {
	const { press } = await fiveCells();
	let seen;
	const off = api.subscribe((state) => (seen = state?.pending));
	press("1");
	press("2");
	assert.equal(seen, "12");
	press("g");
	assert.equal(seen, "12 g");
	press("q");
	assert.equal(seen, undefined, "a key that breaks the sequence drops the count");
	off();
});

await checkAsync("in a message, 2w moves the caret two words and 3l three characters", async () => {
	const { chat, modes, press, redraw, tui } = await boot();
	const first = user("alpha beta gamma delta");
	chat.addChild(first);
	redraw();
	modes.setPath([first], "session");
	press("l");
	press("2");
	press("w");
	assert.equal(tui.getActiveSelectionText(), "g", "the caret is on gamma");
	press("3");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "m");
	press("v");
	press("2");
	press("h");
	press("y");
	await settle();
	assert.equal(lastCopy(), "amm", "a count extends a visual range");
});

await checkAsync("in the prompt, 2x deletes two characters as one undo step; insert types digits", async () => {
	const { editor, modes, press } = await boot();
	editor.setText("abcdef");
	modes.focus("input", "insert");
	const offMode = api.setLayer({ source: "t.counts.prompt", priority: 100, modes: { input: { normal: true } } });
	press("\x1b");
	press("0");
	press("2");
	press("x");
	assert.equal(editor.getText(), "cdef");
	press("u");
	assert.equal(editor.getText(), "abcdef", "one u undoes the whole count");
	press("3");
	press("l");
	assert.equal(editor.state.cursorCol, 3, "the count moved the cursor three places");
	press("i");
	assert.equal(press("5"), undefined, "insert leaves a digit to pi, which types it");
	assert.equal(api.getModes().pending(), undefined, "no count starts in insert");
	offMode();
	modes.focus("session");
});

finish("neo-pi counts");
