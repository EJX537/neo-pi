/**
 * What a copy of a diff cell takes. The cell keeps the plain text of each row's content beside the
 * rows, and answers a copy from it (`COPY_SELECTION`); the copy layer reads the drawn rows for
 * every component that does not. The two must agree on every form a diff is drawn in: a unified
 * and a split body, the compact and summary widths, the inline and outline forms, a written file
 * and a drag inside one row. The bar, the line numbers and a fold's caret stay out of both.
 *
 * Run: npm run test:copy-diff
 */
import assert from "node:assert/strict";
import {  mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consumer, createReporter, jiti, PI, src, suiteNeedsConsumers, TUI_ENTRY } from "./harness.mjs";
suiteNeedsConsumers("neo-pi copy diff");

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "neo-pi-copy-diff-"));

const { check, finish } = createReporter();
const { COPY_SELECTION } = await jiti.import(src("src/copy/protocol/index.ts"));
const { cellText, installCopy } = await jiti.import(src("src/copy/index.ts"));
installCopy();
const { GROUPS } = await jiti.import(consumer("tool-display/src/config.ts"));
const { renderersFor } = await jiti.import(consumer("tool-display/src/renderers.ts"));
const { registerToolRail } = await jiti.import(consumer("tool-display/src/tool-rail.ts"));
/** Every render group on, whatever the user's own config.json says. */
const RENDER = Object.fromEntries(GROUPS.map((group) => [group, true]));
registerToolRail(agent.ToolExecutionComponent.prototype, theme);

/** A tool cell drawn in pi's box, expanded or collapsed. */
function toolCell(name, definition, args, result, expanded) {
	const cell = new agent.ToolExecutionComponent(name, name + "-1", args, { outputPad: 1 }, definition, { requestRender() {} }, process.cwd());
	cell.markExecutionStarted();
	cell.setArgsComplete();
	cell.updateResult(result);
	cell.setExpanded(expanded);
	cell.invalidate?.();
	return cell;
}

function editCell(diff, expanded) {
	return toolCell(
		"edit",
		{ renderShell: "default", ...renderersFor("edit", RENDER) },
		{ path: "/tmp/demo.ts", edits: [{ oldText: "const alpha = 1;", newText: "const alpha = 2;" }] },
		{ content: [{ type: "text", text: "edited" }], details: { diff } },
		expanded,
	);
}

/** `source` is the content the file held, which pi's render state carries: `tdDiff.writeSource`. */
function writeCell(content, expanded, source) {
	const cell = toolCell(
		"write",
		{ renderShell: "default", ...renderersFor("write", RENDER) },
		{ path: "/tmp/demo.py", content },
		{ content: [{ type: "text", text: "wrote" }] },
		expanded,
	);
	cell.rendererState = { "tdDiff.writeSource": source };
	cell.invalidate?.();
	return cell;
}

/** A stand-in for pi's fullscreen selection around `document`: the copy of a cell, and of a drag. */
function stand(document, lines, width) {
	const scrollView = {};
	const screen = Object.create(piTui.TuiAltScreen.prototype);
	Object.assign(screen, {
		currentLayout: { root: { component: {}, children: [{ component: {}, scrollView, scrollContentLines: lines, children: [{ component: document, children: [], rect: { width } }] }] } },
		previousScreen: [],
	});
	screen.getPrimaryScrollView = () => scrollView;
	const select = (from, to) => {
		screen.selectionAnchor = { ...from, scrollView };
		screen.selectionFocus = { ...to, scrollView, boundary: true };
		return screen.getActiveSelectionText();
	};
	return { screen, select };
}

/** The component under `root` that answers a copy from its own text. */
function sourcedCell(root) {
	if (!root || typeof root !== "object") return undefined;
	const proto = Object.getPrototypeOf(root);
	if (proto && Object.getOwnPropertyDescriptor(proto, COPY_SELECTION)) return root;
	for (const key of ["children", "child"]) {
		const value = root[key];
		if (Array.isArray(value)) {
			for (const child of value) {
				const found = sourcedCell(child);
				if (found) return found;
			}
		} else {
			const found = sourcedCell(value);
			if (found) return found;
		}
	}
	return undefined;
}

/**
 * `cell` drawn at `width`, with a way to read the same thing twice: from the plain text the cell
 * keeps beside its rows, and from the drawn rows, which is what the copy layer reads for a
 * component that answers nothing. The source is lifted off the class for the second read.
 */
function renderCell(cell, width) {
	const document = new piTui.Container();
	document.addChild(cell);
	const lines = document.render(width);
	const view = stand(document, lines, width);
	const sourced = sourcedCell(document);
	assert.ok(sourced, "the cell answers a copy from text it keeps");
	const proto = Object.getPrototypeOf(sourced);
	const descriptor = Object.getOwnPropertyDescriptor(proto, COPY_SELECTION);
	const bothWays = (read) => {
		const kept = read();
		delete proto[COPY_SELECTION];
		let drawn;
		try {
			drawn = read();
		} finally {
			Object.defineProperty(proto, COPY_SELECTION, descriptor);
		}
		return { kept, drawn };
	};
	return { document, lines, screen: view.screen, select: view.select, span: { top: 0, height: lines.length }, bothWays };
}

/** Six changed lines and a kept one: a body in the two layouts a wide and a narrow cell draw. */
const UNIFIED = ["--- a/demo.ts", "+++ b/demo.ts", "@@ -1,7 +1,7 @@", " const alpha = 0;", "-const alpha = 1;", "+const alpha = 2;", " const alpha = 3;", "-const beta = 1;", "+const beta = 2;", " const gamma = 3;"].join("\n");

/** Two lines removed against one added, and a kept line below them: the three kinds of split row. */
const SPLIT = ["--- a/demo.ts", "+++ b/demo.ts", "@@ -1,3 +1,2 @@", "-const alpha = 1;", "-const beta = 2;", "+const gamma = 3;", " const delta = 4;", " const epsilon = 5;"].join("\n");

/** Two places, so the cell collapses to an outline of fold heads. */
const PLACES = ["--- a/demo.ts", "+++ b/demo.ts", "@@ -1,9 +1,9 @@", " one", " two", " three", " four", "-const alpha = 1;", "+const alpha = 2;", " five", " six", "-const gamma = 3;", "+const gamma = 4;"].join("\n");

const forms = [
	{ name: "an expanded unified body", cell: () => editCell(UNIFIED, true), width: 80 },
	{ name: "an expanded split body", cell: () => editCell(SPLIT, true), width: 160 },
	{ name: "an expanded compact body", cell: () => editCell(UNIFIED, true), width: 16 },
	{ name: "a cell too narrow for a gutter", cell: () => editCell(UNIFIED, true), width: 6 },
	{ name: "a collapsed diff in its inline form", cell: () => editCell(UNIFIED, false), width: 80 },
	{ name: "a collapsed diff in its outline form", cell: () => editCell(PLACES, false), width: 80 },
	{ name: "an outline that is too narrow to draw", cell: () => editCell(PLACES, false), width: 12 },
	{ name: "a collapsed write of a changed file", cell: () => writeCell("one\ntwo\nthree\n", false, { existed: true, text: "one\ntwo\nfour\n" }), width: 80, bar: true },
	{ name: "an expanded write of a changed file", cell: () => writeCell("one\ntwo\nthree\n", true, { existed: true, text: "one\ntwo\nfour\n" }), width: 80, bar: true },
	{ name: "a write of a new file, listed by definition", cell: () => writeCell("def alpha():\n    return 1\n\ndef beta():\n    return 2\n", false, { existed: false }), width: 80 },
];

for (const form of forms) {
	check(`${form.name} copies what its drawn rows hold`, () => {
		const cell = renderCell(form.cell(), form.width);
		const { kept, drawn } = cell.bothWays(() => cellText(cell.screen, cell.span));
		assert.ok(kept, "the cell copies something");
		if (form.bar) assert.ok(cell.lines.some((line) => line.includes("▌")), "the cell draws a diff, with its change bar");
		assert.equal(kept, drawn, "the text the cell keeps is the text its drawn rows hold");
	});
}

check("a copy of a diff leaves the change bars and the line numbers out", () => {
	const cell = renderCell(editCell(UNIFIED, true), 80);
	const { kept } = cell.bothWays(() => cellText(cell.screen, cell.span));
	assert.ok(!kept.includes("▌"), "no change bar in the copy");
	assert.ok(!/^\s*\d+\s*│/m.test(kept), "no line-number column in the copy");
	assert.match(kept, /^const alpha = 2;$/m, "the added line, as the file holds it");
});

check("a drag inside a diff copies the columns the drawn rows hold there", () => {
	const cell = renderCell(editCell(UNIFIED, true), 80);
	const rows = cell.lines.map((line) => piTui.stripTerminalSequences(line));
	const first = rows.findIndex((line) => line.includes("const alpha = 0;"));
	const last = rows.findIndex((line) => line.includes("const alpha = 3;"));
	assert.ok(first > 0 && last > first, "the cell draws the lines the drag covers");
	const col = (row, text) => rows[row].indexOf(text) + 4;
	// A drag that starts and ends inside a row: narrower than the content columns of either end.
	const from = { row: first, col: col(first, "const alpha = 0;") };
	const to = { row: last, col: col(last, "const alpha = 3;") };
	const { kept, drawn } = cell.bothWays(() => cell.select(from, to));
	assert.ok(kept.includes("const alpha = 2;"), `the drag covers the changed line: ${JSON.stringify(kept)}`);
	assert.ok(!kept.includes("▌"), "no change bar in the dragged text");
	assert.equal(kept, drawn, "a drag copies the columns its drawn rows hold");
});

finish("neo-pi copy of a diff");
