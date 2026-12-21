/**
 * neo-pi's notices surface: pi's transcript keeps its line while the notice is recorded, an id
 * replaces in place, a timeout expires, history is capped, `show: "covered"` waits for a covering
 * layout, both views draw (non-capturing float and content-sized msg window), and the pager lists
 * the history in order and closes on q.
 *
 * Run: node tests/test-neo-pi-notices.mjs
 */

import assert from "node:assert/strict";
import {  mkdtempSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReporter, jiti, loadExtension, PI, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
const dir = mkdtempSync(join(tmpdir(), "neo-pi-notices-"));
process.env.PI_CODING_AGENT_DIR = dir;

const { check: test, checkAsync: testAsync, finish } = createReporter();
const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
const client = await jiti.import(new URL("../src/api/client.ts", import.meta.url).pathname);
const noticeState = await jiti.import(new URL("../src/notices/state.ts", import.meta.url).pathname);
const pager = await jiti.import(new URL("../src/notices/pager.ts", import.meta.url).pathname);
const userConfig = await jiti.import(new URL("../src/host/user-config.ts", import.meta.url).pathname);
const neo = client.neo;

const COLUMNS = 80;
const ROWS = 20;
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
const tui = new piTui.TuiAltScreen(terminal);
tui.altScreenActive = true;

const chat = new piTui.Container();
chat.addChild(new agent.UserMessageComponent("message 0"));
const transcript = new piTui.ScrollView(chat, { primary: true, follow: "end" });
const editor = {
	actionHandlers: new Map(),
	layoutText: () => [{ text: "prompt", hasCursor: true }],
	isShowingAutocomplete: () => false,
	render: () => ["prompt"],
	invalidate() {},
};
const editorSlot = new piTui.Container();
editorSlot.addChild(editor);
const dock = new piTui.VStack([
	{ component: editorSlot, shrink: 1, minSize: 1 },
]);
const root = new piTui.VStack([
	{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
	{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
]);

let listener;
const ctx = {
	mode: "tui",
	cwd: dir,
	hasUI: true,
	ui: {
		theme,
		setStatus() {},
		setWidget: (_key, value) => typeof value === "function" && value(tui, {}),
		notify: () => {},
		editor: async () => {},
		onTerminalInput: (fn) => {
			listener = fn;
			return () => (listener = undefined);
		},
	},
};
let handlers = new Map();
let commands = new Map();
async function install(factory) {
	const nextHandlers = new Map();
	const nextCommands = new Map();
	factory({
		on: (name, fn) => {
			nextHandlers.set(name, fn);
			return () => {
				if (nextHandlers.get(name) === fn) nextHandlers.delete(name);
			};
		},
		registerCommand: (name, definition) => nextCommands.set(name, definition),
		registerEntryRenderer() {},
		appendEntry() {},
	});
	handlers = nextHandlers;
	commands = nextCommands;
}
await install(await loadExtension("src/extension/index.ts"));
tui.setLayoutRoot(root);
tui.setFocus(editor);
await handlers.get("session_start")({}, ctx);

api.registerContext({ id: "cover", modes: { normal: true }, defaultMode: "normal" });
const coverBuf = api.createBuf({ context: "cover", render: () => ["COVER"] });

const frame = () => {
	tui.doRender();
	tui.doRender();
	return tui.previousScreen;
};
const plain = (line) => line.replace(/\x1b\[[0-9;]*m/g, "").replace(/\x1b\]8;;\x07/g, "");
const screen = () => frame().map(plain).join("\n");
const press = (data) => {
	listener(data);
	return frame();
};
const state = () => globalThis[Symbol.for("pi.neo-pi.windows.v3")];
const winOfContext = (context) => api.listWins().find((win) => win.buf.context === context);
const heightOf = (win) => state()?.mount?.rects.get(win.view)?.height ?? 0;

function configure(config) {
	writeFileSync(join(dir, "neo-pi.json"), JSON.stringify(config));
	const loaded = userConfig.loadUserConfig();
	loaded.dispose();
	return loaded;
}

function resetNotices() {
	noticeState.clearNotices();
	noticeState.setNoticeSettings({ view: "float", show: "covered", timeout: 4000, errorTimeout: 8000, history: 500 });
}

function cleanup() {
	pager.closePager();
	resetNotices();
}

test("pi's showError, showWarning and showStatus still append to the transcript and record notices", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	const fakeChat = new piTui.Container();
	const fakeMode = { chatContainer: fakeChat, outputPad: 0, ui: { requestRender() {} } };
	for (const [method, kind] of [["showError", "error"], ["showWarning", "warning"], ["showStatus", "info"]]) {
		const before = fakeChat.children.length;
		agent.InteractiveMode.prototype[method].call(fakeMode, `from ${method}`);
		assert.equal(fakeChat.children.length, before + 2, `${method} did not append its transcript line`);
		assert.ok(
			noticeState.visibleNotices().some((notice) => notice.message === `from ${method}` && notice.kind === kind),
			`${method} did not record a ${kind} notice`,
		);
	}
});

test("a notice with an existing id replaces the earlier one in place", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("first text", { id: "same", kind: "warning" });
	neo.notify("second text", { id: "same", kind: "warning" });
	frame();
	const visible = noticeState.visibleNotices();
	assert.equal(visible.length, 1, "the replacement left two visible notices");
	assert.equal(visible[0].message, "second text");
	assert.match(screen(), /second text/);
	assert.doesNotMatch(screen(), /first text/);
});

await testAsync("a notice expires after its timeout but stays in the history", async () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("short lived", { timeout: 25 });
	assert.equal(noticeState.visibleNotices().length, 1);
	await new Promise((resolve) => setTimeout(resolve, 80));
	assert.equal(noticeState.visibleNotices().length, 0, "the notice did not expire");
	assert.ok(noticeState.noticeHistory().some((entry) => entry.message === "short lived"), "the history lost the expired notice");
	assert.equal(tui.hasOverlay(), false, "the float stayed in pi-tui's overlay stack after its notice expired");
	frame();
	assert.doesNotMatch(screen(), /short lived/);
});

test("the history ring is capped at the configured history size, newest last", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 3 } });
	noticeState.clearNotices();
	for (let index = 0; index < 5; index++) neo.notify(`history ${index}`, { kind: "info" });
	assert.deepEqual(
		noticeState.noticeHistory().map((entry) => entry.message),
		["history 2", "history 3", "history 4"],
		"the history ring kept the wrong entries or order",
	);
});

test("with show covered the view stays empty until a covering layout opens", () => {
	cleanup();
	configure({ messages: { view: "both", show: "covered", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("covered notice", { kind: "warning" });
	frame();
	assert.ok(!screen().includes("covered notice"), "the notice drew without a covering layout");
	assert.equal(tui.hasOverlay(), false, "the float overlay exists without a covering layout");
	const msgWin = winOfContext("msg");
	assert.ok(msgWin !== undefined, "the window view added no msg window");
	assert.equal(heightOf(msgWin), 0, "the msg window took rows without a covering layout");

	const layout = api.openLayout({ buf: coverBuf }, { cover: "screen" });
	frame();
	assert.ok(screen().includes("covered notice"), "the notice did not appear under a covering layout");
	assert.ok(heightOf(msgWin) > 0, "the msg window did not take rows under a covering layout");
	assert.equal(tui.hasOverlay(), true, "the float overlay did not appear under a covering layout");
	layout.close();
	frame();
	assert.ok(!screen().includes("covered notice"), "the notice stayed after the cover closed");
	assert.equal(tui.hasOverlay(), false, "the float stayed in pi-tui's overlay stack after the cover closed");
});

test("the float view draws in a non-focusable float window and never takes the keyboard", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	tui.setFocus(editor);
	neo.notify("float notice", { kind: "warning" });
	frame();
	assert.match(screen(), /float notice/);
	const floatWin = winOfContext("msg");
	assert.ok(floatWin !== undefined, "the float view has no window");
	assert.ok(state().floats.some((entry) => entry.win === floatWin), "the float view opened a window in the tree");
	assert.equal(floatWin.focusable, false, "the float window is one ctrl+w cycling stops at");
	assert.equal(tui.getFocusedComponent(), editor, "the float overlay took keyboard focus");
});

test("the window view draws in a msg window that takes rows only while notices show", () => {
	cleanup();
	configure({ messages: { view: "window", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("window notice", { kind: "error" });
	frame();
	const msgWin = winOfContext("msg");
	assert.ok(msgWin !== undefined, "the window view added no msg window");
	assert.ok(heightOf(msgWin) > 0, "the msg window took no rows for a notice");
	assert.match(screen(), /window notice/);
	assert.equal(tui.hasOverlay(), false, "the window view also showed the float");
	noticeState.clearNotices();
	frame();
	assert.equal(heightOf(msgWin), 0, "the msg window kept rows after its notice went away");
});

test("the both view draws the float and the msg window", () => {
	cleanup();
	configure({ messages: { view: "both", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("both notice", { kind: "progress" });
	frame();
	assert.equal(tui.hasOverlay(), true, "the both view did not show the float");
	const msgWin = winOfContext("msg");
	assert.ok(msgWin !== undefined && heightOf(msgWin) > 0, "the both view did not show the msg window");
	const text = screen();
	assert.ok(text.split("both notice").length - 1 >= 2, "both views did not draw the notice");
});

test("the pager lists history newest last and closes on q", () => {
	cleanup();
	configure({ messages: { view: "float", show: "covered", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("older message", { kind: "info" });
	neo.notify("newer message", { kind: "warning" });
	assert.equal(pager.openPager(), true, "the pager did not open");
	frame();
	const text = screen();
	assert.ok(text.includes("older message") && text.includes("newer message"), "the pager did not list the history");
	assert.ok(text.indexOf("older message") < text.indexOf("newer message"), "the pager did not list newest last");
	press("q");
	assert.ok(!api.listWins().some((win) => win.buf.context === "messages.pager"), "q did not close the pager");
	assert.ok(!screen().includes("older message"), "q did not close the pager");
});

test("the float hides while the pager is open and comes back when it closes", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("before pager", { kind: "info" });
	frame();
	assert.equal(tui.hasOverlay(), true, "the float did not show before the pager");
	assert.equal(pager.openPager(), true, "the pager did not open");
	frame();
	assert.equal(tui.hasOverlay(), false, "the float stayed over the pager");
	assert.ok(!screen().includes("│ before pager"), "the float frame drew over the pager");
	neo.notify("during pager", { kind: "warning" });
	frame();
	assert.equal(tui.hasOverlay(), false, "a notice during the pager showed the float");
	assert.match(screen(), /during pager/, "the pager did not list a notice that arrived while it was open");
	press("q");
	assert.equal(tui.hasOverlay(), true, "the float did not come back after the pager closed");
});

test("a closed pager layout is not reused after another covering layout takes the screen", () => {
	cleanup();
	configure({ messages: { view: "float", show: "covered", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("pager history", { kind: "info" });
	assert.equal(pager.openPager(), true, "the pager did not open");
	frame();
	assert.ok(winOfContext("messages.pager") !== undefined, "the first pager did not open");
	const other = api.openLayout({ buf: coverBuf }, { cover: "screen" });
	frame();
	assert.ok(winOfContext("messages.pager") === undefined, "the other covering layout did not replace the pager");
	assert.equal(pager.openPager(), true, "openPager refused after another covering layout");
	frame();
	assert.ok(winOfContext("messages.pager") !== undefined, "openPager treated the closed pager layout as open");
	pager.closePager();
	other.close();
	frame();
});

test("g < opens the message history pager through the keymap", () => {
	cleanup();
	configure({ messages: { view: "float", show: "covered", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	frame();
	const session = api.listWins().find((win) => win.buf === api.sessionBuf());
	assert.ok(session !== undefined, "there is no session window");
	api.setCurrentWin(session);
	frame();
	listener("g");
	listener("<");
	frame();
	assert.ok(winOfContext("messages.pager") !== undefined, "g < did not open the pager");
	press("q");
	assert.ok(winOfContext("messages.pager") === undefined, "q did not close the pager opened by g <");
});

await testAsync("/neo-pi messages opens the pager", async () => {
	cleanup();
	configure({ messages: { view: "float", show: "covered", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	const command = commands.get("neo-pi");
	assert.ok(command !== undefined, "the /neo-pi command was not registered");
	await command.handler("messages", ctx);
	frame();
	assert.ok(winOfContext("messages.pager") !== undefined, "/neo-pi messages did not open the pager");
	press("q");
	assert.ok(winOfContext("messages.pager") === undefined, "q did not close the pager opened by /neo-pi messages");
});

test("a malformed messages section reports every problem and keeps the defaults", () => {
	cleanup();
	const loaded = configure({
		messages: { view: "bogus", show: "sometimes", timeout: -1, errorTimeout: "slow", history: 1.5, extra: true },
	});
	const text = loaded.diagnostics.map((diagnostic) => diagnostic.message).join("\n");
	assert.match(text, /unknown key "messages\.extra"/, text);
	assert.match(text, /messages\.view must be/, text);
	assert.match(text, /messages\.show must be/, text);
	assert.match(text, /messages\.timeout/, text);
	assert.match(text, /messages\.errorTimeout/, text);
	assert.match(text, /messages\.history must be/, text);
	assert.deepEqual(noticeState.noticeSettings(), {
		view: "float",
		show: "covered",
		timeout: 4000,
		errorTimeout: 8000,
		history: 500,
	});
});

await testAsync("a reload closes the pager on session_shutdown and keeps it closed after session_start", async () => {
	cleanup();
	configure({ messages: { view: "float", show: "covered", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("reload pager notice", { kind: "info" });
	assert.equal(pager.openPager(), true, "the pager did not open");
	frame();
	assert.ok(winOfContext("messages.pager") !== undefined, "the pager did not open before the reload");
	// pi emits session_shutdown with reason "reload" before it re-evaluates the modules.
	await handlers.get("session_shutdown")({ reason: "reload" });
	assert.ok(winOfContext("messages.pager") === undefined, "session_shutdown with reason reload did not close the pager");
	assert.equal(state().covers.size, 0, "the pager cover token survived session_shutdown");
	await install(await loadExtension("src/extension/index.ts"));
	await handlers.get("session_start")({}, ctx);
	frame();
	assert.ok(winOfContext("messages.pager") === undefined, "the pager reopened across the reload");
	assert.ok(
		noticeState.noticeHistory().some((entry) => entry.message === "reload pager notice"),
		"the reload dropped the message history",
	);
	assert.equal(pager.openPager(), true, "the pager did not open again after the reload");
	frame();
	press("q");
	assert.ok(winOfContext("messages.pager") === undefined, "q did not close the pager reopened after a reload");
});

test("a visible float is removed before pi switches TUI mode", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("switch notice", { kind: "info" });
	frame();
	assert.equal(tui.hasOverlay(), true, "the float did not show before the switch");
	let overlayWhenChecked;
	const fake = {
		renderer: {
			mode: "fullscreen",
			get hasOverlayEntries() {
				overlayWhenChecked = tui.hasOverlay();
				return true;
			},
		},
	};
	const switched = agent.InteractiveMode.prototype.switchTuiMode.call(fake, "regular");
	assert.equal(switched, false, "the fake switch unexpectedly succeeded");
	assert.equal(overlayWhenChecked, false, "switchTuiMode saw the float still in pi-tui's overlay stack");
	frame();
	assert.equal(tui.hasOverlay(), true, "the float did not come back after the refused switch");
});

test("no notice visible leaves the float out of pi-tui's overlay stack", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("temporary notice", { kind: "info" });
	frame();
	assert.equal(tui.hasOverlay(), true, "the float did not show");
	noticeState.clearNotices();
	frame();
	assert.equal(tui.hasOverlay(), false, "the float stayed in pi-tui's overlay stack with no visible notice");
});

test("the msg window joins the tree after it is no longer a column split", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	frame();
	const session = api.listWins().find((win) => win.buf === api.sessionBuf());
	assert.ok(session !== undefined, "there is no session window");
	api.openWin(coverBuf, false, { split: "right" });
	frame();
	for (const win of api.listWins()) {
		if (win !== session) api.winClose(win);
	}
	frame();
	const tree = state().tree;
	assert.ok(!(tree.kind === "split" && tree.dir === "col"), "the tree is still a column split");
	configure({ messages: { view: "window", show: "always", timeout: 100000, history: 500 } });
	frame();
	assert.ok(winOfContext("msg") !== undefined, "the msg window was not added after the tree changed shape");
	neo.notify("after move notice", { kind: "info" });
	frame();
	const msgWin = winOfContext("msg");
	assert.ok(msgWin !== undefined && heightOf(msgWin) > 0, "the msg window did not draw after the tree changed shape");
	assert.match(screen(), /after move notice/);
});

test("a float row replaces control characters and terminal escapes but keeps its kind colour", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("a\rb\x1b[2J", { kind: "warning" });
	frame();
	const text = screen();
	assert.ok(!text.includes("\r"), "a raw carriage return reached the screen");
	assert.ok(!text.includes("\x1b[2J"), "a raw escape sequence reached the screen");
	assert.match(text, /a b/, "the sanitized notice text is missing");
	const raw = frame().join("\n");
	const warningOpen = theme.fg("warning", "X").split("X")[0];
	assert.ok(raw.includes(warningOpen), "the warning colour neo-pi adds was stripped");
});

test("the float comes off the renderer when fullscreen ends and draws again on the next mount", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("mount float notice", { kind: "warning" });
	frame();
	assert.equal(tui.hasOverlay(), true, "the float did not show");
	const floatWin = winOfContext("msg");
	assert.ok(floatWin !== undefined, "the float view has no window");
	// Leaving fullscreen detaches every float: the window stays open, with nothing drawn in regular
	// mode, and the next mount attaches its overlay again.
	tui.setLayoutRoot(undefined);
	assert.equal(tui.hasOverlay(), false, "the float stayed on the renderer after fullscreen ended");
	assert.ok(api.listWins().includes(floatWin), "leaving fullscreen closed the float window");
	tui.setLayoutRoot(root);
	frame();
	assert.equal(tui.hasOverlay(), true, "the next mount did not attach the float again");
	assert.match(screen(), /mount float notice/, "the float did not draw on the next mount");
});

test("a terminal resize resizes the float", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	const bounds = () => state().floats.find((entry) => entry.win === winOfContext("msg"))?.handle?.getBounds();
	terminal.columns = 20;
	try {
		neo.notify("resize notice that is longer than twenty columns", { kind: "info" });
		frame();
		const narrow = bounds().width;
		assert.ok(narrow <= 19, `the float was wider than the narrow terminal: ${narrow}`);
		terminal.columns = 80;
		frame();
		const wide = bounds().width;
		assert.ok(wide > narrow, `the float kept its narrow width ${narrow} after growing to ${wide}`);
	} finally {
		terminal.columns = COLUMNS;
	}
});

test("a narrow terminal leaves the float out of pi-tui's overlay stack", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	try {
		terminal.columns = 5;
		neo.notify("too narrow notice", { kind: "info" });
		frame();
		assert.equal(tui.hasOverlay(), false, "the float stayed in the overlay stack while it drew no rows");
		assert.ok(!screen().includes("too narrow notice"), "the narrow float still drew");
		terminal.columns = 80;
		frame();
		assert.equal(tui.hasOverlay(), true, "the float did not come back after the terminal widened");
		assert.match(screen(), /too narrow notice/);
	} finally {
		terminal.columns = COLUMNS;
	}
});

test("consecutive showStatus calls replace one visible notice while the history keeps both", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	const fakeChat = new piTui.Container();
	const fakeMode = { chatContainer: fakeChat, outputPad: 0, ui: { requestRender() {} } };
	agent.InteractiveMode.prototype.showStatus.call(fakeMode, "status one");
	agent.InteractiveMode.prototype.showStatus.call(fakeMode, "status two");
	assert.equal(fakeChat.children.length, 2, "pi did not replace its transcript status line");
	const visible = noticeState.visibleNotices();
	assert.equal(visible.length, 1, "the visible notices did not follow pi's replacement rule");
	assert.equal(visible[0].message, "status two");
	assert.deepEqual(
		noticeState.noticeHistory().map((entry) => entry.message),
		["status one", "status two"],
		"the history did not keep the replaced status line",
	);
	frame();
	assert.match(screen(), /status two/);
	assert.doesNotMatch(screen(), /status one/);
	fakeChat.addChild(new piTui.Spacer(1));
	agent.InteractiveMode.prototype.showStatus.call(fakeMode, "status three");
	assert.equal(fakeChat.children.length, 5, "pi did not append a new status line after another transcript child");
	assert.equal(noticeState.visibleNotices().length, 2, "a separated showStatus did not add a visible notice");
	assert.deepEqual(
		noticeState.noticeHistory().map((entry) => entry.message),
		["status one", "status two", "status three"],
	);
});

test("a missing, broken or section-less config resets the messages settings to defaults", () => {
	const custom = { view: "window", show: "always", timeout: 123, errorTimeout: 456, history: 7 };
	const defaults = { view: "float", show: "covered", timeout: 4000, errorTimeout: 8000, history: 500 };
	cleanup();
	configure({ messages: custom });
	assert.deepEqual(noticeState.noticeSettings(), custom);
	configure({});
	assert.deepEqual(noticeState.noticeSettings(), defaults, "removing the messages section kept the old settings");
	configure({ messages: custom });
	writeFileSync(join(dir, "neo-pi.json"), "{ broken");
	const broken = userConfig.loadUserConfig();
	broken.dispose();
	assert.deepEqual(noticeState.noticeSettings(), defaults, "a broken config kept the old messages settings");
	assert.ok(broken.diagnostics.some((diagnostic) => diagnostic.level === "error"), "a broken config reported no error");
	configure({ messages: custom });
	unlinkSync(join(dir, "neo-pi.json"));
	const missing = userConfig.loadUserConfig();
	missing.dispose();
	assert.deepEqual(noticeState.noticeSettings(), defaults, "a missing config kept the old messages settings");
});

test("replacing a notice by id updates its history entry in place while it is the newest", () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	for (let step = 0; step < 5; step++) neo.notify(`progress ${step}`, { id: "job" });
	assert.deepEqual(
		noticeState.noticeHistory().map((entry) => entry.message),
		["progress 4"],
		"the replacement added a new history entry instead of updating its own",
	);
	neo.notify("other notice");
	neo.notify("progress 5", { id: "job" });
	assert.deepEqual(
		noticeState.noticeHistory().map((entry) => entry.message),
		["progress 4", "other notice", "progress 5"],
		"a replacement behind a newer entry broke the newest-last order",
	);
});

await testAsync("null options, a NaN timeout and an infinite timeout behave", async () => {
	cleanup();
	configure({ messages: { view: "float", show: "always", timeout: 25, history: 500 } });
	noticeState.clearNotices();
	assert.doesNotThrow(() => neo.notify("null options", null), "null options threw");
	assert.ok(noticeState.visibleNotices().some((notice) => notice.message === "null options"));
	neo.notify("nan timeout", { timeout: Number.NaN });
	neo.notify("infinite timeout", { timeout: Number.POSITIVE_INFINITY });
	await new Promise((resolve) => setTimeout(resolve, 80));
	const visible = noticeState.visibleNotices();
	assert.ok(!visible.some((notice) => notice.message === "nan timeout"), "a NaN timeout did not use the configured default");
	assert.ok(visible.some((notice) => notice.message === "infinite timeout"), "an infinite timeout expired");
});

for (const view of ["window", "both"]) {
	test(`with view ${view} the msg window takes 0 rows while the pager is open`, () => {
		cleanup();
		configure({ messages: { view, show: "always", timeout: 100000, history: 500 } });
		noticeState.clearNotices();
		neo.notify("pager covers notice", { kind: "info" });
		frame();
		const msgWin = winOfContext("msg");
		assert.ok(msgWin !== undefined && heightOf(msgWin) > 0, "the msg window drew no rows before the pager opened");
		assert.equal(pager.openPager(), true, "the pager did not open");
		frame();
		assert.equal(heightOf(msgWin), 0, "the msg window kept rows while the pager was open");
		assert.equal(screen().split("pager covers notice").length - 1, 1, "the notice did not draw exactly once with the pager open");
		press("q");
		frame();
		assert.ok(heightOf(msgWin) > 0, "the msg window did not come back after the pager closed");
	});
}

await testAsync("session_shutdown closes the pager and keeps notices and history", async () => {
	cleanup();
	configure({ messages: { view: "float", show: "covered", timeout: 100000, history: 500 } });
	noticeState.clearNotices();
	neo.notify("shutdown notice", { kind: "warning" });
	assert.equal(pager.openPager(), true, "the pager did not open");
	frame();
	assert.ok(winOfContext("messages.pager") !== undefined, "the pager did not open before shutdown");
	assert.equal(state().covers.size, 1, "the pager did not hold the screen");
	await handlers.get("session_shutdown")({ reason: "shutdown" });
	assert.ok(winOfContext("messages.pager") === undefined, "the pager layout survived session_shutdown");
	assert.equal(state().covers.size, 0, "the pager cover token survived session_shutdown");
	assert.ok(
		noticeState.visibleNotices().some((notice) => notice.message === "shutdown notice"),
		"session_shutdown dropped the visible notices",
	);
	assert.ok(
		noticeState.noticeHistory().some((entry) => entry.message === "shutdown notice"),
		"session_shutdown dropped the history",
	);
});


cleanup();
finish("neo-pi notices");
