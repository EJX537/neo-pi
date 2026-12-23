/**
 * neo-pi focus: real pi transcript components under pi-tui's real fullscreen renderer. Covers
 * cell navigation, scrolling to the focus, the highlight on the painted frame, providers that
 * add or override focusables, and the region highlight (off by default).
 */
import assert from "node:assert/strict";
import {  mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createReporter, jiti, loadExtension, PI, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/neo-pi-focus-`);
const { check: test, checkAsync, finish } = createReporter();
const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
const mountApi = await jiti.import(new URL("../src/windows/mount.ts", import.meta.url).pathname);

const COLUMNS = 40;
const ROWS = 12;
const terminal = {
	columns: COLUMNS,
	rows: ROWS,
	out: [],
	write(data) {
		this.out.push(data);
	},
	start() {},
	stop() {},
	hideCursor() {},
	showCursor() {},
};
// pi passes this option; its default label names ctrl+end.
const tui = new piTui.TuiAltScreen(terminal, false, undefined, { scrollToEndIndicator: () => " ↓ Jump to latest message · Ctrl+End " });
tui.altScreenActive = true;

const chat = new piTui.Container();
const cells = [];
for (let i = 0; i < 6; i++) {
	const cell = new agent.UserMessageComponent(`message ${i}\nsecond line ${i}`);
	cells.push(cell);
	chat.addChild(cell);
	chat.addChild(new piTui.Spacer(1));
}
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
const frame = () => {
	tui.doRender();
	return tui.previousScreen;
};
frame();

// pi hands extensions a proxy of its renderer, never the renderer itself (interactive-mode.js).
const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);
const tuiProxy = createInteractiveTuiReference(() => tui);

let listener;
const notes = [];
const ctx = {
	mode: "tui",
	hasUI: true,
	ui: {
		theme,
		setStatus() {},
		setWidget: (_k, v) => typeof v === "function" && v(tuiProxy, {}),
		notify: (m) => notes.push(m),
		editor: async () => {},
		onTerminalInput: (fn) => {
			listener = fn;
			return () => (listener = undefined);
		},
	},
};
const handlers = new Map();
const factory = await loadExtension("src/extension/index.ts");
/** pi's stand-in: `on` gives back the removal pi gives back, so a teardown can call it. */
factory({
	on: (n, fn) => {
		handlers.set(n, fn);
		return () => {
			if (handlers.get(n) === fn) handlers.delete(n);
		};
	},
	registerCommand() {},
	registerEntryRenderer() {},
	appendEntry() {},
});
await handlers.get("session_start")({}, ctx);
const modes = api.getModes();
const press = (data) => {
	const r = listener(data);
	frame();
	return r;
};

const { focusTints } = await jiti.import(new URL("../src/host/focus.ts", import.meta.url).pathname);
const tints = focusTints(theme, undefined);
const { selectedText } = await jiti.import(new URL("../src/defaults/prompt-visual.ts", import.meta.url).pathname);
const selectedOf = (e) => () => selectedText(e);
// User messages sit on userMessageBg, so the focus shows as that background with its hue shifted.
const selected = tints.focus.ansi(theme.colors.userMessageBg);
/** Screen rows that carry the focus tint. */
const tinted = (bg = selected) => frame().flatMap((line, row) => (line.includes(bg) ? [row] : []));
const rowsOf = (cell) => {
	const span = modes.contentSpan(cell);
	const top = modes.viewport().top;
	return Array.from({ length: span.height }, (_, i) => span.top - top + i).filter((r) => r >= 0);
};

test("the session always has a cell cursor: the cell at the bottom of the view, tinted", () => {
	assert.deepEqual(notes, []);
	assert.deepEqual(modes.current(), { context: "session", mode: "normal" });
	frame();
	assert.equal(modes.target(), cells[5], "no key needed: the cursor is there from the start");
	const rows = tinted();
	assert.ok(rows.length > 0, "the cursor's cell is tinted");
	assert.deepEqual(rows, rowsOf(cells[5]).filter((r) => r < tui.getPrimaryScrollView().viewportHeight));
});

test("k and j move the cursor between cells; the view scrolls to keep it visible", () => {
	for (let i = 0; i < 5; i++) press("k");
	assert.equal(modes.target(), cells[0]);
	assert.equal(modes.viewport().top, 0, "scrolled to the top cell");
	assert.ok(tinted().includes(rowsOf(cells[0])[0]));
	press("k");
	assert.equal(modes.target(), cells[0], "stops at the first cell");
	press("j");
	assert.equal(modes.target(), cells[1]);
	press("G");
	press("G");
	assert.equal(modes.target(), cells[5]);
	const view = modes.viewport();
	const span = modes.contentSpan(cells[5]);
	assert.ok(span.top >= view.top && span.top + span.height <= view.top + view.height, "last cell in view");
	press("g");
	press("g");
	assert.equal(modes.target(), cells[0]);
});

test("arrow keys move like j/k; home/end like gg/GG", () => {
	press("\x1b[B");
	assert.equal(modes.target(), cells[1]);
	press("\x1b[A");
	assert.equal(modes.target(), cells[0]);
	press("\x1b[F"); // end
	assert.equal(modes.target(), cells[5]);
	press("\x1b[H"); // home
	assert.equal(modes.target(), cells[0]);
});

test("ctrl+e / ctrl+y scroll the view without moving the cursor", () => {
	press("\x1b[F");
	press("g");
	press("g");
	const top = modes.viewport().top;
	press("\x05"); // ctrl+e
	assert.equal(modes.viewport().top, top + 1);
	assert.equal(modes.target(), cells[0], "the cursor stays");
	press("\x19"); // ctrl+y
	assert.equal(modes.viewport().top, top);
});

test("the tint covers the cell's rows only, and keeps its text", () => {
	const screen = frame();
	const text = rowsOf(cells[0]).map((row) => piTui.stripTerminalSequences(screen[row])).join("\n");
	assert.match(text, /message 0/);
	assert.match(text, /second line 0/);
	assert.deepEqual(tinted(), rowsOf(cells[0]), "exactly the cell's rows");
	assert.ok(!tinted().includes(rowsOf(cells[1])[0]), "the next cell is not tinted");
});

test("the tint blends each background toward the link colour, keeps its lightness close, and skips margins", () => {
	const { colorToOklch, rgbColor } = piTui;
	const bgOf = (sgr) => {
		const m = /48;2;(\d+);(\d+);(\d+)/.exec(sgr);
		return colorToOklch(rgbColor(+m[1], +m[2], +m[3]));
	};
	const before = colorToOklch(theme.colors.userMessageBg);
	const after = bgOf(selected);
	const link = colorToOklch(theme.colors.mdLink);
	assert.ok(Math.abs(after.l - before.l) <= 0.08, `lightness stays close: ${before.l} -> ${after.l}`);
	const toward = (h) => Math.abs(((link.h - h + 540) % 360) - 180);
	assert.ok(toward(after.h) < toward(before.h), `the hue moves toward the link colour: ${before.h} -> ${after.h} (link ${link.h})`);
	assert.ok(after.c > before.c, "and takes a little of its colour");
	assert.notEqual(tints.focus.ansi(theme.colors.toolErrorBg), tints.focus.ansi(theme.colors.toolSuccessBg), "distinct backgrounds stay distinct");

	// A cell with a blank margin row above and below its box: only the box is tinted.
	const boxed = {
		render: (w) => [" ".repeat(w), theme.bg("toolSuccessBg", " ok".padEnd(w)), theme.bg("toolSuccessBg", " done".padEnd(w)), " ".repeat(w)],
		invalidate() {},
	};
	const offProvider = api.registerFocusProvider({
		id: "test.boxed",
		priority: 50,
		children: (parent, context) => (context === "session" && parent === undefined ? [...cells, boxed] : undefined),
	});
	chat.addChild(boxed);
	tui.requestRender(true);
	frame();
	modes.setPath([boxed]);
	const rows = rowsOf(boxed);
	const screen = frame();
	const shifted = tints.focus.ansi(theme.colors.toolSuccessBg);
	assert.ok(!screen[rows[0]].includes("\x1b[48;"), "the top margin keeps no tint");
	assert.ok(screen[rows[1]].includes(shifted) && screen[rows[2]].includes(shifted), "the box takes the blended box colour");
	assert.ok(!screen[rows[3]].includes("\x1b[48;"), "the bottom margin keeps no tint");
	chat.removeChild(boxed);
	offProvider();
	tui.requestRender(true);
	frame();
	modes.setPath([cells[0]]);
});

test("the cursor is kept across a trip to the prompt; no tint while the prompt has focus", () => {
	press("j");
	press("i");
	assert.equal(modes.current().context, "input");
	assert.deepEqual(tinted(), [], "no cell tint in the prompt");
	press("\x1b");
	assert.equal(modes.current().context, "session");
	assert.equal(modes.target(), cells[1], "back on the same cell");
});

test("a higher-priority provider overrides the native top level", () => {
	const off = api.registerFocusProvider({
		id: "test.only-even",
		priority: 50,
		children: (parent, context) => (context === "session" && parent === undefined ? cells.filter((_, i) => i % 2 === 0) : undefined),
	});
	try {
		assert.deepEqual(modes.focusables(), [cells[0], cells[2], cells[4]]);
		assert.ok([cells[0], cells[2], cells[4]].includes(modes.target()), "the cursor leaves the odd cell for a focusable one");
	} finally {
		off();
	}
});

test("a throwing provider is skipped and reported once; keys keep working", () => {
	const off = api.registerFocusProvider({ id: "test.broken", priority: 90, children: () => { throw new Error("broken"); } });
	press("G");
	press("G");
	press("k");
	assert.equal(modes.target(), cells[4]);
	assert.deepEqual(notes.filter((n) => n.includes("broken")), ['neo-pi: focus provider "test.broken" threw: broken']);
	off();
	notes.length = 0;
});

test("when the cursor's cell goes away, the cursor moves to a cell in view", () => {
	modes.setPath([cells[2]]);
	chat.removeChild(cells[2]);
	tui.requestRender(true);
	frame();
	const target = modes.target();
	assert.ok(target && target !== cells[2] && cells.includes(target), "the cursor is back on a cell");
	const span = modes.contentSpan(target);
	const view = modes.viewport();
	assert.ok(span.top < view.top + view.height && span.top + span.height > view.top, "a cell in view");
	chat.children.splice(4, 0, cells[2]);
	tui.requestRender(true);
	frame();
});

test("a forced redraw keeps the cursor until its frame is drawn", () => {
	modes.setPath([cells[1]]);
	tui.requestRender(true); // drops pi's layout until the next frame
	const before = modes.path();
	frame();
	assert.deepEqual(before, [cells[1]]);
	assert.deepEqual(modes.path(), [cells[1]]);
});

test("moving to the last cell while the view follows the end keeps it following", () => {
	modes.setPath([cells[0]]);
	tui.getPrimaryScrollView().scrollToEnd();
	frame();
	assert.equal(tui.getPrimaryScrollView().isFollowingEnd, true);
	press("G");
	press("G");
	assert.equal(modes.target(), cells[5]);
	assert.equal(tui.getPrimaryScrollView().isFollowingEnd, true, "pi keeps scrolling a streaming reply");
});

test("setPath rejects elements that are not focusable at their level", () => {
	assert.throws(() => modes.setPath([{}]), /not focusable/);
});

test("region highlight is off by default and tints the transcript when on", () => {
	const region = tints.region.ansi(undefined); // rows with no background of their own
	assert.equal(modes.current().context, "session");
	assert.ok(tinted(region).length < tui.getPrimaryScrollView().viewportHeight - 1, "off: only the cursor's cell may share the colour");
	modes.highlightRegions(true);
	try {
		// The cursor's cell blends again on top, so its rows carry the focus colour instead.
		const covered = new Set([...tinted(region), ...frame().flatMap((line, row) => (/\x1b\[48;2;/.test(line) ? [row] : []))]);
		assert.ok(tinted(region).length > 0, "on: rows outside the cursor's cell take the region tint");
		assert.ok(covered.size >= tui.getPrimaryScrollView().viewportHeight - 1, "on: the whole view is tinted");
	} finally {
		modes.highlightRegions(false);
	}
});

test("pi's jump-to-latest pill names modal keys, and moving to the last cell clears it", () => {
	press("g");
	press("g");
	assert.equal(tui.getPrimaryScrollView().isFollowingEnd, false);
	const pill = piTui.stripTerminalSequences(tui.scrollToEndIndicator());
	assert.match(pill, /Jump to latest message · G G \/ end/);
	assert.doesNotMatch(pill, /Ctrl/i);
	press("G");
	press("G");
	assert.equal(tui.getPrimaryScrollView().isFollowingEnd, true, "the last cell scrolls to the very end");
	assert.ok(!frame().some((line) => piTui.stripTerminalSequences(line).includes("Jump to latest")), "the pill is gone");
});

test("G G pins the view to the end when the last cell is taller than the view (a reply streaming in)", () => {
	const view = tui.getPrimaryScrollView();
	const tall = new agent.UserMessageComponent(Array.from({ length: view.viewportHeight * 2 }, (_, i) => `row ${i}`).join("\n"));
	chat.addChild(tall);
	tui.requestRender(true);
	frame();
	try {
		press("g");
		press("g");
		assert.equal(view.isFollowingEnd, false);
		press("G");
		press("G");
		assert.equal(modes.target(), tall);
		assert.equal(view.isFollowingEnd, true, "the view follows the end, not the cell's top");
	} finally {
		chat.removeChild(tall);
		tui.requestRender(true);
		frame();
	}
});

test("a cursor on the last cell follows new cells while the view follows the end", () => {
	const view = tui.getPrimaryScrollView();
	const added = [];
	const add = (rows = 2) => {
		const cell = new agent.UserMessageComponent(Array.from({ length: rows }, (_, i) => `new ${added.length} row ${i}`).join("\n"));
		added.push(cell);
		chat.addChild(cell);
		tui.requestRender();
		frame();
		return cell;
	};
	try {
		press("G");
		press("G");
		{
			const cell = add();
			assert.equal(modes.target(), cell, "after G G");
		}

		// A tall last cell unpins the view; j on it pins it again.
		const tall = add(view.viewportHeight * 2);
		assert.equal(modes.target(), tall);
		view.scrollTo(view.scrollTop - 3, { disableFollow: true });
		frame();
		assert.equal(view.isFollowingEnd, false);
		press("j");
		assert.equal(view.isFollowingEnd, true, "j on the last cell pins the view");
		{
			const cell = add();
			assert.equal(modes.target(), cell, "after j on the last cell");
		}

		press("i");
		const whileTyping = add();
		press("\x1b");
		assert.equal(modes.current().context, "session");
		assert.equal(modes.target(), whileTyping, "back from insert");

		// Away from the end, the cursor stays where it is.
		press("k");
		const before = modes.target();
		add();
		assert.equal(modes.target(), before, "a cursor above the last cell stays");
	} finally {
		for (const cell of added) chat.removeChild(cell);
		tui.requestRender(true);
		frame();
	}
});

test("a trailing status line (the notice after /reload) is a cell too", () => {
	const notice = new piTui.Text("Reloaded keybindings, extensions, skills, prompts, themes, and context files", 1, 0);
	chat.addChild(notice);
	tui.requestRender(true);
	frame();
	press("G");
	press("G");
	assert.equal(modes.target(), notice);
	assert.ok(!modes.focusables().some((c) => c instanceof piTui.Spacer), "spacers never take focus");
	chat.removeChild(notice);
	tui.requestRender(true);
	frame();
});

test("a consumed key that asks for a content frame gets pi's immediate render, as a key the editor takes does", () => {
	const calls = [];
	tui.requestImmediateRender = () => calls.push("immediate");
	try {
		press("G");
		press("G");
		calls.length = 0;
		// Standing in for pi's throttle: the frame a binding requests is still pending when the listener returns.
		tui.renderRequested = false;
		assert.deepEqual(listener("k"), { consume: true });
		assert.ok(tui.renderRequested && tui.contentChanged, "k asked for a content frame");
		assert.deepEqual(calls, ["immediate"], "the pending frame was promoted");

		calls.length = 0;
		tui.renderRequested = false;
		tui.contentChanged = false;
		assert.deepEqual(listener("\x05"), { consume: true }, "ctrl+e scrolls the view");
		assert.deepEqual(calls, [], "a key that asked for no content frame renders nothing more");
	} finally {
		delete tui.requestImmediateRender;
		tui.renderRequested = false;
		frame();
	}
});

// pi ≥1.11 puts this unexported Box above a live-compacted chat; older pi has no such file.
const compactedNotice = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/components/compacted-history-notice.js`).catch(() => undefined);
test("pi's compacted-history notice is one cell, not one per text row", () => {
	if (!compactedNotice) return;
	const notice = new compactedNotice.CompactedHistoryNoticeComponent(48000);
	chat.addChild(notice);
	tui.requestRender(true);
	frame();
	const listed = modes.focusables();
	assert.ok(listed.includes(notice), "the notice is a cell");
	assert.ok(!listed.some((c) => c !== notice && notice.children.includes(c)), "its rows are not cells of their own");
	chat.removeChild(notice);
	tui.requestRender(true);
	frame();
});

test("V selects cells: it anchors at the cursor, j/k extend the range, every cell in it is tinted", () => {
	modes.setPath([cells[1]]);
	press("V");
	assert.deepEqual(modes.current(), { context: "session", mode: "visualCells" });
	press("j");
	press("j");
	assert.deepEqual(modes.selection(), [cells[1], cells[2], cells[3]]);
	const rows = new Set(tinted());
	for (const cell of [cells[1], cells[2], cells[3]]) {
		for (const row of rowsOf(cell)) if (row < tui.getPrimaryScrollView().viewportHeight) assert.ok(rows.has(row), `row ${row} of the range is tinted`);
	}
	press("k");
	press("k");
	press("k");
	assert.deepEqual(modes.selection(), [cells[0], cells[1]], "the range flips above the anchor");
	assert.match(modes.textOf(cells[0]), /message 0\nsecond line 0/);
	press("\x1b");
	assert.equal(modes.current().mode, "normal");
	assert.deepEqual(modes.selection(), [cells[0]], "leaving visual drops the range; the cursor stays");
});

test("l enters the message: a caret drawn by pi's selection; motions stay inside the message", () => {
	modes.setPath([cells[1]]);
	press("l");
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" });
	assert.equal(tui.getActiveSelectionText(), "m", "the caret is one character, on the cell's first text");
	press("w");
	assert.equal(tui.getActiveSelectionText(), "1", "w goes to the next word start");
	press("j");
	press("0");
	assert.equal(tui.getActiveSelectionText(), "s", "0 goes to the line's first text, past the padding");
	press("j");
	assert.equal(tui.getActiveSelectionText(), "s", "j stops on the message's last text row");
	press("$");
	assert.equal(tui.getActiveSelectionText(), "1");
	press("\x1b");
	assert.deepEqual(modes.current(), { context: "session", mode: "normal" });
	assert.equal(tui.selectionAnchor, undefined, "leaving clears pi's selection");
	assert.equal(modes.target(), cells[1], "back on the cell under the caret");
	press("l");
	assert.equal(tui.getActiveSelectionText(), "1", "the caret is remembered for the next visit");
	press("\x1b");
});

test("the terminal's cursor follows the caret in a message", () => {
	const cursor = () => {
		terminal.out.length = 0;
		frame();
		const output = terminal.out.join("");
		assert.ok(!output.includes(piTui.CURSOR_MARKER), "the marker does not reach the terminal");
		const move = [...output.matchAll(/\x1b\[(\d+);(\d+)H/g)].at(-1);
		return { row: Number(move?.[1]) - 1, col: Number(move?.[2]) - 1, shown: output.includes("\x1b[?25h") };
	};
	const caret = (point, col = point.col) => ({ row: point.row - tui.getPrimaryScrollView().scrollTop, col, shown: true });
	const inverted = () => tui.previousScreen.some((line) => line.includes("\x1b[7m"));
	while (modes.current().context !== "session" || modes.current().mode !== "normal") press("\x1b");
	const wide = new agent.UserMessageComponent("wide \u4f60\u597d end");
	chat.addChild(wide);
	tui.requestRender(true);
	frame();
	try {
		modes.setPath([wide]);
		press("l");
		press("0");
		const first = tui.selectionAnchor.col;
		assert.deepEqual({ ...cursor(), shown: false }, { ...caret(tui.selectionAnchor), shown: false }, "placed while pi hides it");
		assert.ok(inverted(), "a hidden cursor leaves the caret to the selection");
		tui.setShowHardwareCursor(true);
		for (const key of ["l", "w", "$", "0"]) {
			press(key);
			assert.deepEqual(cursor(), caret(tui.selectionAnchor), `after ${key}`);
			assert.ok(!inverted(), "the terminal draws the caret, not the selection too");
		}
		press("w");
		press("v");
		press("l");
		assert.deepEqual(cursor(), caret(tui.selectionFocus, first + 7), "on the range's last character, not past it");
		assert.ok(inverted(), "a visual range is painted");
		press("o");
		assert.deepEqual(cursor(), caret(tui.selectionAnchor), "o puts it on the other end");
		press("\x1b");
		tui.getPrimaryScrollView().scrollTo(0, { disableFollow: true });
		assert.equal(cursor().shown, false, "hidden while the caret is out of view");
		press("\x1b");
		assert.equal(cursor().shown, false, "hidden on a cell");
	} finally {
		tui.setShowHardwareCursor(false);
		chat.removeChild(wide);
		tui.requestRender(true);
		frame();
	}
});

const { SELECTION_COLUMNS } = await jiti.import(new URL("../src/copy/protocol/index.ts", import.meta.url).pathname);

/** A cell shaped like a code block: a chrome row first, then content behind a four-column gutter. */
class GutterCell {
	render(width) {
		const gutter = "   ▏";
		return ["─".repeat(width), `${gutter}first text`, `${gutter}second text`, `${gutter}third text`];
	}
	invalidate() {}
	// Its own content columns: row 0 is chrome, the rest hold text from column 4. The copy layer
	// reads them, so the caret and the selection stay off the gutter.
	[SELECTION_COLUMNS](line) {
		return line === 0 ? { first: 0, end: 0 } : { first: 4, end: 40 };
	}
}

test("the caret stays on content: no padding, gutter or chrome row", () => {
	while (modes.current().context !== "session" || modes.current().mode !== "normal") press("\x1b");
	const cell = new GutterCell();
	chat.addChild(cell);
	tui.requestRender(true);
	frame();
	try {
		modes.setPath([cell]);
		press("l");
		const top = modes.contentSpan(cell).top;
		const at = () => ({ row: tui.selectionAnchor.row - top, col: tui.selectionAnchor.col });
		assert.deepEqual(at(), { row: 1, col: 4 }, "a first visit starts on the first content row, at its first content column");
		press("0");
		assert.equal(at().col, 4, "0 stops at the content's first column");
		press("h");
		assert.equal(at().col, 4, "h does not walk into the gutter");
		press("k");
		assert.deepEqual(at(), { row: 1, col: 4 }, "k skips the chrome row");
		press("\x1b");
	} finally {
		chat.removeChild(cell);
		tui.requestRender(true);
		frame();
	}
});

test("v in the message anchors at the caret; esc ends visual and keeps the caret", () => {
	while (modes.current().context !== "session" || modes.current().mode !== "normal") press("\x1b");
	modes.setPath([cells[1]]);
	press("l");
	press("g");
	press("g");
	press("w");
	press("v");
	assert.deepEqual(modes.current(), { context: "session.message", mode: "visual" });
	press("$");
	assert.equal(tui.getActiveSelectionText(), "1");
	press("j");
	// Content columns now come from neo-pi's own copy layer, so the message's padding is off the
	// first row as well: the highlight and what `y` copies agree.
	assert.equal(tui.getActiveSelectionText(), "1\nsecond li", "the range runs from the caret; j keeps the column");
	press("o");
	press("h");
	assert.match(tui.getActiveSelectionText(), /^ 1\n/, "o swaps the ends; the anchor end moves");
	press("\x1b");
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" });
	assert.equal(tui.selectionFocus.row, tui.selectionAnchor.row, "back to a one-character caret");
	assert.equal(tui.selectionFocus.col, tui.selectionAnchor.col + 1);
	press("\x1b");
	assert.equal(modes.current().context, "session");
});

test("v from the cells goes down to the caret and anchors there; V selects cells", () => {
	while (modes.current().context !== "session" || modes.current().mode !== "normal") press("\x1b");
	modes.setPath([cells[1]]);
	press("v");
	assert.deepEqual(modes.current(), { context: "session.message", mode: "visual" });
	press("V");
	assert.deepEqual(modes.current(), { context: "session", mode: "visualCells" });
	assert.equal(tui.selectionAnchor, undefined, "the text selection goes");
	assert.deepEqual(modes.selection(), [cells[1]]);
	press("\x1b");
});

test("an assistant message is its blocks: j/k step through thinking and text without entering it", () => {
	while (modes.current().context !== "session" || modes.current().mode !== "normal") press("\x1b");
	const reply = new agent.AssistantMessageComponent(
		{ role: "assistant", content: [{ type: "thinking", thinking: "pondering it" }, { type: "text", text: "the answer" }], stopReason: "stop" },
		false,
		agent.getMarkdownTheme(),
	);
	chat.addChild(reply);
	tui.requestRender(true);
	frame();
	try {
		press("G");
		press("G");
		const blocks = modes.focusables().slice(-2);
		assert.match(modes.textOf(blocks[0]), /pondering it/);
		assert.match(modes.textOf(blocks[1]), /the answer/);
		assert.equal(modes.target(), blocks[1]);
		press("k");
		assert.equal(modes.target(), blocks[0], "k moves to the thinking block");
		assert.ok(tinted(tints.focus.ansi(undefined)).length + tinted().length >= 0);
		press("l");
		press("G");
		press("G");
		assert.match(tui.getActiveSelectionText(), /^t/, "the caret moves across the blocks of its message");
		press("\x1b");
		assert.equal(modes.target(), blocks[1], "esc lands on the block under the caret");
	} finally {
		chat.removeChild(reply);
		tui.requestRender(true);
		frame();
	}
});

test("visual in the prompt: v from input:normal selects characters, drawn on the editor; d deletes them as one undo", () => {
	const sel = selectedOf(editor);
	editor.setText("hello brave world");
	modes.focus("input", "insert");
	// input:normal is off by default; turn it on the way neo-pi.ts would.
	const offMode = api.setLayer({ source: "t.normal-in-input", priority: 100, modes: { input: { normal: true } } });
	press("\x1b");
	assert.deepEqual(modes.current(), { context: "input", mode: "normal" });
	press("0");
	for (let i = 0; i < 6; i++) press("l");
	press("v");
	assert.equal(modes.current().mode, "visual");
	for (let i = 0; i < 4; i++) press("l");
	assert.equal(sel(), "brave", "both ends included, as in vim");
	const editorRows = () => frame().filter((line) => piTui.stripTerminalSequences(line).includes("hello"));
	const bg = theme.getBgAnsi("selectedBg");
	const marked = editorRows().join("\n");
	for (const ch of "brav") assert.ok(marked.includes(`${bg}${ch}`), `"${ch}" is drawn on the selection background`);
	assert.ok(!marked.includes(`${bg}h`) && !marked.includes(`${bg}w`), "text outside the range is not");
	press("d");
	assert.equal(editor.getText(), "hello  world");
	assert.equal(modes.current().mode, "normal");
	press("u");
	assert.equal(editor.getText(), "hello brave world", "one undo restores it");
	press("v");
	press("\x1b");
	assert.equal(modes.current().mode, "normal");
	assert.ok(!editorRows().join("\n").includes(theme.getBgAnsi("selectedBg")), "leaving visual removes the highlight");
	offMode();
	modes.focus("session");
	press("\r"); // back in a cell, as the next test expects
});

// Copies are captured here: the real clipboard is never touched.
const { clipboard } = await jiti.import(new URL("../src/defaults/visual.ts", import.meta.url).pathname);
const copies = [];
clipboard.write = async (text) => void copies.push(text);
const lastCopy = () => copies.at(-1);
const settle = () => new Promise((r) => setTimeout(r, 20));

await checkAsync("y copies in every visual mode: message text, session cells, prompt characters; c changes", async () => {
	while (modes.current().context !== "session") press("\x1b");
	// message text, on a mouse-cleared selection too
	modes.setPath([cells[1]]);
	press("l");
	press("g");
	press("g");
	press("v");
	press("j");
	tui.clearTextSelection(); // as a mouse click would
	press("y");
	await settle();
	assert.equal(lastCopy(), "message 1\ns", "the range is applied again before copying");
	assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" }, "y leaves visual, keeps the caret");
	press("\x1b");
	// cells
	press("V");
	press("j");
	press("y");
	await settle();
	assert.equal(lastCopy(), "message 1\nsecond line 1\n\nmessage 2\nsecond line 2");
	assert.equal(modes.current().mode, "normal", "y leaves visual cells");
	// prompt characters
	const offMode = api.setLayer({ source: "t.normal-in-input2", priority: 100, modes: { input: { normal: true } } });
	editor.setText("alpha beta");
	modes.focus("input", "insert");
	press("\x1b");
	press("0");
	press("v");
	for (let i = 0; i < 4; i++) press("l");
	press("y");
	await settle();
	assert.equal(lastCopy(), "alpha");
	press("0");
	press("v");
	for (let i = 0; i < 4; i++) press("l");
	press("c");
	assert.equal(editor.getText(), " beta");
	assert.deepEqual(modes.current(), { context: "input", mode: "insert" }, "c deletes and inserts");
	editor.handleInput("Z"); // pi's editor types it in a live session
	press("\x1b");
	press("u");
	assert.equal(editor.getText(), " beta", "the typed word is its own undo step after a visual delete");
	offMode();
	modes.focus("session");
});

await checkAsync("leaving the prompt closes pi's autocomplete menu, even one whose request is still running", async () => {
	const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
	const theme = editor.theme;
	const provider = editor.autocompleteProvider;
	const submitted = [];
	const onSubmit = editor.onSubmit;
	editor.theme = themeModule.getEditorTheme();
	editor.onSubmit = (text) => submitted.push(text);
	// Two items for any word, after a delay: the menu opens, and a request can outlive a key.
	editor.setAutocompleteProvider({
		async getSuggestions(lines, line, col) {
			await sleep(40);
			const word = /(\w+)$/.exec(lines[line].slice(0, col));
			return word ? { items: [{ value: "alphabet", label: "alphabet" }, { value: "alpine", label: "alpine" }], prefix: word[1] } : null;
		},
		applyCompletion: (lines, line, col, item, prefix) => {
			const next = [...lines];
			next[line] = lines[line].slice(0, col - prefix.length) + item.value + lines[line].slice(col);
			return { lines: next, cursorLine: line, cursorCol: col - prefix.length + item.value.length };
		},
	});
	// Through pi's input path: neo-pi's listener first, then the editor for what it leaves.
	const key = (data) => {
		if (listener(data)?.consume) return frame();
		editor.handleInput(data);
		return frame();
	};
	try {
		modes.focus("input", "insert");
		editor.setText("go al");
		key("\t");
		await sleep(80);
		assert.ok(editor.isShowingAutocomplete(), "the menu opened");
		key("\x1b");
		assert.ok(!editor.isShowingAutocomplete(), "escape closes the menu first, as in pi");
		assert.equal(modes.current().context, "input");

		key("\t");
		key("\x1b"); // no menu yet: escape leaves the prompt while the request runs
		assert.equal(modes.current().context, "session");
		await sleep(80);
		assert.ok(!editor.isShowingAutocomplete(), "a late answer opened the menu over the session");

		key("i");
		key("\r");
		assert.deepEqual(submitted, ["go al"], "enter in the prompt submits, not a stale menu");
	} finally {
		editor.cancelAutocomplete();
		editor.autocompleteProvider = provider;
		editor.theme = theme;
		editor.onSubmit = onSubmit;
		editor.setText("");
		modes.focus("session");
		frame();
	}
});

test("one cursor: the prompt shows its cursor only while the input context is current", () => {
	const editorRows = () => frame().filter((line) => piTui.stripTerminalSequences(line).includes("draft text"));
	const hasCursor = () => editorRows().some((line) => line.includes("\x1b[7m"));
	editor.setText("draft text");
	while (modes.current().context !== "session") press("\x1b");
	assert.equal(hasCursor(), false, "no prompt cursor in the session");
	press("i");
	assert.deepEqual(modes.current(), { context: "input", mode: "insert" });
	assert.equal(hasCursor(), true, "the prompt cursor shows in insert mode");
	press("\x1b");
	assert.equal(modes.current().context, "session");
	assert.equal(hasCursor(), false, "and goes when focus leaves the prompt");
	editor.setText("");
});

test("a prompt hold leaves the cursor gate on the editor's own render", () => {
	const cursorMark = "\x1b_pi:fc\x07";
	const rendersCursor = () => editor.render(COLUMNS).join("\n").includes(cursorMark);
	const screenHasPrompt = () => frame().some((line) => piTui.stripTerminalSequences(line).includes("held prompt"));
	editor.setText("held prompt");
	while (modes.current().context !== "session") press("\x1b");
	const release = mountApi.holdPrompt("inline-editor");
	frame();
	assert.equal(screenHasPrompt(), false, "the prompt still draws while held");
	assert.equal(tui.getFocusedComponent(), editor, "the editor lost pi-tui focus while the prompt was held");
	assert.equal(rendersCursor(), false, "the editor draws its cursor in the session context");

	press("i");
	assert.equal(modes.current().context, "input", "i did not reach the prompt");
	assert.equal(rendersCursor(), true, "the editor's cursor stays hidden in the input context while the consumer renders it");
	press("\x1b");
	assert.equal(rendersCursor(), false, "the editor's cursor stays shown after leaving the input context");

	release();
	frame();
	assert.equal(screenHasPrompt(), true, "the prompt did not come back in the frame after release");
	editor.setText("");
	frame();
});

await checkAsync("the cursor gate and the prompt highlight stack on the editor and unwind in either order", async () => {
	const { gateEditorCursor } = await jiti.import(new URL("../src/host/editor-cursor.ts", import.meta.url).pathname);
	const { startPromptSelection, endPromptSelection } = await jiti.import(new URL("../src/defaults/prompt-visual.ts", import.meta.url).pathname);
	const probe = new agent.CustomEditor(tui, { borderColor: (s) => s, selectList: {} }, { matches: () => false });
	probe.setText("abc");
	probe.focused = true; // pi's editor draws its cursor only while focused
	const bg = "\x1b[48;5;99m";
	startPromptSelection(probe, bg, () => {});
	const ungate = gateEditorCursor(probe, () => false); // installed on top of the highlight
	endPromptSelection(); // the lower wrapper goes first
	const rows = probe.render(20).join("\n");
	assert.ok(!rows.includes(bg), "the ended highlight draws nothing, even under the gate");
	// The editor marks its cursor; the TUI turns the mark into reverse video when it paints.
	const cursorMark = "\x1b_pi:fc\x07";
	assert.ok(!rows.includes(cursorMark), "the gate still hides the cursor");
	ungate();
	const layoutKey = "layoutText" in probe ? "layoutText" : "layoutRows";
	assert.equal(Object.hasOwn(probe, layoutKey), true, "the stale highlight wrapper is still installed, inert");
	assert.ok(probe.render(20).join("\n").includes(cursorMark), "with both gone the cursor is back");
});

// The toggle: `enter` on the cursor's cell, and inside it the item under the caret. The tool cell
// here draws neo-pi's frame around a fold list, as dynamic-bash-cell's outline does, so the rows a reader
// sees are: a blank padding row, the header, one row per fold head, then a blank row.
const { FoldList } = await jiti.import(new URL("../src/ui/folds.ts", import.meta.url).pathname);
const { frameLines, frameInner, TONES } = await jiti.import(new URL("../src/ui/tool-frame.ts", import.meta.url).pathname);

/** The items the reader opened; the cell keeps them, as dynamic-bash-cell keeps its outline's. */
const openFolds = new Set();

class Outlined {
	expanded = false;
	constructor() {
		this.fold = new FoldList(
			[
				{ key: "a", head: () => "first entry", body: () => ["body of a"] },
				{ key: "b", head: () => "second entry", body: () => ["body of b"] },
			],
			openFolds,
			theme,
		);
	}
	render(width) {
		// The frame's blank row above the content is row 0, then the header, then the fold list.
		return frameLines(["⏺ bash echo hi", ...this.fold.render(frameInner(width))], width, theme, TONES.ok, { top: true, bottom: true });
	}
	/** The frame's top padding row, then the header row, then the list. */
	toggleAt(row) {
		return this.fold.toggleAt(row - 2);
	}
	handleMouse(event) {
		if (event.type !== "click" || event.button !== "left") return undefined;
		return this.toggleAt(event.y) ? { handled: true } : undefined;
	}
	invalidate() {
		this.fold.invalidate();
	}
}

const outlined = new Outlined();
const toolCell = new agent.ToolExecutionComponent(
	"bash",
	"tool-1",
	{ command: "echo hi" },
	{},
	{ renderShell: "self", renderCall: () => outlined, renderResult: () => new piTui.Text("", 0, 0) },
	{ requestRender() {} },
	process.cwd(),
);
toolCell.markExecutionStarted();
toolCell.updateResult({ content: [{ type: "text", text: "hi\n" }], isError: false });

const withToolCell = (body) => {
	while (modes.current().context !== "session" || modes.current().mode !== "normal") press("\x1b");
	// One cell instance serves every test, so each starts from the state a reader would find.
	openFolds.clear();
	outlined.invalidate();
	toolCell.setExpanded(false);
	chat.addChild(toolCell);
	tui.requestRender(true);
	frame();
	try {
		body();
	} finally {
		while (modes.current().context !== "session") press("\x1b");
		chat.removeChild(toolCell);
		tui.requestRender(true);
		frame();
	}
};
/** The rows the tool cell draws, without escapes. */
const rendered = () => toolCell.render(COLUMNS).map((line) => piTui.stripTerminalSequences(line));
const cellRow = (text) => rendered().findIndex((line) => line.includes(text));
/** The caret's place in the tool cell: its row in the cell, and its column. */
const caretAt = () => {
	const top = modes.contentSpan(toolCell).top;
	return { row: tui.selectionAnchor.row - top, col: tui.selectionAnchor.col };
};
/** Move the caret to `row` of the tool cell, one motion at a time. */
const caretTo = (row) => {
	for (let i = 0; i < 40 && caretAt().row !== row; i++) press(caretAt().row > row ? "k" : "j");
	assert.equal(caretAt().row, row, "the caret reached the row");
};

test("l lands on the first content character of a tool cell, past the rail", () => {
	withToolCell(() => {
		modes.setPath([toolCell]);
		press("l");
		assert.deepEqual(modes.current(), { context: "session.message", mode: "normal" });
		const rows = rendered();
		const header = cellRow("bash echo hi");
		assert.equal(rows[header - 1].trim(), "▌", "the frame's blank padding row sits above the header");
		assert.match(rows[header], /^▌ ⏺ bash echo hi/, "the header sits behind the rail");
		assert.deepEqual(caretAt(), { row: header, col: 2 }, "on the header, past the rail and its space");
		assert.equal(tui.getActiveSelectionText(), "⏺", "a one-character caret on the first content character");
	});
});

test("enter on the session cursor's cell expands it, and again collapses it", () => {
	withToolCell(() => {
		modes.setPath([toolCell]);
		assert.equal(toolCell.expanded, false);
		press("\r");
		assert.equal(toolCell.expanded, true, "the key did what ctrl+o does to one cell");
		press("\r");
		assert.equal(toolCell.expanded, false);
		assert.equal(modes.target(), toolCell, "the cursor stays on the cell");
	});
});

test("enter on a fold head opens that item only; elsewhere it toggles the cell", () => {
	withToolCell(() => {
		modes.setPath([toolCell]);
		press("l");
		caretTo(cellRow("first entry"));
		press("\r");
		assert.deepEqual(
			rendered()
				.filter((line) => line.includes("body of"))
				.map((line) => line.trim()),
			["▌   body of a"],
			"one item opened",
		);
		assert.equal(rendered().some((line) => line.includes("body of b")), false, "the other stayed closed");
		assert.equal(toolCell.expanded, false, "the cell itself did not change");
		assert.equal(caretAt().row, cellRow("first entry"), "the caret stayed on the head");

		press("\r");
		assert.equal(rendered().some((line) => line.includes("body of")), false, "the same key closed it");

		caretTo(cellRow("bash echo hi"));
		press("\r");
		assert.equal(toolCell.expanded, true, "a row with no item toggles the whole cell");
	});
});

test("shift+enter toggles the whole cell from an item", () => {
	withToolCell(() => {
		modes.setPath([toolCell]);
		press("l");
		caretTo(cellRow("second entry"));
		press("\x1b[13;2u");
		assert.equal(toolCell.expanded, true, "the cell toggled, not the item");
		assert.equal(rendered().some((line) => line.includes("body of b")), false, "the item under the caret stayed closed");
		press("\x1b[13;2u");
		assert.equal(toolCell.expanded, false);
	});
});

test("a key and a click on a fold head do the same thing", () => {
	withToolCell(() => {
		const closed = rendered();
		const head = cellRow("first entry");
		toolCell.handleMouse({ type: "click", button: "left", x: 0, y: head, width: COLUMNS, height: toolCell.render(COLUMNS).length });
		const clicked = rendered();
		assert.notDeepEqual(clicked, closed, "the click opened the item");

		// The same click again closes it, and so does the key: the two agree row for row.
		toolCell.handleMouse({ type: "click", button: "left", x: 0, y: cellRow("first entry"), width: COLUMNS, height: toolCell.render(COLUMNS).length });
		assert.deepEqual(rendered(), closed, "the second click closed it");

		modes.setPath([toolCell]);
		press("l");
		caretTo(head);
		press("\r");
		assert.deepEqual(rendered(), clicked, "enter opens exactly what the click opened");
		press("\r");
		assert.deepEqual(rendered(), closed, "and closes it again");
	});
});

test("the highlight goes away with the host", () => {
	press("\r");
	assert.ok(tinted().length > 0);
	handlers.get("session_shutdown")();
	assert.deepEqual(tinted(), []);
});

finish("neo-pi focus");
