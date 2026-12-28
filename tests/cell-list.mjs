/**
 * The list of cells the cursor walks follows the transcript: a cell added, removed, rebuilt with the same
 * rows, or moved to new rows. The list and the index of rows are kept while the rows are, so each of
 * these is a way to serve a stale one.
 */

import assert from "node:assert/strict";
import { createReporter, childRowsOf } from "./harness.mjs";
import { agent, boot, piTui, reply, user } from "./support/session.mjs";

const { checkAsync, finish } = createReporter();

const COLUMNS = 120;
const ROWS = 40;
/** The rows each child of `container` drew in its last render, by content row. */
function spans(container) {
	const out = [];
	let top = 0;
	for (const part of childRowsOf(container.childLines)) {
		out.push({ top, height: part.length });
		top += part.length;
	}
	return out;
}

const { tui, chat, modes, frame } = await boot({ columns: COLUMNS, rows: ROWS });
frame();

await checkAsync("an added cell joins the cell list and a removed one leaves it", () => {
	const first = user("first message");
	chat.addChild(first);
	tui.requestRender(true);
	frame();
	assert.ok(modes.focusables().includes(first), "the new cell is listed");

	const gone = user("a message that goes away");
	chat.addChild(gone);
	tui.requestRender(true);
	frame();
	assert.ok(modes.focusables().includes(gone), "the second cell is listed");

	chat.removeChild(gone);
	tui.requestRender(true);
	frame();
	assert.ok(!modes.focusables().includes(gone), "the removed cell is gone from the list");
	assert.ok(modes.focusables().includes(first), "the first cell stays");

	chat.removeChild(first);
	tui.requestRender(true);
	frame();
	assert.deepEqual(modes.focusables(), [], "an emptied transcript has no cells");
});

await checkAsync("a message that draws more blocks after a re-render is listed as its blocks", () => {
	const message = new agent.AssistantMessageComponent(
		{ role: "assistant", content: [{ type: "text", text: "the answer" }], stopReason: "endTurn" },
		false,
		agent.getMarkdownTheme(),
	);
	chat.addChild(message);
	tui.requestRender(true);
	frame();
	assert.deepEqual(modes.focusables(), [message], "one block: the message is one cell");

	// What streaming does to a live message: another content part, then a re-render.
	message.updateContent({
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "pondering it" },
			{ type: "text", text: "the answer" },
		],
		stopReason: "endTurn",
	});
	tui.requestRender(true);
	frame();
	const cells = modes.focusables();
	assert.equal(cells.length, 2, "two blocks: the message is its blocks");
	assert.ok(!cells.includes(message), "the message itself is no longer a cell");
	assert.match(modes.textOf(cells[0]), /pondering it/);
	assert.match(modes.textOf(cells[1]), /the answer/);

	chat.removeChild(message);
	tui.requestRender(true);
	frame();
	assert.deepEqual(modes.focusables(), []);
});

await checkAsync("a message rebuilt with the same rows is listed as its new blocks while another reply grows", () => {
	const content = [
		{ type: "thinking", thinking: "pondering it" },
		{ type: "text", text: "the answer" },
	];
	const settled = new agent.AssistantMessageComponent({ role: "assistant", content, stopReason: "endTurn" }, false, agent.getMarkdownTheme());
	const growing = reply("a");
	chat.addChild(settled);
	chat.addChild(growing);
	tui.requestRender(true);
	frame();
	const before = modes.focusables();
	assert.equal(before.length, 3);

	growing.updateContent({ role: "assistant", content: [{ type: "text", text: "a\n\nb" }], stopReason: "endTurn" });
	tui.requestRender();
	frame();
	assert.deepEqual(modes.focusables(), before, "a settled message keeps its blocks");

	settled.invalidate();
	settled.contentContainer.clear();
	settled.updateContent({ role: "assistant", content: content.map((part) => ({ ...part })), stopReason: "endTurn" });
	for (const [index, child] of settled.contentContainer.children.entries()) {
		if (child instanceof piTui.Markdown) settled.contentContainer.children[index] = new piTui.Markdown(child.text, 0, 0, agent.getMarkdownTheme());
	}
	growing.updateContent({ role: "assistant", content: [{ type: "text", text: "a\n\nb\n\nc" }], stopReason: "endTurn" });
	tui.requestRender();
	frame();
	const answer = settled.contentContainer.children.findLast((child) => child instanceof piTui.Markdown);
	assert.ok(modes.focusables().includes(answer), "the rebuilt block is the cell");
	assert.ok(!modes.focusables().includes(before[1]), "the block it replaced is not");

	chat.removeChild(settled);
	chat.removeChild(growing);
	tui.requestRender(true);
	frame();
	assert.deepEqual(modes.focusables(), []);
});

await checkAsync("the span index follows a re-render: the cells move to their new rows", () => {
	const first = reply("first message");
	const second = user("second message");
	chat.addChild(first);
	chat.addChild(second);
	tui.requestRender(true);
	frame();
	const before = spans(chat);
	assert.equal(modes.contentSpan(first).top, before[0].top);
	assert.equal(modes.contentSpan(second).top, before[1].top);

	// The first cell grows: every cell below it moves, and the index must say so.
	first.updateContent({
		role: "assistant",
		content: [{ type: "text", text: "first message, and now the reply grows so that everything below it moves down at least one row, which the span index has to follow" }],
		stopReason: "endTurn",
	});
	tui.requestRender(true);
	frame();
	const after = spans(chat);
	assert.notEqual(after[1].top, before[1].top, "the second cell moved down");
	assert.equal(modes.contentSpan(second).top, after[1].top, "and the index follows it");
	assert.equal(modes.contentSpan(first).height, after[0].height, "so does the height of the first");

	chat.removeChild(first);
	chat.removeChild(second);
	tui.requestRender(true);
	frame();
});

await checkAsync("a hidden thinking block rebuilt with the same rows is the block the cell list names", async () => {
	const { chat, tui, modes, frame } = await boot({ columns: 80, rows: 24 });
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

finish("neo-pi cell list");
