/** neo-pi actions: the right-click cell menu, its anchor, and the commands the keys run. */
import assert from "node:assert/strict";
import {  mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { consumer, CONSUMERS, createReporter, jiti, loadExtension, needsConsumers, PI, TUI_ENTRY } from "./harness.mjs";

const tui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.theme;
themeModule.setThemeInstance?.(theme);
const { stripTerminalSequences, visibleWidth } = tui;
const { check: test, checkAsync, finish } = createReporter();

const WIDTH = 40;
const piPatch = await jiti.import(new URL("../src/patch/index.ts", import.meta.url).pathname);
const cells = await jiti.import(new URL("../src/cells/index.ts", import.meta.url).pathname);
const { cursorCell, menuCell, sessionCell } = await jiti.import(new URL("../src/actions/target.ts", import.meta.url).pathname);
const { surfaces } = await jiti.import(new URL("../src/host/surfaces.ts", import.meta.url).pathname);

/** `sessionCell` reads the running host's modes api: stand one in whose session target is `cell`. */
function cursorAt(cell) {
	const shared = surfaces();
	const before = shared.api;
	shared.api = { target: () => cell };
	try {
		return sessionCell();
	} finally {
		shared.api = before;
	}
}

const outer = new agent.UserMessageComponent("outer message");
const inner = new agent.UserMessageComponent("inner message");
outer.addChild(inner);
const root = new tui.Container();
root.addChild(outer);

// Route layout dispatch straight into `root`: an innermost layer stands in for pi's dispatch.
piPatch.patch(piPatch.layoutMouseDispatch, {
	owner: "test.route-to-root",
	order: -1000,
	around: (_next, event) => (tui.dispatchMouseEvent ? tui.dispatchMouseEvent(root, event) : root.handleMouse(event)),
});

// neo-pi owns the layer on AssistantMessageComponent.updateContent and splits the fences and tables
// itself; neo-pi-code-cell supplies the block that draws a fence.
const blocks = await jiti.import(new URL("../src/blocks/index.ts", import.meta.url).pathname);
/** The block layer watches the session for the UI it reports a failure to; these checks have none. */
blocks.installBlocks();
blocks.installBlockCells();

// neo-pi-code-cell registers the code blocks as cells; the actions layer draws on any cell.
const cellHandlers = new Map();
if (CONSUMERS !== undefined) {
	const cellFactory = await loadExtension(consumer("neo-pi-code-cell/index.ts"));
	cellFactory({ on: (name, fn) => cellHandlers.set(name, fn) });
	cellHandlers.get("session_start")({}, { hasUI: true, ui: { theme } });
}

const notes = [];
const flashes = [];
const actionHandlers = new Map();
const ui = {
	theme,
	notify: (message, level) => notes.push([level ?? "info", message]),
};

// pi keeps a list of handlers per event, and fires every one of them.
const fakePi = {
	on: (name, handler) => {
		actionHandlers.set(name, [...(actionHandlers.get(name) ?? []), handler]);
		return () => actionHandlers.set(name, (actionHandlers.get(name) ?? []).filter((h) => h !== handler));
	},
	registerEntryRenderer: () => {},
	appendEntry: () => {},
};
/** Fire an event the way pi does: every handler for it, in the order they were added. */
const fire = async (handlers, name, event = {}, context = { hasUI: true, ui }) => {
	for (const handler of handlers.get(name) ?? []) await handler(event, context);
};
const { installActions } = await jiti.import(new URL("../src/actions/index.ts", import.meta.url).pathname);
const { installUserCell } = await jiti.import(new URL("../src/user/index.ts", import.meta.url).pathname);
installActions(fakePi);
// neo-pi's own layer on a user message: with no renderer registered it calls pi's `render`.
installUserCell(fakePi);
await fire(actionHandlers, "session_start");

let renders = 0;
const screen = Object.create(tui.TuiAltScreen.prototype);
screen.requestRender = () => renders++;
const dispatch = (type, x, y, button) =>
	screen.dispatchMouseToLayout({
		type,
		button: button ?? (type === "move" ? "none" : "left"),
		x,
		y,
		screenX: x,
		screenY: y,
		width: WIDTH,
		height: root.render(WIDTH).length,
		shift: false,
		alt: false,
		ctrl: false,
	});
const rightPress = (x, y) => dispatch("press", x, y, "right");

const lines = () => root.render(WIDTH);
const plainLines = (component) => component.render(WIDTH).map((line) => stripTerminalSequences(line).trimEnd());
/** The row a cell's first content sits on, under any blank margin row. */
const contentRow = (component) => plainLines(component).findIndex((line) => line.trim() !== "");
const outerHeight = () => outer.render(WIDTH).length;
const innerStart = () => outerHeight() - inner.render(WIDTH).length;
const ACTIVE = "\x1b[7m";
const noChip = () => {
	for (const line of lines()) assert.ok(!stripTerminalSequences(line).includes("⋯"), "no chip drawn: " + JSON.stringify(stripTerminalSequences(line)));
};
const { state: actionsState } = await jiti.import(new URL("../src/actions/state.ts", import.meta.url).pathname);
const windowApi = await jiti.import(new URL("../src/windows/windows.ts", import.meta.url).pathname);
const { state: windowState } = await jiti.import(new URL("../src/windows/state.ts", import.meta.url).pathname);

/** The open menu's float entry: the last float, which is the menu. */
const menuEntry = () => windowState().floats.at(-1);
const menuWin = () => menuEntry()?.win;
/** The open menu's placement for a frame `columns` wide; false hides it and schedules its close. */
const menuPlacement = (columns = WIDTH) => {
	const entry = menuEntry();
	assert.ok(entry, "a menu float is open");
	return entry.config.layout(columns, 24);
};
const menuRows = (columns = WIDTH) => {
	const pos = menuPlacement(columns);
	assert.ok(pos, "the menu is placed");
	return menuWin().buf.component.render(pos.width).slice(0, pos.height ?? 2);
};
const activeLabel = (columns = WIDTH) => {
	const raw = menuRows(columns)[0];
	const at = raw.indexOf(ACTIVE);
	assert.ok(at >= 0, "a selected chip is solid");
	return stripTerminalSequences(raw.slice(at)).trim().split(/\s+/)[0];
};
const openMenuCount = () => windowState().floats.filter((entry) => entry.win.buf.context === "menu.cell").length;
const closeMenu = () => actionsState.menu?.close();
const settle = () => new Promise((resolve) => setImmediate(resolve));

test("the actions layer draws on no cell and adds no render layer", () => {
	noChip();
	const protos = [...globalThis[Symbol.for("neo-pi.cells.registry")].types.keys()];
	for (const proto of protos) {
		const owners = piPatch.owners(piPatch.componentRender(proto));
		assert.ok(!owners.includes("neo-pi.actions"), (proto.constructor?.name ?? "cell") + " has no actions render layer");
	}
});

test("a pointer move opens no menu, changes no row and asks for no render", () => {
	const before = lines();
	for (const line of lines()) assert.ok(visibleWidth(line) <= WIDTH);
	const result = dispatch("move", 5, innerStart());
	assert.equal(result, undefined, "a move is not handled");
	assert.equal(openMenuCount(), 0, "a move opens no menu");
	assert.equal(renders, 0, "a move asks for no render");
	assert.deepEqual(lines(), before, "a move changes no row");
	noChip();
});

test("a left-click on a cell opens no menu", () => {
	const before = lines();
	const result = dispatch("click", 5, innerStart());
	assert.equal(result, undefined, "the cell leaves a left click alone");
	assert.equal(openMenuCount(), 0);
	assert.deepEqual(lines(), before, "the actions layer changes no row");
});

test("a right-click opens the innermost cell's menu in a focusable current float window", () => {
	const before = lines();
	const row = innerStart();
	const result = rightPress(5, row);
	assert.ok(result, "the press is handled");
	assert.equal(result.target?.component, inner, "the inner cell wins");
	assert.equal(openMenuCount(), 1);
	const win = menuWin();
	assert.equal(windowApi.getCurrentWin(), win, "the menu opens current");
	assert.equal(win.focusable, true, "the menu float is focusable");
	assert.equal(win.buf.context, "menu.cell", "the menu buffer names the menu context");
	const pos = menuPlacement();
	assert.equal(pos.height, 2, "the menu is two rows tall");
	assert.ok(pos.width > 0, "the menu has the strip's width");
	assert.equal(pos.row, row + 1, "the menu opens on the row under the click");
	assert.equal(pos.col, 5, "the menu starts at the pointer column");
	const [tabs, underline] = menuRows().map(stripTerminalSequences);
	assert.match(tabs, /copy/);
	assert.match(underline, /^─ user cell ─+$/);
	assert.ok(menuRows()[0].includes(ACTIVE), "selected chip is solid");
	assert.deepEqual(lines(), before, "the menu draws on no cell");
	noChip();
});

test("OSC 133 prompt marker stays in the cell's first line", () => {
	assert.ok(lines()[0].includes("\x1b]133;A"));
});

test("a right-click on the outer cell's own row opens the outer cell's menu", () => {
	const first = menuWin();
	const result = rightPress(5, 0);
	assert.ok(result, "the press is handled");
	assert.equal(result.target?.component, outer, "the outer cell wins outside the inner cell");
	assert.equal(openMenuCount(), 1, "still one menu at a time");
	assert.notEqual(menuWin(), first, "the press replaced the menu");
	assert.equal(menuPlacement().row, 1, "the menu opens under the pointer row");
});

test("an open menu stays open when the pointer moves away", () => {
	const win = menuWin();
	dispatch("move", 5, lines().length + 3);
	assert.equal(menuWin(), win, "no second menu opens");
	assert.ok(actionsState.closeMenu, "the menu is still open");
});

await checkAsync("clicking an entry in the opened menu runs its action and closes the menu", async () => {
	class Clicked {
		render(width) {
			return ["clicked".padEnd(width)];
		}
		invalidate() {}
	}
	const cell = new Clicked();
	const ran = [];
	cells.registerCell(Clicked.prototype, {
		kind: "clicked",
		actions: () => [{ id: "copy", label: "copy", run: async () => (ran.push("copy"), "") }],
	});
	root.clear();
	root.addChild(cell);
	rightPress(3, 0);
	const win = menuWin();
	assert.ok(win, "the cell's menu opened");
	assert.match(stripTerminalSequences(menuRows()[0]), /copy/);
	win.buf.component.handleMouse({ type: "click", button: "left", x: 3, y: 0, width: 20, height: 2 });
	await settle();
	assert.deepEqual(ran, ["copy"], "the click ran the action");
	assert.equal(actionsState.closeMenu, undefined, "the menu is no longer open");
	assert.equal(openMenuCount(), 0, "the float window closed");
	root.clear();
	root.addChild(outer);
});

await checkAsync("a right-click near the right edge shifts the menu left to stay on screen", async () => {
	assert.ok(rightPress(WIDTH - 2, innerStart()), "the press is handled");
	assert.equal(openMenuCount(), 1, "the press opened a menu");
	const pos = menuPlacement();
	assert.equal(pos.col + pos.width, WIDTH, "the menu ends at the screen's right edge");
	assert.ok(pos.col < WIDTH - 2, "the menu moved left of the pointer");
	closeMenu();
	await settle();
	assert.equal(actionsState.closeMenu, undefined, "the menu closed");
});

// The action set behind the menu, shared with neo-pi-code-cell through neo-pi/cells. What a code
// block runs is dynamic-bash-cell's, tested in tests/test-dynamic-bash-cell-run.mjs.
const { copyTargets } = cells;
const labelsAndText = (kind, cell) => copyTargets(kind, cell).map(({ label, text }) => [label, text()]);

test("user cell copies its text", () => {
	assert.deepEqual(labelsAndText("user", new agent.UserMessageComponent("  hello\nworld  ")), [["copy", "hello\nworld"]]);
});

test("assistant cell copies text blocks only", () => {
	const message = {
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "hmm" },
			{ type: "text", text: "answer " },
			{ type: "toolCall", id: "1", name: "bash", arguments: {} },
			{ type: "text", text: "here" },
		],
		stopReason: "stop",
	};
	assert.deepEqual(labelsAndText("assistant", new agent.AssistantMessageComponent(message)), [["copy", "answer here"]]);
});

test("tool cell copies nothing of its own; what it offers is what an extension adds", () => {
	const toolUi = { requestRender() {} };
	const tool = new agent.ToolExecutionComponent("bash", "id", { command: "ls" }, undefined, undefined, toolUi, process.cwd());
	assert.deepEqual(labelsAndText("tool", tool), []);
	tool.updateResult({ content: [{ type: "text", text: "a.txt\n" }], isError: false });
	assert.deepEqual(labelsAndText("tool", tool), []);
	assert.deepEqual(cells.cellActions("tool", tool), []);
});

test("custom cell copies string and block content", () => {
	const make = (content) => new agent.CustomMessageComponent({ role: "custom", customType: "x", content, display: true, timestamp: 0 });
	assert.deepEqual(labelsAndText("custom", make("note")), [["copy", "note"]]);
	assert.deepEqual(labelsAndText("custom", make([{ type: "text", text: "block" }])), [["copy", "block"]]);
});

test("empty cell offers nothing", () => {
	assert.deepEqual(labelsAndText("user", new agent.UserMessageComponent("   ")), []);
});

// What a copy offers is built when it runs, not when a hover asks whether the cell offers anything:
// the TSV and CSV builds call `replace` on every field they join, and that ask must call none.
const builds = [];
const field = (text) => ({
	toString: () => text,
	replace: (pattern, replacement) => (builds.push(text), text.replace(pattern, replacement)),
});
/** The cell prototype the table kind is registered on, so a hover recognises a cell made from it. */
const tableProto = [...globalThis[Symbol.for("neo-pi.cells.registry")].types].find(([, type]) => type.kind === "table")[0];
/** A table cell, holding the data the splitter hands to the block. */
const tableCell = (header, rows, raw = "| a | b |\n| --- | --- |\n| one, two | three |") =>
	Object.assign(Object.create(tableProto), { data: { raw, header, rows } });

test("asking what a table cell offers builds none of its copy text", () => {
	const cell = tableCell([field("a"), field("b")], [[field("one, two"), field("three")]]);
	builds.length = 0;
	assert.equal(menuCell(cell), cell, "the cell offers actions");
	assert.deepEqual(builds, [], "the TSV and CSV text is built only when an action runs");
});

test("the table copies build the same text when they run", () => {
	const cell = tableCell([field("a"), field("b")], [[field("one, two"), field("three")]]);
	const copies = copyTargets("table", cell).map(({ label, text }) => [label, text()]);
	assert.deepEqual(copies, [
		["copy markdown", "| a | b |\n| --- | --- |\n| one, two | three |"],
		["copy TSV", "a\tb\none, two\tthree"],
		["copy CSV", 'a,b\n"one, two",three'],
	]);
});

test("a blank table still offers the CSV copy its commas fill, and no TSV or markdown", () => {
	const cell = tableCell(["", ""], [[" ", " "]], "   ");
	assert.deepEqual(copyTargets("table", cell).map(({ id }) => id), ["copyCsv"]);
});

// A code block inside a message, for the innermost cell that takes the menu.
const assistant = (text) => new agent.AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" });

test("a right-click on a code block inside a reply opens the code block's menu", () => {
	needsConsumers();
	const message = assistant("Intro.\n\n```sh\necho hi\n```\n");
	root.clear();
	root.addChild(message);
	const block = message.contentContainer.children.find((child) => child.constructor.name === "CodeBlock");
	const row = plainLines(message).findIndex((line) => line.startsWith("  sh ─"));
	const before = lines();
	const result = rightPress(5, row);
	assert.equal(result.target?.component, block, "the code block cell wins over the reply");
	assert.equal(openMenuCount(), 1, "the code block opened its menu");
	assert.equal(menuPlacement().row, row + 1, "the menu opens at the pointer row");
	const [tabs, underline] = menuRows().map(stripTerminalSequences);
	assert.match(tabs, /copy/);
	assert.match(underline, /─ code cell ─/);
	assert.deepEqual(lines(), before, "no row is changed by the actions layer");
});

// The commands: the same actions, reached from a key on the cell under the session cursor.
const { registry } = await jiti.import(new URL("../src/core/index.ts", import.meta.url).pathname);

class Probe {
	render(width) {
		return ["probe".padEnd(width)];
	}
	invalidate() {}
}

/** Just enough of a host for a command: the cell under the cursor, its notices and its flash line. */
const hostFor = (cell) => {
	const moves = [];
	return {
		/** Every path the command put the cursor on, so a test can see it stay where it is. */
		moves,
		modes: {
			path: () => (cell ? [cell] : []),
			target: () => cell,
			focusables: () => (cell ? [cell] : []),
			viewport: () => undefined,
			setPath: (path) => moves.push(path),
		},
		pi: { ui: { notify: (message, level) => notes.push([level ?? "info", message]) } },
		tui: { flash: (message) => flashes.push(message), requestRender: () => {} },
	};
};

test("the actions layer binds . in the session, and leaves r and y to their owners", () => {
	const layer = registry().layers.get("neo-pi.actions");
	assert.deepEqual(layer?.bindings?.["session:normal"], { ".": "cell.menu" });
	assert.deepEqual(layer?.bindings?.["menu.cell:normal"], {
		j: "menu.next",
		right: "menu.next",
		down: "menu.next",
		tab: "menu.next",
		k: "menu.previous",
		left: "menu.previous",
		up: "menu.previous",
		enter: "menu.pick",
		escape: "menu.close",
		q: "menu.close",
	});
	assert.equal(registry().contexts.get("menu.cell")?.defaultMode, "normal", "the menu context is registered at install");
	for (const id of ["menu.next", "menu.previous", "menu.pick", "menu.close"]) assert.ok(registry().commands.has(id), id);
	assert.ok(!registry().commands.has("cell.run"), "dynamic-bash-cell registers the run command, not neo-pi");
	assert.ok(registry().commands.has("cell.menu"));
	assert.ok(registry().commands.has("cell.copy"));
	assert.ok(registry().commands.has("cell.copyMarkdown"));
	assert.ok(!registry().commands.has("cell.copyOutput"), "a tool cell has no copy of its own");
	assert.ok(!registry().commands.has("cell.copyInput"));
});

await checkAsync("a key command runs the cursor cell's action and flashes its answer", async () => {
	const ran = [];
	cells.registerCell(Probe.prototype, {
		kind: "probe",
		actions: () => [{ id: "copyMarkdown", label: "copy markdown", run: async () => (ran.push("copyMarkdown"), "Copied!") }],
	});
	await registry().commands.get("cell.copyMarkdown").run(hostFor(new Probe()));
	assert.deepEqual(ran, ["copyMarkdown"]);
	assert.equal(flashes.at(-1), "Copied!");
});

await checkAsync("an action the cell does not offer says so instead of failing", async () => {
	cells.registerCell(Probe.prototype, { kind: "probe", actions: () => [] });
	await registry().commands.get("cell.copyTsv").run(hostFor(new Probe()));
	assert.deepEqual(notes.at(-1), ["info", "No copyTsv action for this cell"]);
});

await checkAsync("with no cursor, a command says so and leaves the cursor where it is", async () => {
	const host = hostFor(undefined);
	// A cell the cursor could land on: placing it, and scrolling, is what the command must not do.
	host.modes.focusables = () => [new Probe()];
	await registry().commands.get("cell.copy").run(host);
	assert.deepEqual(notes.at(-1), ["info", "No copy action for this cell"]);
	assert.deepEqual(host.moves, [], "a missing cursor is reported, never placed");
});

// The toggle: `enter` on the cell under the session cursor. pi's own kinds flip the same
// `expanded` flag a left click flips, and a kind without one says so.
const expandedOf = (cell) => cell.expanded ?? cell._expanded;
/** A tool cell with two lines of output, which pi folds to its preview until it is expanded. */
const toolCell = () => {
	const cell = new agent.ToolExecutionComponent("bash", "id", { command: "ls" }, undefined, undefined, { requestRender() {} }, process.cwd());
	cell.updateResult({ content: [{ type: "text", text: Array.from({ length: 30 }, (_, i) => `line ${i}`).join("\n") }], isError: false });
	return cell;
};

/** A cell kind that expands nothing: a plain message, or an extension's block with no fold. */
class Toggleless {
	render(width) {
		return ["plain cell".padEnd(width)];
	}
	invalidate() {}
}
cells.registerCell(Toggleless.prototype, { kind: "toggleless", actions: () => [] });

test("the two toggle commands are registered with the cell's keys", () => {
	assert.ok(registry().commands.has("cell.toggle"));
	assert.ok(registry().commands.has("cell.toggleWhole"));
	assert.equal(registry().commands.get("cell.toggle").description, "Expand or collapse the cell");
});

await checkAsync("enter on the cursor's tool cell expands it and collapses it again", async () => {
	const cell = toolCell();
	const host = hostFor(cell);
	assert.equal(expandedOf(cell), false);
	await registry().commands.get("cell.toggle").run(host);
	assert.equal(expandedOf(cell), true, "the key expanded the cell");
	await registry().commands.get("cell.toggle").run(host);
	assert.equal(expandedOf(cell), false, "and the second key collapsed it");
	assert.deepEqual(host.moves.at(-1), [cell], "the cursor stays on the cell");
});

await checkAsync("the toggle does what a left click on the cell does", async () => {
	const clicked = toolCell();
	clicked.handleMouse({ type: "click", button: "left", x: 2, y: 2, width: WIDTH, height: clicked.render(WIDTH).length });
	assert.equal(expandedOf(clicked), true, "pi's click expands the cell");
	const keyed = toolCell();
	await registry().commands.get("cell.toggle").run(hostFor(keyed));
	assert.equal(expandedOf(keyed), true);
	assert.deepEqual(keyed.render(WIDTH), clicked.render(WIDTH), "the same rows either way");
	assert.deepEqual(keyed.render(WIDTH).length, clicked.render(WIDTH).length);
});

await checkAsync("a custom message toggles its own expanded flag", async () => {
	const cell = new agent.CustomMessageComponent({ role: "custom", customType: "x", content: "note", display: true, timestamp: 0 });
	await registry().commands.get("cell.toggle").run(hostFor(cell));
	assert.equal(expandedOf(cell), true, "a custom message has the same flag pi's ctrl+o sets");
});

await checkAsync("a kind without a toggle flashes a notice and changes nothing", async () => {
	const cell = new Toggleless();
	const before = cell.render(WIDTH);
	const host = hostFor(cell);
	await registry().commands.get("cell.toggle").run(host);
	assert.deepEqual(notes.at(-1), ["info", "No toggle for this toggleless cell"]);
	assert.deepEqual(cell.render(WIDTH), before, "the cell is as it was");
	assert.deepEqual(host.moves, [], "and the cursor did not move");
});

await checkAsync("another extension's registered cell gets its menu on right-click", async () => {
	class Diagram {
		render(width) {
			return ["diagram".padEnd(width), "body".padEnd(width)];
		}
		invalidate() {}
	}
	class Tall {
		render(width) {
			return ["a", "b", "c"].map((line) => line.padEnd(width));
		}
		invalidate() {}
	}
	cells.registerCell(Diagram.prototype, { kind: "diagram", actions: () => [{ label: "copy art", run: async () => "" }], menu: "above" });
	root.clear();
	root.addChild(new Tall());
	root.addChild(new Diagram());
	const before = lines();
	const result = rightPress(5, 3);
	assert.ok(result, "the diagram cell handles the press");
	assert.equal(openMenuCount(), 1);
	assert.equal(menuPlacement().row, 1, "menu ends on the row above the click");
	const [tabs, underline] = menuRows().map(stripTerminalSequences);
	assert.match(tabs, /copy art/);
	assert.match(underline, /─ diagram cell ─/);
	assert.deepEqual(lines(), before, "no row is changed by the actions layer");
	closeMenu();
	await settle();
});

await checkAsync("user cell boxed by tool-display opens its menu on right-click and stays undecorated", async () => {
	needsConsumers();
	const ctx = { hasUI: true, ui };
	const { installUserBar } = await jiti.import(consumer("tool-display/src/user-box/index.ts"));
	installUserBar();
	await fire(actionHandlers, "session_start", {}, ctx);

	const message = new agent.UserMessageComponent("boxed message");
	root.clear();
	root.addChild(message);
	assert.ok(plainLines(message)[0].includes("▍"), "the box starts on its bar: pi draws the blank row above it");
	const before = lines();
	const row = contentRow(message);
	const result = rightPress(5, row);
	assert.ok(result, "the boxed cell handles the right press");
	assert.equal(openMenuCount(), 1);
	assert.equal(menuPlacement().row, row + 1, "the menu opens at the pointer row");
	assert.deepEqual(lines(), before, "the actions layer changes no row");
	noChip();

	await fire(actionHandlers, "session_start", {}, ctx);
	noChip();
	assert.deepEqual(lines(), before, "wrapping draws no chip");
	// The actions layer adds no render layer, so neo-pi's user cell is the only layer on pi's render.
	assert.deepEqual(piPatch.owners(piPatch.userMessageRender), ["neo-pi.user-cell"]);

	// Loading the actions layer again (a reload) replaces its layer instead of stacking it.
	installActions(fakePi);
	await fire(actionHandlers, "session_start", {}, ctx);
	const oldWin = menuWin();
	assert.ok(rightPress(5, row), "the reloaded cell still handles the right press");
	assert.equal(openMenuCount(), 1, "reload opens one menu, not two");
	assert.notEqual(menuWin(), oldWin, "the new press opened the new menu");
	assert.deepEqual(lines(), before, "reload draws no chip");
	closeMenu();
	await settle();
});

await checkAsync("a second module copy without a UI (in-process child session) keeps the parent's menu", async () => {
	const message = new agent.UserMessageComponent("parent message");
	root.clear();
	root.addChild(message);
	const before = lines();
	const row = contentRow(message);
	assert.ok(rightPress(5, row), "the parent cell handles the press");
	const first = menuWin();
	const firstClose = actionsState.closeMenu;
	assert.ok(firstClose, "the parent menu is open");
	assert.deepEqual(lines(), before);
	const childHandlers = new Map();
	const child = await jiti.import(new URL("../src/actions/index.ts", import.meta.url).pathname);
	child.installActions({
		on: (name, handler) => {
			childHandlers.set(name, [...(childHandlers.get(name) ?? []), handler]);
			return () => childHandlers.set(name, (childHandlers.get(name) ?? []).filter((h) => h !== handler));
		},
		registerEntryRenderer: () => {},
		appendEntry: () => {},
	});
	await fire(childHandlers, "session_start", {}, { hasUI: false });
	assert.equal(menuWin(), first, "the child load keeps the parent's menu open");
	assert.equal(actionsState.closeMenu, firstClose, "the child load keeps the parent's close");
	assert.ok(rightPress(5, row), "the cell still handles the press after the child load");
	const second = menuWin();
	assert.equal(openMenuCount(), 1, "one menu at a time after the child load");
	assert.notEqual(second, first, "the press replaced the parent's menu");
	assert.deepEqual(lines(), before, "the child load draws no chip");
	await fire(childHandlers, "session_shutdown", {}, { hasUI: false });
	assert.equal(menuWin(), second, "the child shutdown keeps the parent's menu");
	assert.ok(actionsState.closeMenu, "the child shutdown did not close the parent's menu");
	assert.ok(rightPress(5, row), "the cell still handles the press after the child shutdown");
	assert.equal(openMenuCount(), 1, "one menu at a time after the child shutdown");
	assert.deepEqual(lines(), before, "the child shutdown draws no chip");
	closeMenu();
	await settle();
});

await checkAsync("a right-click while a menu is open closes it and opens the new cell's menu, which stays open", async () => {
	const message = new agent.UserMessageComponent("switch message");
	root.clear();
	root.addChild(message);
	const row = contentRow(message);
	rightPress(5, row);
	const first = menuWin();
	const firstClose = actionsState.closeMenu;
	assert.ok(firstClose, "the first menu is open");
	rightPress(5, row);
	const second = menuWin();
	assert.equal(openMenuCount(), 1, "one menu at a time");
	assert.notEqual(second, first, "one new menu per right-press");
	assert.ok(!windowApi.listWins().includes(first), "the first menu closed");
	await settle();
	assert.ok(actionsState.closeMenu, "the second menu is still open after the first settles");
	assert.notEqual(actionsState.closeMenu, firstClose, "the open menu is the second");
	closeMenu();
	await settle();
	assert.equal(actionsState.closeMenu, undefined, "the second menu closed");
});

test("a press outside the open menu closes it", () => {
	const message = new agent.UserMessageComponent("outside message");
	root.clear();
	root.addChild(message);
	const row = contentRow(message);
	assert.ok(rightPress(5, row), "the right press opens the menu");
	assert.ok(actionsState.closeMenu, "the menu is open");
	assert.equal(dispatch("press", 5, row, "left"), undefined, "a left press is left to the cell");
	assert.equal(actionsState.closeMenu, undefined, "the press outside closed the menu");
	assert.equal(openMenuCount(), 0, "the menu float closed");
});

await checkAsync("session_shutdown closes an open menu, and a right-press with no UI goes on to pi", async () => {
	const message = new agent.UserMessageComponent("shutdown message");
	root.clear();
	root.addChild(message);
	const row = contentRow(message);
	rightPress(5, row);
	const menu = menuWin();
	assert.ok(actionsState.closeMenu, "the menu is open");
	await fire(actionHandlers, "session_shutdown");
	await settle();
	assert.equal(actionsState.closeMenu, undefined);
	assert.ok(!windowApi.listWins().includes(menu), "shutdown closed the menu float");
	const notesBefore = notes.length;
	assert.equal(rightPress(5, row), undefined, "with no UI the press is not handled");
	assert.equal(openMenuCount(), 0, "no menu opens");
	assert.equal(notes.length, notesBefore, "no action ran and nothing was reported");
	await fire(actionHandlers, "session_start");
	assert.ok(rightPress(5, row), "the next session handles the press again");
	closeMenu();
	await settle();
});

// The action hook: an extension adds an action to a kind without drawing the cell or its component.
const codeCellIds = (code, lang) => cells.cellActions("code", { code, lang }).map((action) => action.id);

test("an action registered for a kind joins that kind's actions, before them", () => {
	const release = cells.registerCellAction("code", "run", (cell) =>
		cell.lang === "sh" ? { label: "run", run: async () => "Running…" } : undefined,
	);
	assert.deepEqual(codeCellIds("echo hi", "sh"), ["run", "copy"]);
	assert.deepEqual(codeCellIds("print(1)", "python"), ["copy"], "the action decides per cell");
	const run = cells.cellActions("code", { code: "echo hi", lang: "sh" })[0];
	assert.equal(run.id, "run", "the registration names the action, the factory does not");
	release();
	assert.deepEqual(codeCellIds("echo hi", "sh"), ["copy"], "the disposer takes it off the kind");
});

test("registering the same id again replaces the action in place", () => {
	const labels = () => cells.cellActions("code", { code: "echo hi", lang: "sh" }).map((action) => action.label);
	const first = cells.registerCellAction("code", "run", () => ({ label: "first", run: async () => "" }));
	const second = cells.registerCellAction("code", "run", () => ({ label: "second", run: async () => "" }));
	assert.deepEqual(labels(), ["second", "copy"], "one entry, the newest");
	first();
	assert.deepEqual(labels(), ["second", "copy"], "the replaced registration's disposer removes nothing");
	second();
	assert.deepEqual(labels(), ["copy"]);
});

// The menu is targeted: the innermost registered cell under the pointer, and one at a time.
class Quiet {
	render(width) {
		return ["quiet".padEnd(width)];
	}
	invalidate() {}
}
cells.registerCell(Quiet.prototype, { kind: "quiet", actions: () => [] });

test("a right-click on a cell with no actions does nothing", () => {
	root.clear();
	const offers = new agent.UserMessageComponent("a cell that offers something");
	root.addChild(offers);
	root.addChild(new Quiet());
	const quietTop = offers.render(WIDTH).length;
	const before = lines();
	assert.ok(rightPress(2, 0), "the cell with actions handles the press");
	assert.equal(openMenuCount(), 1);
	const notesBefore = notes.length;
	const result = rightPress(2, quietTop);
	assert.equal(result, undefined, "the cell with no actions leaves the press alone");
	assert.equal(openMenuCount(), 0, "no menu opens for the cell with no actions");
	assert.equal(notes.length, notesBefore, "nothing is reported");
	assert.deepEqual(lines(), before, "no row is changed by the actions layer");
});

class Wrapper extends tui.Container {}
cells.registerCell(Wrapper.prototype, { kind: "wrapper", actions: () => [{ id: "copy", label: "copy", run: async () => "" }] });

test("an innermost cell with no actions blocks the cell above it", () => {
	root.clear();
	const wrapper = new Wrapper();
	wrapper.addChild(new Quiet());
	root.addChild(wrapper);
	const before = lines();
	const result = rightPress(1, 0);
	assert.equal(result, undefined, "the inner cell leaves the press alone without falling through");
	assert.equal(openMenuCount(), 0, "the outer cell opens no menu");
	assert.deepEqual(lines(), before);
});

// A cell whose box starts under a blank margin row, as a tool cell does.
class Margined {
	render(width) {
		return [" ".repeat(width), "\x1b[42m" + " box".padEnd(width) + "\x1b[0m", "\x1b[42m" + " body".padEnd(width) + "\x1b[0m"];
	}
	invalidate() {}
}
cells.registerCell(Margined.prototype, { kind: "margined", actions: () => [{ id: "copy", label: "copy", run: async () => "" }] });

test("a right-click opens the menu at the pointer row, even on a blank margin row", () => {
	closeMenu();
	root.clear();
	const margined = new Margined();
	root.addChild(margined);
	const before = lines();
	assert.equal(stripTerminalSequences(lines()[0]).trim(), "", "the margin row stays blank");
	rightPress(WIDTH - 1, 0);
	assert.equal(openMenuCount(), 1, "a right-click on the margin row opens the menu");
	assert.equal(menuPlacement().row, 1, "the menu opens under the pointer row");
	rightPress(WIDTH - 1, 1);
	assert.equal(openMenuCount(), 1, "a right-click on the content row opens the menu");
	assert.equal(menuPlacement().row, 2, "the menu opens under the pointer row");
	assert.deepEqual(lines(), before, "no row is changed by the actions layer");
	closeMenu();
});

const { publish, subscribe } = await jiti.import(new URL("../src/host/surfaces.ts", import.meta.url).pathname);
/** Where neo-pi's host puts the cursor: a cell of the session, in normal mode. */
const cursorOn = (target) =>
	publish({
		position: { context: "session", mode: "normal" },
		contextLabel: "session",
		modeLabel: "NORMAL",
		modeColor: "accent",
		pending: undefined,
		target,
	});
const fenceRow = (message) => plainLines(message).findIndex((line) => line.startsWith("  sh ─"));
/** The blocks pi draws in a reply, without the spacers it pads each one with. */
const replyBlocks = (message) => message.contentContainer.children.filter((child) => !(child instanceof tui.Spacer));

test("the cursor's cell is the innermost registered cell: the code block, not the reply", () => {
	needsConsumers();
	root.clear();
	const message = assistant("Intro.\n\n\`\`\`sh\necho hi\n\`\`\`\n");
	root.addChild(message);
	assert.equal(replyBlocks(message).length, 2, "pi draws the reply as two blocks");
	cursorOn(message);
	const cell = cursorCell(message);
	assert.notEqual(cell, message, "the reply is not the cursor's cell");
	assert.equal(cells.cellTypeOf(cell)?.kind, "code", "the code block is");
	assert.equal(cursorAt(message), cell, "the cursor cell is the same innermost cell");
});

test("a one-block reply is one cell, and the block drawn inside it takes the cursor", () => {
	needsConsumers();
	root.clear();
	const message = assistant("\`\`\`sh\necho hi\n\`\`\`\n");
	root.addChild(message);
	assert.equal(replyBlocks(message).length, 1, "pi draws the whole reply as one block");
	cursorOn(message);
	const cell = cursorCell(message);
	assert.notEqual(cell, message, "the reply is not the cursor's cell");
	assert.equal(cells.cellTypeOf(cell)?.kind, "code", "the block inside it is");
	assert.equal(cursorAt(message), cell, "the cursor cell is the same innermost block");
});

test("the pointer and the cursor resolve their cells independently", () => {
	root.clear();
	const first = new agent.UserMessageComponent("first cell");
	const second = new agent.UserMessageComponent("second cell");
	root.addChild(first);
	root.addChild(second);
	const secondTop = first.render(WIDTH).length;
	cursorOn(first);
	const result = rightPress(5, secondTop);
	assert.ok(result, "the press is handled");
	assert.equal(openMenuCount(), 1, "the right-click opens the cell under the pointer");
	assert.equal(menuPlacement().row, secondTop + 1, "anchored at the pointer row");
	assert.equal(cursorCell(first), first, "the cursor keeps its own cell");
});

test("sessionCell returns the cursor's cell even when no kind is registered for it", () => {
	root.clear();
	const message = assistant("Prose.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n");
	root.addChild(message);
	const split = replyBlocks(message);
	const table = split.find((block) => cells.cellTypeOf(block)?.kind === "table");
	const prose = split.find((block) => block !== table);
	assert.ok(table, "the table split out");
	assert.ok(prose, "the prose block is a cell of its own");
	assert.equal(cursorAt(table), table, "a registered cell is returned");
	assert.equal(cursorAt(prose), prose, "a block with no registered kind is returned too");
	const status = new tui.Text("status row");
	assert.equal(cursorAt(status), status, "a childless cell is returned");
	assert.equal(cursorAt(undefined), undefined, "no cursor has no cell");
});

test("keys.subscribe reports cursor target changes and its disposer ends the subscription", () => {
	const seen = [];
	const first = new agent.UserMessageComponent("sub first");
	const second = new agent.UserMessageComponent("sub second");
	const third = new agent.UserMessageComponent("sub third");
	publish(undefined);
	const off = subscribe((state) => seen.push(state?.target));
	cursorOn(first);
	cursorOn(second);
	off();
	cursorOn(third);
	assert.deepEqual(seen, [undefined, first, second], "each target change is reported once, and nothing after the disposer");
});

await checkAsync("`.` opens the cursor cell's menu at its first content row; the menu commands move, pick and close it", async () => {
	class Menu {
		render(width) {
			return [" ".repeat(width), "menu cell".padEnd(width)];
		}
		invalidate() {}
	}
	const cell = new Menu();
	const ran = [];
	cells.registerCell(Menu.prototype, {
		kind: "menu",
		actions: () => [
			{ id: "copy", label: "copy", run: async () => "Copied!" },
			{ id: "other", label: "other", run: async () => (ran.push("other"), "Ran it") },
		],
	});
	actionsState.closeMenu?.();
	root.clear();
	root.addChild(cell);
	// pi's layout of the frame the anchor is read from: one leaf box holding the transcript.
	const box = { component: root, rect: { x: 0, y: 0, width: WIDTH, height: root.render(WIDTH).length }, clip: { x: 0, y: 0, width: WIDTH, height: 24 }, children: [] };
	const host = hostFor(cell);
	host.tui.currentLayout = { root: box };
	actionsState.tui = host.tui;
	const before = root.render(WIDTH);

	await registry().commands.get("cell.menu").run(host);
	assert.deepEqual(root.render(WIDTH), before, "the key draws nothing on the cell");
	assert.equal(stripTerminalSequences(root.render(WIDTH)[0]).trim(), "", "the margin row stays blank");
	assert.equal(openMenuCount(), 1, "the key opened the menu float");
	assert.equal(windowApi.getCurrentWin(), menuWin(), "the menu is current");
	const pos = menuPlacement();
	assert.equal(pos.height, 2, "the menu is two rows tall");
	assert.equal(pos.row, 2, "the menu opens under the cell's first content row");
	assert.equal(pos.col + pos.width, WIDTH, "right-aligned with the cell");
	assert.equal(activeLabel(), "copy", "the first action starts selected");

	await registry().commands.get("menu.next").run(host);
	assert.equal(activeLabel(), "other", "menu.next moves to the next action");
	await registry().commands.get("menu.previous").run(host);
	assert.equal(activeLabel(), "copy", "menu.previous moves back");
	await registry().commands.get("menu.next").run(host);
	const notesBefore = notes.length;
	await registry().commands.get("menu.pick").run(host);
	await settle();
	await settle();
	assert.deepEqual(ran, ["other"], "menu.pick runs the selected action");
	assert.deepEqual(notes.slice(notesBefore), [["info", "Ran it"]], "menu.pick flashes the action's answer");
	assert.equal(actionsState.closeMenu, undefined, "the menu is no longer open");

	// Closing the menu runs nothing.
	await registry().commands.get("cell.menu").run(host);
	assert.equal(openMenuCount(), 1, "the key opened the menu again");
	await registry().commands.get("menu.close").run(host);
	await settle();
	await settle();
	assert.deepEqual(ran, ["other"], "menu.close ran no action");
	assert.equal(actionsState.closeMenu, undefined, "the menu is no longer open");
	assert.equal(openMenuCount(), 0, "the menu float closed");
});

await checkAsync("the menu follows its cell when the transcript scrolls, and closes once the cell is out of view", async () => {
	class Scroller {
		render(width) {
			return [" ".repeat(width), "scroll cell".padEnd(width)];
		}
		invalidate() {}
	}
	const cell = new Scroller();
	cells.registerCell(Scroller.prototype, {
		kind: "scroll",
		actions: () => [{ id: "copy", label: "copy", run: async () => "Copied!" }],
	});
	actionsState.closeMenu?.();
	root.clear();
	root.addChild(cell);
	// The transcript's box: rows 2 and 3 of the screen, inside a viewport of 6 rows from row 2.
	const box = { component: root, rect: { x: 0, y: 2, width: WIDTH, height: 2 }, clip: { x: 0, y: 2, width: WIDTH, height: 6 }, children: [] };
	const host = hostFor(cell);
	host.tui.currentLayout = { root: box };
	actionsState.tui = host.tui;
	root.render(WIDTH);
	await registry().commands.get("cell.menu").run(host);
	assert.equal(menuPlacement().row, 4, "the menu opens under the cell's first content row");
	assert.ok(menuPlacement(), "a cell in view keeps its menu");

	// The transcript scrolls one row down: the cell's content row reaches the viewport's top.
	box.rect.y = 1;
	assert.equal(menuPlacement().row, 3, "the menu moves with the cell");
	assert.ok(menuPlacement(), "a cell still in view keeps its menu");

	// pi assigns `currentLayout` only after overlays composite, so the window layer hands the menu
	// the frame being drawn; a stale `currentLayout` must not move the menu.
	const stale = { ...box, rect: { ...box.rect } };
	host.tui.currentLayout = { root: stale };
	windowState().mount = { frameRoot: box };
	try {
		box.rect.y = 1;
		stale.rect.y = 5;
		assert.equal(menuPlacement().row, 3, "the menu reads the frame being drawn, not the last one");
	} finally {
		windowState().mount = undefined;
		host.tui.currentLayout = { root: box };
	}

	// One more row: the cell's content scrolls out above the viewport.
	box.rect.y = 0;
	assert.equal(menuPlacement(), false, "a cell out of view hides its menu");
	await settle();
	await settle();
	assert.equal(actionsState.closeMenu, undefined, "and the menu is no longer open");
	assert.equal(openMenuCount(), 0, "the menu float closed");
	root.clear();
});

await checkAsync("a right-click on a tall cell whose top has scrolled away opens under the pointer and follows the cell", async () => {
	class Tall {
		render(width) {
			return Array.from({ length: 10 }, (_, i) => `row ${i}`.padEnd(width));
		}
		invalidate() {}
	}
	const cell = new Tall();
	cells.registerCell(Tall.prototype, {
		kind: "tall",
		actions: () => [{ id: "copy", label: "copy", run: async () => "Copied!" }],
	});
	actionsState.closeMenu?.();
	root.clear();
	root.addChild(cell);
	// The cell starts four rows above the viewport, which begins at screen row 0.
	const box = { component: root, rect: { x: 0, y: -4, width: WIDTH, height: 10 }, clip: { x: 0, y: 0, width: WIDTH, height: 10 }, children: [] };
	screen.currentLayout = { root: box };
	root.render(WIDTH);
	assert.ok(rightPress(5, 2), "the press on a visible row of the cell is handled");
	assert.equal(menuPlacement().row, 3, "the menu opens under the pointer, not at the cell's top");
	assert.ok(menuPlacement(), "the pressed row is in view");
	box.rect.y = -3;
	assert.equal(menuPlacement().row, 4, "the menu follows the cell as it scrolls");
	box.rect.y = 0;
	assert.equal(menuPlacement().row, 7, "and keeps following while the cell moves down");
	box.rect.y = 12;
	assert.equal(menuPlacement(), false, "scrolled past the pointer's row, the menu hides");
	await settle();
	await settle();
	assert.equal(actionsState.closeMenu, undefined, "and closes");
	assert.equal(openMenuCount(), 0, "the menu float closed");
	screen.currentLayout = undefined;
	root.clear();
});

// The native set, registered for its own keys, at the end so nothing above sees its layers.
const { registerDefaults } = await jiti.import(new URL("../src/defaults/index.ts", import.meta.url).pathname);
const disposeDefaults = registerDefaults();
test("enter toggles the cursor cell; inside a cell it toggles the row, and shift+enter the cell", () => {
	const layer = registry().layers.get("neo-pi.defaults");
	assert.equal(layer?.bindings?.["session:normal"].enter, "cell.toggle");
	assert.equal(layer?.bindings?.["session.message:normal"].enter, "cell.toggle", "the caret's own enter, on its row");
	assert.equal(layer?.bindings?.["session.message:normal"]["shift+enter"], "cell.toggleWhole", "the whole cell, from any row");
	assert.equal(layer?.bindings?.["session.message:normal"].Z, "cell.toggleWhole", "the fallback for a terminal without the kitty keyboard protocol");
	assert.equal(layer?.bindings?.["session:normal"].o, undefined, "the plain key is untouched: ctrl+o still expands every cell");
	disposeDefaults();
});

// A key path through the real host: a reply with a table and a code block, the cursor on the
// table, the caret moved down into the code block, and `.` pressed there.
await checkAsync("`.` in a message opens the cell under the caret, anchored at that cell", async () => {
	needsConsumers();
	const savedDir = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = mkdtempSync(join(tmpdir(), "neo-pi-actions-"));
	try {
		const terminal = { columns: WIDTH, rows: 24, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
		const view = new tui.TuiAltScreen(terminal, false, undefined, { scrollToEndIndicator: () => " v " });
		view.altScreenActive = true;
		const chat = new tui.Container();
		const doc = new tui.Container();
		doc.addChild(chat);
		const transcript = new tui.ScrollView(doc, { primary: true, follow: "end" });
		const editor = new agent.CustomEditor(view, { borderColor: (s) => s, selectList: {} }, { matches: () => false });
		const layoutRoot = new tui.VStack([
			{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
			{ component: editor, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
		]);
		view.setLayoutRoot(layoutRoot);
		view.setFocus(editor);
		const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);
		const tuiProxy = createInteractiveTuiReference(() => view);
		let listener;
		const ctx = {
			mode: "tui",
			hasUI: true,
			cwd: process.cwd(),
			isProjectTrusted: () => true,
			ui: {
				...ui,
				setStatus() {},
				setWidget: (_key, value) => typeof value === "function" && value(tuiProxy, {}),
				editor: async () => {},
				onTerminalInput: (fn) => {
					listener = fn;
					return () => (listener = undefined);
				},
			},
		};
		const bootHandlers = new Map();
		const factory = await loadExtension("src/extension/index.ts");
		factory({
			on: (name, fn) => {
				bootHandlers.set(name, [...(bootHandlers.get(name) ?? []), fn]);
				return () => {};
			},
			registerCommand() {},
			registerEntryRenderer() {},
			appendEntry() {},
		});
		for (const handler of bootHandlers.get("session_start") ?? []) await handler({}, ctx);
		const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
		const modes = api.getModes();
		const frame = () => {
			view.doRender();
			return view.previousScreen;
		};
		const press = (data) => {
			const result = listener(data);
			frame();
			return result;
		};

		const md = "Intro.\n\n| a | b |\n| --- | --- |\n| one | two |\n\n```js\nconst v0 = 0;\nconst v1 = 1;\n```";
		const message = assistant(md);
		chat.addChild(message);
		view.requestRender(true);
		frame();
		const blocks = replyBlocks(message);
		const table = blocks.find((block) => block.constructor.name === "TableBlock");
		const code = blocks.find((block) => block.constructor.name === "CodeBlock");
		assert.ok(table && code, "the reply holds a table block and a code block");

		const ran = [];
		const releasePick = cells.registerCellAction("code", "pickTest", () => ({
			label: "test",
			run: async () => (ran.push("test"), "Tested!"),
		}));
		modes.setPath([table], "session");
		press("l");
		assert.equal(modes.current().context, "session.message", "l enters the message");
		press("\x1b[F");
		actionsState.closeMenu?.();
		notes.length = 0;
		const previousWin = api.getCurrentWin();
		press(".");
		assert.equal(openMenuCount(), 1, "`.` opens one menu");
		const win = menuWin();
		assert.equal(api.getCurrentWin(), win, "the menu float is current");
		assert.equal(modes.current().context, "menu.cell", "the menu context is current");
		assert.equal(view.getFocusedComponent(), win.view, "pi-tui's focus is on the menu's overlay");
		const pos = menuEntry().config.layout(WIDTH, 24);
		assert.ok(pos, "the menu is placed");
		const [tabs, underline] = win.buf.component.render(pos.width).map(stripTerminalSequences);
		assert.match(underline, /─ code cell ─/, "the menu belongs to the code block under the caret");
		assert.match(tabs, /copy/);
		assert.match(tabs, /test/);
		assert.doesNotMatch(tabs, /markdown/, "the table's actions are not shown");
		const { layoutRootOf, locate } = await jiti.import(new URL("../src/host/locate.ts", import.meta.url).pathname);
		const at = locate(layoutRootOf(view), code);
		assert.ok(at, "the code block is laid out");
		assert.equal(pos.row, at.rect.y + contentRow(code) + 1, "anchored at the code block's first content row");
		assert.equal(windowApi.rectOf(win)?.height, 2, "the menu float drew two rows");

		// The menu's keys route through the menu.cell context.
		const activeChip = () => {
			const width = menuEntry().config.layout(WIDTH, 24).width;
			const raw = win.buf.component.render(width)[0];
			const atActive = raw.indexOf(ACTIVE);
			return stripTerminalSequences(raw.slice(atActive)).trim().split(/\s+/)[0];
		};
		assert.equal(activeChip(), "test", "the first action starts selected");
		press("j");
		assert.equal(activeChip(), "copy", "j moves to the next action");
		press("k");
		assert.equal(activeChip(), "test", "k moves back");
		press("\x1b[C");
		assert.equal(activeChip(), "copy", "right moves to the next action");
		press("\x1b[D");
		assert.equal(activeChip(), "test", "left moves back");
		press("\x1b[B");
		assert.equal(activeChip(), "copy", "down moves to the next action");
		press("\x1b[A");
		assert.equal(activeChip(), "test", "up moves back");
		press("\t");
		assert.equal(activeChip(), "copy", "tab moves to the next action");
		press("\t");
		assert.equal(activeChip(), "test", "tab wraps at the end");
		press("\r");
		await settle();
		await settle();
		assert.deepEqual(ran, ["test"], "enter runs the selected action");
		assert.equal(openMenuCount(), 0, "the menu float closed");
		assert.equal(api.getCurrentWin(), previousWin, "closing the menu returns to the previous window");

		// Out of the message by another path than `h`: the prompt, then back to the session. `.`
		// then follows the session cursor, not a caret left behind.
		modes.setPath([table], "session");
		press("i");
		assert.equal(modes.current().context, "input", "i hands the prompt over");
		press("\x1b");
		modes.focus("session", "normal");
		modes.setPath([table], "session");
		frame();
		assert.equal(modes.current().context, "session", "back in the session");
		press(".");
		assert.equal(openMenuCount(), 1, "`.` opens one menu in the session");
		const sessionWin = menuWin();
		const sessionPos = menuEntry().config.layout(WIDTH, 24);
		assert.ok(sessionPos, "the session menu is placed");
		const [, sessionUnderline] = sessionWin.buf.component.render(sessionPos.width).map(stripTerminalSequences);
		assert.doesNotMatch(sessionUnderline, /─ code cell ─/, "a caret left in the message chose the cell");
		press("\x1b");
		await settle();
		await settle();
		assert.equal(actionsState.closeMenu, undefined, "escape closed the menu");
		assert.equal(openMenuCount(), 0, "the menu float closed");
		assert.deepEqual(ran, ["test"], "escape ran no action");
		press(".");
		assert.equal(openMenuCount(), 1, "`.` opens the menu again");
		press("q");
		await settle();
		await settle();
		assert.equal(actionsState.closeMenu, undefined, "q closed the menu");
		assert.equal(openMenuCount(), 0, "the menu float closed");
		assert.deepEqual(ran, ["test"], "q ran no action");
		press(".");
		assert.equal(openMenuCount(), 1, "`.` opens the menu again");
		press("\x17");
		press("c");
		await settle();
		await settle();
		assert.equal(actionsState.closeMenu, undefined, "ctrl+w c closed the menu");
		assert.equal(openMenuCount(), 0, "the menu float closed");
		assert.equal(api.getCurrentWin(), previousWin, "ctrl+w c restored the previous window");
		assert.deepEqual(ran, ["test"], "ctrl+w c ran no action");
		releasePick();

		for (const handler of bootHandlers.get("session_shutdown") ?? []) await handler({ reason: "quit" }, ctx);
	} finally {
		if (savedDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = savedDir;
	}
});

finish("neo-pi actions");
