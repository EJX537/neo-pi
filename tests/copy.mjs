/**
 * neo-pi copy: what a fullscreen selection copies and highlights, under pi-tui's real fullscreen
 * renderer with real pi components. One pipeline serves pi's mouse drag, `y` in a message and
 * `V`+`y` over cells, so the three agree. Also the caret bugs a review found around it: a copy
 * that lost its indentation, a caret that outlived its message, a double-width character cut in
 * half, word motions inside CJK words, and `$`/`0` on the wrong row of a wrapped paragraph.
 *
 * The first tests drive keys through neo-pi's host; the later ones read the pipeline directly,
 * with a stand-in screen for pi's fullscreen selection.
 */

import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReporter, jiti, PI } from "./harness.mjs";
import { assistant, boot, captureCopies, piTui, themeModule } from "./support/session.mjs";

const { checkAsync, finish } = createReporter();
const { lastCopy, settle } = await captureCopies();

const piCopy = await jiti.import(new URL("../src/copy/protocol/index.ts", import.meta.url).pathname);
/** The copy layer on its own, for the tests that read it without keys. */
const { installCopy } = await jiti.import(new URL("../src/copy/index.ts", import.meta.url).pathname);
installCopy();
/** neo-pi owns the layer on AssistantMessageComponent.updateContent, and splits fences and tables itself. */
const { installBlocks } = await jiti.import(new URL("../src/blocks/index.ts", import.meta.url).pathname);
/** The block layer watches the session for the UI it reports a failure to; these checks have none. */
installBlocks();

// ── tables inside a message ──────────────────────────────────────────────────

/** The text the highlight shows over columns `columns` of a content row, as pi cuts it. */
const highlighted = (tui, row, columns) => {
	const line = tui.getSelectionSourceLine({ row, col: 0, scrollView: tui.getSelectionBounds().start.scrollView });
	const cut = columns ?? tui.getSelectionColumns(line, row, tui.getSelectionBounds());
	return piTui.stripTerminalSequences(piTui.sliceByColumn(line, cut.start, Math.max(0, cut.end - cut.start), true)).trimEnd();
};

/** An assistant message with a table in it, on the table's own cell. */
async function tableBoot() {
	const booted = await boot({ columns: 46, rows: 30 });
	booted.chat.addChild(
		assistant([
			{ type: "text", text: "A table follows:" },
			{ type: "text", text: "| name | value |\n|---|---|\n| alpha | beta |" },
		]),
	);
	booted.tui.requestRender(true);
	booted.frame();
	booted.modes.setPath([booted.modes.focusables().find((cell) => cell.constructor.name === "TableBlock")], "session");
	return booted;
}

await checkAsync("a caret in a table cell copies the characters it highlights, not the whole TSV row", async () => {
	const { press, tui } = await tableBoot();
	press("l");
	press("w"); // from the left border onto the header's first cell
	press("v");
	press("l");
	const bounds = tui.getSelectionBounds();
	const range = tui.getActiveSelectionText();
	assert.equal(range, highlighted(tui, bounds.start.row), "the range is what the highlight shows");
	assert.ok(range.length > 0 && !range.includes("\t"), `a part of one cell: ${JSON.stringify(range)}`);
	press("y");
	await settle();
	assert.equal(lastCopy(), range, "the copy is the highlighted characters");
});

await checkAsync("a drag from prose into a table copies only the rows it highlights", async () => {
	const { tui, plain } = await tableBoot();
	const screen = plain();
	const prose = screen.findIndex((line) => line.includes("A table follows"));
	const alpha = screen.findIndex((line) => line.includes("alpha"));
	tui.handleMouseEvent({ x: 3, y: prose, button: 0, release: false });
	tui.handleMouseEvent({ x: 8, y: alpha, button: 32, release: false });
	const bounds = tui.getSelectionBounds();
	const rows = [];
	for (let row = bounds.start.row; row <= bounds.end.row; row++) rows.push(highlighted(tui, row));
	const copy = tui.getActiveSelectionText();
	assert.equal(copy, rows.join("\n"), "the copy is the highlighted rows");
	assert.ok(!copy.includes("beta") && !copy.includes("\t"), `no cell outside the selection: ${JSON.stringify(copy)}`);
	tui.handleMouseEvent({ x: 8, y: alpha, button: 0, release: true });
});

await checkAsync("a table's border rows hold no content, so the caret cannot land on them", async () => {
	const { press, tui } = await tableBoot();
	press("l");
	const drawn = (row) => highlighted(tui, row, { start: 0, end: 40 }).trimStart();
	assert.ok(drawn(tui.selectionAnchor.row).startsWith("│"), `the caret rests on a cell row: ${JSON.stringify(drawn(tui.selectionAnchor.row))}`);
	// Walking the message up and down, the caret never stops on a border row of the table.
	const border = /^[┌├└]/;
	for (const key of ["k", "k", "k", "j", "j", "j", "j", "j", "j"]) {
		press(key);
		assert.ok(!border.test(drawn(tui.selectionAnchor.row)), `after ${key}: ${JSON.stringify(drawn(tui.selectionAnchor.row))}`);
	}

	const { TableBlock } = await jiti.import(new URL("../src/blocks/table.ts", import.meta.url).pathname);
	const { splitFences } = await jiti.import(new URL("../src/blocks/fences.ts", import.meta.url).pathname);
	const mdTheme = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	const block = new TableBlock(new piTui.Markdown("", 1, 0, mdTheme));
	block.update(splitFences("| a | b |\n|---|---|\n| one | two |")[0].data);
	const topBorder = block[piCopy.SELECTION_COLUMNS](0, block.render(30));
	assert.ok(topBorder.end <= topBorder.first, `a border row reports no content columns: ${JSON.stringify(topBorder)}`);
});

await checkAsync("the wider double-click window applies to table presses only", async () => {
	const { chat, tui, frame, plain } = await boot({ columns: 44, rows: 20 });
	const mdTheme = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	chat.addChild(new piTui.Markdown("some plain prose words here for the test", 0, 0, mdTheme));
	tui.requestRender(true);
	frame();
	const row = plain().findIndex((line) => line.includes("prose"));
	const col = plain()[row].indexOf("prose");
	const click = () => {
		tui.handleMouseEvent({ x: col, y: row, button: 0, release: false });
		tui.handleMouseEvent({ x: col, y: row, button: 0, release: true });
	};
	click();
	await new Promise((resolve) => setTimeout(resolve, 600));
	click();
	assert.notEqual(tui.selectionGranularity, "word", "a click 600 ms later starts a new selection, as pi's 500 ms interval says");
});

// ── the copy pipeline, without keys ──────────────────────────────────────────

/** A stand-in for pi's fullscreen selection around `document`'s rendered lines. */
function stand(document, lines, width) {
	const scrollView = {};
	const screen = Object.create(piTui.TuiAltScreen.prototype);
	Object.assign(screen, {
		currentLayout: { root: { component: {}, children: [{ component: {}, scrollView, scrollContentLines: lines, children: [{ component: document, children: [] }] }] } },
		previousScreen: [],
	});
	const select = (from, to) => {
		screen.selectionAnchor = { ...from, scrollView };
		screen.selectionFocus = { ...to, scrollView, boundary: true };
		return screen.getActiveSelectionText();
	};
	return { screen, scrollView, lines, width, select };
}

/** Render `component` on its own and copy whatever it drew. */
function drawn(component, width) {
	const document = new piTui.Container();
	document.addChild(component);
	const lines = document.render(width);
	return { ...stand(document, lines, width), plain: lines.map((line) => piTui.stripTerminalSequences(line).trimEnd()) };
}

await checkAsync("a component that declares its own rows copies source text, and chrome copies as drawn", async () => {
	/** Draws `source` one word per row; every row sits in one unit, so a copy joins them back. */
	class Wrapped {
		constructor(source) {
			this.source = source;
		}
		render() {
			return this.source.split(" ");
		}
		invalidate() {}
		[piCopy.SELECTION_ROWS]() {
			const unit = piCopy.plainUnit(this.source);
			return this.source.split(" ").map(() => ({ unit, col: 0 }));
		}
	}
	const document = new piTui.Container();
	const nested = new piTui.Container();
	nested.addChild(new Wrapped("one two three"));
	document.addChild(new piTui.Text("plain", 0, 0));
	document.addChild(nested);
	document.addChild(new piTui.Text("tail", 0, 0));
	const lines = document.render(20);
	assert.deepEqual(lines.map((line) => piTui.stripTerminalSequences(line).trimEnd()), ["plain", "one", "two", "three", "tail"]);
	const screen = stand(document, lines, 20);
	assert.equal(screen.select({ row: 1, col: 0 }, { row: 3, col: 5 }), "one two three", "the rows join back into the source");
	assert.equal(screen.select({ row: 1, col: 1 }, { row: 2, col: 2 }), "ne tw", "a run of rows copies as one piece of the source");
	assert.equal(screen.select({ row: 0, col: 0 }, { row: 0, col: 5 }), "plain", "rows without a source copy as drawn");
});

await checkAsync("source mode copies a link's Markdown whether or not pi prints its target after it", async () => {
	const base = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	const dir = mkdtempSync(join(tmpdir(), "neo-pi-copy-links-"));
	mkdirSync(join(dir, ".pi"));
	writeFileSync(join(dir, ".pi", "settings.json"), JSON.stringify({ neoPi: { copyMarkdown: "source" } }));
	const { setCopyCwd } = await jiti.import(new URL("../src/copy/settings.ts", import.meta.url).pathname);
	const previous = process.cwd();
	setCopyCwd(dir);
	process.chdir(dir);
	try {
		const source = "see [the file](src/a.ts) and [site](https://x.y/z) end of a line that wraps around here";
		// pi ≥1.11 prints ` (target)` after a link it cannot open, and after every link with showLinkUrls.
		for (const theme of [base, { ...base, showLinkUrls: true }]) {
			const d = drawn(new piTui.Markdown(source, 1, 0, theme), 30);
			assert.equal(d.select({ row: 0, col: 0 }, { row: d.plain.length - 1, col: 29 }), source, JSON.stringify(d.plain));
			const row = d.plain.findIndex((line) => line.includes("site"));
			const col = d.plain[row].indexOf("site");
			assert.equal(d.select({ row, col }, { row, col: col + 4 }), "[site](https://x.y/z)", "a word selection takes the link's syntax");
		}
	} finally {
		process.chdir(previous);
	}
});

await checkAsync("the copy mode comes from neoPi, and cellActions.copyMarkdown still works as a fallback", async () => {
	const mdTheme = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	const project = mkdtempSync(join(tmpdir(), "neo-pi-copy-legacy-"));
	const global = mkdtempSync(join(tmpdir(), "neo-pi-copy-global-"));
	mkdirSync(join(project, ".pi"));
	const previousCwd = process.cwd();
	const previousDir = process.env.PI_CODING_AGENT_DIR;
	process.chdir(project);
	process.env.PI_CODING_AGENT_DIR = global;
	(await jiti.import(new URL("../src/copy/settings.ts", import.meta.url).pathname)).setCopyCwd(project);
	// `bold` on a row of its own, so the two modes differ: source keeps the markers.
	const markdown = () => new piTui.Markdown("a **bold** word", 1, 0, mdTheme);
	const text = () => {
		const view = drawn(markdown(), 40);
		const row = view.plain.findIndex((line) => line.includes("bold"));
		const col = view.plain[row].indexOf("bold");
		return view.select({ row, col }, { row, col: col + 4 });
	};
	try {
		assert.equal(text(), "bold", "the default is rendered");
		writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ cellActions: { copyMarkdown: "source" } }));
		assert.equal(text(), "**bold**", "the older cellActions key is read");
		writeFileSync(join(project, ".pi", "settings.json"), JSON.stringify({ cellActions: { copyMarkdown: "source" }, neoPi: { copyMarkdown: "rendered" } }));
		assert.equal(text(), "bold", "neoPi wins over cellActions");
		writeFileSync(join(project, ".pi", "settings.json"), "{}");
		writeFileSync(join(global, "settings.json"), JSON.stringify({ neoPi: { copyMarkdown: "source" } }));
		assert.equal(text(), "**bold**", "the global file is read too");
		writeFileSync(join(global, "settings.json"), JSON.stringify({ neoPi: { copyMarkdown: "nonsense" } }));
		assert.equal(text(), "bold", "an unknown value falls back to rendered");
	} finally {
		process.chdir(previousCwd);
		if (previousDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = previousDir;
	}
});

await checkAsync("the project settings file comes from the session cwd, not process.cwd()", async () => {
	const { setCopyCwd } = await jiti.import(new URL("../src/copy/settings.ts", import.meta.url).pathname);
	const start = mkdtempSync(join(tmpdir(), "neo-pi-cwd-start-"));
	const session = mkdtempSync(join(tmpdir(), "neo-pi-cwd-session-"));
	mkdirSync(join(start, ".pi"));
	mkdirSync(join(session, ".pi"));
	// The file under process.cwd() asks for source mode; the session's asks for rendered.
	writeFileSync(join(start, ".pi", "settings.json"), JSON.stringify({ neoPi: { copyMarkdown: "source" } }));
	writeFileSync(join(session, ".pi", "settings.json"), JSON.stringify({ neoPi: { copyMarkdown: "rendered" } }));
	const mdTheme = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	const bold = () => {
		const view = drawn(new piTui.Markdown("a **bold** word", 1, 0, mdTheme), 40);
		const row = view.plain.findIndex((line) => line.includes("bold"));
		const col = view.plain[row].indexOf("bold");
		return view.select({ row, col }, { row, col: col + 4 });
	};
	const previous = process.cwd();
	process.chdir(start);
	try {
		setCopyCwd(session);
		assert.equal(bold(), "bold", "the session's file applies, not the one under process.cwd()");
		setCopyCwd(undefined);
		assert.equal(bold(), "bold", "an untrusted project reads no project file");
		setCopyCwd(start);
		assert.equal(bold(), "**bold**", "a named directory is read");
	} finally {
		setCopyCwd(undefined);
		process.chdir(previous);
	}
});

await checkAsync("rows behind unknown chrome are placed in their text, or not at all", async () => {
	const rendered = ["", "▍", "▍ ❯ first line that", "▍   wraps", "▍", "▍   second", "▍"];
	const places = piCopy.placeByText(rendered, "first line that wraps\n\nsecond", 8);
	assert.ok(places, "placed");
	const all = rendered.map((_, line) => ({ line, start: 0, end: 30 }));
	assert.equal(piCopy.copyRows(piCopy.layRows(rendered, places), all, "rendered"), "first line that wraps\n\nsecond");
	assert.equal(piCopy.placeByText(["▍ ❯ **bold**"], "bold", 8), undefined, "text drawn differently is not placed");
});

await checkAsync("a cell's rows are not decorated, so a copy reads its source", async () => {
	const { TableBlock } = await jiti.import(new URL("../src/blocks/table.ts", import.meta.url).pathname);
	const { splitFences } = await jiti.import(new URL("../src/blocks/fences.ts", import.meta.url).pathname);
	const mdTheme = (await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`)).getMarkdownTheme();
	const table = new TableBlock(new piTui.Markdown("", 1, 0, mdTheme));
	table.update(splitFences("| a | b |\n|---|---|\n| one | two |")[0].data);
	const own = table.render(30);
	assert.ok(!own.some((line) => piTui.stripTerminalSequences(line).includes("⋯")), "no chip is drawn on the cell");
	const document = new piTui.Container();
	document.addChild(table);
	const lines = document.render(30);
	const screen = stand(document, lines, 30);
	assert.equal(screen.select({ row: 0, col: 0 }, { row: lines.length - 1, col: 29 }), "a\tb\none\ttwo");
	// An extension that draws its own overlay reports it, and the copy still reads the cell's rows.
	const decorated = [own[0].slice(0, -1) + "x", ...own.slice(1)];
	piCopy.noteDecorated(decorated, own);
	assert.equal(piCopy.undecorated(decorated), own);
});

await checkAsync("a selection skips a component's paddingX, in the copy and the highlight", async () => {
	const document = new piTui.Container();
	document.addChild(new piTui.Text("flush", 0, 0));
	document.addChild(new piTui.Text("padded text", 2, 0));
	const lines = document.render(20);
	assert.deepEqual(lines.map((line) => piTui.stripTerminalSequences(line).trimEnd()), ["flush", "  padded text"]);
	const screen = stand(document, lines, 20);
	assert.equal(screen.select({ row: 0, col: 0 }, { row: 1, col: 20 }), "flush\npadded text");
	const bounds = screen.screen.getSelectionBounds();
	assert.deepEqual(screen.screen.getSelectionColumns(lines[1], 1, bounds), { start: 2, end: 18 }, "content coordinates");
	assert.deepEqual(screen.screen.getSelectionColumns(lines[0], 0, bounds), { start: 0, end: 20 }, "no padding, no clamp");
	// pi draws with screen coordinates: the scroll box at x 3, y 5, scrolled to the top.
	const onScreen = (point) => ({ ...point, row: point.row + 5, col: point.col + 3 });
	const painted = { start: onScreen(bounds.start), end: onScreen(bounds.end) };
	assert.deepEqual(screen.screen.getSelectionColumns(" ".repeat(3) + lines[1], 6, painted, 3, 23), { start: 5, end: 21 }, "screen coordinates");
});

await checkAsync("a component's own content columns leave its chrome unselected", async () => {
	// A bar and marker before the text, as a user-cell renderer draws them; a bar-only row has no content.
	class Barred {
		render() {
			return ["▍", "▍ ❯ first", "▍   second", "▍"];
		}
		invalidate() {}
		[piCopy.SELECTION_COLUMNS](line, rendered) {
			return line === 0 || line === 3 ? { first: 0, end: 0 } : { first: 4, end: rendered[line].length };
		}
	}
	const document = new piTui.Container();
	document.addChild(new Barred());
	const lines = document.render(20);
	const screen = stand(document, lines, 20);
	screen.select({ row: 0, col: 0 }, { row: 3, col: 20 });
	assert.deepEqual(screen.screen.getSelectionColumns(lines[1], 1, screen.screen.getSelectionBounds()), { start: 4, end: 9 });
	const blank = screen.screen.getSelectionColumns(lines[0], 0, screen.screen.getSelectionBounds());
	assert.ok(blank.end <= blank.start, `bar-only row selects nothing: ${JSON.stringify(blank)}`);
	assert.ok(!screen.screen.getActiveSelectionText().includes("▍"), "no bar in the copy");
});

await checkAsync("a non-capturing overlay does not take a selection press off the transcript", async () => {
	const screen = Object.create(piTui.TuiAltScreen.prototype);
	const seen = [];
	Object.assign(screen, {
		overlayStack: [{ options: { nonCapturing: true } }],
		terminal: { rows: 10, columns: 40 },
		previousScreen: [],
		currentLayout: undefined,
		stopSelectionAutoScroll() {},
		requestRender() {},
		getSelectionPoint: (event) => {
			seen.push(screen.hasOverlay());
			return { row: event.y, col: event.x };
		},
		getWordSelection: () => undefined,
		getClickCount: () => 1,
		getLineSelection: (point) => ({ start: point, end: point }),
	});
	assert.equal(screen.hasOverlay(), true, "outside a press pi's answer stands");
	screen.handleSelectionMouseEvent({ x: 1, y: 1, button: 0, release: false });
	assert.ok(seen.length > 0 && seen.every((value) => value === false), JSON.stringify(seen));
	seen.length = 0;
	screen.overlayStack = [{ options: {} }];
	screen.handleSelectionMouseEvent({ x: 1, y: 1, button: 0, release: false });
	assert.ok(seen.length > 0 && seen.every((value) => value === true), "a modal overlay still counts");
	assert.equal(screen.hasOverlay(), true);
});

await checkAsync("disposing one copy install keeps another install's table press hook", async () => {
	const PRESS = Symbol.for("pi-copy/table-press");
	const first = await jiti.import(new URL("../src/copy/index.ts", import.meta.url).pathname);
	const second = await jiti.import(new URL("../src/copy/index.ts", import.meta.url).pathname);
	const disposeFirst = first.installCopy();
	const disposeSecond = second.installCopy();
	disposeFirst();
	assert.equal(typeof globalThis[PRESS], "function", "the surviving install keeps its hook");
	disposeSecond();
	assert.equal(globalThis[PRESS], undefined, "the last install clears it");
});

await checkAsync("a source installed on a pi class answers for its subclasses, and comes off again", async () => {
	const { installCopy: install } = await jiti.import(new URL("../src/copy/index.ts", import.meta.url).pathname);
	const dispose = install();
	// A renderer subclasses pi's own class; the source on pi's prototype is the one it inherits.
	class Plain extends piTui.Markdown {}
	const view = drawn(new Plain("a **bold** word", 1, 0, themeModule.getMarkdownTheme()), 40);
	const row = view.plain.findIndex((line) => line.includes("bold"));
	const col = view.plain[row].indexOf("bold");
	assert.equal(typeof piTui.Markdown.prototype[piCopy.SELECTION_ROWS], "function", "the source is a method on pi's prototype");
	assert.equal(view.select({ row, col }, { row, col: col + 4 }), "bold", "and the subclass reads source text through it");
	dispose();
	assert.equal(piTui.Markdown.prototype[piCopy.SELECTION_ROWS], undefined, "the install takes its own source off");
});

finish("neo-pi copy");
