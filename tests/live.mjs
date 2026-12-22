/**
 * Checks for neo-pi/src/live and neo-pi/src/ui/view-repaint against a real TuiAltScreen over a
 * fake terminal: markers never reach the terminal, slots are placed at the right cell, ticks
 * write in place without a render, and cut, covered, resized or highlighted slots are handled.
 * The subagents card and preview are overlays too, so their slots get the same treatment.
 *
 * Timer-driven checks poll for the expected effect with a deadline instead of sleeping a fixed
 * time, and every check starts with no live slots so a timer from an earlier check cannot serve it.
 *
 * Run: node tests/live.mjs
 */

import assert from "node:assert/strict";
import { consumer, CONSUMERS, createReporter, jiti, needsConsumers, PI, src, TUI_ENTRY } from "./harness.mjs";

const { installLive, live, dropLive, placedSlots, fallbackSlots, timerRunning } = await jiti.import(src("src/live/index.ts"));
/** pi's renderer proxy, as neo-pi's session start passes it: live() marks its text only in fullscreen. */
const piScreen = { mode: "fullscreen" };
// What neo-pi's session start does: without it, live() renders plain text.
installLive(piScreen);
const { state: liveState } = await jiti.import(src("src/live/state.ts"));
const { requestRepaint } = await jiti.import(src("src/ui/view-repaint.ts"));
const AgentPanel = CONSUMERS === undefined ? undefined : (await jiti.import(consumer("pi-subagent-systems/src/client/ui/panel.ts"))).AgentPanel;
const { TuiAltScreen, Container, VStack, ScrollView, truncateToWidth, wrapTextWithAnsi } = await import(TUI_ENTRY);
const { installWindows } = await jiti.import(src("src/windows/index.ts"));
const api = await jiti.import(src("src/api/index.ts"));
// The fullscreen mount hands focus to the prompt when a float closes: the dock contexts must exist.
for (const id of ["session", "input", "status", "footer"]) {
	api.registerContext({ id, modes: { normal: true }, defaultMode: "normal" });
}
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");

const reporter = createReporter();
const check = (name, fn) => reporter.checkAsync(name, fn);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves once `predicate` holds, or throws `message` after `ms`. */
async function until(predicate, message, ms = 1000) {
	const deadline = Date.now() + ms;
	while (!predicate()) {
		if (Date.now() > deadline) throw new Error(message);
		await sleep(5);
	}
}

function fakeTerminal(columns = 40, rows = 6) {
	return {
		columns,
		rows,
		out: [],
		/** When each write arrived, for the checks that measure the live rate. */
		stamps: [],
		write(data) {
			this.out.push(data);
			this.stamps.push(Date.now());
		},
		start() {},
		stop() {},
		hideCursor() {},
		showCursor() {},
	};
}

/** Screens from earlier checks, stopped so nothing they scheduled runs during a later check. */
const screens = [];
const ids = new Set();

function screen(columns, rows) {
	for (const old of screens.splice(0)) old.stopped = true;
	for (const id of ids) dropLive(id);
	ids.clear();
	const terminal = fakeTerminal(columns, rows);
	const tui = new TuiAltScreen(terminal);
	tui.altScreenActive = true;
	screens.push(tui);
	return { tui, terminal };
}

/** A screen with neo-pi's window mount in place, so a float window draws on its renderer. */
function fullscreen(columns, rows) {
	const base = screen(columns, rows);
	const chat = new Container();
	chat.addChild(line(() => "transcript"));
	const transcript = new ScrollView(chat, { primary: true, follow: "end" });
	const prompt = { actionHandlers: new Map(), render: () => ["prompt"], invalidate() {} };
	const dock = new VStack([{ component: prompt, shrink: 1, minSize: 1 }]);
	const root = new VStack([
		{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
		{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
	]);
	base.tui.setLayoutRoot(root);
	return base;
}

/** Renders a slot and remembers its id, so the next check starts with nothing registered. */
function track(id, slot) {
	ids.add(id);
	return live(id, slot);
}

const line = (textFn) => ({
	renders: 0,
	render() {
		this.renders++;
		return [textFn()];
	},
	invalidate() {},
});
const written = (terminal) => terminal.out.join("");

/** Gaps in ms between the next `count` writes; fails when they do not arrive in time. */
async function cadence(terminal, count, ms = 2000) {
	await until(() => terminal.stamps.length >= count, `got ${terminal.stamps.length} writes, wanted ${count}`, ms);
	const stamps = terminal.stamps.slice(0, count);
	return stamps.slice(1).map((at, i) => at - stamps[i]);
}

/** The 80 ms live rate, not one write per frame. */
function assertLiveRate(gaps) {
	for (const gap of gaps) assert.ok(gap >= 50 && gap <= 200, `writes ${gaps.join(", ")}ms apart are not the live rate`);
	const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
	assert.ok(mean < 110, `writes average ${mean}ms apart, not the live rate`);
}

let frame = 0;
const spinner = { text: () => "abcd"[frame % 4], invalidate() {} };

await check("markers never reach the terminal, and the slot is placed at its cell", async () => {
	const { tui, terminal } = screen();
	tui.addChild(line(() => `  hi ${track("t1", spinner)} running`));
	tui.doRender();
	assert.ok(!written(terminal).includes("pi-live"), "marker leaked");
	assert.ok(written(terminal).includes("  hi a running"));
	const spot = placedSlots().find((p) => p.id === "t1");
	assert.deepEqual({ row: spot?.row, col: spot?.col, width: spot?.width }, { row: 0, col: 5, width: 1 });
});

await check("a tick writes the next frame in place without rendering the component", async () => {
	const { tui, terminal } = screen();
	const c = line(() => `\x1b[31mx ${track("t2", spinner)}\x1b[0m`);
	tui.addChild(c);
	frame = 0;
	tui.doRender();
	const renders = c.renders;
	terminal.out.length = 0;
	frame = 1;
	await until(() => written(terminal).includes("b"), "no in-place write");
	const out = written(terminal);
	assert.equal(c.renders, renders, "component re-rendered");
	assert.match(out, /\x1b\[1;3H/, "not written at row 1, col 3");
	assert.ok(out.includes("\x1b[31m"), "colour not replayed");
	assert.ok(out.startsWith("\x1b[?2026h\x1b7") && out.endsWith("\x1b8\x1b[?2026l"), "not wrapped in save/restore");
});

await check("a tick right after a frame writes nothing when the text did not change", async () => {
	const { tui, terminal } = screen();
	const still = { text: () => "z", invalidate() {} };
	tui.addChild(line(() => `x ${track("t2b", still)}`));
	tui.doRender();
	terminal.out.length = 0;
	await sleep(200);
	assert.equal(written(terminal), "", "rewrote text pi had just drawn");
});

await check("a pi frame that redraws a cached slot's row paints the current text, not the cached one", async () => {
	const { tui, terminal } = screen();
	let text = "1m 40s";
	let cached;
	const cell = { render: () => (cached ??= [`run ${track("t2c", { text: () => text, invalidate() {} })}`]), invalidate() {} };
	const above = [];
	tui.addChild({ render: () => [...above], invalidate() {} });
	tui.addChild(cell);
	tui.doRender();
	text = "1m 53s";
	await until(() => written(terminal).includes("1m 53s"), "no in-place write");
	terminal.out.length = 0;
	// New content above moves the cell down a row, so pi redraws its row from the cached lines.
	above.push("streamed");
	tui.requestRender();
	tui.doRender();
	const out = written(terminal);
	assert.ok(!out.includes("1m 40s"), "pi painted the cached text");
	assert.ok(out.includes("\x1b[2Krun 1m 53s"), "pi's row redraw lacks the current text");
});

await check("a slot cut by truncation is not placed and falls back to re-rendering", async () => {
	const { tui } = screen(40, 6);
	tui.addChild(line(() => truncateToWidth(`0123456789 ${track("t3", { text: () => "abcdef", invalidate() {} })}`, 15)));
	tui.doRender();
	assert.equal(placedSlots().some((p) => p.id === "t3"), false);
	assert.ok(fallbackSlots().has("t3"));
});

await check("a slot wrapped onto the next row is placed there, whole", async () => {
	const { tui } = screen(20, 6);
	const slot = { text: () => "12.3s", invalidate() {} };
	tui.addChild({ render: (w) => wrapTextWithAnsi(`running · 0 turns · ${track("t6", slot)}`, w), invalidate() {} });
	tui.doRender();
	const spot = placedSlots().find((p) => p.id === "t6");
	assert.deepEqual({ row: spot?.row, col: spot?.col, width: spot?.width }, { row: 1, col: 0, width: 5 });
	assert.equal(fallbackSlots().has("t6"), false);
});

await check("an overlay over a slot's start strips the lone end marker and falls back", async () => {
	const { tui, terminal } = screen(40, 6);
	tui.addChild(line(() => `ab ${track("t4", { text: () => "wxyz", invalidate() {} })} tail`));
	// Covers columns 0-4: the start marker (col 3) is cut away, the end marker (col 7) survives.
	tui.showOverlay({ render: () => ["OVERL"], invalidate() {} }, { anchor: "top-left", width: 5 });
	tui.doRender();
	assert.ok(!written(terminal).includes("pi-live"), "lone end marker leaked");
	assert.equal(placedSlots().some((p) => p.id === "t4"), false);
	assert.ok(fallbackSlots().has("t4"), "covered slot froze instead of falling back");
});

await check("a width change invalidates the slot and requests a full render instead of writing", async () => {
	const { tui, terminal } = screen();
	let text = "9.9s";
	let invalidated = 0;
	let requested = 0;
	const request = tui.requestRender.bind(tui);
	tui.requestRender = (...args) => {
		requested++;
		return request(...args);
	};
	tui.addChild(line(() => `t ${track("t5", { text: () => text, invalidate: () => invalidated++ })}`));
	tui.doRender();
	requested = 0;
	terminal.out.length = 0;
	text = "10.0s";
	await until(() => invalidated >= 1 && requested >= 1, "no relayout");
	await until(() => placedSlots().find((p) => p.id === "t5")?.width === 5, "wider slot never placed");
	assert.ok((terminal.out[0] ?? "").includes("\x1b[2Kt 10.0s"), "the first write is not pi's row redraw");
});

await check("a slot below the terminal's height after a shrink is not written", async () => {
	const { tui, terminal } = screen(40, 6);
	tui.addChild(line(() => ""));
	tui.addChild(line(() => ""));
	tui.addChild(line(() => ""));
	tui.addChild(line(() => `x ${track("t7", spinner)}`));
	tui.doRender();
	assert.equal(placedSlots().find((p) => p.id === "t7")?.row, 3);
	terminal.rows = 2;
	terminal.out.length = 0;
	frame++;
	await sleep(200);
	assert.ok(!/\x1b\[4;\d+H/.test(written(terminal)), "wrote below the terminal");
});

await check("no write while a search is open", async () => {
	const { tui, terminal } = screen();
	tui.addChild(line(() => `x ${track("t8", spinner)}`));
	tui.doRender();
	tui.activeSearch = {};
	terminal.out.length = 0;
	frame++;
	await sleep(200);
	assert.equal(written(terminal), "");
	tui.activeSearch = undefined;
});

await check("dropping the last slot stops the timer after the next frame", async () => {
	const { tui } = screen();
	const c = line(() => `x ${track("t9", spinner)}`);
	tui.addChild(c);
	tui.doRender();
	assert.ok(timerRunning());
	dropLive("t9");
	tui.removeChild(c);
	tui.doRender();
	await until(() => !timerRunning(), "timer still running with no slots on screen");
});

await check("leaving the alternate screen forgets positions and stops the timer", async () => {
	const { tui, terminal } = screen();
	tui.addChild(line(() => `x ${track("t12", spinner)}`));
	tui.doRender();
	assert.ok(placedSlots().length > 0 && timerRunning());
	// What afterTerminalStop does for the exit transcript.
	tui.altScreenActive = false;
	const lines = tui.applyLineResets([`x ${track("t12", spinner)}`]);
	assert.ok(!lines[0].includes("pi-live"), "marker in the exit transcript");
	assert.equal(placedSlots().length, 0);
	assert.equal(timerRunning(), false);
	// Resume: altScreenActive flips back before pi's first frame; no tick may write meanwhile.
	tui.altScreenActive = true;
	terminal.out.length = 0;
	frame++;
	await sleep(200);
	assert.equal(written(terminal), "");
});

await check("regular mode marks nothing, so a slot is plain text and never animates", async () => {
	screen();
	piScreen.mode = "regular";
	try {
		let invalidated = 0;
		const text = track("t10", { text: () => "q", invalidate: () => invalidated++ });
		assert.equal(text, "q");
		assert.ok(!liveState.slots.has("t10"), "a slot registered in regular mode");
		await sleep(300);
		assert.equal(invalidated, 0, "re-rendered in regular mode");
	} finally {
		piScreen.mode = "fullscreen";
	}
});

await check("a frame drawn by a renderer outside fullscreen strips markers and places nothing", async () => {
	const { tui, terminal } = screen();
	tui.addChild(line(() => `x ${track("t10b", spinner)}`));
	tui.mode = "regular";
	tui.doRender();
	assert.ok(!written(terminal).includes("pi-live"));
	assert.equal(placedSlots().length, 0);
	assert.equal(timerRunning(), false);
});

await check("a renderer that no longer looks like pi-tui 1.7.0 only strips markers", async () => {
	const { tui, terminal } = screen();
	const warn = console.warn;
	console.warn = () => {};
	try {
		// pi's own doRender calls getSelectionBounds first, so drop a field only this layer reads.
		delete tui.activeSearch;
		tui.addChild(line(() => `x ${track("t11", spinner)}`));
		tui.doRender();
	} finally {
		console.warn = warn;
	}
	assert.ok(!written(terminal).includes("pi-live"), "marker leaked");
	assert.equal(placedSlots().length, 0);
	assert.equal(timerRunning(), false);
});

await check("the disposer stops the animation and live() renders plain text again", async () => {
	const stop = installLive(piScreen);
	const { tui, terminal } = screen();
	tui.addChild(line(() => `x ${track("t13", spinner)}`));
	tui.doRender();
	assert.ok(timerRunning(), "no timer while installed");
	stop();
	frame++;
	terminal.out.length = 0;
	await sleep(200);
	assert.equal(written(terminal), "", "wrote after the animation stopped");
	assert.ok(!live("t13b", spinner).includes("pi-live"), "marked text while stopped");
	// Back on for the rest of the file.
	installLive(piScreen);
});

await check("a frame and the exit transcript drawn after the disposer still strip the markers", async () => {
	const stop = installLive(piScreen);
	const { tui, terminal } = screen();
	// A cell that renders once and caches its lines, as every live cell does.
	let cached;
	tui.addChild({ render: () => (cached ??= [`  ${track("t14", spinner)} running`]), invalidate() {} });
	tui.doRender();
	assert.ok(!written(terminal).includes("pi-live"), "marker leaked while the animation ran");
	stop(); // what session_shutdown does
	// pi's signal shutdown emits session_shutdown, then paints one more frame from the same cache.
	terminal.out.length = 0;
	tui.previousScreen = [];
	tui.doRender();
	assert.ok(!written(terminal).includes("pi-live"), "a frame drawn after shutdown leaked the marker");
	// The exit transcript rebuilds the lines and runs them through applyLineResets too.
	terminal.out.length = 0;
	tui.altScreenActive = true;
	tui.afterTerminalStop({});
	assert.ok(!written(terminal).includes("pi-live"), "the exit transcript leaked the marker");
	installLive(piScreen); // back on for the rest of the file
});

await check("the transcript pi prints while the external editor runs strips the markers", async () => {
	const { TuiMainScreen } = await import(TUI_ENTRY);
	const terminal = fakeTerminal();
	// What pi ≥1.11's stopForExternalEditor does: the fullscreen children, drawn once by a main screen.
	const dump = new TuiMainScreen(terminal, false);
	dump.addChild(line(() => `x ${track("t15", spinner)} running`));
	dump.renderNow(true);
	dump.stop();
	assert.ok(written(terminal).includes("running"), "the dump drew nothing");
	assert.ok(!written(terminal).includes("pi-live"), "the dump leaked the marker");
});

// ── live slots in overlays ──────────────────────────────────────────────────

/** A running agent, as the client reports it. */
function runningAgent(id = "agent-1") {
	const usage = { input: 100, output: 200, cacheRead: 0, cacheWrite: 0, cost: 0, toolCalls: 3 };
	return {
		id,
		type: "explore",
		description: "find the parser",
		status: "running",
		startedAt: Date.now() - 5000,
		sessionFile: undefined,
		turns: 2,
		compactions: 0,
		live: true,
		usage,
		runUsage: usage,
	};
}

/** Counts the renders of every overlay shown on `tui`, which serves as pi's live TUI. */
function countOverlays(tui) {
	const counts = { renders: 0 };
	const show = tui.showOverlay.bind(tui);
	tui.showOverlay = (component, options) => {
		const render = component.render.bind(component);
		component.render = (...args) => {
			counts.renders++;
			return render(...args);
		};
		return show(component, options);
	};
	return { counts, restore: () => delete tui.showOverlay };
}

// The card and the preview are float windows, which draw on neo-pi's window mount.
const stopWindows = installWindows();

await check("the agent card's spinner and elapsed time animate at the live rate", async () => {
	needsConsumers();
	const { tui, terminal } = fullscreen(60, 14);
	const agent = runningAgent();
	const client = { list: () => [agent], get: (id) => (id === agent.id ? agent : undefined), session: () => undefined };
	const panel = new AgentPanel(() => client);
	const overlays = countOverlays(tui);
	const slots = [`subagents:card:spin:${agent.id}`, `subagents:card:elapsed:${agent.id}`];
	try {
		panel.attach({ theme, setWidget: (_key, value) => typeof value === "function" && value(tui, {}) });
		tui.doRender();

		const spin = placedSlots().find((p) => p.id === slots[0]);
		const time = placedSlots().find((p) => p.id === slots[1]);
		assert.equal(spin?.row, 1, "the spinner is not on the card");
		assert.equal(time?.row, 1, "the elapsed time is not on the card");
		assert.ok(spin.col < time.col, "the elapsed time is not after the spinner");
		assert.equal(fallbackSlots().size, 0, "a card slot fell back to re-rendering");
		assert.ok(!written(terminal).includes("pi-live"), "marker leaked");

		await sleep(30);
		const rendered = overlays.counts.renders;
		terminal.out.length = 0;
		terminal.stamps.length = 0;
		assertLiveRate(await cadence(terminal, 5));
		assert.equal(overlays.counts.renders, rendered, "the card re-rendered to animate");
	} finally {
		// The panel polls for agents to show; without this a failed check would hold the process open.
		panel.dispose();
		overlays.restore();
	}
	for (const id of slots) assert.ok(!liveState.slots.has(id), `${id} outlived the card`);
});

await check("the preview's status and activity spinners animate at the live rate", async () => {
	needsConsumers();
	const { tui, terminal } = fullscreen(60, 24);
	const agent = runningAgent();
	const session = { subscribe: () => () => {}, messages: [{ role: "user", content: "find the parser" }], thinkingLevel: "low" };
	const client = {
		list: () => [agent],
		get: (id) => (id === agent.id ? agent : undefined),
		session: (id) => (id === agent.id ? session : undefined),
	};
	const panel = new AgentPanel(() => client);
	const slots = ["spin", "activity", "elapsed"].map((name) => `subagents:preview:${name}:${agent.id}`);
	try {
		panel.attach({ theme, setWidget: (_key, value) => typeof value === "function" && value(tui, {}) });
		tui.doRender();
		assert.equal(panel.openAgent(agent.id), true, "the preview did not open");
		tui.doRender();
		tui.doRender();

		for (const id of slots) assert.ok(placedSlots().some((p) => p.id === id), `${id} is not placed in the preview`);
		assert.equal(fallbackSlots().size, 0, "a preview slot fell back to re-rendering");
		assert.ok(!written(terminal).includes("pi-live"), "marker leaked");

		await sleep(30);
		terminal.out.length = 0;
		terminal.stamps.length = 0;
		assertLiveRate(await cadence(terminal, 5));
	} finally {
		panel.dispose();
	}
	for (const id of slots) assert.ok(!liveState.slots.has(id), `${id} outlived the preview`);
});

stopWindows();
delete globalThis[Symbol.for("pi.neo-pi.windows.v3")];

// ── view-repaint ────────────────────────────────────────────────────────────

await check("requestRepaint drops only the component's cache entry and requests a view frame", async () => {
	const { tui } = screen();
	// pi's fullscreen dock: a VStack of plain Containers, one of which holds the animated component.
	const a = line(() => "a");
	const holder = new Container();
	const b = line(() => "b");
	holder.addChild(b);
	tui.setLayoutRoot(new VStack([{ component: a }, { component: holder }]));
	tui.doRender();
	let view = 0;
	let full = 0;
	tui.requestViewRender = () => view++;
	tui.requestRender = () => full++;
	tui.contentChanged = false;
	const cache = tui.currentLayout?.renderCache;
	assert.ok(cache instanceof Map, "no render cache to test against");
	const before = [...cache.keys()].length;
	requestRepaint(tui, b);
	assert.equal(view, 1, "no view frame");
	assert.equal(full, 0);
	assert.ok([...cache.keys()].length < before, "nothing dropped");
	assert.ok(!cache.has(holder), "the holder's entry is still cached");
	assert.ok(cache.has(a), "dropped an unrelated entry");
});

await check("requestRepaint falls back to a full render when the component is not in the cache", async () => {
	const { tui } = screen();
	tui.addChild(line(() => "a"));
	tui.doRender();
	let view = 0;
	let full = 0;
	tui.requestViewRender = () => view++;
	tui.requestRender = () => full++;
	tui.contentChanged = false;
	requestRepaint(tui, { render: () => [], invalidate() {} });
	assert.deepEqual({ view, full }, { view: 0, full: 1 });
});

for (const old of screens.splice(0)) old.stopped = true;
for (const id of ids) dropLive(id);
reporter.finish("live-glyphs");
