/**
 * What a copy costs, and that it still copies the same text: the walk reads its rows in one pass
 * with a row range, takes the content columns from the deepest component that knows them, and
 * reads a container's children once instead of once per row. A copy of one cell must not pay for
 * the cells above it either, so the same cell costs the same late in a long transcript.
 *
 * Run: npm run test:copy-speed
 */
import assert from "node:assert/strict";
import {  mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { childRowsOf, consumer, createReporter, jiti, PI, src, suiteNeedsConsumers, TUI_ENTRY } from "./harness.mjs";
suiteNeedsConsumers("neo-pi copy speed");

const piTui = await import(TUI_ENTRY);
const agent = await import(PI + "/@earendil-works/pi-coding-agent/dist/index.js");
const themeModule = await import(PI + "/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js");
// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "neo-pi-copy-speed-"));

const { checkAsync, finish } = createReporter();
const { cellText, installCopy } = await jiti.import(src("src/copy/index.ts"));
installCopy();
/** neo-pi owns the block layer on assistant messages: it splits fences and tables into their own cells. */
const { installBlocks } = await jiti.import(src("src/blocks/index.ts"));
installBlocks();
const { frameLines, TONES } = await jiti.import(src("src/ui/tool-frame.ts"));
const { GROUPS } = await jiti.import(consumer("tool-display/src/config.ts"));
const { renderersFor } = await jiti.import(consumer("tool-display/src/renderers.ts"));
const { registerToolRail } = await jiti.import(consumer("tool-display/src/tool-rail.ts"));
/** Every render group on, whatever the user's own config.json says. */
const RENDER = Object.fromEntries(GROUPS.map((group) => [group, true]));
registerToolRail(agent.ToolExecutionComponent.prototype, theme);

const WIDTH = 60;
const DIFF = (rows) =>
	[
		"--- a/demo.ts",
		"+++ b/demo.ts",
		"@@ -1," + rows + " +1," + rows + " @@",
		...Array.from({ length: rows }, (_, i) => (i % 2 === 0 ? "-const alpha" + i + " = 1;" : "+const alpha" + i + " = 2;")),
	].join("\n");

/** A message pi draws: prose, a fenced code block or a table, split into cells by neo-pi's blocks. */
const reply = (text) =>
	new agent.AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" }, false, agent.getMarkdownTheme());

/** A tool cell drawn in pi's box, or one that draws neo-pi's frame itself. */
function toolCell(name, definition, args, result) {
	const cell = new agent.ToolExecutionComponent(name, name + "-1", args, { outputPad: 1 }, definition, { requestRender() {} }, process.cwd());
	cell.markExecutionStarted();
	cell.setArgsComplete();
	cell.updateResult(result);
	cell.setExpanded(true);
	cell.invalidate?.();
	return cell;
}

const editCell = (rows) =>
	toolCell(
		"edit",
		{ renderShell: "default", ...renderersFor("edit", RENDER) },
		{ path: "/tmp/demo.ts", edits: [{ oldText: "const alpha = 1;", newText: "const alpha = 2;" }] },
		{ content: [{ type: "text", text: "edited" }], details: { diff: DIFF(rows) } },
	);

/** A cell that draws neo-pi's own frame, as dynamic-bash-cell and codemode do. */
class Framed {
	render(width) {
		return frameLines(["bash echo hi", "hi", "there"], width, theme, TONES.ok, { top: true, bottom: true });
	}
	invalidate() {}
}

const selfFramed = () =>
	toolCell("bash", { renderShell: "self", renderCall: () => new Framed(), renderResult: () => new piTui.Text("", 0, 0) }, { command: "echo hi" }, {
		content: [{ type: "text", text: "hi\nthere" }],
	});

/** A stand-in for pi's fullscreen renderer around `document`, drawn at `width`. */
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
	return { screen, lines };
}

/** The content rows each child of `document` drew, from the record of its last render. */
function spans(document) {
	const rows = [];
	let top = 0;
	for (const part of childRowsOf(document.childLines)) {
		rows.push({ top, height: part.length });
		top += part.length;
	}
	return rows;
}

/** What a whole-cell copy takes from every cell of `document`, in order. */
function copies(document, width) {
	const { screen } = screenOf(document, width);
	return spans(document).map((span) => cellText(screen, span) ?? null);
}

/** A transcript with one cell of every kind the copy layer walks: prose, code, a table and both tool frames. */
function mixed() {
	const document = new piTui.Container();
	document.addChild(reply("Prose that wraps onto a second row when the width runs out of columns for it."));
	document.addChild(reply("```ts\nexport function alpha():\n    return beta + gamma\n```"));
	document.addChild(reply("| name | value |\n|---|---|\n| alpha | beta |"));
	document.addChild(new agent.UserMessageComponent("a user message that is long enough to wrap too"));
	document.addChild(editCell(6));
	document.addChild(selfFramed());
	return document;
}

/** The text of each cell of `mixed()`, as the copy layer read it before the walk was rewritten. */
const SNAPSHOT = [
	"Prose that wraps onto a second row when the width runs out of columns for it.",
	"```ts\n  export function alpha():\n      return beta + gamma\n```",
	"┌───────┬───────┐\n│ name  │ value │\n├───────┼───────┤\n│ alpha │ beta  │\n└───────┴───────┘",
	"a user message that is long enough to wrap too",
	" Edit /tmp/demo.ts  +3 −3\n--- a/demo.ts\n+++ b/demo.ts\n@@ -1,6 +1,6 @@\nconst alpha0 = 1;\nconst alpha1 = 2;\nconst alpha2 = 1;\nconst alpha3 = 2;\nconst alpha4 = 1;\nconst alpha5 = 2;",
	"bash echo hi\nhi\nthere"
];

await checkAsync("every cell of a mixed transcript copies the same text as before", () => {
	assert.deepEqual(copies(mixed(), WIDTH), SNAPSHOT);
});

/** `count` cells, the last one a boxed diff of `rows` rows: a cell late in a long transcript. */
function transcript(count, rows) {
	const document = new piTui.Container();
	for (let i = 0; i < count - 1; i++) document.addChild(new piTui.Text("cell " + i + "\nsecond row of " + i, 0, 0));
	document.addChild(editCell(rows));
	return document;
}

/** Milliseconds for one whole-cell copy of the last cell of `document`, averaged over `runs`. */
function copyCost(document, runs) {
	const { screen } = screenOf(document, 80);
	const span = spans(document).at(-1);
	assert.ok(cellText(screen, span), "the cell copies something");
	const start = performance.now();
	for (let i = 0; i < runs; i++) cellText(screen, span);
	return (performance.now() - start) / runs;
}

await checkAsync("a copy late in a long transcript costs what it costs in a short one", () => {
	// Warm both, so neither pays for the first walk or for a module the other loaded.
	copyCost(transcript(10, 200), 2);
	copyCost(transcript(500, 200), 2);
	const short = copyCost(transcript(10, 200), 25);
	const long = copyCost(transcript(500, 200), 25);
	assert.ok(long < short * 3, "10 cells: " + short.toFixed(3) + " ms, 500 cells: " + long.toFixed(3) + " ms");
});

finish("neo-pi copy speed");
