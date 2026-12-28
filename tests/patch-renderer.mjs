/**
 * Patch layers and load-time listeners across the things that replace what they sit on: a renderer pi
 * builds for another TUI mode, and a `/reload` that evaluates every module again.
 */

import assert from "node:assert/strict";
import { createReporter, jiti, loadExtension, PI, src, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);

const { checkAsync, finish } = createReporter();
/** Each call re-evaluates the module, as a /reload does; the state they share lives on globalThis. */
const load = (relative) => jiti.import(src(relative));
const surfacesApi = await load("src/host/surfaces.ts");
const core = await load("src/core/index.ts");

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

finish("neo-pi patch renderer");
