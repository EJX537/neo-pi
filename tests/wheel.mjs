/**
 * The wheel: its curve on a fullscreen renderer pi starts later, and a sideways scroll, which is not a press.
 */

import assert from "node:assert/strict";
import { createReporter, jiti, PI, src, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const { createInteractiveTuiReference } = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/tui-renderer.js`);

const { checkAsync, finish } = createReporter();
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

finish("neo-pi wheel");
