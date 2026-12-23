/**
 * A terminal resize draws the cells on screen first and the rest when the width holds still. The
 * screen must read as pi's full render does in every frame, and the transcript's rows must be
 * pi's own once it settled or once a key reached it.
 *
 * Real pi components under pi-tui's real fullscreen renderer. Run: node tests/resize.mjs
 */
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { childOutputOf, createReporter, jiti, needsPi, PI, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
themeModule.setThemeInstance(themeModule.getThemeByName("dark"));
process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/neo-pi-resize-`);
const { installResize } = await jiti.import(new URL("../src/resize/index.ts", import.meta.url).pathname);
installResize();
const { checkAsync, finish } = createReporter();
const test = (name, fn) => checkAsync(name, () => (needsPi("1.11.0"), fn()));

const CELLS = 200;
const ROWS = 20;
const text = (index) => `Reply ${index}: the exporter keeps the table default when the flag is unset, and **every** later run reads the same value from the file it wrote.\n\n- one point of reply ${index}\n- another`;
const message = (body) => new agent.AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text: body }], stopReason: "stop" });

function boot(columns) {
	const terminal = { columns, rows: ROWS, write() {}, start() {}, stop() {}, hideCursor() {}, showCursor() {} };
	const tui = new piTui.TuiAltScreen(terminal, false);
	tui.altScreenActive = true;
	const document = new piTui.Container();
	const chat = new piTui.Container();
	document.addChild(new piTui.Container());
	document.addChild(chat);
	/** Cells rendered since the last reset, by index. */
	const rendered = new Set();
	const add = (index) => {
		const cell = message(text(index));
		const render = cell.render;
		cell.render = function (width) {
			rendered.add(index);
			return render.call(this, width);
		};
		chat.addChild(cell);
	};
	for (let index = 0; index < CELLS; index++) add(index);
	const view = new piTui.ScrollView(document, { primary: true, follow: "end" });
	tui.setLayoutRoot(new piTui.VStack([{ component: view, basis: 0, grow: 1, shrink: 1, minSize: 1 }, { component: new piTui.Text("prompt"), basis: "auto" }]));
	const frame = () => {
		tui.contentChanged = true;
		tui.doRender();
		return tui.previousScreen;
	};
	const resize = (width) => {
		terminal.columns = width;
		rendered.clear();
		return frame();
	};
	frame();
	return { tui, terminal, chat, view, rendered, add, frame, resize, rows: () => childOutputOf(chat.childLines) };
}

/** What pi draws at `columns` with nothing put off. */
const direct = (columns) => boot(columns);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function settled({ view, rows }, expected) {
	for (let waited = 0; waited < 3000 && !(rows().length === expected.length && rows().every((row, index) => row === expected[index])); waited += 20) await wait(20);
	assert.deepEqual(rows(), expected);
	assert.equal(view.contentHeight, expected.length);
}

await test("the first frame at a new width draws the screen from the last cells alone", async () => {
	const live = boot(100);
	assert.deepEqual(live.resize(60), direct(60).tui.previousScreen);
	assert.ok(live.rendered.has(CELLS - 1));
	assert.ok(live.rendered.size < 20, `${live.rendered.size} cells rendered`);
	await settled(live, direct(60).rows());
	assert.deepEqual(live.tui.previousScreen, direct(60).tui.previousScreen);
});

await test("a drag draws every width right, and settles at the last", async () => {
	const live = boot(100);
	for (const width of [97, 90, 75, 50, 64, 100, 120]) {
		assert.deepEqual(live.resize(width), direct(width).tui.previousScreen, `at ${width} columns`);
		assert.ok(live.rendered.size < 20, `${live.rendered.size} cells rendered at ${width} columns`);
	}
	await settled(live, direct(120).rows());
});

await test("a taller terminal shows no row of the old width", async () => {
	const live = boot(100);
	live.resize(60);
	live.terminal.rows = 70;
	const screen = live.frame();
	const other = direct(60);
	other.terminal.rows = 70;
	assert.deepEqual(screen, other.frame());
	await settled(live, direct(60).rows());
});

await test("a key renders the whole transcript before it is read", () => {
	const live = boot(100);
	live.resize(60);
	let seen;
	live.tui.addInputListener(() => {
		seen = live.rows();
		return { consume: true };
	});
	live.tui.handleTerminalInput("k");
	assert.deepEqual(seen, direct(60).rows());
});

await test("a scroll from code keeps the text it scrolled to", () => {
	const live = boot(100);
	live.resize(60);
	live.view.scrollBy(-5);
	live.frame();
	const other = direct(60);
	other.view.scrollBy(-5);
	assert.deepEqual(live.tui.previousScreen, other.frame());
	assert.deepEqual(live.rows(), other.rows());
});

await test("a transcript that is scrolled up renders whole, as pi does", () => {
	const live = boot(100);
	live.view.scrollBy(-200);
	live.frame();
	live.resize(60);
	assert.equal(live.rendered.size, CELLS);
});

await test("a selection renders whole, as pi does", () => {
	const live = boot(100);
	live.tui.selectionAnchor = { row: 1, col: 0 };
	live.tui.selectionFocus = { row: 1, col: 4 };
	live.resize(60);
	assert.equal(live.rendered.size, CELLS);
});

await test("a plain click, which selects nothing, does not render whole", () => {
	const live = boot(100);
	live.tui.handleTerminalInput("\x1b[<0;5;5M");
	live.tui.handleTerminalInput("\x1b[<0;5;5m");
	assert.ok(live.tui.selectionAnchor, "pi keeps the click's anchor");
	assert.deepEqual(live.resize(60), direct(60).tui.previousScreen);
	assert.ok(live.rendered.size < 20, `${live.rendered.size} cells rendered`);
	live.tui.handleTerminalInput("");
});

await test("a cell added and a cell removed before it settles are in their places", async () => {
	const live = boot(100);
	live.resize(60);
	live.add(CELLS);
	live.chat.removeChild(live.chat.children[3]);
	const other = direct(60);
	other.add(CELLS);
	other.chat.removeChild(other.chat.children[3]);
	assert.deepEqual(live.frame(), other.frame());
	await settled(live, other.rows());
});

await test("a frame that changes nothing keeps the container's record", () => {
	const live = boot(100);
	live.resize(60);
	const record = live.chat.childLines;
	live.frame();
	assert.equal(live.chat.childLines, record);
	live.tui.handleTerminalInput("");
});

await test("a transcript drawn at two widths renders whole in the next frame", async () => {
	const live = boot(100);
	const second = { render: (width) => live.view.child.render(Math.max(1, width - 7)).slice(0, 1) };
	const root = live.tui.layoutRoot;
	live.tui.setLayoutRoot(new piTui.VStack([{ component: root, basis: 0, grow: 1, shrink: 1, minSize: 1 }, { component: second, basis: "auto" }]));
	live.frame();
	live.resize(60);
	live.frame();
	assert.equal(live.rendered.size, CELLS);
	await wait(250);
});

finish("neo-pi resize");
