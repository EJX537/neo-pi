/**
 * What neo-pi's bookkeeping costs in a transcript of 2000 entries: a key, a frame, the flash of a copy of
 * the whole session, and the caret's place. A key must not walk every component, a frame that changes
 * nothing must not index the rows again, and the caret reads its place from its own row.
 */

import assert from "node:assert/strict";
import { createReporter, childOutputOf, jiti, src } from "./harness.mjs";
import { boot, captureCopies, piTui, reply, user } from "./support/session.mjs";

const { checkAsync, finish } = createReporter();

const { contentPlaceAt, textPlaceAt } = await jiti.import(src("src/copy/index.ts"));
const COLUMNS = 120;
const ROWS = 40;
const ENTRIES = 2000;
const { leftOfColumn } = await jiti.import(src("src/ui/images.ts"));
const { isMargin } = await jiti.import(src("src/host/locate.ts"));
/**
 * What the user waits for, in milliseconds, at 2000 entries: a key press plus the frame it asks
 * for, any frame (half after a content change, half reusing the last layout), and the frame that
 * paints a whole-session copy's flash. Measured medians on this machine: 0.8-7.6, 0.2-9.5, and
 * 2-60; the budgets keep a margin for a machine several times slower than that.
 */
const KEY_BUDGET_MS = 20;
const FRAME_BUDGET_MS = 15;
const FLASH_BUDGET_MS = 100;
/** A stand-in for pi's fullscreen renderer around `document` alone, as the caret reads its rows. */
function screenOf(document, width) {
	const lines = document.render(width);
	const scrollView = {};
	const screen = Object.create(piTui.TuiAltScreen.prototype);
	Object.assign(screen, {
		currentLayout: {
			root: {
				component: {},
				children: [{ component: {}, scrollView, scrollContentLines: lines, children: [{ component: document, children: [], rect: { width } }] }],
			},
		},
		previousScreen: [],
	});
	// The stand-in answers for its own scroll view; pi's method would read the real layout.
	screen.getPrimaryScrollView = () => scrollView;
	return screen;
}
const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[(sorted.length - 1) >> 1];
};
/**
 * `count` transcript entries, as pi appends them: a user message, then a reply that draws prose and
 * sometimes a fenced block. Two entries per turn, with the blank row pi puts between turns.
 */
function fill(chat, count) {
	for (let index = 0; index < count; index += 2) {
		const turn = index / 2;
		chat.addChild(user(`turn ${turn}: the exporter keeps the table default when the flag is unset.`));
		const prose = "I read the loader and the alias map it builds, then checked which copy of pi-tui resolves.";
		const code = turn % 3 === 0 ? `\n\n\`\`\`ts\nexport function alpha${turn}(value: number): number {\n\tconst scaled = value * 2;\n\treturn scaled + 1;\n}\n\`\`\`` : "";
		chat.addChild(reply(prose + code));
		chat.addChild(new piTui.Spacer(1));
	}
}
/**
 * The caret's place, as a fullscreen transcript of `count` replies gives it: the last row of the
 * last reply, and the place it holds.
 */
function caretPlace(count) {
	const document = new piTui.Container();
	for (let index = 0; index < count; index++) document.addChild(reply(`reply ${index}: the exporter keeps the table default when the flag is unset.`));
	const screen = screenOf(document, COLUMNS);
	const row = childOutputOf(document.childLines).length - 1;
	const place = textPlaceAt(screen, row, 0);
	assert.ok(place, "the last row of the transcript holds a place");
	// Read it once, as the frame before does: the walk caches and the markdown layout are warm then.
	contentPlaceAt(screen, place, row);
	return { screen, place, row };
}
const { copies } = await captureCopies();

const { tui, chat, modes, press, frame } = await boot({ columns: COLUMNS, rows: ROWS });
frame();

fill(chat, ENTRIES);
tui.requestRender(true);
frame();
const entries = modes.focusables();
assert.ok(entries.length >= ENTRIES - 1, `the transcript has ~${ENTRIES} cells, got ${entries.length}`);

await checkAsync(`a key press at ${ENTRIES} entries stays under ${KEY_BUDGET_MS} ms`, () => {
	// Warm the walk, as the first key does.
	for (let i = 0; i < 5; i++) {
		press("g");
		press("g");
	}
	const samples = [];
	for (let i = 0; i < 7; i++) {
		press("g");
		press("g");
		const started = performance.now();
		press("j");
		samples.push(performance.now() - started);
	}
	const took = median(samples);
	assert.ok(took < KEY_BUDGET_MS, `j took ${took.toFixed(1)} ms, budget ${KEY_BUDGET_MS} ms (samples: ${samples.map((s) => s.toFixed(1)).join(", ")})`);
});

await checkAsync(`a frame at ${ENTRIES} entries stays under ${FRAME_BUDGET_MS} ms`, () => {
	const changed = [];
	for (let i = 0; i < 5; i++) {
		tui.requestRender();
		const started = performance.now();
		frame();
		changed.push(performance.now() - started);
	}
	const cached = [];
	for (let i = 0; i < 5; i++) {
		const started = performance.now();
		frame();
		cached.push(performance.now() - started);
	}
	const took = median([...changed.slice(1), ...cached]);
	assert.ok(took < FRAME_BUDGET_MS, `a frame took ${took.toFixed(1)} ms, budget ${FRAME_BUDGET_MS} ms (changed: ${changed.map((s) => s.toFixed(1)).join(", ")}; cached: ${cached.map((s) => s.toFixed(1)).join(", ")})`);
});

await checkAsync(`the flash frame of a whole-session copy stays under ${FLASH_BUDGET_MS} ms`, async () => {
	press("G");
	press("G");
	press("V");
	press("g");
	press("g");
	copies.length = 0;
	press("y");
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(copies.length, 1, "the copy reached the clipboard");
	const started = performance.now();
	const screen = frame();
	const took = performance.now() - started;
	const tinted = screen.filter((line) => /\x1b\[48;2;/.test(line)).length;
	assert.ok(tinted > 5, `the copied cells are flashed: ${tinted} tinted rows`);
	assert.ok(took < FLASH_BUDGET_MS, `the flash frame took ${took.toFixed(1)} ms, budget ${FLASH_BUDGET_MS} ms`);
});

await checkAsync("the caret reads its place from its own row, not from a search of the transcript", () => {
	/** Milliseconds one contentPlaceAt of the caret's place costs, from the row the caret is on. */
	const cost = (count) => {
		const { screen, place, row } = caretPlace(count);
		const searched = contentPlaceAt(screen, place);
		const found = contentPlaceAt(screen, place, row);
		assert.deepEqual(found, searched, "the row the caret is on gives the place the search gives");
		const started = performance.now();
		for (let index = 0; index < 50; index++) contentPlaceAt(screen, place, row);
		return (performance.now() - started) / 50;
	};
	// Measured on this machine: 0.013 ms at 20 replies, 0.009 ms at 1000. The search the caret made
	// before, from the component up, cost 0.018 ms at 20 and 0.179 ms at 1000: a walk of every
	// component of the transcript for each place it was asked for.
	const short = cost(20);
	const long = cost(1000);
	assert.ok(long < short * 3, `20 replies: ${short.toFixed(3)} ms, 1000 replies: ${long.toFixed(3)} ms`);
});

await checkAsync("a large image costs a frame little", () => {
	const row = `▌ ${`\x1b_Gm=1;${"QUJD".repeat(1024)}\x1b\\`.repeat(400)}`;
	const started = performance.now();
	for (let n = 0; n < 5; n++) {
		isMargin(row, 0, COLUMNS);
		leftOfColumn(row, COLUMNS - 1, "\x1b[0m");
	}
	const each = (performance.now() - started) / 5;
	// Character by character this takes 30 ms and more.
	assert.ok(each < 15, `${each.toFixed(1)} ms for one row`);
});

finish("neo-pi speed");
