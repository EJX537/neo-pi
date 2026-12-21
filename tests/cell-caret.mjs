/**
 * Where `l` starts the caret in a custom cell or a boxed tool cell, and what a copy of one takes.
 * Each cell draws chrome of its own: pi's box, neo-pi's `toolBox`, the subagents notification's
 * rail, tool-display's rail in front of pi's box, and the pad around a workflow result. The caret
 * starts on content in every one, and a copy leaves the frame out.
 *
 * Run: npm run test:cell-caret
 */
import assert from "node:assert/strict";
import {  mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consumer, createReporter, jiti, loadExtension, PI, src, suiteNeedsConsumers, TUI_ENTRY } from "./harness.mjs";
suiteNeedsConsumers("neo-pi cell caret");

const { check, finish } = createReporter();

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/neo-pi-cell-caret-`);

const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
const { cellText, contentColumnsAt, contentPlaceAt, logicalSpan, textPlaceAt } = await jiti.import(
	new URL("../src/copy/index.ts", import.meta.url).pathname,
);
const { SELECTION_COLUMNS, SELECTION_OFFSET } = await jiti.import(
	new URL("../src/copy/protocol/index.ts", import.meta.url).pathname,
);
const { CustomEntryComponent } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/components/custom-entry.js`);
const { renderNotification } = await jiti.import(consumer("pi-subagent-systems/src/client/extension/render.ts"));
const { renderResultMessage } = await jiti.import(consumer("pi-workflows/src/ui/cells.ts"));
const { toolBox } = await jiti.import(src("src/ui/tool-box.ts"));
const { renderWriteCall, renderListResult } = await jiti.import(consumer("pi-subagent-systems/src/tasks/extension/render.ts"));
const { GROUPS } = await jiti.import(consumer("tool-display/src/config.ts"));
const { renderersFor } = await jiti.import(consumer("tool-display/src/renderers.ts"));
const { registerToolRail } = await jiti.import(consumer("tool-display/src/tool-rail.ts"));
/** Every render group on, whatever the user's own `config.json` says. */
const RENDER = Object.fromEntries(GROUPS.map((group) => [group, true]));
const mdTheme = agent.getMarkdownTheme();

/** A fullscreen pi with neo-pi loaded, a transcript to fill, and the keys its session binds. */
async function boot() {
	const terminal = { columns: 60, rows: 24, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
	const tui = new piTui.TuiAltScreen(terminal, false, undefined, { scrollToEndIndicator: () => " v " });
	tui.altScreenActive = true;
	const chat = new piTui.Container();
	const doc = new piTui.Container();
	doc.addChild(chat);
	const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
	const editor = new agent.CustomEditor(tui, { borderColor: (s) => s, selectList: {} }, { matches: () => false });
	const root = new piTui.VStack([
		{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
		{ component: editor, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
	]);
	tui.setLayoutRoot(root);
	tui.setFocus(editor);
	editor.actionHandlers = new Map();
	const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);
	const tuiProxy = createInteractiveTuiReference(() => tui);
	let listener;
	const ctx = {
		mode: "tui",
		hasUI: true,
		cwd: process.cwd(),
		ui: {
			theme,
			setStatus() {},
			setWidget: (_key, value) => typeof value === "function" && value(tuiProxy, {}),
			notify() {},
			editor: async () => {},
			onTerminalInput: (fn) => {
				listener = fn;
				return () => (listener = undefined);
			},
		},
	};
	const handlers = new Map();
	const factory = await loadExtension("src/extension/index.ts");
	factory({ on: (name, fn) => handlers.set(name, fn), registerCommand() {}, registerEntryRenderer() {}, appendEntry() {} });
	await handlers.get("session_start")({}, ctx);
	const frame = () => {
		tui.doRender();
		return tui.previousScreen;
	};
	const press = (data) => {
		const result = listener(data);
		frame();
		return result;
	};
	const plain = () => frame().map((line) => piTui.stripTerminalSequences(line));
	return { chat, tui, modes: api.getModes(), press, frame, plain };
}

const { chat, tui, modes, press, frame, plain } = await boot();
/** tool-display installs the rail on every session start; this session has one. */
check("the rail installs on pi's tool cell", () => {
	assert.equal(registerToolRail(agent.ToolExecutionComponent.prototype, theme), true);
});

/** Put `cell` alone in the transcript, put the cursor on its last cell, and press `l`. */
function enter(cell) {
	while (modes.current().context !== "session") press("\x1b");
	chat.clear();
	chat.addChild(cell);
	cell.invalidate?.();
	tui.requestRender(true);
	frame();
	const focus = modes.focusables().at(-1);
	modes.setPath([focus]);
	press("l");
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" }, "the caret entered the cell");
	return focus;
}

/** The caret's place: its row inside `cell`, and its column on screen. */
function caretIn(cell) {
	const top = modes.contentSpan(cell).top;
	return { row: tui.selectionAnchor.row - top, col: tui.selectionAnchor.col };
}
/** What is drawn before the caret on its own row: the chrome it starts past. */
const chromeBefore = () => plain()[tui.selectionAnchor.row].slice(0, tui.selectionAnchor.col);
/** The rows the cell drew, without escapes. */
const rowsOf = (cell) => plain().slice(modes.contentSpan(cell).top, modes.contentSpan(cell).top + cell.render(60).length);
/** What a copy of the whole cell takes. */
const copyOf = (cell) => cellText(tui, modes.contentSpan(cell));

// ── the cells that already start on content ──────────────────────────────────

/** A custom message in pi's own box: a blank row, the label, a blank, then the message. */
const boxed = new agent.CustomMessageComponent(
	{ role: "custom", customType: "demo-note", content: [{ type: "text", text: "the message body text" }], display: true },
	undefined,
	mdTheme,
	1,
);

check("l on a custom message in pi's own box starts past the box's padding", () => {
	enter(boxed);
	assert.equal(tui.getActiveSelectionText(), "[", "on the first character of the label");
	assert.equal(chromeBefore().trim(), "", "only the padding is before it");
	const copy = copyOf(boxed);
	assert.match(copy, /^\[demo-note\]/, "the copy starts on the label");
	assert.match(copy, /the message body text$/, "and keeps the message");
});

class Rows {
	constructor(draw) {
		this.draw = draw;
	}
	render(width) {
		return this.draw(width);
	}
	invalidate() {}
}

const TASKS = { tasks: [
	{ id: "a", text: "read the old store", status: "pending" },
	{ id: "b", text: "port the widget", status: "completed" },
] };
const tasksBox = (expanded) =>
	toolBox(
		theme,
		false,
		new Rows((width) => [
			...renderWriteCall({ tasks: [{ id: "a" }] }, theme).render(width),
			...renderListResult({ content: [], details: TASKS }, { expanded, isError: false }, theme).render(width),
		]),
	);
/** A task_write entry: neo-pi's tool box, as `tasks` and `pi-workflows` draw their nested cells. */
const tasksEntry = new CustomEntryComponent(
	{ type: "custom", customType: "task-call", data: { toolName: "task_write" } },
	(_entry, options) => tasksBox(options.expanded),
	1,
);

check("l on a custom entry drawn in neo-pi's tool box starts past its padding", () => {
	const cell = enter(tasksEntry);
	assert.notEqual(tui.getActiveSelectionText(), " ", "on content, not the padding");
	assert.equal(chromeBefore().trim(), "", "only the padding is before it");
	const copy = copyOf(cell);
	assert.match(copy, /Tasks {2}plan/, "the copy starts on the title");
	assert.match(copy, /port the widget$/, "and keeps the list");
});

// ── the cells that start on their chrome ─────────────────────────────────────

const AGENTS = [
	{
		id: "a1",
		type: "Explore",
		description: "find the parser",
		status: "completed",
		turns: 4,
		runUsage: { toolCalls: 7, input: 100, output: 200 },
		startedAt: Date.now() - 40_000,
		endedAt: Date.now() - 1_000,
		result: "The parser lives in src/parse.ts.",
	},
];
/** The subagents completion notification: a rail, then pi's box at `outputPad` padding. */
function notification() {
	const cell = new agent.CustomMessageComponent(
		{ role: "custom", customType: "subagent-notification", content: [], display: true, details: { agents: AGENTS } },
		(message, options, th) => renderNotification(message.details, options, th),
		mdTheme,
		1,
	);
	return cell;
}

check("l on the subagents notification starts past its rail, on the first row with content", () => {
	const cell = notification();
	const focus = enter(cell);
	const at = caretIn(focus);
	const drawn = rowsOf(focus);
	assert.equal(at.row, drawn.findIndex((line) => /Explore/.test(line)), "on the agent's row, not the blank row above it");
	assert.equal(chromeBefore().trim(), "▌", "past the rail and the padding after it");
	assert.match(tui.getActiveSelectionText() ?? "", /\S/, "on a character, not a blank");
});

check("a copy of the notification leaves its rail and padding out", () => {
	const cell = notification();
	const focus = enter(cell);
	const copy = copyOf(focus);
	assert.ok(!copy.includes("▌"), `no rail in the copy: ${JSON.stringify(copy)}`);
	assert.match(copy.split("\n")[0], /done {2}Explore {2}find the p\.\.\./, "the head, as drawn");
	assert.match(copy, /The parser lives in src\/parse\.ts\./, "and the result");
});

/** A boxed tool cell: pi's default box, in front of which tool-display draws its rail. */
function toolCell(name, args, result) {
	const definition = { renderShell: "default", ...renderersFor(name, RENDER) };
	const cell = new agent.ToolExecutionComponent(name, `${name}-1`, args, { outputPad: 1 }, definition, { requestRender() {} }, process.cwd());
	cell.markExecutionStarted();
	cell.setArgsComplete();
	cell.updateResult(result);
	return cell;
}

const FILE = ["export const alpha = 1;", "export const beta = 2;", ""].join("\n");
const readCell = () => toolCell("read", { path: "/tmp/demo.ts" }, { content: [{ type: "text", text: FILE }] });
const DIFF = ["--- a/demo.ts", "+++ b/demo.ts", "@@ -1,2 +1,2 @@", "-const alpha = 1;", "+const alpha = 2;", " export const beta = 2;"].join("\n");
const editCell = () =>
	toolCell(
		"edit",
		{ path: "/tmp/demo.ts", edits: [{ oldText: "const alpha = 1;", newText: "const alpha = 2;" }] },
		{ content: [{ type: "text", text: "edited" }], details: { diff: DIFF } },
	);

check("l on a boxed read cell starts past the rail, on the call's first character", () => {
	const cell = readCell();
	const focus = enter(cell);
	const at = caretIn(focus);
	const drawn = rowsOf(focus);
	assert.equal(at.row, drawn.findIndex((line) => /Read \/tmp\/demo\.ts/.test(line)), "on the call row, not the blank row above it");
	assert.equal(chromeBefore().trim(), "▌", "past the rail and the box's padding");
	assert.match(tui.getActiveSelectionText() ?? "", /\S/, "on a character, not a blank");
});

check("l on a boxed edit cell starts past the rail, on the call's first character", () => {
	const cell = editCell();
	const focus = enter(cell);
	const at = caretIn(focus);
	const drawn = rowsOf(focus);
	assert.equal(at.row, drawn.findIndex((line) => /Edit \/tmp\/demo\.ts/.test(line)), "on the call row, not the blank row above it");
	assert.equal(chromeBefore().trim(), "▌", "past the rail and the box's padding");
	assert.match(tui.getActiveSelectionText() ?? "", /\S/, "on a character, not a blank");
});

check("a copy of a boxed read cell leaves the rail and the padding out", () => {
	const focus = enter(readCell());
	const copy = copyOf(focus);
	assert.ok(!/^▌/m.test(copy), `no rail at the start of a row: ${JSON.stringify(copy)}`);
	assert.ok(!/^ /m.test(copy), `no padding at the start of a row: ${JSON.stringify(copy)}`);
	assert.match(copy, /Read \/tmp\/demo\.ts/, "the call row");
	assert.match(copy, /loaded 2 lines/, "and its summary");
});

/** A stand-in for pi's fullscreen renderer around `document` drawn at `width`. */
function laidOut(document, width) {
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
	return { screen, lines, width };
}

/** A stand-in for pi's fullscreen renderer around `cell` alone, drawn at `width`. */
function screenOf(cell, width) {
	const document = new piTui.Container();
	document.addChild(cell);
	return laidOut(document, width);
}

/**
 * The columns read for row `row` of `cell` drawn at `width`: what the caret and a copy see there,
 * inside a diff as much as on the cell's own rows. The copy layer answers from the walk down the
 * cell, so this reads the same answer the caret reads.
 */
function declaredColumns(cell, row, width) {
	return contentColumnsAt(screenOf(cell, width).screen, row);
}

/** Move the caret down until it is on row `row` of `focus`; true when it got there. */
function onto(focus, row) {
	for (let tries = 0; tries < 20 && caretIn(focus).row !== row; tries++) press("j");
	return caretIn(focus).row === row;
}

/** A boxed edit cell that draws `diff`: expanded, or in the form it collapses to. */
function diffCell(diff, expanded = true) {
	const cell = toolCell(
		"edit",
		{ path: "/tmp/demo.ts", edits: [{ oldText: "const alpha = 1;", newText: "const alpha = 2;" }] },
		{ content: [{ type: "text", text: "edited" }], details: { diff } },
	);
	cell.setExpanded(expanded);
	cell.invalidate?.();
	return cell;
}

check("l on a unified body row starts on the code, past the bar and the line number", () => {
	const focus = enter(diffCell(DIFF));
	const drawn = rowsOf(focus);
	const row = drawn.findIndex((line) => line.includes("const alpha = 2;"));
	assert.ok(row > 0, "the cell draws the added line");
	assert.ok(onto(focus, row), "the caret reached that row");
	assert.equal(caretIn(focus).col, drawn[row].indexOf("const alpha = 2;"), "past the change bar and the line number");
	assert.equal(tui.getActiveSelectionText(), "c", "on the first character of the line");
});

check("a copy of a unified diff leaves the change bars and the line numbers out", () => {
	const focus = enter(diffCell(DIFF));
	const copy = copyOf(focus);
	assert.ok(!copy.includes("▌"), `no change bar in the copy: ${JSON.stringify(copy)}`);
	assert.ok(!/^\s*\d+\s*│/m.test(copy), `no line-number column in the copy: ${JSON.stringify(copy)}`);
	assert.match(copy, /^const alpha = 2;$/m, "the added line, as the file holds it");
	assert.match(copy, /^@@ -1,2 \+1,2 @@$/m, "the hunk header, which is content");
});

/** Two lines removed against one added, and a kept line below them: the three kinds of split row. */
const SPLIT_DIFF = [
	"--- a/demo.ts",
	"+++ b/demo.ts",
	"@@ -1,3 +1,2 @@",
	"-const alpha = 1;",
	"-const beta = 2;",
	"+const gamma = 3;",
	" const delta = 4;",
].join("\n");

check("a split row declares the new side, and the old side on a line only removed", () => {
	const cell = diffCell(SPLIT_DIFF);
	const rows = cell.render(160).map((line) => piTui.stripTerminalSequences(line));
	const changed = rows.findIndex((line) => line.includes("const gamma = 3;"));
	const removed = rows.findIndex((line) => line.includes("const beta = 2;"));
	const context = rows.findIndex((line) => line.includes("const delta = 4;"));
	assert.ok(changed > 0 && removed > 0 && context > 0, "160 columns are enough for the side-by-side layout");
	assert.equal(declaredColumns(cell, changed, 160).first, rows[changed].indexOf("const gamma = 3;"), "the new side answers for a changed row");
	assert.equal(declaredColumns(cell, context, 160).first, rows[context].lastIndexOf("const delta = 4;"), "the new side answers for a kept line, which is drawn twice");
	assert.equal(declaredColumns(cell, removed, 160).first, rows[removed].indexOf("const beta = 2;"), "the old side answers for a line only removed");
});

/** Two places, so the cell collapses to an outline of fold heads, one per place. */
const TWO_PLACES = [
	"--- a/demo.ts",
	"+++ b/demo.ts",
	"@@ -1,9 +1,9 @@",
	" one",
	" two",
	" three",
	" four",
	"-const alpha = 1;",
	"+const alpha = 2;",
	" five",
	" six",
	"-const gamma = 3;",
	"+const gamma = 4;",
].join("\n");

check("l and enter on a fold head work on its text, not on the caret mark before it", () => {
	const cell = diffCell(TWO_PLACES, false);
	const focus = enter(cell);
	const drawn = rowsOf(focus);
	const head = drawn.findIndex((line) => /▸/.test(line));
	assert.ok(head > 0, "the place is closed, under a fold head");
	assert.ok(onto(focus, head), "the caret reached the head");
	assert.equal(caretIn(focus).col, drawn[head].indexOf("alpha"), "on the head's text, past the caret mark");
	assert.equal(tui.getActiveSelectionText(), "a", "on the first character of the name");
	press("\r");
	const opened = rowsOf(focus);
	assert.ok(opened.length > drawn.length, "enter opened the place under the caret");
	assert.ok(opened.some((line) => line.includes("const alpha = 1;")), "and drew the lines it holds");
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" }, "the caret stayed inside the cell");
});

check("a copy of a boxed edit cell leaves the rail and the padding out", () => {
	const cell = editCell();
	cell.setExpanded(true);
	const focus = enter(cell);
	const copy = copyOf(focus);
	// The diff's own change bar starts a body row, so the rail is read on the call row above them.
	assert.ok(!copy.startsWith("▌"), `no rail before the call row: ${JSON.stringify(copy.split("\n")[0])}`);
	assert.ok(!/^ /m.test(copy.split("\n")[0]), `no padding before the call row: ${JSON.stringify(copy.split("\n")[0])}`);
	assert.match(copy, /const alpha = 2;/, "the change itself");
	assert.ok(!copy.split("\n").some((line) => line.trim() === "▌"), "no row of the rail alone");
});

// ── the offset protocol ──────────────────────────────────────────────────────

/** A component that declares where its own content sits, `pad` blank columns in. */
class Leaf {
	constructor(text, pad = 0) {
		this.text = text;
		this.pad = pad;
	}
	render() {
		return [" ".repeat(this.pad) + this.text];
	}
	invalidate() {}
	[SELECTION_COLUMNS](line, rendered) {
		return { first: this.pad, end: piTui.visibleWidth(rendered[line] ?? "") };
	}
}

/**
 * A wrapper that draws a rule above one child and `left` blank columns in front of its rows, and
 * declares where each row came from (`SELECTION_OFFSET`). The rule is its own frame.
 */
class Framed {
	constructor(child, left) {
		this.child = child;
		this.left = left;
		this.childLines = undefined;
	}
	render(width) {
		const rows = this.child.render(width - this.left);
		this.childLines = { width: width - this.left, children: [this.child], parts: [rows], lines: rows };
		return ["─".repeat(width), ...rows.map((row) => " ".repeat(this.left) + row)];
	}
	invalidate() {}
	[SELECTION_OFFSET](line) {
		return line === 0 ? undefined : { child: this.child, row: line - 1, left: this.left };
	}
}

check("a wrapper's offset shifts the columns its child declares", () => {
	const { screen, lines } = screenOf(new Framed(new Leaf("content", 1), 2), 30);
	assert.equal(lines[1].indexOf("content"), 3, "the wrapper's 2 columns and the leaf's 1 are drawn in front");
	assert.equal(contentColumnsAt(screen, 1).first, 3, "the leaf's first content column, past both");
	assert.equal(contentColumnsAt(screen, 1).end, 3 + "content".length, "and its last");
});

check("a row a wrapper declares as frame holds no content", () => {
	const { screen, lines } = screenOf(new Framed(new Leaf("content"), 2), 30);
	const frame = contentColumnsAt(screen, 0);
	assert.ok(frame.end <= frame.first, `the rule holds no content: ${JSON.stringify(frame)}`);
	assert.equal(cellText(screen, { top: 0, height: lines.length }), "content", "and a copy of the cell leaves it out");
});

check("nested offsets add up", () => {
	const { screen, lines } = screenOf(new Framed(new Framed(new Leaf("deep"), 3), 2), 30);
	const row = lines.findIndex((line) => line.includes("deep"));
	assert.ok(row > 1, "both wrappers draw above the leaf");
	assert.equal(contentColumnsAt(screen, row).first, 5, "3 columns inside 2");
	assert.equal(contentColumnsAt(screen, row).first, lines[row].indexOf("deep"), "where the text is drawn");
});

/**
 * How many times drawing `cell` asks a component for its content columns: a frame is drawn, never
 * read, so a render reads none. A component that declares them is wrapped here first.
 */
function columnsCallsOnRender(cell, width) {
	const watched = [];
	const watch = (node) => {
		const columns = node[SELECTION_COLUMNS];
		if (typeof columns === "function") {
			watched.push(node);
			Object.defineProperty(node, SELECTION_COLUMNS, {
				configurable: true,
				value: (line, rendered) => {
					calls += 1;
					return columns.call(node, line, rendered);
				},
			});
		}
		for (const child of node.children ?? []) watch(child);
		if (node.child) watch(node.child);
	};
	let calls = 0;
	// The first frame builds the cell; the second one draws it again, as a transcript frame does.
	cell.render(width);
	watch(cell);
	cell.render(width);
	return { calls, watched: watched.length };
}

check("drawing a boxed tool cell calls no SELECTION_COLUMNS method", () => {
	const cell = editCell();
	cell.setExpanded(true);
	const { calls, watched } = columnsCallsOnRender(cell, 60);
	assert.ok(watched > 0, "the diff inside the box declares columns of its own");
	assert.equal(calls, 0, "and drawing the cell read none of them");
});

/** A workflow result message: the pad either side of the message is the cell's frame. */
const WORKFLOW = {
	description: "audit the parser",
	status: "completed",
	counts: { total: 3, completed: 3, failed: 0, skipped: 0, running: 0 },
	failures: [],
	durationMs: 4_200,
};
function workflowMessage() {
	return new agent.CustomMessageComponent(
		{ role: "custom", customType: "workflow-result", content: [], display: true, details: WORKFLOW },
		(message, options, th) => renderResultMessage(message, options, th),
		mdTheme,
		1,
	);
}

check("a copy of a workflow result message leaves its padding out", () => {
	const focus = enter(workflowMessage());
	const copy = copyOf(focus);
	assert.ok(!/^ (?=\S)/m.test(copy), `no pad at the start of a row: ${JSON.stringify(copy)}`);
	assert.match(copy, /audit the parser/, "the title");
});

// ── toggling with the caret inside one ───────────────────────────────────────

check("enter and shift+enter toggle a custom cell with the caret inside it", () => {
	const cell = notification();
	enter(cell);
	assert.equal(cell._expanded, false);
	press("\r");
	assert.equal(cell._expanded, true, "enter expanded the cell");
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" }, "the caret stayed inside it");
	press("\x1b[13;2u");
	assert.equal(cell._expanded, false, "shift+enter collapsed it again");
	press("\x1b");
	assert.equal(modes.current().context, "session");
});

// ── the place read from the row it is drawn on ───────────────────────────────
//
// The caret reads a place back from the row it sits on: contentPlaceAt with `near`, the content row
// the place is drawn at. That reads the component's rows from the walk down to that row, and takes
// the component's first row as `near` minus the row of the component's own output. These check that
// it answers what a search of the document answers, in three cases the one check above did not
// cover: under a wrapper's frame, on a row a wrapped line goes on to, and after the component shrank.

/** An assistant reply, as pi appends one to the transcript. */
const reply = (text) =>
	new agent.AssistantMessageComponent(
		{ role: "assistant", content: [{ type: "text", text }], stopReason: "endTurn" },
		false,
		mdTheme,
	);

/** The rows as plain text, for finding the row and the column a place is on. */
const plainRows = (lines) => lines.map((line) => piTui.stripTerminalSequences(line));

/** The place at `row` and `col` of `screen`, read back both ways: the two must agree. */
function placeBothWays(screen, row, col) {
	const place = textPlaceAt(screen, row, col);
	assert.ok(place, "content row " + row + " holds a place");
	const searched = contentPlaceAt(screen, place);
	assert.ok(searched, "a search of the document finds the place");
	const near = contentPlaceAt(screen, place, row);
	assert.deepEqual(near, searched, "the row the place is drawn on gives what the search gives");
	return { place, searched, near };
}

/** A reply long enough that pi wraps its one logical line onto three rows at 60 columns. */
const WRAPPED =
	"The exporter keeps the table default when the flag is unset, and the loader reads the alias map before it resolves any copy of pi-tui that is on the path.";
/** A custom message's body, long enough that pi's box wraps it onto a second row at 60 columns. */
const BOXED_BODY =
	"the message body text keeps going so that the boxed body wraps onto a second row at sixty columns";

check("a place in a boxed message reads the same from its own row as from a search", () => {
	const cell = new agent.CustomMessageComponent(
		{ role: "custom", customType: "demo-note", content: [{ type: "text", text: BOXED_BODY }], display: true },
		undefined,
		mdTheme,
		1,
	);
	const { screen, lines } = screenOf(cell, 60);
	const drawn = plainRows(lines);
	const row = drawn.findIndex((line) => /second row/.test(line));
	const col = drawn[row].indexOf("second row");
	// pi's box pads a row above and a column before the body, and the label's row comes between.
	assert.ok(drawn.findIndex((line) => /\[demo-note\]/.test(line)) < row, "the label is drawn above the body");
	assert.ok(logicalSpan(screen, row).first < row, "the body wraps, so the place is on its second row, not its first");
	const { near } = placeBothWays(screen, row, col);
	assert.deepEqual(near, { row, col }, "and it is drawn where it was taken, past the box's padding");
});

check("a place on a wrapped row of a reply reads the same from its own row as from a search", () => {
	const { screen, lines } = screenOf(reply(WRAPPED), 60);
	const drawn = plainRows(lines);
	const row = drawn.findIndex((line) => /alias map/.test(line));
	const col = drawn[row].indexOf("alias");
	const span = logicalSpan(screen, row);
	assert.ok(span.first < row && row < span.last, "the row goes on with a logical line and is not its last");
	const { near } = placeBothWays(screen, row, col);
	assert.deepEqual(near, { row, col }, "and it is drawn where it was taken, on the wrapped row");
});

check("a place in a reply that shrank falls back to a search, and stays in the rows it draws", () => {
	const cell = reply(WRAPPED);
	const follow = new agent.UserMessageComponent("and then a short follow-up message");
	const document = new piTui.Container();
	document.addChild(cell);
	document.addChild(follow);
	const before = laidOut(document, 60);
	const rows = plainRows(before.lines);
	const staleRow = rows.findIndex((line) => /resolves any copy/.test(line));
	const place = textPlaceAt(before.screen, staleRow, rows[staleRow].indexOf("resolves"));
	assert.ok(place, "the reply's last row holds a place");
	// What a reply that streams a shorter answer does: it draws fewer rows, and the message below moves up.
	cell.updateContent({ role: "assistant", content: [{ type: "text", text: "Short now." }], stopReason: "endTurn" });
	const after = laidOut(document, 60);
	const now = plainRows(after.lines);
	const shortRow = now.findIndex((line) => /Short now/.test(line));
	assert.ok(shortRow >= 0 && shortRow < staleRow, "the reply draws the place's rows higher up now");
	assert.match(now[staleRow] ?? "", /follow-up/, "so the row the place was on belongs to the message below it");
	const searched = contentPlaceAt(after.screen, place);
	assert.ok(searched, "the shrunken reply still holds the place");
	assert.equal(searched.row, shortRow, "clamped into the rows the reply still draws");
	assert.deepEqual(
		contentPlaceAt(after.screen, place, staleRow),
		searched,
		"the stale row falls back to the search, and agrees with it",
	);
});


finish("neo-pi cell caret");
