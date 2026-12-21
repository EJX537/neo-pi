/**
 * neo-pi's user-cell renderer: an extension supplies the rows a user message draws, neo-pi owns the
 * one patch on pi's `UserMessageComponent.render`, and its own layers stay above it. With no
 * renderer registered, pi draws user messages as it does without neo-pi. A renderer declares the
 * content columns through `neo-pi/copy`, and a copy leaves its frame out.
 *
 * Run: npm run test:neo-pi
 */
import assert from "node:assert/strict";
import { createReporter, jiti, PI, TUI_ENTRY } from "./harness.mjs";

const tui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.theme;
themeModule.setThemeInstance?.(theme);
const { stripTerminalSequences, visibleWidth } = tui;
const { check, finish } = createReporter();

const WIDTH = 40;
/** Columns a renderer in these tests draws before the message: a bar and one space. */
const FRAME = 2;
/** The column the message's text starts in: the frame, then the padding pi's Markdown draws. */
const CONTENT = FRAME + 1;
/** The column a two-sided frame puts its closing bar in. */
const RIGHT = WIDTH - 1;

const load = (path) => jiti.import(new URL(path, import.meta.url).pathname);
const piPatch = await load("../src/patch/index.ts");
const user = await load("../src/user/index.ts");
const { SELECTION_COLUMNS } = await load("../src/copy/protocol/index.ts");

// pi fires every handler it keeps for an event, in the order they were added.
const handlers = new Map();
const fakePi = {
	on: (name, handler) => {
		handlers.set(name, [...(handlers.get(name) ?? []), handler]);
		return () => handlers.set(name, (handlers.get(name) ?? []).filter((each) => each !== handler));
	},
	registerEntryRenderer: () => {},
	appendEntry: () => {},
};
const fire = async (name, context) => {
	for (const handler of handlers.get(name) ?? []) await handler({}, context);
};
const ui = { theme, notify: () => {}, custom: () => new Promise(() => {}) };

// The actions layer, the copy pipeline, and the layer under test: the order neo-pi installs them.
const { installActions } = await load("../src/actions/index.ts");
const { installCopy } = await load("../src/copy/index.ts");
const { publish } = await load("../src/host/surfaces.ts");
installCopy();
installActions(fakePi);
user.installUserCell(fakePi);
await fire("session_start", { hasUI: true, ui });

/** A message's rows, without styles and without the padding the background adds. */
const rows = (component, width = WIDTH) => component.render(width).map((line) => stripTerminalSequences(line).trimEnd());
/** What pi itself draws for the message: its own `render`, without any layer. */
const piRows = (component, width = WIDTH) => piPatch.original(piPatch.userMessageRender).call(component, width).map((line) => stripTerminalSequences(line).trimEnd());
/** The message's Markdown, rendered narrow enough to leave room for the frame. */
const body = (cell, width, margin) => {
	const markdown = cell.children.find((child) => child instanceof tui.Markdown);
	const lines = markdown ? markdown.render(Math.max(1, width - margin)) : [];
	return lines.length > 0 ? lines : [""];
};

/** A renderer that draws the message behind a bar and one space. */
const barred = (cell, width, uiTheme) => ({
	rows: body(cell, width, FRAME).map((line) => uiTheme.fg("accent", "▍") + " " + line),
});

/** A renderer that draws a bar on both sides, and declares its columns when `declare` is set. */
const sided = (declare) => (cell, width, uiTheme) => {
	const lines = body(cell, width, FRAME * 2 + 1).map((line) => {
		const pad = Math.max(0, width - FRAME - visibleWidth(stripTerminalSequences(line)) - 1);
		return uiTheme.fg("accent", "▍") + " " + line + " ".repeat(pad) + uiTheme.fg("accent", "▍");
	});
	if (!declare) return { rows: lines };
	return { rows: lines, columns: () => ({ first: CONTENT, end: RIGHT }) };
};

const message = new agent.UserMessageComponent("plain message");

check("with no renderer, pi draws the message as it does without neo-pi", () => {
	assert.deepEqual(rows(message), piRows(message));
});

check("a registered renderer draws the rows, and is handed the message, the width and the theme", () => {
	const seen = [];
	const release = user.registerUserCellRenderer((cell, width, uiTheme) => {
		seen.push({ cell, width, theme: uiTheme });
		return barred(cell, width, uiTheme);
	});
	const drawn = rows(message);
	assert.equal(seen.length, 1);
	assert.equal(seen[0].cell, message, "the renderer receives the message, not only its text");
	assert.equal(seen[0].width, WIDTH);
	assert.equal(seen[0].theme, theme, "the theme the session started with");
	assert.ok(drawn.length > 0, "the renderer drew rows");
	for (const line of drawn) {
		assert.ok(line.startsWith("▍"), `the frame leads every row: ${JSON.stringify(line)}`);
		assert.ok(visibleWidth(line) <= WIDTH, `the row fits the width: ${JSON.stringify(line)}`);
	}
	assert.ok(drawn.some((line) => line.includes("plain message")), JSON.stringify(drawn));
	release();
	assert.deepEqual(rows(message), piRows(message), "the disposer puts pi's drawing back");
});

check("the disposer takes off the frame's columns too", () => {
	const release = user.registerUserCellRenderer(sided(true));
	rows(message);
	assert.ok(Object.getOwnPropertySymbols(message).includes(SELECTION_COLUMNS), "the frame's columns sit on the message");
	release();
	assert.deepEqual(rows(message), piRows(message));
	assert.ok(!Object.getOwnPropertySymbols(message).includes(SELECTION_COLUMNS), "and the next frame takes them off again");
});

check("registering again replaces the renderer, and the old disposer removes nothing", () => {
	const first = user.registerUserCellRenderer((cell, width) => barred(cell, width, theme));
	const second = user.registerUserCellRenderer(() => ({ rows: ["replacement"] }));
	assert.deepEqual(rows(message), ["replacement"]);
	first();
	assert.deepEqual(rows(message), ["replacement"], "the replaced registration's disposer removes nothing");
	second();
	assert.deepEqual(rows(message), piRows(message));
});

check("a renderer that returns nothing for a message leaves that message to pi", () => {
	const release = user.registerUserCellRenderer((cell) => (cell === message ? undefined : { rows: ["other"] }));
	assert.deepEqual(rows(message), piRows(message));
	const other = new agent.UserMessageComponent("another message");
	assert.deepEqual(rows(other), ["other"]);
	release();
});

check("a throwing renderer is dropped, and pi's drawing takes over", () => {
	const warns = [];
	const warn = console.warn;
	console.warn = (...args) => warns.push(args.join(" "));
	try {
		user.registerUserCellRenderer(() => {
			throw new Error("broken frame");
		});
		assert.deepEqual(rows(message), piRows(message));
	} finally {
		console.warn = warn;
	}
	assert.ok(warns.some((line) => line.includes("broken frame")), warns.join("\n"));
});

check("the actions layer draws nothing over a registered renderer", () => {
	const release = user.registerUserCellRenderer(sided(false));
	publish({
		position: { context: "session", mode: "normal" },
		contextLabel: "session",
		modeLabel: "NORMAL",
		modeColor: "accent",
		pending: undefined,
		target: message,
	});
	const drawn = rows(message);
	assert.ok(!drawn.some((line) => line.includes("⋯")), "no chip is drawn: " + JSON.stringify(drawn));
	assert.ok(drawn[0].startsWith("▍ "), "the renderer's frame is still drawn");
	assert.deepEqual(piPatch.owners(piPatch.userMessageRender), ["neo-pi.user-cell"], "the user-cell layer is the only render layer");
	release();
});

// ── the copy, through the same pipeline pi's drag and `y` use ────────────────

/** A stand-in for pi's fullscreen selection around `document`'s rows. */
function stand(document, lines) {
	const scrollView = {};
	const screen = Object.create(tui.TuiAltScreen.prototype);
	Object.assign(screen, {
		currentLayout: { root: { component: {}, children: [{ component: {}, scrollView, scrollContentLines: lines, children: [{ component: document, children: [] }] }] } },
		previousScreen: [],
	});
	const select = (from, to) => {
		screen.selectionAnchor = { ...from, scrollView };
		screen.selectionFocus = { ...to, scrollView, boundary: true };
		return screen.getActiveSelectionText();
	};
	return { screen, scrollView, lines, select };
}

/** Render `message` inside a transcript and copy whatever it drew. */
const framed = () => {
	const document = new tui.Container();
	document.addChild(message);
	const lines = document.render(WIDTH);
	return stand(document, lines);
};

check("a frame without declared columns copies as drawn, closing bar and all", () => {
	// The cursor leaves no actions overlay on the rows this copy reads.
	publish({ position: { context: "session", mode: "normal" }, contextLabel: "session", modeLabel: "NORMAL", modeColor: "accent", pending: undefined, target: undefined });
	user.registerUserCellRenderer(sided(false));
	const view = framed();
	const text = view.select({ row: 0, col: 0 }, { row: view.lines.length - 1, col: WIDTH - 1 });
	assert.ok(text?.endsWith("▍"), `the rows copy as drawn: ${JSON.stringify(text)}`);
});

check("copying uses the declared columns, so the frame stays out of it", () => {
	user.registerUserCellRenderer(sided(true));
	const view = framed();
	view.select({ row: 0, col: 0 }, { row: 0, col: WIDTH - 1 });
	const columns = view.screen.getSelectionColumns(view.lines[0], 0, view.screen.getSelectionBounds());
	assert.deepEqual({ first: columns.start, end: columns.end }, { first: CONTENT, end: RIGHT }, "the declaration answers for the row");
	const text = view.select({ row: 0, col: 0 }, { row: view.lines.length - 1, col: WIDTH - 1 });
	assert.equal(text, "plain message");
});

check("with no renderer the copy takes pi's own columns", () => {
	const release = user.registerUserCellRenderer(sided(true));
	release();
	const view = framed();
	const text = view.select({ row: 0, col: 0 }, { row: view.lines.length - 1, col: WIDTH - 1 });
	assert.ok(!text?.includes("▍"), `pi's drawing, copied as drawn: ${JSON.stringify(text)}`);
});

finish("neo-pi user cell");
