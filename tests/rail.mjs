/**
 * The rail hook: neo-pi lays out the first column of a framed cell and leaves it blank on the cell's
 * background; an extension paints it with `neo.ui.registerRail`. The layout is the same either way,
 * and a `/reload` keeps only a painter that an extension registers again.
 */
import assert from "node:assert/strict";
import { createReporter, jiti, src, TUI_ENTRY } from "./harness.mjs";

const { stripTerminalSequences, visibleWidth } = await import(TUI_ENTRY);
const { neo } = await jiti.import(src("src/api/client.ts"));
const { installApi, queueUntilInstall } = await jiti.import(src("src/api/install.ts"));
const { check, finish } = createReporter();

const theme = { fg: (color, text) => `<${color}>${text}</>`, bg: (color, text) => `[${color}]${text}[/]` };
const ansi = { fg: (_color, text) => `\x1b[31m${text}\x1b[39m`, bg: (_color, text) => `\x1b[44m${text}\x1b[49m` };
const TONE = { rail: "warning", bg: "toolErrorBg" };
const painter = (th, tone) => th.fg(tone.rail, "R");
const framed = (th = ansi) => neo.ui.frameLines(["content", "x".repeat(40)], 20, th, TONE, { top: true, bottom: true });
const plain = (rows) => rows.map(stripTerminalSequences);

check("without a painter the column is blank, on the cell's background", () => {
	assert.equal(neo.ui.rail(theme, TONE), "[toolErrorBg] [/]");
	for (const row of framed()) {
		assert.ok(row.startsWith("\x1b[44m "), JSON.stringify(row));
		assert.equal(visibleWidth(row), 20);
	}
	assert.match(plain(framed())[1], /^ {2}content +$/);
});

check("a painter gets the theme and the tone, and moves no column", () => {
	const blank = plain(framed());
	const off = neo.ui.registerRail(painter);
	assert.equal(neo.ui.rail(theme, TONE), "[toolErrorBg]<warning>R</>[/]");
	const painted = plain(framed());
	assert.ok(painted.every((row) => row.startsWith("R")));
	assert.deepEqual(painted.map((row) => row.slice(1)), blank.map((row) => row.slice(1)));
	off();
	assert.deepEqual(plain(framed()), blank, "the disposer blanks the column again");
});

check("the disposer of a replaced painter leaves the new one", () => {
	const off = neo.ui.registerRail(painter);
	const offNew = neo.ui.registerRail((th, tone) => th.fg(tone.rail, "N"));
	off();
	assert.equal(plain(framed())[0][0], "N");
	offNew();
});

check("a reload keeps a painter that is registered again, before or after neo-pi loads", () => {
	neo.ui.registerRail(painter);
	queueUntilInstall();
	assert.equal(plain(framed())[0][0], "R", "draws during the reload keep the rail");
	neo.ui.registerRail((th, tone) => th.fg(tone.rail, "B"));
	installApi();
	assert.equal(plain(framed())[0][0], "B", "the queued painter of the new load");

	queueUntilInstall();
	installApi();
	neo.ui.registerRail((th, tone) => th.fg(tone.rail, "A"));
	assert.equal(plain(framed())[0][0], "A");
});

check("a second install without a reload, as a child session makes, keeps the painter", () => {
	installApi();
	assert.equal(plain(framed())[0][0], "A");
});

check("a reload drops a painter that no extension registers again", () => {
	queueUntilInstall();
	installApi();
	assert.equal(neo.ui.rail(theme, TONE), "[toolErrorBg] [/]");
});

/** A tool box with one row, on `state`. */
const box = (state, th = ansi) => neo.ui.toolBox(th, state, { render: () => ["hi"], invalidate() {} });

check("a tool box leaves the column blank without a painter, and moves no row with one", () => {
	const blank = plain(box(false).render(20));
	assert.equal(blank.length, 3);
	assert.ok(blank.every((row) => row.startsWith(" ") && row.length === 20), JSON.stringify(blank));
	const off = neo.ui.registerRail(painter);
	const painted = plain(box(false).render(20));
	assert.ok(painted.every((row) => row.startsWith("R") && row.length === 20));
	assert.deepEqual(painted.map((row) => row.slice(1)), blank.map((row) => row.slice(1)));
	assert.equal(plain(box(false).render(1))[0].length, 1, "a one-column box has no room for it");
	off();
});

check("a tool box reads the tone of its state on every draw", () => {
	const off = neo.ui.registerRail(painter);
	const coded = { fg: (color, text) => `\x1b[38;5;${color.length}m${text}\x1b[39m`, bg: (color, text) => `\x1b[48;5;${color.length}m${text}\x1b[49m` };
	const row = (tone, rows) => rows.every((each) => each.startsWith(neo.ui.rail(coded, tone) + coded.bg(tone.bg, "").slice(0, -5)));
	let tone = neo.ui.TONES.running;
	const cell = box(() => tone, coded);
	assert.ok(row(tone, cell.render(20)));
	assert.equal(cell.render(20).length, 3);
	tone = neo.ui.TONES.ok;
	assert.ok(row(tone, cell.render(20)), "the rail and the background follow the state");
	assert.ok(row(neo.ui.TONES.error, box(true, coded).render(20)), "a failed call");
	off();
});

check("a tool box hands its children the mouse in their own columns", () => {
	const cell = box(false);
	const height = cell.render(20).length;
	const seen = [];
	cell.children[0].handleMouse = (event) => void seen.push([event.x, event.width]);
	const pad = plain(cell.render(20))[1].indexOf("hi");
	cell.handleMouse({ type: "click", button: "left", x: pad, y: 1, screenX: pad, screenY: 1, width: 20, height });
	assert.deepEqual(seen, [[0, 19 - 2 * (pad - 1)]]);
});

finish("neo-pi rail");
