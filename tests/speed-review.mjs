/**
 * What neo-pi's per-frame bookkeeping costs, and that it still follows the transcript. The cell
 * list is reused while the transcript's rendered rows and its children are unchanged, so a key at
 * 2000 entries must not walk every component. The span index is kept while those rows are the same,
 * so a frame that changes nothing re-indexes nothing. A copy flashes every cell it took; the flash
 * frame must find them in one walk, not one walk per cell. The caret reads its place from the row
 * it is on, so a caret late in a long transcript costs what it costs in a short one.
 *
 * Run: node tests/test-neo-pi-speed-review.mjs
 */
import assert from "node:assert/strict";
import {  mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { childOutputOf, childRowsOf, createReporter, jiti, loadExtension, PI, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/neo-pi-speed-`);
const { checkAsync, finish } = createReporter();

const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
const { contentPlaceAt, textPlaceAt } = await jiti.import(new URL("../src/copy/index.ts", import.meta.url).pathname);
const { clipboard } = await jiti.import(new URL("../src/defaults/visual.ts", import.meta.url).pathname);
let copies = 0;
clipboard.write = async () => void (copies += 1);

const COLUMNS = 120;
const ROWS = 40;
const ENTRIES = 2000;

/**
 * What the user waits for, in milliseconds, at 2000 entries: a key press plus the frame it asks
 * for, any frame (half after a content change, half reusing the last layout), and the frame that
 * paints a whole-session copy's flash. Measured medians on this machine: 0.8-7.6, 0.2-9.5, and
 * 2-60; the budgets keep a margin for a machine several times slower than that.
 */
const KEY_BUDGET_MS = 20;
const FRAME_BUDGET_MS = 15;
const FLASH_BUDGET_MS = 100;

/** A fullscreen pi with neo-pi loaded: a transcript to fill and a prompt. */
async function boot() {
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
	const tui = new piTui.TuiAltScreen(terminal, false, undefined, { scrollToEndIndicator: () => " ↓ " });
	tui.altScreenActive = true;
	const chat = new piTui.Container();
	const doc = new piTui.Container();
	doc.addChild(chat);
	const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
	const editor = new agent.CustomEditor(tui, { borderColor: (s) => s, selectList: {} }, { matches: () => false });
	tui.setLayoutRoot(
		new piTui.VStack([
			{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
			{ component: editor, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
		]),
	);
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
	const modes = api.getModes();
	const frame = () => {
		tui.doRender();
		return tui.previousScreen;
	};
	/** One key through neo-pi's listener, then the frame it asked for. */
	const press = (data) => {
		listener(data);
		return frame();
	};
	return { tui, chat, modes, press, frame };
}

/** A stand-in for pi's fullscreen renderer around `document` alone, as the caret reads its rows. */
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
	return screen;
}

/** The rows each child of `container` drew in its last render, by content row. */
function spans(container) {
	const out = [];
	let top = 0;
	for (const part of childRowsOf(container.childLines)) {
		out.push({ top, height: part.length });
		top += part.length;
	}
	return out;
}

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[(sorted.length - 1) >> 1];
};

const reply = (text) => new agent.AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text }], stopReason: "endTurn" }, false, agent.getMarkdownTheme());
const user = (text) => new agent.UserMessageComponent(text);

/**
 * `count` transcript entries, as pi appends them: a user message, then a reply that draws prose and
 * sometimes a fenced block. Two entries per turn, with the blank row pi puts between turns.
 */
function fill(chat, count) {
	for (let index = 0; index < count; index += 2) {
		const turn = index / 2;
		chat.addChild(user(`turn ${turn}: the exporter keeps the table default when the flag is unset.`));
		const prose = "I read the loader and the alias map it builds, then checked which copy of pi-tui resolves.";
		const code = turn % 3 === 0 ? `\n\n\`\`\`ts\nexport function alpha${turn}(value: number): number {\n\tconst scaled = value * 2;\n\treturn scaled + 1;\n}\n\`\`\`` : "";
		chat.addChild(reply(prose + code));
		chat.addChild(new piTui.Spacer(1));
	}
}

const env = await boot();
const { tui, chat, modes, press, frame } = env;
frame();

await checkAsync("an added cell joins the cell list and a removed one leaves it", () => {
	const first = user("first message");
	chat.addChild(first);
	tui.requestRender(true);
	frame();
	assert.ok(modes.focusables().includes(first), "the new cell is listed");

	const gone = user("a message that goes away");
	chat.addChild(gone);
	tui.requestRender(true);
	frame();
	assert.ok(modes.focusables().includes(gone), "the second cell is listed");

	chat.removeChild(gone);
	tui.requestRender(true);
	frame();
	assert.ok(!modes.focusables().includes(gone), "the removed cell is gone from the list");
	assert.ok(modes.focusables().includes(first), "the first cell stays");

	chat.removeChild(first);
	tui.requestRender(true);
	frame();
	assert.deepEqual(modes.focusables(), [], "an emptied transcript has no cells");
});

await checkAsync("a message that draws more blocks after a re-render is listed as its blocks", () => {
	const message = new agent.AssistantMessageComponent(
		{ role: "assistant", content: [{ type: "text", text: "the answer" }], stopReason: "endTurn" },
		false,
		agent.getMarkdownTheme(),
	);
	chat.addChild(message);
	tui.requestRender(true);
	frame();
	assert.deepEqual(modes.focusables(), [message], "one block: the message is one cell");

	// What streaming does to a live message: another content part, then a re-render.
	message.updateContent({
		role: "assistant",
		content: [
			{ type: "thinking", thinking: "pondering it" },
			{ type: "text", text: "the answer" },
		],
		stopReason: "endTurn",
	});
	tui.requestRender(true);
	frame();
	const cells = modes.focusables();
	assert.equal(cells.length, 2, "two blocks: the message is its blocks");
	assert.ok(!cells.includes(message), "the message itself is no longer a cell");
	assert.match(modes.textOf(cells[0]), /pondering it/);
	assert.match(modes.textOf(cells[1]), /the answer/);

	chat.removeChild(message);
	tui.requestRender(true);
	frame();
	assert.deepEqual(modes.focusables(), []);
});

await checkAsync("a message rebuilt with the same rows is listed as its new blocks while another reply grows", () => {
	const content = [
		{ type: "thinking", thinking: "pondering it" },
		{ type: "text", text: "the answer" },
	];
	const settled = new agent.AssistantMessageComponent({ role: "assistant", content, stopReason: "endTurn" }, false, agent.getMarkdownTheme());
	const growing = reply("a");
	chat.addChild(settled);
	chat.addChild(growing);
	tui.requestRender(true);
	frame();
	const before = modes.focusables();
	assert.equal(before.length, 3);

	growing.updateContent({ role: "assistant", content: [{ type: "text", text: "a\n\nb" }], stopReason: "endTurn" });
	tui.requestRender();
	frame();
	assert.deepEqual(modes.focusables(), before, "a settled message keeps its blocks");

	settled.invalidate();
	settled.contentContainer.clear();
	settled.updateContent({ role: "assistant", content: content.map((part) => ({ ...part })), stopReason: "endTurn" });
	for (const [index, child] of settled.contentContainer.children.entries()) {
		if (child instanceof piTui.Markdown) settled.contentContainer.children[index] = new piTui.Markdown(child.text, 0, 0, agent.getMarkdownTheme());
	}
	growing.updateContent({ role: "assistant", content: [{ type: "text", text: "a\n\nb\n\nc" }], stopReason: "endTurn" });
	tui.requestRender();
	frame();
	const answer = settled.contentContainer.children.findLast((child) => child instanceof piTui.Markdown);
	assert.ok(modes.focusables().includes(answer), "the rebuilt block is the cell");
	assert.ok(!modes.focusables().includes(before[1]), "the block it replaced is not");

	chat.removeChild(settled);
	chat.removeChild(growing);
	tui.requestRender(true);
	frame();
	assert.deepEqual(modes.focusables(), []);
});

await checkAsync("the span index follows a re-render: the cells move to their new rows", () => {
	const first = reply("first message");
	const second = user("second message");
	chat.addChild(first);
	chat.addChild(second);
	tui.requestRender(true);
	frame();
	const before = spans(chat);
	assert.equal(modes.contentSpan(first).top, before[0].top);
	assert.equal(modes.contentSpan(second).top, before[1].top);

	// The first cell grows: every cell below it moves, and the index must say so.
	first.updateContent({
		role: "assistant",
		content: [{ type: "text", text: "first message, and now the reply grows so that everything below it moves down at least one row, which the span index has to follow" }],
		stopReason: "endTurn",
	});
	tui.requestRender(true);
	frame();
	const after = spans(chat);
	assert.notEqual(after[1].top, before[1].top, "the second cell moved down");
	assert.equal(modes.contentSpan(second).top, after[1].top, "and the index follows it");
	assert.equal(modes.contentSpan(first).height, after[0].height, "so does the height of the first");

	chat.removeChild(first);
	chat.removeChild(second);
	tui.requestRender(true);
	frame();
});

fill(chat, ENTRIES);
tui.requestRender(true);
frame();
const entries = modes.focusables();
assert.ok(entries.length >= ENTRIES - 1, `the transcript has ~${ENTRIES} cells, got ${entries.length}`);

await checkAsync(`a key press at ${ENTRIES} entries stays under ${KEY_BUDGET_MS} ms`, () => {
	// Warm the walk, as the first key does.
	for (let i = 0; i < 5; i++) {
		press("g");
		press("g");
	}
	const samples = [];
	for (let i = 0; i < 7; i++) {
		press("g");
		press("g");
		const started = performance.now();
		press("j");
		samples.push(performance.now() - started);
	}
	const took = median(samples);
	assert.ok(took < KEY_BUDGET_MS, `j took ${took.toFixed(1)} ms, budget ${KEY_BUDGET_MS} ms (samples: ${samples.map((s) => s.toFixed(1)).join(", ")})`);
});

await checkAsync(`a frame at ${ENTRIES} entries stays under ${FRAME_BUDGET_MS} ms`, () => {
	const changed = [];
	for (let i = 0; i < 5; i++) {
		tui.requestRender();
		const started = performance.now();
		frame();
		changed.push(performance.now() - started);
	}
	const cached = [];
	for (let i = 0; i < 5; i++) {
		const started = performance.now();
		frame();
		cached.push(performance.now() - started);
	}
	const took = median([...changed.slice(1), ...cached]);
	assert.ok(took < FRAME_BUDGET_MS, `a frame took ${took.toFixed(1)} ms, budget ${FRAME_BUDGET_MS} ms (changed: ${changed.map((s) => s.toFixed(1)).join(", ")}; cached: ${cached.map((s) => s.toFixed(1)).join(", ")})`);
});

await checkAsync(`the flash frame of a whole-session copy stays under ${FLASH_BUDGET_MS} ms`, async () => {
	press("G");
	press("G");
	press("V");
	press("g");
	press("g");
	copies = 0;
	press("y");
	await new Promise((resolve) => setTimeout(resolve, 50));
	assert.equal(copies, 1, "the copy reached the clipboard");
	const started = performance.now();
	const screen = frame();
	const took = performance.now() - started;
	const tinted = screen.filter((line) => /\x1b\[48;2;/.test(line)).length;
	assert.ok(tinted > 5, `the copied cells are flashed: ${tinted} tinted rows`);
	assert.ok(took < FLASH_BUDGET_MS, `the flash frame took ${took.toFixed(1)} ms, budget ${FLASH_BUDGET_MS} ms`);
});

/**
 * The caret's place, as a fullscreen transcript of `count` replies gives it: the last row of the
 * last reply, and the place it holds.
 */
function caretPlace(count) {
	const document = new piTui.Container();
	for (let index = 0; index < count; index++) document.addChild(reply(`reply ${index}: the exporter keeps the table default when the flag is unset.`));
	const screen = screenOf(document, COLUMNS);
	const row = childOutputOf(document.childLines).length - 1;
	const place = textPlaceAt(screen, row, 0);
	assert.ok(place, "the last row of the transcript holds a place");
	// Read it once, as the frame before does: the walk caches and the markdown layout are warm then.
	contentPlaceAt(screen, place, row);
	return { screen, place, row };
}

await checkAsync("the caret reads its place from its own row, not from a search of the transcript", () => {
	/** Milliseconds one contentPlaceAt of the caret's place costs, from the row the caret is on. */
	const cost = (count) => {
		const { screen, place, row } = caretPlace(count);
		const searched = contentPlaceAt(screen, place);
		const found = contentPlaceAt(screen, place, row);
		assert.deepEqual(found, searched, "the row the caret is on gives the place the search gives");
		const started = performance.now();
		for (let index = 0; index < 50; index++) contentPlaceAt(screen, place, row);
		return (performance.now() - started) / 50;
	};
	// Measured on this machine: 0.013 ms at 20 replies, 0.009 ms at 1000. The search the caret made
	// before, from the component up, cost 0.018 ms at 20 and 0.179 ms at 1000: a walk of every
	// component of the transcript for each place it was asked for.
	const short = cost(20);
	const long = cost(1000);
	assert.ok(long < short * 3, `20 replies: ${short.toFixed(3)} ms, 1000 replies: ${long.toFixed(3)} ms`);
});

finish("neo-pi speed review");
