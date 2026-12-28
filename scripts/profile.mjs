/**
 * What neo-pi costs, in CPU, memory and GC, beside pi without it.
 *
 * `node scripts/profile.mjs` boots the fullscreen TUI twice over a fake terminal: once with neo-pi's
 * extension loaded and once with pi's components alone. Each run fills the transcript, renders idle
 * frames, streams a reply and presses keys. It reports:
 *
 * - CPU: milliseconds per frame (median) for idle frames, a streaming reply and a key press, the
 *   extension's load time, and process CPU time per frame.
 * - memory: heap retained after a forced GC, at the fill, after the workload and after another
 *   block of frames; RSS.
 * - GC: scavenges, major collections, total collection time and the longest pause, from node's `gc`
 *   performance entries over the measured frames.
 *
 * `--frames N`, `--entries N` and `--keys N` change the workload. `--json` prints both runs raw.
 * The script passes `--expose-gc` to its child runs.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PerformanceObserver } from "node:perf_hooks";

const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), "..");
const MARKER = "PROFILE ";

function parse(argv) {
	const opts = { child: false, mode: "neo", frames: 200, entries: 2000, keys: 100, json: false };
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "--child") opts.child = true;
		else if (arg === "--json") opts.json = true;
		else if (arg === "--mode") opts.mode = argv[++index];
		else if (arg === "--frames") opts.frames = Number(argv[++index]);
		else if (arg === "--entries") opts.entries = Number(argv[++index]);
		else if (arg === "--keys") opts.keys = Number(argv[++index]);
		else throw new Error(`unknown option ${arg}`);
	}
	return opts;
}

/** The `node_modules` holding pi, found as `tests/harness.mjs` finds it. */
function findPi() {
	if (process.env.PI_NODE_MODULES !== undefined) return process.env.PI_NODE_MODULES;
	for (let dir = ROOT; ; dir = dirname(dir)) {
		const candidate = join(dir, "node_modules");
		if (existsSync(join(candidate, "@earendil-works/pi-coding-agent"))) return candidate;
		if (dirname(dir) === dir) return join(ROOT, "node_modules");
	}
}

function piVersion(PI) {
	return JSON.parse(readFileSync(join(PI, "@earendil-works/pi-coding-agent/package.json"), "utf8")).version;
}

/** pi-tui's entry, from the copy pi-coding-agent resolves, as `tests/harness.mjs` does. */
function tuiEntry(PI) {
	const nested = `${PI}/@earendil-works/pi-coding-agent/node_modules/@earendil-works/pi-tui`;
	return `${existsSync(nested) ? nested : `${PI}/@earendil-works/pi-tui`}/dist/index.js`;
}

const median = (values) => {
	const sorted = [...values].sort((a, b) => a - b);
	return sorted[(sorted.length - 1) >> 1];
};

const cpuMs = () => {
	const usage = process.cpuUsage();
	return (usage.user + usage.system) / 1000;
};

/**
 * Node delivers `gc` entries to a PerformanceObserver in a later task, never during the loop that
 * triggered them: two timer ticks after the measured window are enough for every entry in it.
 */
async function flushGc() {
	for (let i = 0; i < 2; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

/** A scavenge has kind 1; every other kind is a major collection. */
function collectGc() {
	const entries = [];
	const observer = new PerformanceObserver((list) => {
		for (const entry of list.getEntries()) entries.push(entry);
	});
	observer.observe({ entryTypes: ["gc"] });
	return {
		/** Every collection that started within the window. */
		async statsIn(start, end) {
			await flushGc();
			observer.disconnect();
			const stats = { scavenges: 0, majors: 0, totalMs: 0, maxMs: 0 };
			for (const entry of entries) {
				if (entry.startTime < start || entry.startTime > end) continue;
				if (entry.detail?.kind === 1) stats.scavenges++;
				else stats.majors++;
				stats.totalMs += entry.duration;
				stats.maxMs = Math.max(stats.maxMs, entry.duration);
			}
			return stats;
		},
	};
}

const reply = (agent, text) =>
	new agent.AssistantMessageComponent({ role: "assistant", content: [{ type: "text", text }], stopReason: "endTurn" }, false, agent.getMarkdownTheme());

/** `count` transcript entries, as pi appends them: a user message, then a reply with prose and sometimes code. */
function fill(chat, piTui, agent, count) {
	for (let index = 0; index < count; index += 2) {
		const turn = index / 2;
		chat.addChild(new agent.UserMessageComponent(`turn ${turn}: the exporter keeps the table default when the flag is unset.`));
		const prose = "I read the loader and the alias map it builds, then checked which copy of pi-tui resolves.";
		const code = turn % 3 === 0 ? `\n\n\`\`\`ts\nexport function alpha${turn}(value: number): number {\n\tconst scaled = value * 2;\n\treturn scaled + 1;\n}\n\`\`\`` : "";
		chat.addChild(reply(agent, prose + code));
		chat.addChild(new piTui.Spacer(1));
	}
}

async function measure(opts) {
	if (typeof global.gc !== "function") throw new Error("run this script with --expose-gc");
	const PI = findPi();

	const piTui = await import(tuiEntry(PI));
	const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
	const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
	// Load the theme before pointing pi at an empty agent dir, where no custom theme exists.
	const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
	themeModule.setThemeInstance(theme);
	process.env.PI_CODING_AGENT_DIR = mkdtempSync(`${tmpdir()}/neo-pi-profile-`);

	const terminal = {
		columns: 120,
		rows: 40,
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
	let loadMs = 0;
	if (opts.mode === "neo") {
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
		if (!existsSync(join(PI, "jiti"))) throw new Error(`jiti is missing from ${PI}: run npm install, or set PI_NODE_MODULES`);
		const started = performance.now();
		const { createJiti } = await import(`${PI}/jiti/lib/jiti.mjs`);
		const jiti = createJiti(import.meta.url, {
			moduleCache: false,
			alias: {
				"@earendil-works/pi-coding-agent": `${PI}/@earendil-works/pi-coding-agent/dist/index.js`,
				"@earendil-works/pi-tui": tuiEntry(PI),
				"@earendil-works/pi-ai/compat": `${PI}/@earendil-works/pi-ai/dist/compat.js`,
				"@earendil-works/pi-ai/providers/all": `${PI}/@earendil-works/pi-ai/dist/providers/all.js`,
				"@earendil-works/pi-ai": `${PI}/@earendil-works/pi-ai/dist/compat.js`,
				typebox: `${PI}/typebox/build/index.mjs`,
				"typebox/value": `${PI}/typebox/build/value/index.mjs`,
				"typebox/compile": `${PI}/typebox/build/compile/index.mjs`,
			},
		});
		const factory = await jiti.import(`${ROOT}/src/extension/index.ts`, { default: true });
		factory({ on: (name, fn) => handlers.set(name, fn), registerCommand() {}, registerEntryRenderer() {}, appendEntry() {} });
		await handlers.get("session_start")({}, ctx);
		loadMs = performance.now() - started;
	}

	const frame = () => tui.doRender();
	const heapMB = () => {
		global.gc();
		global.gc();
		return process.memoryUsage().heapUsed / 2 ** 20;
	};

	fill(chat, piTui, agent, opts.entries);
	tui.requestRender(true);
	frame();

	const heapFillMB = heapMB();

	// Warm the JIT and neo-pi's derived state.
	for (let i = 0; i < 20; i++) {
		tui.requestRender();
		frame();
	}

	const gc = collectGc();
	const windowStart = performance.now();

	const idle = [];
	let idleCpu = cpuMs();
	for (let i = 0; i < opts.frames; i++) {
		tui.requestRender();
		const started = performance.now();
		frame();
		idle.push(performance.now() - started);
	}
	idleCpu = (cpuMs() - idleCpu) / opts.frames;

	const growing = reply(agent, "streaming");
	chat.addChild(growing);
	tui.requestRender(true);
	frame();
	const stream = [];
	let streamCpu = cpuMs();
	for (let i = 0; i < opts.frames; i++) {
		growing.updateContent({ role: "assistant", content: [{ type: "text", text: `streaming ${"x".repeat(i + 1)}` }], stopReason: "endTurn" });
		tui.requestRender();
		const started = performance.now();
		frame();
		stream.push(performance.now() - started);
	}
	streamCpu = (cpuMs() - streamCpu) / opts.frames;

	const keyHandler = [];
	const keyFrame = [];
	for (let i = 0; i < opts.keys; i++) {
		const key = i % 2 === 0 ? "j" : "k";
		const before = performance.now();
		if (listener) listener(key);
		else editor.handleInput(key);
		keyHandler.push(performance.now() - before);
		tui.requestRender();
		const started = performance.now();
		frame();
		keyFrame.push(performance.now() - started);
	}

	const windowEnd = performance.now();
	const gcStats = await gc.statsIn(windowStart, windowEnd);
	const heapAfterMB = heapMB();

	// Retained drift: another block of frames must not grow the heap.
	const rest = opts.frames;
	for (let i = 0; i < rest; i++) {
		tui.requestRender();
		frame();
	}
	const heapDriftMB = heapMB() - heapAfterMB;

	return {
		mode: opts.mode,
		pi: piVersion(PI),
		node: process.version,
		entries: opts.entries,
		frames: opts.frames,
		keys: opts.keys,
		loaded: opts.mode === "neo",
		loadMs,
		idleFrameMs: median(idle),
		idleCpuMs: idleCpu,
		streamFrameMs: median(stream),
		streamCpuMs: streamCpu,
		keyHandlerMs: opts.mode === "neo" ? median(keyHandler) : null,
		keyFrameMs: median(keyFrame),
		heapFillMB,
		heapAfterMB,
		heapDriftMB,
		rssMB: process.memoryUsage.rss() / 2 ** 20,
		gc: gcStats,
	};
}

function format(value, digits = 2) {
	return value === null ? "—" : value.toFixed(digits);
}

function report(base, neo, opts) {
	console.log(`node ${neo.node}, pi ${neo.pi}, ${opts.entries} entries, ${opts.frames} frames, ${opts.keys} keys\n`);
	const rows = [
		["load (ms)", (r) => (r.loaded ? format(r.loadMs, 1) : "—"), 0],
		["idle frame (ms)", (r) => format(r.idleFrameMs), 2],
		["idle frame cpu (ms)", (r) => format(r.idleCpuMs), 2],
		["stream frame (ms)", (r) => format(r.streamFrameMs), 2],
		["stream frame cpu (ms)", (r) => format(r.streamCpuMs), 2],
		["key handler (ms)", (r) => format(r.keyHandlerMs, 3), 3],
		["key + frame (ms)", (r) => format(r.keyFrameMs), 2],
		["heap after fill (MB)", (r) => format(r.heapFillMB, 1), 1],
		["heap after workload (MB)", (r) => format(r.heapAfterMB, 1), 1],
		["heap drift, extra frames (MB)", (r) => format(r.heapDriftMB, 2), 2],
		["rss (MB)", (r) => format(r.rssMB, 1), 1],
		["gc scavenges", (r) => String(r.gc.scavenges), 0],
		["gc major collections", (r) => String(r.gc.majors), 0],
		["gc total (ms)", (r) => format(r.gc.totalMs, 1), 1],
		["gc longest pause (ms)", (r) => format(r.gc.maxMs), 2],
	];
	const width = Math.max(...rows.map(([name]) => name.length));
	console.log(`${"metric".padEnd(width)}  ${"base".padStart(10)} ${"neo-pi".padStart(10)} ${"delta".padStart(8)}`);
	for (const [name, read, digits] of rows) {
		const b = read(base);
		const n = read(neo);
		const delta = b !== "—" && n !== "—" ? format(Number(n) - Number(b), digits).padStart(8) : "—".padStart(8);
		console.log(`${name.padEnd(width)}  ${b.padStart(10)} ${n.padStart(10)} ${delta}`);
	}
}

const opts = parse(process.argv.slice(2));

if (opts.child) {
	const result = await measure(opts);
	console.log(`${MARKER}${JSON.stringify(result)}`);
} else {
	const run = (mode) =>
		spawnSync(process.execPath, ["--expose-gc", SELF, "--child", "--mode", mode, "--frames", String(opts.frames), "--entries", String(opts.entries), "--keys", String(opts.keys)], {
			encoding: "utf8",
		});
	const base = run("base");
	const neo = run("neo");
	for (const [mode, result] of [["base", base], ["neo-pi", neo]]) {
		if (result.status !== 0) {
			console.error(`${mode} run failed:\n${result.stderr || result.stdout}`);
			process.exit(1);
		}
	}
	const read = (result) => {
		const line = result.stdout.split("\n").find((text) => text.startsWith(MARKER));
		if (!line) throw new Error(`no ${MARKER}line in the child output`);
		return JSON.parse(line.slice(MARKER.length));
	};
	const baseResult = read(base);
	const neoResult = read(neo);
	if (opts.json) {
		console.log(JSON.stringify({ base: baseResult, neo: neoResult }, null, 2));
	} else {
		report(baseResult, neoResult, opts);
	}
}
