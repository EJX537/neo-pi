/**
 * The copy defects an adversarial review found, each with the case that shows it:
 *
 * 1. A table's cells answered a selection a click did not start. A keyboard selection made after a
 *    click in a cell was highlighted and copied as that cell's TSV, and kept answering after the
 *    table's message left the transcript.
 * 2. A copy segmented every row it read, twice per row, to find a display column. Printable ASCII
 *    rows now take their column as their index.
 * 3. A copy resolved the content columns of every row with a fresh walk from the root, and read the
 *    table's anchor cell again for every row. Rows are resolved once per frame's content now.
 * 4. A copy trimmed every blank line at the edges of what it joined, so a code block whose first or
 *    last source line is empty lost that line. Only a blank line a chrome row put at the edge goes.
 *
 * Run: node tests/test-neo-pi-copy-review.mjs
 */
import assert from "node:assert/strict";
import {  mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childRowsOf, consumer, CONSUMERS, createReporter, jiti, loadExtension, needsConsumers, PI, src, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(PI + "/@earendil-works/pi-coding-agent/dist/index.js");
const themeModule = await import(PI + "/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js");
// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "neo-pi-copy-review-"));

const { check, checkAsync, finish } = createReporter();
const load = (path) => jiti.import(src(path));
const loadDefault = (path) => jiti.import(src(path), { default: true });

const { installCopy } = await load("src/copy/index.ts");
installCopy();
/** Tables become cells of their own only through the block layer. */
const { installBlocks, installBlockCells } = await load("src/blocks/index.ts");
installBlocks();
installBlockCells();
const { cellText } = await load("src/copy/selection.ts");
/** Draw code fences the way the app does: neo-pi-code-cell registers as the code renderer. */
const cellHandlers = new Map();
const CodeBlock = CONSUMERS === undefined ? undefined : (await jiti.import(consumer("neo-pi-code-cell/code-block.ts"))).CodeBlock;
if (CONSUMERS !== undefined) {
	const codeCells = await loadExtension(consumer("neo-pi-code-cell/index.ts"));
	codeCells({ on: (name, fn) => cellHandlers.set(name, fn), registerCommand() {}, registerEntryRenderer() {} });
	cellHandlers.get("session_start")({}, { hasUI: true, ui: { theme, setStatus() {}, setWidget() {}, notify() {}, custom: async () => undefined } });
}
/** The table layer's state, as the module copy the pipeline reads keeps it. */
const tableState = () => globalThis[Symbol.for("neo-pi/copy-table-state")];

/** A fullscreen pi with a transcript to fill, drawn by pi's own renderer and layout. */
function boot({ columns = 60, rows = 30 } = {}) {
	// The table layer keeps its state on globalThis, so the last check's selection must not answer this one.
	const table = tableState();
	if (table) {
		table.anchored = undefined;
		table.press = undefined;
	}
	const terminal = { columns, rows, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
	const tui = new piTui.TuiAltScreen(terminal, false, undefined, { scrollToEndIndicator: () => " v " });
	tui.altScreenActive = true;
	const chat = new piTui.Container();
	const doc = new piTui.Container();
	doc.addChild(chat);
	const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
	const root = new piTui.VStack([{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 }]);
	tui.setLayoutRoot(root);
	tui.setFocus(transcript);
	const frame = () => {
		tui.doRender();
		return tui.previousScreen;
	};
	const plain = () => frame().map((line) => piTui.stripTerminalSequences(line));
	return { tui, chat, frame, plain };
}

const assistant = (text) => new agent.AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }, false, agent.getMarkdownTheme());
const TABLE = "| name | value |\n|---|---|\n| alpha | beta |";
const PROSE = "prose alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron\nsecond line of prose that wraps here and there";

/** A left press and its release at a screen cell. */
const click = (tui, x, y) => {
	tui.handleMouseEvent({ x, y, screenX: x, screenY: y, button: 0, release: false });
	tui.handleMouseEvent({ x, y, screenX: x, screenY: y, button: 0, release: true });
};

/** A left press that drags to another screen cell and releases there. */
const drag = (tui, from, to) => {
	tui.handleMouseEvent({ x: from.x, y: from.y, screenX: from.x, screenY: from.y, button: 0, release: false });
	tui.handleMouseEvent({ x: to.x, y: to.y, screenX: to.x, screenY: to.y, button: 32, release: false });
	tui.handleMouseEvent({ x: to.x, y: to.y, screenX: to.x, screenY: to.y, button: 0, release: true });
};

// ── 1. a table answers only the selection its press started ───────────────────

await checkAsync("a key selection after a click in a table cell copies its own text", () => {
	const { tui, chat, frame, plain } = boot();
	chat.addChild(assistant(TABLE));
	chat.addChild(new piTui.Spacer(1));
	chat.addChild(assistant(PROSE));
	tui.requestRender(true);
	const screen = plain();
	const cell = screen.findIndex((line) => line.includes("│ alpha"));
	click(tui, screen[cell].indexOf("alpha"), cell);
	frame();
	assert.ok(tableState().anchored, "the click started a table selection");
	const first = screen.findIndex((line) => line.includes("prose alpha"));
	const second = screen.findIndex((line) => line.includes("second line"));
	// What neo-pi's message caret does: pi's own anchor and focus, set directly.
	const scrollView = tui.selectionAnchor.scrollView;
	tui.selectionAnchor = { row: first, col: 1, scrollView };
	tui.selectionFocus = { row: second, col: 26, boundary: true, scrollView };
	// The paragraph above the second line wraps onto two rows, and a copy joins them: the selection
	// covers its whole first line and the first 25 columns of the line below.
	const [line, below] = PROSE.split("\n");
	const selected = line + "\n" + below.slice(0, 25);
	assert.equal(tui.getActiveSelectionText(), selected, "the copy is the prose the selection covers");
	const columns = tui.getSelectionColumns(screen[first], first, tui.getSelectionBounds());
	assert.deepEqual(
		{ first: columns.start, end: columns.end },
		{ first: 1, end: piTui.visibleWidth(screen[first]) - 1 },
		"the highlight covers the prose row, not the table's columns",
	);
});

await checkAsync("a table's cells stop answering once its block leaves the transcript", () => {
	const { tui, chat, frame, plain } = boot();
	const table = assistant(TABLE);
	chat.addChild(assistant("prose above the table"));
	chat.addChild(table);
	chat.addChild(assistant("prose below the table, long enough to fill the rows the table had before it went away"));
	tui.requestRender(true);
	const screen = plain();
	const header = screen.findIndex((line) => line.includes("name"));
	const body = screen.findIndex((line) => line.includes("alpha"));
	// From the first cell's text to the second cell's text: a rectangle of two columns.
	drag(tui, { x: 3, y: header }, { x: 14, y: body });
	frame();
	assert.equal(tui.getActiveSelectionText(), "name\tvalue\nalpha\tbeta", "the drag copies the table's cells");
	chat.removeChild(table);
	tui.requestRender(true);
	frame();
	const copy = tui.getActiveSelectionText();
	assert.ok(!(copy ?? "").includes("\t"), "no cell text survives the block: " + JSON.stringify(copy));
	assert.equal(tableState().anchored, undefined, "the table selection ended with its block");
});

// ── 2. a copy of printable ASCII rows does not segment them ──────────────────

await checkAsync("a copy reads printable ASCII columns without the grapheme segmenter", async () => {
	const Real = Intl.Segmenter;
	let segments = 0;
	Intl.Segmenter = class extends Real {
		segment(...args) {
			segments++;
			return super.segment(...args);
		}
	};
	try {
		// A fresh module copy builds its segmenter from the class in place now.
		const rows = await load("src/copy/protocol/rows.ts");
		const text = "const alpha = 1;";
		for (let col = 0; col <= text.length + 2; col++) {
			assert.equal(rows.charAt(text, col), col > text.length ? text.length : col, "column " + col);
		}
		assert.equal(segments, 0, "no row was segmented: " + segments + " calls");
		// The fast path answers what the segmenter answers, for every row.
		const samples = ["", "a\tb", "日本語のテキスト", "e\u0301 cafe\u0301", "😀 wide", "mixed 日本 ascii", "  spaced  "];
		for (const sample of samples) {
			for (let col = 0; col <= 12; col++) {
				let x = 0;
				let index = 0;
				for (const { segment } of new Real().segment(sample)) {
					if (x >= col) break;
					x += piTui.visibleWidth(segment);
					index += segment.length;
				}
				assert.equal(rows.charAt(sample, col), index, JSON.stringify(sample) + " at column " + col);
			}
		}
		segments = 0;
		rows.charAt("日本語", 2);
		assert.ok(segments > 0, "a row of wide characters still goes through the segmenter");
	} finally {
		Intl.Segmenter = Real;
	}
});

// ── 3. a copy resolves each row once per frame ───────────────────────────────

/** A counting getter for the record every walk of the content reads: a container's child lines. */
function countWalks(component) {
	const state = { reads: 0, lines: undefined };
	Object.defineProperty(component, "childLines", {
		configurable: true,
		get() {
			state.reads++;
			return state.lines;
		},
		set(value) {
			state.lines = value;
		},
	});
	return state;
}

/** The rows of the transcript's content, from the frame just drawn. */
function contentRows(tui) {
	const visit = (box) => (box.scrollView === tui.getPrimaryScrollView() ? box : box.children.map(visit).find(Boolean));
	return visit(tui.currentLayout.root).scrollContentLines.length;
}

await checkAsync("a 900-row copy walks the content once, not once per row", () => {
	const { tui, chat, frame } = boot({ columns: 80, rows: 40 });
	const walks = countWalks(chat);
	for (let index = 0; index < 300; index++) {
		chat.addChild(assistant("message " + index + " with words that fill about a row and a half of the width here and more words to wrap"));
	}
	tui.requestRender(true);
	frame();
	const rows = contentRows(tui);
	assert.equal(rows, 900, "the transcript holds 900 rows");
	const scrollView = tui.getPrimaryScrollView();
	tui.selectionAnchor = { row: 0, col: 0, scrollView };
	tui.selectionFocus = { row: rows - 1, col: Number.MAX_SAFE_INTEGER, boundary: true, scrollView };
	walks.reads = 0;
	const text = tui.getActiveSelectionText();
	assert.ok(text?.startsWith("message 0 "), "the copy reaches the first row");
	assert.ok(text?.endsWith("words to wrap"), "and the last: " + JSON.stringify(text?.slice(-40)));
	assert.ok(walks.reads <= 4, "the rows are walked once, not once per row: " + walks.reads + " walks for " + rows + " rows");
});

await checkAsync("a table cell reads its anchor's cell once, not once per row", () => {
	const { tui, chat, frame, plain } = boot({ columns: 40, rows: 30 });
	const long = "alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigma tau upsilon phi chi psi omega";
	chat.addChild(assistant("| name | value |\n|---|---|\n| " + long + " | beta |"));
	tui.requestRender(true);
	const screen = plain();
	const first = screen.findIndex((line) => line.includes("│ alpha"));
	let last = first;
	while (last + 1 < screen.length && /│/.test(screen[last + 1]) && !/^ [├└]/.test(screen[last + 1])) last++;
	assert.ok(last - first >= 4, "the cell wraps onto several rows: " + (last - first + 1));
	const sourceLine = tui.getSelectionSourceLine.bind(tui);
	let anchorReads = 0;
	tui.getSelectionSourceLine = (point) => {
		if (point === tui.selectionAnchor) anchorReads++;
		return sourceLine(point);
	};
	const borders = [...screen[first]].flatMap((character, column) => (character === "│" ? [column] : []));
	drag(tui, { x: borders[0] + 2, y: first }, { x: borders[1] - 2, y: last });
	anchorReads = 0;
	const copy = tui.getActiveSelectionText();
	assert.equal(copy, long, "the cell copies its whole text");
	assert.ok(anchorReads <= 3, "the anchor's cell is read once, not once per row: " + anchorReads + " reads for " + (last - first + 1) + " rows");
});

// ── 4. only a chrome row's blank edge line goes ─────────────────────────────

/** A code fence, as an assistant message's text carries it. */
const FENCE = "```";

/**
 * What a copy of the whole assistant message takes for a fence holding `code`. The message draws a
 * spacer row above the block, so the copy joins a drawn row to the block's own text.
 */
function fenceCopy(code) {
	const { tui, chat, frame } = boot({ columns: 60, rows: 20 });
	chat.addChild(assistant(FENCE + "ts\n" + code + "\n" + FENCE));
	tui.requestRender(true);
	frame();
	const part = childRowsOf(chat.childLines)[0];
	return cellText(tui, { top: 0, height: part.length });
}

/** What a copy takes from a block drawn alone, with a spacer row after it when `spacer` is set. */
function blockCopy(code, spacer = false) {
	const { tui, chat, frame } = boot({ columns: 60, rows: 20 });
	chat.addChild(new CodeBlock({ code, lang: "ts", fields: { text: "", paddingX: 1, paddingY: 0, theme: agent.getMarkdownTheme(), options: {} } }));
	if (spacer) chat.addChild(new piTui.Spacer(1));
	tui.requestRender(true);
	frame();
	return cellText(tui, { top: 0, height: childRowsOf(chat.childLines).reduce((sum, part) => sum + part.length, 0) });
}

await checkAsync("a code block whose first or last source line is empty keeps that line", () => {
	needsConsumers();
	assert.equal(fenceCopy("\nconst a = 1;\nconst b = 2;"), "\nconst a = 1;\nconst b = 2;", "the empty first line stays after the message's spacer");
	assert.equal(fenceCopy("const a = 1;\nconst b = 2;\n"), "const a = 1;\nconst b = 2;\n", "the empty last line stays");
	assert.equal(fenceCopy("const a = 1;\n\nconst b = 2;"), "const a = 1;\n\nconst b = 2;", "a blank line inside the code stays");
	assert.equal(blockCopy("const a = 1;\nconst b = 2;\n", true), "const a = 1;\nconst b = 2;\n", "a spacer row after the block goes, its empty last line stays");
});

finish("neo-pi copy review");
