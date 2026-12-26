/**
 * A model-based check of the window state: seeded random sequences of calls from the window api,
 * against the real modules over a real `TuiAltScreen` and a fake terminal, with the state's
 * invariants checked after every call.
 *
 * The invariant set is the one `docs/windows.md` states: every open window is in the tree or in
 * the float list, never both; the current window is open; every tree node names an open window,
 * exactly once, and is its children's parent; a component buffer is shown by one window; one
 * layout covers the screen at a time; no layout holds the screen without a mount; outside a mount
 * only the session window and floats are open; after a frame no split is still pending; a float's
 * overlay sits on the mounted renderer. A failure shrinks to a shorter sequence, and the suite
 * reports the shortest sequence it found.
 *
 * It also checks that a call which throws leaves the state as it was, and reports those breaches
 * separately: a throw after a mutation is a candidate bug, not an invariant of `docs/windows.md`.
 *
 * A breach fails the suite, with the shortest sequence the shrinker found. `PI_MODEL_SEEDS` and
 * `PI_MODEL_STEPS` set the size of the search.
 */

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createReporter, jiti, loadExtension, PI, TUI_ENTRY } from "./harness.mjs";

const piTui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/neo-pi-model-`);

const { check: test, finish } = createReporter();
const api = await jiti.import(new URL("../src/api/index.ts", import.meta.url).pathname);
const windowApi = await jiti.import(new URL("../src/windows/windows.ts", import.meta.url).pathname);
const mountApi = await jiti.import(new URL("../src/windows/mount.ts", import.meta.url).pathname);

const COLUMNS = 60;
const ROWS = 14;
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
for (let i = 0; i < 3; i++) {
	chat.addChild(new agent.UserMessageComponent(`message ${i}`));
	chat.addChild(new piTui.Spacer(1));
}
const doc = new piTui.Container();
doc.addChild(chat);
const transcript = new piTui.ScrollView(doc, { primary: true, follow: "end" });
const editor = {
	actionHandlers: new Map(),
	layoutText: () => [{ text: "prompt", hasCursor: true }],
	isShowingAutocomplete: () => false,
	render: () => ["prompt"],
	handleInput() {},
	invalidate() {},
};
const pendingSlot = new piTui.Container();
const statusSlot = new piTui.Container();
const widgetsAboveSlot = new piTui.Container();
const widgetsBelowSlot = new piTui.Container();
const footerSlot = new piTui.Container();
const editorSlot = new piTui.Container();
editorSlot.addChild(editor);
const dock = new piTui.VStack([
	{ component: pendingSlot, shrink: 1, minSize: 0 },
	{ component: statusSlot, shrink: 1, minSize: 0 },
	{ component: widgetsAboveSlot, shrink: 1, minSize: 0 },
	{ component: editorSlot, shrink: 1, minSize: 1 },
	{ component: widgetsBelowSlot, shrink: 1, minSize: 0 },
	{ component: footerSlot, shrink: 1, minSize: 0 },
]);
const root = new piTui.VStack([
	{ component: transcript, basis: 0, grow: 1, shrink: 1, minSize: 1 },
	{ component: dock, basis: "auto", grow: 0, shrink: 1, minSize: 1 },
]);
let listener;
const ctx = {
	mode: "tui",
	hasUI: true,
	ui: {
		theme,
		setStatus() {},
		setWidget: (_key, value) => typeof value === "function" && value(tui, {}),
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
tui.setLayoutRoot(root);
tui.setFocus(editor);
await handlers.get("session_start")({}, ctx);
api.registerContext({ id: "tree", modes: { normal: true }, defaultMode: "normal" });
api.registerContext({ id: "side", modes: { normal: true }, defaultMode: "normal" });

const frame = () => {
	tui.doRender();
	tui.doRender();
};

const STATE_KEY = Symbol.for("pi.neo-pi.windows.v3");
const state = () => globalThis[STATE_KEY];

/** Back to one mounted window and no buffers from an earlier run. */
function reset() {
	try {
		const first = api.listWins()[0];
		if (first !== undefined) api.setCurrentWin(first);
	} catch {}
	tui.setLayoutRoot(undefined);
	delete globalThis[STATE_KEY];
	tui.setLayoutRoot(root);
	tui.setFocus(editor);
	for (const slot of [pendingSlot, statusSlot, widgetsAboveSlot, widgetsBelowSlot, footerSlot]) slot.clear();
	editorSlot.clear();
	editorSlot.addChild(editor);
	for (const off of stops.splice(0)) off();
	holds.length = 0;
}

/** Every window node of the tree, with the split that holds it. */
function treeWins(node, parent, out) {
	if (node === undefined) return out;
	if (node.kind === "win") {
		out.push({ node, parent });
		return out;
	}
	if (node.children.length === 0) out.push({ node, parent, empty: true });
	for (const child of node.children) treeWins(child, node, out);
	return out;
}

/** The invariants of `docs/windows.md`, checked on live state. Returns one line per breach. */
function breaches() {
	const s = state();
	const bad = [];
	const fail = (id, detail) => bad.push(`${id}: ${detail}`);
	const wins = [...s.wins.values()];
	if (wins.length === 0) fail("no-windows", "no window is open at all");
	if (wins.length !== api.listWins().length) fail("wins-list", `state has ${wins.length} windows, listWins has ${api.listWins().length}`);
	for (const win of api.listWins()) if (s.wins.get(win.id) !== win) fail("wins-identity", `listed window ${win.id} is not the one in state`);
	const nodes = treeWins(s.tree, undefined, []);
	const floats = new Map();
	for (const entry of s.floats) {
		if (floats.has(entry.win)) fail("float-twice", `float window ${entry.win.id} is listed twice`);
		floats.set(entry.win, entry);
	}
	const inTree = new Map();
	for (const { node, parent, empty } of nodes) {
		if (empty) {
			fail("empty-split", `split ${node.dir} in the tree has no children`);
			continue;
		}
		if (node.parent !== parent) fail("node-parent", `node of window ${node.win?.id} has parent ${node.parent?.kind ?? "none"}, walked from ${parent?.kind ?? "none"}`);
		if (inTree.has(node.win)) fail("node-twice", `window ${node.win.id} is in the tree more than once`);
		inTree.set(node.win, node);
		if (s.wins.get(node.win.id) !== node.win) fail("node-closed", `tree holds window ${node.win.id}, which is not open`);
	}
	for (const [win] of floats) if (s.wins.get(win.id) !== win) fail("float-closed", `float list holds window ${win.id}, which is not open`);
	for (const win of wins) {
		const tree = inTree.has(win);
		const float = floats.has(win);
		if (tree && float) fail("win-both", `window ${win.id} is in the tree and the float list`);
		if (!tree && !float) fail("win-nowhere", `window ${win.id} is open but in neither the tree nor the float list`);
	}
	if (s.current !== undefined && s.wins.get(s.current.id) !== s.current) fail("current-closed", `the current window ${s.current.id} is not open`);
	for (const win of wins) if (s.bufs.get(win.buf?.id) !== win.buf) fail("win-buf", `window ${win.id} shows buffer ${win.buf?.id}, which is not open`);
	for (const buf of [s.session, s.status, s.prompt, s.footer]) if (s.bufs.get(buf.id) !== buf) fail("builtin-buf", `built-in buffer ${buf.id} left the open set`);
	const shown = new Map();
	for (const win of wins) {
		if (win.buf?.kind !== "component") continue;
		if (shown.has(win.buf)) fail("component-twice", `component buffer ${win.buf.id} is shown by windows ${shown.get(win.buf).id} and ${win.id}`);
		shown.set(win.buf, win);
	}
	for (const node of s.pending) if (node.kind !== "split") fail("pending-kind", "a pending node is not a split");
	if (s.covers.size > 1) fail("covers-size", `${s.covers.size} layouts hold the screen`);
	if (s.mount !== undefined && s.tree === undefined) fail("mount-no-tree", "the mount exists with no tree");
	if (s.current === undefined && s.wins.size > 0) fail("current-unset", `${s.wins.size} windows are open and none is current`);
	if (s.mount === undefined && s.covers.size > 0) fail("cover-no-mount", `${s.covers.size} layouts hold the screen with no mount`);
	if (s.mount === undefined) {
		for (const win of wins) if (win !== s.sessionWin && !floats.has(win)) fail("win-outside-mount", `window ${win.id} is open outside fullscreen and is neither the session window nor a float`);
	}
	for (const [win, entry] of floats) {
		if (entry.handle !== undefined && entry.tui !== s.mount?.tui) fail("float-overlay", `float window ${win.id} has an overlay on another renderer`);
	}
	if (s.autoBuf !== undefined && s.bufs.get(s.autoBuf.id) !== s.autoBuf) fail("auto-buf", `the auto-sized buffer ${s.autoBuf.id} is not open`);
	return bad;
}

/** A structural snapshot, for comparing the state across a call that throws. */
function snapshot() {
	const s = state();
	const shape = (node) =>
		node === undefined ? null : node.kind === "win" ? ["win", node.win.id] : ["split", node.dir, node.children.map(shape)];
	return JSON.stringify({
		wins: [...s.wins.values()].map((win) => [win.id, win.buf?.id, win.focusable]),
		tree: shape(s.tree),
		floats: s.floats.map((entry) => entry.win.id),
		current: s.current?.id ?? null,
		pending: [...s.pending].map(shape),
		covers: s.covers.size,
		nextWin: s.nextWin,
		nextBuf: s.nextBuf,
		bufs: [...s.bufs.keys()],
		autoBuf: s.autoBuf?.id ?? null,
		promptHolds: [...s.promptHolds],
		mounted: s.mount !== undefined,
		sessionWin: s.sessionWin?.id ?? null,
	});
}

/** The listeners and holds a run opened, to dispose on the next reset. */
const stops = [];
/** Whether a listener a `reentrant` action opened ran during the step in progress. */
let listenerRan = false;
const holds = [];
/** The layout handles a run opened, for the close action. */
let layouts = [];

const SIDES = ["left", "right", "above", "below"];
const CONTEXTS = ["tree", "side", "session", "input", "status", "footer", "unregistered"];
/** The `ctrl+w` keys, as a user types them. */
const KEYS = ["h", "j", "k", "l", "w", "c", "o", "=", "<", ">", "-", "+", "H", "J", "K", "L", "r", "x"];

function rng(seed) {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** Pick an element of `list` by a fraction; undefined for an empty list or a negative fraction. */
const at = (list, fraction) => (list.length === 0 || !(fraction >= 0) ? undefined : list[Math.min(list.length - 1, Math.floor(fraction * list.length))]);

/**
 * The weights of the action kinds, for a regime. Close-heavy runs shrink the tree to one window
 * quickly, where the tree's edges are: a float there, and the window keys, reach the corner cases
 * that a balanced run reaches only after many steps. Layout-heavy runs stack covering layouts.
 */
const REGIMES = [
	// open-split, open-float, close, set-buf, current, move, config, layout, close-layout, new-buf, delete-buf, resize, key, reentrant, leave, enter, dialog, hold, release, scroll, redraw, float-config, frame
	[16, 11, 10, 8, 8, 7, 5, 8, 5, 4, 4, 2, 4, 3, 2, 2, 1, 2, 2, 2, 2, 1, 2],
	[10, 14, 30, 6, 6, 5, 3, 5, 4, 3, 2, 1, 4, 2, 1, 1, 1, 2, 2, 1, 1, 1, 1],
	[10, 10, 8, 6, 6, 5, 4, 16, 10, 5, 3, 2, 3, 3, 2, 2, 1, 1, 1, 2, 2, 1, 2],
	[8, 22, 12, 8, 8, 5, 4, 5, 4, 4, 3, 1, 5, 3, 2, 2, 1, 2, 2, 1, 1, 2, 2],
];

/**
 * Generate one action as plain data. Indices into the lists an action names are resolved when it
 * runs, so a shortened sequence stays runnable while its indices are in range.
 */
function nextAction(random, weights) {
	const total = weights.reduce((sum, each) => sum + each, 0);
	let roll = random() * total;
	let kind = 0;
	for (; kind < weights.length - 1; kind++) {
		roll -= weights[kind];
		if (roll < 0) break;
	}
	const pick = () => random();
	switch (kind) {
		case 0:
			return { op: "open-split", buf: pick(), side: pick(), win: pick() - 1, enter: random() < 0.5, focusable: random() < 0.5, size: pick() < 0.3 ? 4 : undefined, separator: pick() < 0.2 ? false : undefined };
		case 1:
			return { op: "open-float", buf: pick(), enter: random() < 0.5, focusable: random() < 0.7 };
		case 2:
			return { op: "close", win: pick() };
		case 3:
			return { op: "set-buf", win: pick(), buf: pick() };
		case 4:
			return { op: "current", win: pick() };
		case 5:
			return { op: "move", win: pick(), side: pick(), target: pick() - 1 };
		case 6:
			return { op: "config", win: pick(), focusable: random() < 0.5 };
		case 7:
			return { op: "layout", cover: random() < 0.5, dir: random() < 0.5 ? "row" : "col", leaves: 2 + Math.floor(pick() * 2), bufs: [pick(), pick(), pick()], win: pick() - 1 };
		case 8:
			return { op: "close-layout", handle: pick() };
		case 9:
			return { op: "new-buf", context: pick(), component: random() < 0.25 };
		case 10:
			return { op: "delete-buf", buf: pick() };
		case 11:
			return { op: "resize", columns: 30 + Math.floor(pick() * 50), rows: 8 + Math.floor(pick() * 14) };
		case 12:
			return { op: "key", key: KEYS[Math.floor(pick() * KEYS.length)] };
		case 13:
			return { op: "reentrant", kind: ["close", "layout", "current", "leave"][Math.floor(pick() * 4)] };
		case 14:
			return { op: "leave" };
		case 15:
			return { op: "enter" };
		case 16:
			return { op: "dialog", open: random() < 0.5 };
		case 17:
			return { op: "hold", owner: `owner-${Math.floor(pick() * 2)}` };
		case 18:
			return { op: "release" };
		case 19:
			return { op: "scroll", win: pick(), amount: pick() };
		case 20:
			return { op: "redraw", buf: pick() };
		case 21:
			return { op: "float-config", win: pick(), anchor: pick() };
		default:
			return { op: "frame" };
	}
}

/** Resize the terminal, as a user dragging the window does. */
function resize(columns, rows) {
	terminal.columns = columns;
	terminal.rows = rows;
	tui.requestRender?.();
	frame();
}

/** Run one action against the live state. Returns what happened, or throws the call's own error. */
function run(action) {
	const wins = () => api.listWins();
	const bufs = () => api.listBufs();
	const win = () => at(wins(), action.win);
	const buf = () => at(bufs(), action.buf);
	switch (action.op) {
		case "open-split": {
			const target = at(wins(), action.win);
			const size = action.size;
			return api.openWin(buf(), action.enter, { split: SIDES[Math.min(3, Math.floor(action.side * 4))], ...(target ? { win: target } : {}), ...(size !== undefined ? { size } : {}), focusable: action.focusable, ...(action.separator !== undefined ? { separator: action.separator } : {}) });
		}
		case "open-float":
			return api.openWin(buf(), action.enter, { float: { anchor: "top-right", width: 8, height: 3, focusable: action.focusable } });
		case "close":
			return api.winClose(win());
		case "set-buf":
			return api.winSetBuf(win(), buf());
		case "current":
			return api.setCurrentWin(win());
		case "move": {
			const target = at(wins(), action.target);
			return windowApi.winMove(win(), { split: SIDES[Math.min(3, Math.floor(action.side * 4))], ...(target ? { win: target } : {}) });
		}
		case "config":
			return api.winSetConfig(win(), { focusable: action.focusable });
		case "layout": {
			const children = [];
			for (let i = 0; i < action.leaves; i++) children.push({ buf: at(bufs(), action.bufs[i]) });
			const target = at(wins(), action.win);
			const handle = api.openLayout({ dir: action.dir, children }, { ...(action.cover ? { cover: "screen" } : {}), ...(target ? { win: target } : {}) });
			layouts.push(handle);
			return handle;
		}
		case "close-layout": {
			const handle = at(layouts, action.handle);
			if (!handle) return;
			for (let i = layouts.length - 1; i >= 0; i--) if (layouts[i] === handle) layouts.splice(i, 1);
			return handle.close();
		}
		case "new-buf": {
			const context = CONTEXTS[Math.min(CONTEXTS.length - 1, Math.floor(action.context * CONTEXTS.length))];
			if (action.component) return api.createBuf({ context, component: new piTui.Text("C", 1, 0) });
			return api.createBuf({ context, render: () => ["x"] });
		}
		case "delete-buf":
			return api.bufDelete(buf());
		case "resize":
			resize(action.columns, action.rows);
			return;
		case "key":
			if (listener === undefined) return;
			listener("\x17");
			listener(action.key);
			frame();
			return;
		case "reentrant": {
			if (stops.length >= 4) return;
			const off = api.on("WinClosed", (closed) => {
				off();
				stops.splice(stops.indexOf(off), 1);
				listenerRan = true;
				try {
					if (action.kind === "close") {
						const next = api.listWins().find((win) => win !== closed);
						if (next) api.winClose(next);
					} else if (action.kind === "layout") {
						layouts.at(-1)?.close();
					} else if (action.kind === "current") {
						const all = api.listWins();
						if (all.length > 0) api.setCurrentWin(all[all.length - 1]);
					} else if (action.kind === "leave") {
						tui.setLayoutRoot(undefined);
					}
				} catch {}
			});
			stops.push(off);
			return;
		}
		case "leave":
			return tui.setLayoutRoot(undefined);
		case "enter":
			return tui.setLayoutRoot(root);
		case "dialog":
			editorSlot.clear();
			editorSlot.addChild(action.open ? new piTui.Text("dialog", 1, 0) : editor);
			return;
		case "hold":
			holds.push(mountApi.holdPrompt(action.owner));
			return;
		case "release": {
			const release = holds.pop();
			if (release) release();
			return;
		}
		case "scroll":
			return api.winScroll(win(), Math.floor(action.amount * 7) - 3);
		case "redraw":
			return api.bufRedraw(buf());
		case "float-config":
			return api.winSetConfig(win(), { float: { anchor: ["top-left", "center", "bottom-right"][Math.min(2, Math.floor(action.anchor * 3))] } });
		case "frame": {
			frame();
			const pending = state().pending.size;
			if (pending > 0) throw new Error(`MODEL: ${pending} splits still pending after a frame`);
			return;
		}
		default:
			return;
	}
}

/** A readable line for an action, for the report. */
function describe(action) {
	return Object.entries(action)
		.map(([key, value]) => `${key}=${typeof value === "number" ? value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "") : value}`)
		.join(" ");
}

/** Run a sequence from a clean state. Returns each breach and throw that changed the state. */
function replay(actions, { checkThrows = true } = {}) {
	reset();
	layouts = [];
	const found = [];
	for (let i = 0; i < actions.length; i++) {
		const before = snapshot();
		listenerRan = false;
		let error;
		try {
			run(actions[i]);
		} catch (caught) {
			error = caught;
		}
		if (error !== undefined) {
			const message = String(error?.message ?? error).split("\n")[0];
			// A listener that ran inside the call is the one that changed the state: the call's own
			// effect is what is checked here.
			if (checkThrows && !listenerRan) {
				const after = snapshot();
				if (after !== before) found.push({ step: i, kind: "changed-on-throw", message, action: actions[i], before, after });
			}
		}
		const bad = breaches();
		if (bad.length > 0) {
			found.push({ step: i, kind: "invariant", action: actions[i], detail: bad.join("; ") });
			break;
		}
	}
	return found;
}

const SEEDS = Number(process.env.PI_MODEL_SEEDS ?? 200);
const STEPS = Number(process.env.PI_MODEL_STEPS ?? 70);

/** The fields of a snapshot that differ. */
function changedKeys(before, after) {
	const a = JSON.parse(before);
	const b = JSON.parse(after);
	return Object.keys(b)
		.filter((key) => JSON.stringify(b[key]) !== JSON.stringify(a[key]))
		.map((key) => `${key}: ${JSON.stringify(a[key])} -> ${JSON.stringify(b[key])}`)
		.join(", ");
}

/** A sequence's steps, marking the one that failed. */
function trace(actions, step) {
	return actions.map((action, i) => `${i === step ? "->" : "  "} ${i} ${describe(action)}`).join("\n");
}

/** The shortest sequence that still shows `predicate`. */
function shorten(actions, predicate) {
	let best = actions;
	for (let tries = 0; tries < 200; tries++) {
		let shrunk = false;
		for (let size = Math.max(1, Math.ceil(best.length / 2)); size >= 1; size = Math.floor(size / 2)) {
			for (let start = 0; start + size <= best.length; start++) {
				const candidate = [...best.slice(0, start), ...best.slice(start + size)];
				if (candidate.length === 0) continue;
				if (predicate(replay(candidate))) {
					best = candidate;
					shrunk = true;
					break;
				}
			}
			if (shrunk) break;
		}
		if (!shrunk) break;
	}
	return best;
}

/** One random sequence per seed. */
function sequences() {
	const list = [];
	for (let seed = 1; seed <= SEEDS; seed++) {
		const random = rng(seed);
		const weights = REGIMES[seed % REGIMES.length];
		const actions = [];
		for (let step = 0; step < STEPS; step++) actions.push(nextAction(random, weights));
		list.push(actions);
	}
	return list;
}

test("no random sequence breaks the window state invariants", () => {
	const byKind = new Map();
	for (const actions of sequences()) {
		const found = replay(actions, { checkThrows: false });
		for (const entry of found) {
			if (entry.kind !== "invariant") continue;
			const kind = entry.detail.split(":")[0];
			if (byKind.has(kind)) continue;
			const short = shorten(actions, (out) => out.some((one) => one.kind === "invariant" && one.detail.startsWith(kind)));
			const outcome = replay(short).find((one) => one.kind === "invariant" && one.detail.startsWith(kind));
			byKind.set(kind, { kind, detail: outcome.detail, actions: short, step: outcome.step });
		}
	}
	if (byKind.size > 0) {
		const text = [...byKind.values()].map((entry) => `${entry.detail}\n${trace(entry.actions, entry.step)}`).join("\n\n");
		throw new Error(`${byKind.size} invariant kinds broke:\n${text}`);
	}
});

test("no call that throws changes the window state", () => {
	const byCall = new Map();
	for (const actions of sequences()) {
		const found = replay(actions);
		for (const entry of found) {
			if (entry.kind !== "changed-on-throw") continue;
			const key = `${entry.action.op} :: ${entry.message.replace(/\d+/g, "N")}`;
			const current = byCall.get(key);
			if (current !== undefined && current.step <= entry.step) continue;
			byCall.set(key, { ...entry, key, actions: actions.slice(0, entry.step + 1), changed: changedKeys(entry.before, entry.after) });
		}
	}
	if (byCall.size > 0) {
		const lines = [];
		for (const start of byCall.values()) {
			const last = start.actions.at(-1);
			const short = shorten(start.actions, (out) => out.some((one) => one.kind === "changed-on-throw" && one.action.op === last.op && one.message.replace(/\d+/g, "N") === start.message.replace(/\d+/g, "N")));
			const outcome = replay(short).find((one) => one.kind === "changed-on-throw" && one.action.op === last.op);
			lines.push(`[${last.op}] ${outcome.message}\n${trace(short, outcome.step)}\nchanged: ${changedKeys(outcome.before, outcome.after)}`);
		}
		throw new Error(`${byCall.size} call kinds change the state before they throw:\n\n${lines.join("\n\n")}`);
	}
});

finish("model-windows");
