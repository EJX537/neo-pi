/**
 * The defects an adversarial review found in neo-pi's patching and its load-time listeners.
 *
 * - A layer on the TUI must keep running after /settings builds another renderer, and after the
 *   module is re-evaluated by a /reload.
 * - A /reload must leave the listener count, the cell commands and their layer as it found them.
 * - The wheel curve must reach a fullscreen renderer pi starts after a regular-mode session.
 * - A refusal a layer cannot write must not drop the layer and let the reload through.
 * - A hold whose release never runs must not lock /reload until pi restarts.
 *
 * Run: node tests/test-neo-pi-patch-review.mjs
 */
import assert from "node:assert/strict";
import {  join } from "node:path";
import { createReporter, jiti, loadExtension, PI, src, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);

const { check, checkAsync, finish } = createReporter();
/** Each call re-evaluates the module, as a /reload does; the state they share lives on globalThis. */
const load = (relative) => jiti.import(src(relative));

/** pi's terminal, shared by both renderers across a TUI-mode switch. */
const terminal = () => ({
	columns: 80,
	rows: 24,
	writes: 0,
	write() {
		this.writes++;
	},
	start() {},
	stop() {},
	hideCursor() {},
	showCursor() {},
});

/** A fullscreen renderer pi has started: a frame needs pi's layout root, the wheel an auto curve. */
const altScreen = (term) => {
	const screen = new piTui.TuiAltScreen(term, false, undefined, { wheelScrollLines: "auto" });
	screen.altScreenActive = true;
	const document = new piTui.Container();
	document.addChild(new piTui.Container());
	const transcript = new piTui.ScrollView(document, { primary: true, follow: "end" });
	screen.setLayoutRoot(
		new piTui.VStack([
			{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
			{ component: new piTui.Container(), basis: "auto", grow: 0, shrink: 1, minSize: 1 },
		]),
	);
	return screen;
};

/** pi as an extension factory sees it: handlers per event, and the options each command was given. */
const fakePi = () => {
	const handlers = new Map();
	const commands = new Map();
	return {
		handlers,
		commands,
		on(name, handler) {
			handlers.set(name, [...(handlers.get(name) ?? []), handler]);
			return () => handlers.set(name, (handlers.get(name) ?? []).filter((each) => each !== handler));
		},
		registerCommand(name, options) {
			commands.set(name, options);
		},
		registerEntryRenderer() {},
		appendEntry() {},
	};
};

/** Fire an event the way pi does: every handler for it, in the order they were added. */
const fire = async (pi, name, event = {}, ctx = sessionCtx()) => {
	for (const handler of pi.handlers.get(name) ?? []) await handler(event, ctx);
};

/** A session with no fullscreen renderer: the widget factory hands pi's regular-mode screen back. */
const sessionCtx = (screen = { mode: "regular" }) => ({
	mode: "tui",
	hasUI: true,
	cwd: process.cwd(),
	isIdle: () => true,
	isProjectTrusted: () => true,
	ui: {
		theme: { fg: (_c, s) => s, bold: (s) => s, getFgAnsi: () => "" },
		setStatus() {},
		setWidget: (key, value) => typeof value === "function" && value(screen, {}),
		notify() {},
		editor: async () => {},
		onTerminalInput: () => () => {},
	},
});

// ── a layer on the renderer outlives a TUI-mode switch ───────────────────────

await checkAsync("a layer on the renderer's frame and kitty prep keeps running after a TUI-mode switch", async () => {
	const patchApi = await load("src/patch/index.ts");
	const { tuiRender, tuiPrepareKitty } = await load("src/patch/targets.ts");
	const term = terminal();
	let live = altScreen(term);
	// What /settings leaves behind: the same proxy, a renderer it forwards to instead.
	const proxy = createInteractiveTuiReference(() => live);
	const seen = { frame: 0, kitty: 0 };
	const undo = [
		patchApi.patch(tuiRender, { owner: "test.review.frame", around(next) { seen.frame++; return next(); } }),
		patchApi.patch(tuiPrepareKitty, { owner: "test.review.kitty", around(next, screen) { seen.kitty++; return next(screen); } }),
	];
	try {
		const frame = () => {
			proxy.doRender();
			proxy.prepareKittyScreen([]);
		};
		frame();
		assert.deepEqual(seen, { frame: 1, kitty: 1 }, "a layer did not run on the first renderer");
		live = altScreen(term);
		frame();
		assert.deepEqual(seen, { frame: 2, kitty: 2 }, "a layer stopped running at the switch");
	} finally {
		for (const step of undo) step?.();
	}
});

await checkAsync("a /reload replaces the layer on the renderer class, and the new copy runs on the renderer pi builds next", async () => {
	const before = await load("src/patch/index.ts");
	const { tuiRender } = await load("src/patch/targets.ts");
	const term = terminal();
	let live = altScreen(term);
	const proxy = createInteractiveTuiReference(() => live);
	let calls = 0;
	const layer = { owner: "test.review.reload", around(next) { calls++; return next(); } };
	before.patch(tuiRender, layer);
	proxy.doRender();
	assert.equal(calls, 1, "the layer did not run on the renderer it was installed for");

	// pi re-evaluates the modules: a fresh copy of patch.ts, one registry on globalThis.
	const after = await load("src/patch/index.ts");
	after.patch(tuiRender, layer);
	live = altScreen(term);
	proxy.doRender();
	assert.equal(calls, 2, "the reloaded layer runs once, on the renderer built after the reload");
});

await checkAsync("the terminal write layer keeps running across a switch, since both renderers write through one terminal", async () => {
	const patchApi = await load("src/patch/index.ts");
	const { terminalWrite } = await load("src/patch/targets.ts");
	const term = terminal();
	let live = altScreen(term);
	const proxy = createInteractiveTuiReference(() => live);
	let writes = 0;
	const undo = patchApi.patch(terminalWrite(proxy), { owner: "test.review.write", around(next, data) { writes++; return next(data); } });
	try {
		proxy.doRender();
		live = altScreen(term);
		proxy.doRender();
		assert.equal(writes, 2, "a write no longer goes through the layer");
	} finally {
		undo?.();
	}
});

// ── a /reload leaves nothing behind ──────────────────────────────────────────

const surfacesApi = await load("src/host/surfaces.ts");
const core = await load("src/core/index.ts");

await checkAsync("loading and shutting neo-pi down leaves the listener count and the commands it started with", async () => {
	const counters = () => ({
		listeners: surfacesApi.surfaces().listeners.size,
		commands: core.registry().commands.size,
		layers: core.registry().layers.size,
	});
	const before = counters();
	for (let cycle = 1; cycle <= 3; cycle++) {
		const pi = fakePi();
		const factory = await loadExtension("src/extension/index.ts");
		factory(pi);
		assert.equal(surfacesApi.surfaces().listeners.size, before.listeners, "a load registers no cursor watch");
		await fire(pi, "session_shutdown", { reason: "reload" });
		assert.deepEqual(counters(), before, `cycle ${cycle} left something behind`);
	}
});

await checkAsync("after a shutdown in regular mode, /neo-pi has no context to complain about", async () => {
	const pi = fakePi();
	const factory = await loadExtension("src/extension/index.ts");
	factory(pi);
	// Regular mode: no fullscreen renderer, so nothing registers the `session` context the
	// load's cell commands bind to.
	await fire(pi, "session_start");
	await fire(pi, "session_shutdown", { reason: "reload" });
	assert.deepEqual(core.compile(core.registry()).diagnostics, [], "a command outlived the session it belongs to");
});

// ── the wheel reaches a renderer pi starts later ─────────────────────────────

await checkAsync("the wheel curve installs on the fullscreen renderer pi starts after a regular-mode session", async () => {
	const patchApi = await load("src/patch/index.ts");
	const { tuiStart, wheelScrollNext } = await load("src/patch/targets.ts");
	const { owners } = await load("src/patch/patch.ts");
	const { installWheel } = await load("src/wheel/index.ts");
	const term = terminal();
	let current = new piTui.TuiMainScreen(term);
	const proxy = createInteractiveTuiReference(() => current);
	const pi = fakePi();
	installWheel(pi);
	await pi.handlers.get("session_start")[0]({}, {
		mode: "tui",
		hasUI: true,
		cwd: process.cwd(),
		ui: { notify() {}, setWidget: (key, value) => typeof value === "function" && value(proxy, {}) },
	});
	assert.deepEqual(owners(wheelScrollNext(proxy)), [], "a regular-mode renderer has no accelerator to patch");

	// The innermost layer stands in for pi's start, which needs a real terminal.
	const stopStart = patchApi.patch(tuiStart, { owner: "test.review.no-start", order: -1000, around() {} });
	try {
		// /settings: a fullscreen renderer, started. No session event comes with it.
		current = altScreen(term);
		proxy.start();
		assert.deepEqual(owners(wheelScrollNext(proxy)), ["neo-pi.wheel"], "the wheel did not install on the new renderer");

		current.wheelScroll.accelerate = false;
		let now = 0;
		let lines = 0;
		for (let i = 0; i < 8; i++) {
			now += 8;
			lines += current.wheelScroll.next(1, now);
		}
		assert.ok(lines > 8, `8 fast events moved ${lines} lines, which is pi's own curve`);
	} finally {
		stopStart?.();
	}
});

// ── a sideways scroll is not a press ─────────────────────────────────────────

await checkAsync("a horizontal wheel code reaches no component as a press, and a real right-press still does", async () => {
	const { installWheel } = await load("src/wheel/index.ts");
	installWheel(fakePi());
	const screen = altScreen(terminal());
	const seen = [];
	// The renderer's mouse handling, as the layout reaches it after parsing.
	screen.handleMouseEvent = (raw) => seen.push(raw.button);
	// 66 and 67: a trackpad's sideways scroll. 130: a right button with the extended bit.
	for (const code of [66, 67, 130]) {
		assert.deepEqual(screen.handleViewportInput(`\x1b[<${code};10;5M`), { consume: true }, `code ${code} was not consumed`);
	}
	assert.deepEqual(seen, [], `wheel codes reached the mouse handling as presses: ${seen}`);
	screen.handleViewportInput("\x1b[<2;10;5M");
	screen.handleViewportInput("\x1b[<0;10;5M");
	assert.deepEqual(seen, [2, 0], "a right and a left press no longer reach the mouse handling");
});

// ── a refusal that cannot be written still refuses ───────────────────────────

await checkAsync("a warning that throws leaves the reload hold in place and pi's method unrun", async () => {
	const { owners } = await load("src/patch/patch.ts");
	const { interactiveReloadCommand } = await load("src/patch/targets.ts");
	const holds = await load("src/api/reload.ts");
	const release = holds.holdReload("2 subagents are running");
	let reloaded = false;
	const self = {
		session: { isStreaming: false, isCompacting: false },
		showWarning() {
			throw new Error("showWarning moved");
		},
		resetExtensionUI() {
			reloaded = true;
		},
	};
	const logged = [];
	const realWarn = console.warn;
	console.warn = (...args) => logged.push(args.map(String).join(" "));
	try {
		await agent.InteractiveMode.prototype.handleReloadCommand.call(self);
	} finally {
		console.warn = realWarn;
		release();
	}
	assert.equal(reloaded, false, "the reload went past the hold");
	assert.deepEqual(owners(interactiveReloadCommand), ["neo-pi.reload-hold"], "the layer was dropped");
	assert.match(logged.join("\n"), /Cannot reload while 2 subagents are running\./);
});

// ── the way out of a stale hold ──────────────────────────────────────────────

await checkAsync("/neo-pi force-reload drops every hold, names them, and reloads pi", async () => {
	const holds = await load("src/api/reload.ts");
	const pi = fakePi();
	const factory = await loadExtension("src/extension/index.ts");
	factory(pi);
	const { handler } = pi.commands.get("neo-pi");
	const notes = [];
	const reloads = [];
	const ctx = {
		ui: { notify: (message, level) => notes.push([level ?? "info", message]), editor: async () => {} },
		reload: async () => reloads.push("reload"),
	};
	const stale = holds.holdReload("2 subagents are running");
	const released = holds.holdReload("a workflow is running");
	try {
		await handler("force-reload", ctx);
		assert.deepEqual(reloads, ["reload"], "the command did not reload pi");
		assert.deepEqual(holds.activeHolds(), [], "a hold is still refusing reloads");
		assert.deepEqual(notes, [["warning", "neo-pi: dropped 2 reload holds (2 subagents are running; a workflow is running); reloading"]]);
	} finally {
		stale();
		released();
	}
});

await checkAsync("/neo-pi force-reload reloads without a notice when no hold is active", async () => {
	const pi = fakePi();
	const factory = await loadExtension("src/extension/index.ts");
	factory(pi);
	const { handler } = pi.commands.get("neo-pi");
	const notes = [];
	const reloads = [];
	await handler("force-reload", {
		ui: { notify: (message, level) => notes.push([level ?? "info", message]), editor: async () => {} },
		reload: async () => reloads.push("reload"),
	});
	assert.deepEqual(reloads, ["reload"]);
	assert.deepEqual(notes, [["info", "neo-pi: reloading"]]);
});

finish("neo-pi patch review");
