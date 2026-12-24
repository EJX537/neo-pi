/**
 * Rows that hold an inline image: `src/ui/images.ts` cuts them as pi-tui's own column functions do,
 * at a cost that does not follow the size of the image.
 */
import assert from "node:assert/strict";
import { createReporter, jiti, TUI_ENTRY } from "./harness.mjs";

const { sliceByColumn, visibleWidth } = await import(TUI_ENTRY);
const load = (path) => jiti.import(new URL(`../src/${path}`, import.meta.url).pathname);
const { leftOfColumn, withoutImages } = await load("ui/images.ts");
const { isMargin } = await load("host/locate.ts");
const { check, finish } = createReporter();

const RESET = "\x1b[0m";
const BG = "\x1b[48;2;1;2;3m";
const kitty = "\x1b_Ga=T,f=100,m=1;QUJD\x1b\\\x1b_Gm=0;REVG\x1b\\";
const iterm = "\x1b]1337;File=inline=1;width=4:QUJD\x07";
const rows = [
	"",
	"plain text",
	`${BG}styled${RESET} text`,
	...[kitty, iterm].flatMap((image) => [image, `▌ ${image}`, `${BG}▌ ${image}${" ".repeat(20)}${RESET}`, `ab${image}cd${image}ef`, `日本${image}語 text`, `${image}  `]),
];

check("the left of a row is what pi-tui cuts, with its images", () => {
	for (const row of rows) {
		for (let columns = 1; columns <= 24; columns++) {
			const left = sliceByColumn(row, 0, columns, true);
			const expected = `${left}${RESET}${" ".repeat(Math.max(0, columns - visibleWidth(left)))}`;
			assert.equal(leftOfColumn(row, columns, RESET), expected, JSON.stringify([row, columns]));
		}
	}
});

check("a row's text has the width of the row, and an image is no content", () => {
	for (const row of rows) assert.equal(visibleWidth(withoutImages(row)), visibleWidth(row), JSON.stringify(row));
	assert.equal(isMargin(kitty), true);
	assert.equal(isMargin(`${BG}  ${kitty}`), false);
	assert.equal(isMargin(`${kitty}text`), false);
});

check("a large image costs a frame little", () => {
	const row = `▌ ${`\x1b_Gm=1;${"QUJD".repeat(1024)}\x1b\\`.repeat(400)}`;
	const started = performance.now();
	for (let n = 0; n < 5; n++) {
		isMargin(row, 0, 120);
		leftOfColumn(row, 119, RESET);
	}
	const each = (performance.now() - started) / 5;
	// Character by character this takes 30 ms and more.
	assert.ok(each < 15, `${each.toFixed(1)} ms for one row`);
});

finish("neo-pi images");
