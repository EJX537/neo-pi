/**
 * Live slots in a session's transcript: a slot leaves with its cell, stays while its cell is scrolled out
 * of view, and costs no walk of the transcript there. `live` covers the slots themselves.
 */

import assert from "node:assert/strict";
import { createReporter, childOutputOf, jiti, src } from "./harness.mjs";
import { agent, boot, piTui } from "./support/session.mjs";

const { checkAsync, finish } = createReporter();

const live = await jiti.import(src("src/live/index.ts"));
const liveModule = await jiti.import(src("src/live/index.ts"));
const { state: liveState } = await jiti.import(src("src/live/state.ts"));
/** A cell that draws a live spinner and renders again on every frame. */
const liveCell = (id) => ({
	render() {
		return ["row " + live.live(id, live.spinner(() => {}))];
	},
	invalidate() {},
});

await checkAsync("a live slot leaves with its cell, and a cell that comes back animates again", async () => {
	const { chat, tui, frame } = await boot({ columns: 60, rows: 24 });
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
	const { chat, transcript, tui, frame } = await boot({ columns: 60, rows: 24 });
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

finish("neo-pi live session");
