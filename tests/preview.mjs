/**
 * neo-pi's session preview: a branch's entries drawn the way pi draws its session log, at a
 * width, with the line range of each entry, pi's render inputs and the hooks a caller draws with.
 *
 * The rows are pi's own components, so the checks compare the preview with pi's own log: pi's
 * `renderSessionEntries` and `addMessageToChat`, run on a stand-in for the interactive mode. The
 * cache is checked through how often the drawing runs.
 *
 * Run: node tests/test-neo-pi-preview.mjs
 */

import assert from "node:assert/strict";
import {  join } from "node:path";
import { consumer, CONSUMERS, createReporter, jiti, needsConsumers, PI, src, TUI_ENTRY } from "./harness.mjs";

const tui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
themeModule.setThemeInstance(theme);
const { check, finish } = createReporter();
const preview = await jiti.import(new URL("../src/preview/index.ts", import.meta.url).pathname);
const cache = await jiti.import(new URL("../src/preview/cache.ts", import.meta.url).pathname);

/** Rows as plain text: no escapes, no trailing blanks. */
const plain = (lines) => lines.map((line) => tui.stripTerminalSequences(line).trimEnd());
const text = (lines) => plain(lines).join("\n");
const widest = (lines) => Math.max(0, ...lines.map((line) => tui.visibleWidth(line)));

let clock = 1_760_000_000_000;
const stamp = () => new Date((clock += 1000)).toISOString();
const entry = (id, parentId, fields) => ({ id, parentId, timestamp: stamp(), ...fields });
const userEntry = (id, parentId, body) => entry(id, parentId, { type: "message", message: { role: "user", content: [{ type: "text", text: body }], timestamp: clock } });
const assistantEntry = (id, parentId, content) =>
	entry(id, parentId, {
		type: "message",
		message: { role: "assistant", content, api: "anthropic", provider: "anthropic", model: "claude-sonnet", usage: {}, stopReason: "endTurn", timestamp: clock },
	});
const resultEntry = (id, parentId, callId, name, output, { isError = false, durationMs = 1240 } = {}) =>
	entry(id, parentId, {
		type: "message",
		message: { role: "toolResult", toolCallId: callId, toolName: name, content: [{ type: "text", text: output }], isError, durationMs, timestamp: clock },
	});
const call = (id, name, args) => ({ type: "toolCall", id, name, arguments: args });
const said = (body) => ({ type: "text", text: body });
const thought = (body) => ({ type: "thinking", thinking: body });

const PARAGRAPH =
	"A buffer holds content and outlives the window that shows it, so a window is only a view, and closing it keeps the buffer for the next window that asks for the same content.";

/** A branched session: the entries of one branch, in log order. */
const entries = [
	userEntry("r1", null, "Which buffer holds the log?"),
	assistantEntry("r2", "r1", [thought("The transcript is one buffer."), said("Let me look."), call("c1", "grep", { pattern: "sessionBuf", path: "neo-pi/src" })]),
	resultEntry("r3", "r2", "c1", "grep", "src/windows/buffers.ts:29:export function sessionBuf()"),
	assistantEntry("r4", "r3", [said("It is \`session\`, window 1's buffer."), call("c2", "bash", { command: "npm test" })]),
	resultEntry("r5", "r4", "c2", "bash", "12 suites passed"),
	entry("r6", "r5", { type: "label", targetId: "r4", label: "done" }),
	entry("r7", "r6", { type: "model_change", provider: "anthropic", modelId: "claude-opus" }),
	entry("r8", "r7", { type: "compaction", summary: "## Summary\n\nThe buffer discussion was compacted.", firstKeptEntryId: "r1", tokensBefore: 48000 }),
	entry("r9", "r8", { type: "custom_message", customType: "notes", content: "Pinned: buffers outlive windows.", display: true }),
	entry("r10", "r9", { type: "branch_summary", fromId: "r7b", summary: "Left the other branch." }),
	entry("r11", "r10", { type: "custom_message", customType: "tasks:list", content: "hidden list", display: false }),
	userEntry("r12", "r11", "Good."),
	assistantEntry("r13", "r12", [said(PARAGRAPH)]),
];
/** The fork not taken: another answer to `r1`, which the preview is never given. */
const otherFork = assistantEntry("r7b", "r1", [said("The other branch says nothing here.")]);

const WIDE = 96;
const NARROW = 56;
const wide = preview.drawPreview(entries, WIDE, { theme });
const narrow = preview.drawPreview(entries, NARROW, { theme });
const rangeOf = (drawn, id) => drawn.ranges.get(id);

check("every kind of entry is drawn at both widths", () => {
	for (const drawn of [wide, narrow]) {
		const body = text(drawn.lines);
		for (const quote of [
			"Which buffer holds the log?",
			"Let me look.",
			"The transcript is one buffer.",
			"export function sessionBuf()",
			"12 suites passed",
			"[compaction]",
			"Pinned: buffers outlive windows.",
			"[branch]",
			"Good.",
			"A buffer holds content and outlives",
		]) {
			assert.ok(body.includes(quote), `missing from the preview: ${quote}`);
		}
		assert.ok(!body.includes("The other branch says nothing here."), "a branch outside the list was drawn");
		assert.ok(!body.includes("hidden list"), "a custom message with display false was drawn");
	}
	assert.ok(widest(wide.lines) <= WIDE, `a row is wider than ${WIDE}: ${widest(wide.lines)}`);
	assert.ok(widest(narrow.lines) <= NARROW, `a row is wider than ${NARROW}: ${widest(narrow.lines)}`);
	assert.ok(narrow.lines.length > wide.lines.length, "the narrow preview did not wrap into more rows");
});

check("a user message is pi's own component, drawn at the preview's width, its range the text", () => {
	const range = rangeOf(narrow, "r1");
	const expected = new agent.UserMessageComponent("Which buffer holds the log?", agent.getMarkdownTheme()).render(NARROW);
	const rows = plain(narrow.lines);
	// pi's component is one blank row, the text, one blank row: the preview starts at the text and
	// the range is that row alone.
	assert.equal(tui.stripTerminalSequences(expected[0]).trim(), "", "pi's component does not pad its top");
	assert.equal(range.start, 0, "the first entry does not start the preview");
	assert.equal(range.lines, 1, "the range covers a margin row as well as the text");
	assert.deepEqual(narrow.lines.slice(0, range.lines), expected.slice(1, 2), "the preview does not draw pi's own row");
	assert.equal(rows[range.lines], "", "the preview dropped the margin under the entry");
});

check("every entry's range starts and ends on a row with content, in order and without overlap", () => {
	for (const drawn of [wide, narrow]) {
		assert.equal(drawn.ranges.size, entries.length);
		const rows = plain(drawn.lines);
		let end = 0;
		for (const each of entries) {
			const range = rangeOf(drawn, each.id);
			assert.ok(range, `no range for ${each.id}`);
			// A tool's result is drawn inside its call's cell, so its range points back at it.
			if (each.type === "message" && each.message.role === "toolResult") continue;
			if (range.lines === 0) {
				assert.ok(range.start >= end, `${each.id} sits above the entry before it`);
				continue;
			}
			assert.ok(range.start >= end, `${each.id} starts before the entry above it ended`);
			assert.notEqual(rows[range.start].trim(), "", `${each.id} starts on a blank row`);
			assert.notEqual(rows[range.start + range.lines - 1].trim(), "", `${each.id} ends on a blank row`);
			end = range.start + range.lines;
		}
		assert.ok(end <= drawn.lines.length, "a range reaches past the preview");
	}
});

check("a tool result's range is the cell that shows it, not the call's whole entry", () => {
	const cell = rangeOf(wide, "r5");
	const owner = rangeOf(wide, "r4");
	assert.ok(cell.start >= owner.start && cell.start + cell.lines <= owner.start + owner.lines, "the result points outside its call's entry");
	assert.ok(cell.lines > 0 && cell.lines < owner.lines, "the result's range is not a cell inside the entry");
	const rows = text(wide.lines.slice(cell.start, cell.start + cell.lines));
	assert.ok(rows.includes("bash"), "the cell does not name the tool");
	assert.ok(rows.includes("12 suites passed"), "the cell does not show the result");
	assert.ok(!rows.includes("window 1's buffer"), "the result's rows are the whole entry's rows");
});

check("an entry pi's log hides has a range of no rows, at the row where it would be", () => {
	const above = rangeOf(wide, "r5");
	const label = rangeOf(wide, "r6");
	const model = rangeOf(wide, "r7");
	const below = rangeOf(wide, "r8");
	assert.equal(label.lines, 0);
	assert.equal(model.lines, 0);
	assert.ok(label.start > 0, "the label was placed at the top of the preview");
	assert.ok(label.start >= above.start + above.lines, "the label sits above the cell before it");
	assert.equal(model.start, label.start, "the hidden entries do not mark the same row");
	assert.ok(below.start > label.start, "the compaction does not start below the blank rows above it");
});

/** Drop the blank row pi opens above an element. */
const dropBlank = (_element, _ctx, own) => own().slice(1);
/** The compact drawing the /resume preview asks for: one row per tool call and no blank rows above messages. */
const COMPACT = {
	draw: {
		toolCall: (element, ctx) => preview.toolRow(element.call, element.result, ctx.width, ctx.theme),
		user: dropBlank,
		skill: dropBlank,
		compaction: dropBlank,
		branch: dropBlank,
	},
	key: "compact",
};
const compact = preview.drawPreview(entries, NARROW, { theme, ...COMPACT });

check("hideThinkingBlock draws pi's label, with the label pi is given, and the cache keeps the inputs apart", () => {
	const shown = text(preview.drawPreview(entries, WIDE, { theme }).lines);
	const label = text(preview.drawPreview(entries, WIDE, { theme, pi: { ...preview.livePiRender(), hideThinkingBlock: true } }).lines);
	assert.match(shown, /The transcript is one buffer\./, "the thinking is not drawn by default");
	assert.doesNotMatch(label, /The transcript is one buffer\./, "hideThinkingBlock still drew the thinking");
	assert.match(label, /Thinking\.\.\./, "hideThinkingBlock does not draw pi's label");
	const mulled = text(preview.drawPreview(entries, WIDE, { theme, pi: { ...preview.livePiRender(), hideThinkingBlock: true, hiddenThinkingLabel: "(mulled)" } }).lines);
	assert.match(mulled, /\(mulled\)/, "hiddenThinkingLabel is ignored");
	assert.match(text(preview.drawPreview(entries, WIDE, { theme }).lines), /The transcript is one buffer\./, "the cache served the label drawing");
});

check("a hook that returns no rows hides its kind", () => {
	const none = () => [];
	const drawn = (draw) => text(preview.drawPreview(entries, WIDE, { theme, draw }).lines);
	assert.doesNotMatch(drawn({ thinking: none }), /one buffer|Thinking\.\.\./, "hidden thinking drew rows");
	assert.doesNotMatch(drawn({ text: none }), /Let me look\./, "hidden text drew rows");
	assert.doesNotMatch(drawn({ user: none }), /Which buffer holds the log\?/, "a hidden user message drew rows");
	assert.doesNotMatch(drawn({ toolCall: none }), /sessionBuf/, "a hidden tool call drew rows");
	assert.doesNotMatch(drawn({ compaction: none }), /\[compaction\]/, "a hidden compaction drew rows");
});

check("a draw hook gets the element and pi's own rows, and replaces them", () => {
	const seen = [];
	const drawn = text(
		preview.drawPreview(entries, WIDE, {
			theme,
			draw: {
				thinking: (element, ctx, own) => (seen.push([element.kind, element.blocks.length, ctx.entry.id, own().length > 0, ctx.pi.outputPad]), [`thought ${element.blocks[0].thinking.length} chars`]),
				toolCall: (element, _ctx, own) => (element.call.name === "bash" ? own() : [`call ${element.call.name} ${element.result === undefined ? "open" : "done"}`]),
			},
		}).lines,
	);
	assert.deepEqual(seen, [["thinking", 1, "r2", true, 1]], "the thinking hook was not called once with the run and pi's inputs");
	assert.match(drawn, /thought 29 chars/, "the thinking hook's rows are missing");
	assert.doesNotMatch(drawn, /The transcript is one buffer\./, "pi's thinking rows are still drawn");
	assert.match(drawn, /call grep done/, "the tool hook's rows are missing");
	assert.match(drawn, /npm test/, "the tool hook did not keep pi's cell through own()");
});

check("a draw hook without a key is never cached, and one with a key is cached by it", () => {
	let calls = 0;
	const draw = { text: () => (calls++, ["x"]) };
	const texts = entries.flatMap((each) => (each.type === "message" && each.message.role === "assistant" ? each.message.content : [])).filter((block) => block.type === "text").length;
	preview.drawPreview(entries, WIDE, { theme, draw });
	preview.drawPreview(entries, WIDE, { theme, draw });
	assert.equal(calls, 2 * texts, "a keyless hook was served from the cache");
	calls = 0;
	preview.drawPreview(entries, WIDE, { theme, draw, key: "a" });
	preview.drawPreview(entries, WIDE, { theme, draw, key: "a" });
	assert.equal(calls, texts, "a keyed hook was not cached");
	preview.drawPreview(entries, WIDE, { theme, draw, key: "b" });
	assert.equal(calls, 2 * texts, "a new key did not draw again");
});

check("a range covers the rows a hook drew", () => {
	const drawn = preview.drawPreview(entries, WIDE, { theme, draw: { user: () => ["one", "two", "three"] } });
	const range = drawn.ranges.get("r1");
	assert.deepEqual(plain(drawn.lines.slice(range.start, range.start + range.lines)), ["one", "two", "three"]);
});

check("no preview starts or ends on a cell's blank margin row", () => {
	for (const drawn of [wide, narrow, compact]) {
		const rows = plain(drawn.lines);
		assert.notEqual(rows[0].trim(), "", "the preview starts on a cell's margin");
		assert.notEqual(rows.at(-1).trim(), "", "the preview ends on a cell's margin");
	}
});

check("compact mode draws one row per tool call", () => {
	const one = preview.drawPreview([assistantEntry("x1", null, [said("Running."), call("k1", "bash", { command: "npm test" })])], NARROW, { theme, ...COMPACT });
	const three = preview.drawPreview(
		[
			assistantEntry("x2", null, [
				said("Running."),
				call("k1", "bash", { command: "npm test" }),
				call("k2", "read", { path: "a.ts" }),
				call("k3", "grep", { pattern: "x" }),
			]),
		],
		NARROW,
		{ theme, ...COMPACT },
	);
	assert.equal(three.lines.length - one.lines.length, 2, "a call does not cost exactly one row");
	assert.ok(compact.lines.length < preview.drawPreview(entries, NARROW, { theme }).lines.length, "compact mode drew as many rows as the log");
	assert.ok(widest(compact.lines) <= NARROW, "a compact row is wider than the preview");
});

check("a compact row carries the call's name, main argument and outcome", () => {
	const rows = plain(compact.lines);
	const bash = rows.find((row) => row.includes("Bash"));
	assert.ok(bash, "no row for the bash call");
	assert.ok(bash.includes("npm test"), "the row hides the command");
	assert.ok(bash.includes("✓") && bash.includes("1.2s"), "the row does not mark how the call ended");
	assert.ok(rows.some((row) => row.includes("Grep") && row.includes("sessionBuf") && row.includes("✓")), "no row for the grep call");
});

check("a compact row marks a failed call and one that never finished", () => {
	const failed = [assistantEntry("f1", null, [call("f1", "bash", { command: "npm test" })]), resultEntry("f2", "f1", "f1", "bash", "boom", { isError: true, durationMs: 40 })];
	const rows = plain(preview.drawPreview(failed, NARROW, { theme, ...COMPACT }).lines);
	assert.ok(rows.some((row) => row.includes("✗")), "an error is not marked");
	assert.ok(rows.some((row) => row.includes("40ms")), "the duration is not shown");
	const open = preview.drawPreview([failed[0]], NARROW, { theme, ...COMPACT });
	assert.ok(plain(open.lines).some((row) => row.includes("…")), "a call with no result is not marked as unfinished");
});

check("toolOutputExpanded opens summaries, custom messages and tool output", () => {
	const open = preview.drawPreview(entries, WIDE, { theme, pi: { ...preview.livePiRender(), toolOutputExpanded: true } });
	assert.ok(open.lines.length > wide.lines.length, "expanding drew no extra rows");
	assert.ok(text(open.lines).includes("The buffer discussion was compacted."), "the compaction summary stayed closed");
	assert.ok(text(wide.lines).includes("[compaction]"), "the closed compaction is not labelled");
});

check("the drawing is kept per entry, width and mode", () => {
	const owner = userEntry("cache-slot", null, "x");
	let drawn = 0;
	const draw = () => {
		drawn++;
		return { lines: ["a row"], cells: new Map() };
	};
	assert.deepEqual(cache.cachedEntry(owner, "40|full", [], draw).lines, ["a row"]);
	cache.cachedEntry(owner, "40|full", [], draw);
	assert.equal(drawn, 1, "the same width drew twice");
	cache.cachedEntry(owner, "60|full", [], draw);
	assert.equal(drawn, 2, "a new width reused another width's block");
	cache.cachedEntry(owner, "40|full", [], draw);
	assert.equal(drawn, 2, "the width it came from was dropped");
	cache.cachedEntry(owner, "40|compact", [], draw);
	assert.equal(drawn, 3, "the mode did not separate the blocks");
	cache.cachedEntry(userEntry("cache-other", null, "x"), "40|full", [], draw);
	assert.equal(drawn, 4, "another entry reused the block");
});

check("a new tool result redraws the entry showing it", () => {
	const owner = assistantEntry("cache-result", null, [said("x")]);
	let drawn = 0;
	const draw = () => {
		drawn++;
		return { lines: ["a row"], cells: new Map() };
	};
	const first = { toolCallId: "c1" };
	cache.cachedEntry(owner, "40|full", [first], draw);
	cache.cachedEntry(owner, "40|full", [first], draw);
	assert.equal(drawn, 1, "a redraw happened without a new result");
	cache.cachedEntry(owner, "40|full", [{ toolCallId: "c1", isError: true }], draw);
	assert.equal(drawn, 2, "the new result did not redraw the block");
});

check("the cache keeps the recent widths and lets the oldest go", () => {
	const owner = userEntry("cache-evict", null, "x");
	let drawn = 0;
	const draw = () => {
		drawn++;
		return { lines: ["a row"], cells: new Map() };
	};
	for (let index = 0; index < 20; index++) cache.cachedEntry(owner, `width-${index}`, [], draw);
	assert.equal(drawn, 20);
	cache.cachedEntry(owner, "width-19", [], draw);
	assert.equal(drawn, 20, "the newest width was evicted");
	cache.cachedEntry(owner, "width-0", [], draw);
	assert.equal(drawn, 21, "the oldest width stayed in the cache");
});


/* ---- the renderers pi’s session log draws tool cells with ---- */

const live = await jiti.import(new URL("../src/live/index.ts", import.meta.url).pathname);
const liveState = (await jiti.import(new URL("../src/live/state.ts", import.meta.url).pathname)).state;
const bashCell = CONSUMERS === undefined ? undefined : await jiti.import(consumer("dynamic-bash-cell/index.ts"));
const riskConfig = CONSUMERS === undefined ? undefined : await jiti.import(consumer("dynamic-bash-cell/risk-config.ts"));
const mermaid = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/components/mermaid.js`);

/** The renderers a fake pi resolves by tool name; every other tool falls back to pi’s own. */
const registered = new Map();

/** The renderers extensions registered for custom message types, by type. */
const messageRenderers = new Map();
/** The Markdown transformers extensions registered. */
const transformers = [];
/** pi's settings the log reads while it draws. */
const settings = { codeBlockIndent: "  ", mermaid: "off" };

/**
 * pi’s interactive mode, as neo-pi keeps it: an object on pi’s own prototype, so pi’s methods run
 * on it — `getMarkdownThemeWithSettings`, `getMarkdownTransformers`, `getRegisteredToolDefinition`
 * and the log’s own `renderSessionItems` and `addMessageToChat`. pi calls `init` on the
 * instance, and that is where the mode is handed over. It is already initialized, so pi’s
 * `init` returns at once.
 */
const piMode = Object.create(agent.InteractiveMode.prototype);
Object.assign(piMode, {
	isInitialized: true,
	// pi's `session` getter reads the runtime host's session.
	runtimeHost: {
		session: {
			// pi asks its extension runner for the registered resolvers, then for the tool’s definition.
			extensionRunner: {
				resolveToolRenderers: (name, next) => registered.get(name) ?? next(),
				getMessageRenderer: (type) => messageRenderers.get(type),
				getMarkdownTransformers: () => [...transformers],
			},
			getToolDefinition: () => undefined,
			retryAttempt: 0,
			settingsManager: {
				getCodeBlockIndent: () => settings.codeBlockIndent,
				getMermaidRenderingMode: () => settings.mermaid,
				getShowLinkUrls: () => false,
				getNotices: () => ({ cacheMisses: false, cacheWarming: false, compactionCosts: false }),
				getShowImages: () => false,
				getImageWidthCells: () => 60,
			},
			sessionManager: { getCwd: () => process.cwd() },
		},
	},
	outputPad: 2,
	hideThinkingBlock: false,
	hiddenThinkingLabel: "Thinking...",
	toolOutputExpanded: false,
	pendingTools: new Map(),
	ui: { requestRender() {} },
});
piMode.mermaidMarkdownTransformer = mermaid.createMermaidMarkdownTransformer({ getMode: () => settings.mermaid, theme });
await agent.InteractiveMode.prototype.init.call(piMode);

/** A cell row as an extension’s renderer returns it. */
const row = (text) => new tui.Text(text, 0, 0);

/** Register the cell an extension would: the call’s row, then the result’s. */
const renders = (name, rows) => {
	registered.set(name, { renderShell: "self", renderCall: () => row(rows.call), renderResult: () => row(rows.result) });
};

/** One assistant entry with one call, and the entry holding its result. */
const exchange = (callId, name, args, output) => [
	assistantEntry(`${callId}-call`, null, [call(callId, name, args)]),
	resultEntry(`${callId}-result`, `${callId}-call`, callId, name, output),
];

/** Timers the process holds now, to see whether a draw started one. */
const timers = () => process.getActiveResourcesInfo().filter((resource) => resource === "Timeout").length;

renders("weather", { call: "◈ weather Oslo", result: "→ overcast, 4°" });

check("a tool with a registered renderer is drawn by it", () => {
	const drawn = preview.drawPreview(exchange("w1", "weather", { city: "Oslo" }, "overcast, 4°"), WIDE, { theme });
	const body = text(drawn.lines);
	assert.ok(body.includes("◈ weather Oslo"), `the call’s own renderer did not draw: ${body}`);
	assert.ok(body.includes("→ overcast, 4°"), "the result’s own renderer did not draw");
	assert.ok(!body.includes('"city"'), "pi’s plain arguments were drawn over the renderer’s row");
});

check("a tool nothing resolves for keeps pi’s own drawing", () => {
	const drawn = preview.drawPreview(exchange("u1", "unregistered", { needle: "haystack" }, "no rows"), WIDE, { theme });
	const body = text(drawn.lines);
	assert.ok(body.includes("unregistered"), `the fallback does not name the tool: ${body}`);
	assert.ok(body.includes("haystack"), "the fallback does not show the call’s arguments");
	assert.ok(body.includes("no rows"), "the fallback does not show the result");
});

check("the cells draw with pi’s own padding", () => {
	const entries = exchange("p1", "unregistered", { needle: "haystack" }, "no rows");
	const hosted = plain(preview.drawPreview(entries, WIDE, { theme }).lines).find((line) => line.includes("unregistered"));
	const bare = plain(
		preview.drawPreview(entries, WIDE, { theme, pi: { ...preview.livePiRender(), outputPad: 0 } }).lines,
	).find((line) => line.includes("unregistered"));
	assert.equal(hosted.indexOf("unregistered"), 2, `pi's padding was not passed on: ${JSON.stringify(hosted)}`);
	assert.equal(bare.indexOf("unregistered"), 0, `the overridden padding was not passed on: ${JSON.stringify(bare)}`);
});

check("a renderer that binds to the live session keeps pi’s own drawing", () => {
	const started = [];
	registered.set("agent", {
		renderShell: "self",
		renderCall: () => {
			started.push(setInterval(() => {}, 1000));
			return row("◈ the agent cell");
		},
	});
	try {
		const before = timers();
		const drawn = preview.drawPreview(exchange("a1", "agent", { description: "look at the parser" }, "done"), WIDE, { theme });
		const body = text(drawn.lines);
		assert.ok(!body.includes("◈ the agent cell"), "the renderer that starts a timer was drawn");
		assert.ok(body.includes("look at the parser"), "pi’s own drawing of the call is missing");
		assert.equal(timers(), before, "drawing the call started a timer");
	} finally {
		registered.delete("agent");
		for (const handle of started) clearInterval(handle);
	}
});

check("drawing a preview leaves no live slot behind", () => {
	liveState.installed = true;
	liveState.screen = { mode: "fullscreen" };
	live.live("log-slot", { text: () => "9.9s", invalidate() {} });
	registered.set("ticker", {
		renderShell: "self",
		renderCall: () => {
			live.dropLive("log-slot");
			return row(`◈ ticker ${live.live("preview-slot", { text: () => "42ms", invalidate() {} })}`);
		},
	});
	try {
		const drawn = preview.drawPreview(exchange("t1", "ticker", {}, "ticked"), WIDE, { theme });
		assert.ok(text(drawn.lines).includes("42ms"), "the live slot’s plain text was not drawn");
		assert.ok(!drawn.lines.join("\n").includes("_pi-live"), "a live marker reached the preview’s rows");
		assert.ok(liveState.slots.has("log-slot"), "the draw dropped the log’s own slot");
		assert.ok(!liveState.slots.has("preview-slot"), "the draw left a slot of its own behind");
		assert.equal(liveState.installed, true, "the draw left the live glyphs off");
		assert.equal(live.timerRunning(), false, "the draw started the live timer");
	} finally {
		liveState.installed = false;
		liveState.screen = undefined;
		live.dropLive("log-slot");
		live.dropLive("preview-slot");
		registered.delete("ticker");
	}
});

check("a changed tool definition is drawn again", () => {
	const entries = exchange("v1", "recolor", {}, "same");
	renders("recolor", { call: "◈ version one", result: "→ one" });
	assert.ok(text(preview.drawPreview(entries, WIDE, { theme }).lines).includes("◈ version one"), "the first drawing is missing");
	renders("recolor", { call: "◈ version two", result: "→ two" });
	const again = text(preview.drawPreview(entries, WIDE, { theme }).lines);
	assert.ok(again.includes("◈ version two"), "a replaced definition was drawn from the kept block");
	assert.ok(!again.includes("◈ version one"), "the kept block was reused after the renderer changed");
	registered.delete("recolor");
});

check("dynamic-bash-cell’s own renderer draws inside the preview", () => {
	needsConsumers();
	registered.set("bash", bashCell.createBashRenderers(riskConfig.loadRiskConfig(), () => undefined));
	const drawn = preview.drawPreview(exchange("b1", "bash", { command: "npm test" }, "12 suites passed"), WIDE, { theme });
	const body = text(drawn.lines);
	assert.ok(body.includes("npm test"), `the bash cell does not show the command: ${body}`);
	assert.ok(body.includes("12 suites passed"), "the bash cell does not show the result");
	assert.ok(!body.includes('"command"'), "pi’s plain arguments were drawn over the bash cell");
	registered.delete("bash");
});

/* ---- pi's own log, and the inputs pi draws it with ---- */

const SKILL = `<skill name="coding-philosophy" location="/skills/coding-philosophy/SKILL.md">
# Coding philosophy

Correctness above all.
</skill>

Review the parser with it.`;
const bashEntry = (id, parentId, command, output, fields = {}) =>
	entry(id, parentId, { type: "message", message: { role: "bashExecution", command, output, exitCode: 0, cancelled: false, truncated: false, timestamp: clock, ...fields } });
const stoppedEntry = (id, parentId, content, stopReason, errorMessage) =>
	entry(id, parentId, {
		type: "message",
		message: { role: "assistant", content, api: "anthropic", provider: "anthropic", model: "claude-sonnet", usage: {}, stopReason, errorMessage, timestamp: clock },
	});

/** A session with every kind the log draws, with code, a transformer's marker and a long output. */
const everyKind = [
	userEntry("e1", null, "Which buffer holds the log? PING\n\n```ts\nconst buf = sessionBuf();\n```"),
	assistantEntry("e2", "e1", [thought("The transcript is one buffer. PING"), thought("Second thought."), said("Let me look. PING"), call("ec1", "grep", { pattern: "sessionBuf", path: "neo-pi/src" })]),
	resultEntry("e3", "e2", "ec1", "grep", Array.from({ length: 14 }, (_, line) => `src/windows/buffers.ts:${line}: match ${line}`).join("\n")),
	entry("e4", "e3", { type: "custom_message", customType: "notes", content: "Pinned: buffers outlive windows.", display: true }),
	entry("e5", "e4", { type: "custom_message", customType: "plain", content: "A custom message without a renderer.", display: true }),
	entry("e6", "e5", { type: "custom_message", customType: "notes", content: "hidden list", display: false }),
	userEntry("e7", "e6", SKILL),
	bashEntry("e8", "e7", "ls -la", Array.from({ length: 30 }, (_, line) => `file-${line}.ts`).join("\n")),
	bashEntry("e9", "e8", "false", "", { exitCode: 1, excludeFromContext: true }),
	entry("e10", "e9", { type: "compaction", summary: "## Summary\n\nThe buffer discussion was compacted. PING", firstKeptEntryId: "e1", tokensBefore: 48000 }),
	entry("e11", "e10", { type: "branch_summary", fromId: "e2", summary: "Left the other branch." }),
	stoppedEntry("e12", "e11", [said("Trying the build."), call("ec2", "bash", { command: "npm run build" })], "aborted"),
	stoppedEntry("e13", "e12", [said("It failed.")], "error", "overloaded"),
	userEntry("e14", "e13", "Good."),
	assistantEntry("e15", "e14", [said(PARAGRAPH)]),
];

/** A plain-text renderer for the `notes` custom type, as an extension registers one. */
messageRenderers.set("notes", (message, options) => new tui.Text(`◆ notes ${options.expanded ? "open" : "closed"}: ${message.content}`, options.outputPad, 0));
/** A transformer that marks what it touched with the surface it ran on. */
transformers.push((markdown, context) => markdown.replaceAll("PING", `PONG-${context.messageType}-${context.messageId}`));
settings.codeBlockIndent = "    ";

const ZONE = /\x1b\]133;[ABC]\x07/g;
const unzoned = (lines) => lines.map((line) => line.replace(ZONE, ""));
const blank = (line) => tui.stripTerminalSequences(line).trim() === "";
/** The span of `rows` that carries something, as the preview reports a range. */
const contentSpan = (rows) => {
	let start = 0;
	let end = rows.length;
	while (start < end && blank(rows[start])) start++;
	while (end > start && blank(rows[end - 1])) end--;
	return { start, lines: end - start };
};

/**
 * pi's own log for `entries` at `width`: pi's `renderSessionEntries` on the stand-in mode, which
 * calls `addMessageToChat` and builds each tool cell, and each entry's range read off the
 * components it added. The rows start at the first one with content, as the preview's do.
 */
function piLog(entries, width) {
	const chat = new tui.Container();
	const owners = [];
	let current;
	const add = chat.addChild.bind(chat);
	chat.addChild = (child) => {
		owners.push(current);
		add(child);
	};
	piMode.chatContainer = chat;
	piMode.addMessageToChat = function (message, options) {
		current = options?.messageId;
		return agent.InteractiveMode.prototype.addMessageToChat.call(this, message, options);
	};
	try {
		piMode.renderSessionEntries(entries);
	} finally {
		delete piMode.addMessageToChat;
	}
	const lines = [];
	const spans = new Map();
	const cells = new Map();
	chat.children.forEach((child, index) => {
		const rows = child.render(width);
		const owner = owners[index];
		const span = spans.get(owner) ?? { start: lines.length, rows: [] };
		span.rows.push(...rows);
		spans.set(owner, span);
		if (child instanceof agent.ToolExecutionComponent) {
			const content = contentSpan(rows);
			cells.set(child.toolCallId, { start: lines.length + content.start, lines: content.lines });
		}
		lines.push(...rows);
	});
	const ranges = new Map();
	let at = 0;
	for (const each of entries) {
		if (each.type === "message" && each.message.role === "toolResult" && cells.has(each.message.toolCallId)) {
			ranges.set(each.id, cells.get(each.message.toolCallId));
			continue;
		}
		const span = spans.get(each.id);
		if (span === undefined) {
			ranges.set(each.id, { start: at, lines: 0 });
			continue;
		}
		const content = contentSpan(span.rows);
		ranges.set(each.id, { start: span.start + content.start, lines: content.lines });
		at = span.start + span.rows.length;
	}
	const lead = contentSpan(lines).start;
	lines.splice(0, lead);
	for (const [id, range] of ranges) ranges.set(id, { start: Math.max(0, range.start - lead), lines: range.lines });
	return { lines, ranges };
}

/** The live mode's inputs as they were, to put back after a check that changes them. */
const liveDefaults = { hideThinkingBlock: false, hiddenThinkingLabel: "Thinking...", toolOutputExpanded: false, outputPad: 2 };
const withLive = (fields, run) => {
	Object.assign(piMode, fields);
	try {
		return run();
	} finally {
		Object.assign(piMode, liveDefaults);
	}
};

for (const [name, fields] of [
	["with pi's defaults", {}],
	["with thinking hidden under a label and tool output expanded", { hideThinkingBlock: true, hiddenThinkingLabel: "(mulled)", toolOutputExpanded: true }],
	["with no padding and thinking hidden with no label", { outputPad: 0, hideThinkingBlock: true, hiddenThinkingLabel: "" }],
]) {
	check(`the preview draws the rows and ranges of pi's own log, ${name}`, () =>
		withLive(fields, () => {
			for (const width of [WIDE, NARROW]) {
				const log = piLog(everyKind, width);
				const drawn = preview.drawPreview(everyKind, width, { theme });
				assert.deepEqual(unzoned(drawn.lines), unzoned(log.lines), `the rows differ from pi's log at ${width} columns`);
				assert.deepEqual([...drawn.ranges], [...log.ranges], `the ranges differ from pi's log at ${width} columns`);
			}
		}),
	);
}

check("a custom message is drawn by the renderer its extension registered", () => {
	const body = text(preview.drawPreview(everyKind, WIDE, { theme }).lines);
	assert.match(body, /◆ notes closed: Pinned: buffers outlive windows\./, "the registered renderer did not draw");
	assert.match(body, /\[plain\]/, "a type without a renderer lost pi's default box");
	assert.doesNotMatch(body, /hidden list/, "a custom message with display false was drawn");
	const open = text(preview.drawPreview(everyKind, WIDE, { theme, pi: { ...preview.livePiRender(), toolOutputExpanded: true } }).lines);
	assert.match(open, /◆ notes open:/, "the renderer was not told the message is expanded");
});

check("a skill invocation is pi's skill row, followed by the message typed with it", () => {
	const drawn = preview.drawPreview(everyKind, WIDE, { theme });
	const range = drawn.ranges.get("e7");
	const rows = text(drawn.lines.slice(range.start, range.start + range.lines));
	assert.match(rows, /\[skill\] coding-philosophy/, "the skill is not pi's collapsed skill row");
	assert.doesNotMatch(rows, /<skill|Correctness above all/, "the skill block was drawn as a user message");
	assert.match(rows, /Review the parser with it\./, "the message typed with the skill is missing");
	const kinds = [];
	preview.drawPreview([everyKind[6]], WIDE, { theme, draw: { skill: (element, _ctx, own) => (kinds.push([element.kind, element.block.name]), own()), user: (element, _ctx, own) => (kinds.push([element.kind, element.text]), own()) } });
	assert.deepEqual(kinds, [["skill", "coding-philosophy"], ["user", "Review the parser with it."]], "the skill and its message are not two elements");
});

check("a ! command is drawn as pi's bash execution", () => {
	const drawn = preview.drawPreview(everyKind, WIDE, { theme });
	const range = drawn.ranges.get("e8");
	assert.ok(range.lines > 0, "the ! command drew no rows");
	const rows = text(drawn.lines.slice(range.start, range.start + range.lines));
	assert.match(rows, /\$ ls -la/, "the command is missing");
	assert.match(rows, /file-29\.ts/, "the tail of the output is missing");
	assert.match(rows, /10 more lines/, "the output is not collapsed as pi collapses it");
	assert.match(text(drawn.lines), /\(exit 1\)/, "a failed command does not show its exit code");
	const open = text(preview.drawPreview(everyKind, WIDE, { theme, pi: { ...preview.livePiRender(), toolOutputExpanded: true } }).lines);
	assert.match(open, /file-0\.ts/, "toolOutputExpanded did not open the output");
});

check("the components get pi's Markdown theme, padding and transformers", () => {
	const body = text(preview.drawPreview(everyKind, WIDE, { theme }).lines);
	assert.match(body, /PONG-user-e1/, "the transformer did not run on the user message with its entry id");
	assert.match(body, /PONG-assistant-thinking-e2/, "the transformer did not run on the thinking");
	assert.match(body, /PONG-assistant-e2/, "the transformer did not run on the text");
	const rows = plain(preview.drawPreview(everyKind, WIDE, { theme }).lines);
	const code = rows.find((row) => row.includes("const buf = sessionBuf();"));
	assert.equal(code.indexOf("const"), 2 + 4, `the code block is not indented by pi's setting and padding: ${JSON.stringify(code)}`);
	const user = rows.find((row) => row.includes("Which buffer holds the log?"));
	assert.equal(user.indexOf("Which"), 2, `the user message does not have pi's padding: ${JSON.stringify(user)}`);
});

check("livePiRender reads the live mode, and defaults outside it", () => {
	const live = preview.livePiRender();
	assert.equal(live.outputPad, 2);
	assert.equal(live.markdownTheme.codeBlockIndent, "    ", "the Markdown theme does not carry pi's settings");
	assert.equal(live.markdownTransformers.length, 2, "pi's Mermaid transformer and the extension's are not both there");
	assert.equal(live.ui, piMode.ui, "the TUI is not pi's");
	assert.equal(live.messageRenderer("notes"), messageRenderers.get("notes"));
	assert.equal(live.markdownTheme, preview.livePiRender().markdownTheme, "the same settings gave a new Markdown theme");
	assert.equal(live.markdownTransformers, preview.livePiRender().markdownTransformers, "the same extensions gave a new transformer list");
	withLive({ hideThinkingBlock: true, toolOutputExpanded: true }, () => {
		const now = preview.livePiRender();
		assert.equal(now.hideThinkingBlock, true);
		assert.equal(now.toolOutputExpanded, true);
		assert.match(text(preview.drawPreview(entries, WIDE, { theme }).lines), /Thinking\.\.\./, "the default preview does not follow pi's thinking toggle");
	});
});

check("overriding one pi input keeps the others live", () => {
	const drawn = text(preview.drawPreview(everyKind, WIDE, { theme, pi: { ...preview.livePiRender(), hideThinkingBlock: true } }).lines);
	assert.match(drawn, /Thinking\.\.\./, "the override did not hide the thinking");
	assert.match(drawn, /◆ notes closed/, "the override dropped the live message renderer");
	assert.match(drawn, /PONG-assistant-e2/, "the override dropped the live transformers");
	const bare = plain(preview.drawPreview(everyKind, WIDE, { theme, pi: { ...preview.livePiRender(), outputPad: 0, markdownTransformers: [] } }).lines);
	assert.ok(bare.some((row) => row.startsWith("Which buffer holds the log? PING")), "outputPad 0 and no transformers were not used");
});

check("a hook's own() returns pi's rows for the element, the blank row above it first", () => {
	const seen = [];
	const drawn = preview.drawPreview(everyKind, NARROW, {
		theme,
		draw: {
			user: (element, ctx, own) => {
				const rows = own();
				seen.push(rows);
				return ["» " + element.text.split("\n")[0], ...rows];
			},
		},
	});
	const pad = preview.livePiRender();
	const expected = new agent.UserMessageComponent("Good.", pad.markdownTheme, pad.outputPad, pad.markdownTransformers, "e14", everyKind[13].timestamp).render(NARROW);
	assert.deepEqual(seen.at(-1), ["", ...expected], "own() is not the blank row and pi's component");
	assert.match(text(drawn.lines), /» Good\./, "the hook's own row is missing");
	const range = drawn.ranges.get("e14");
	assert.equal(plain(drawn.lines)[range.start], "» Good.", "the range does not start on the hook's first row");
});

check("a hook that drops the blank row draws the element right under the one above", () => {
	const kept = preview.drawPreview(everyKind, WIDE, { theme });
	const dropped = preview.drawPreview(everyKind, WIDE, { theme, draw: { user: dropBlank, skill: dropBlank, compaction: dropBlank, branch: dropBlank } });
	// e7's skill and the message typed with it, e10, e11 and e14. e1's blank row is the drawing's
	// lead, which the preview drops either way.
	assert.equal(kept.lines.length - dropped.lines.length, 5, "the blank rows above messages and summaries were not dropped");
	/** Rows between the end of the entry before `id` and the start of `id`. */
	const gap = (drawn, before, id) => drawn.ranges.get(id).start - (drawn.ranges.get(before).start + drawn.ranges.get(before).lines);
	for (const [before, id] of [["e5", "e7"], ["e9", "e10"], ["e10", "e11"], ["e13", "e14"]]) {
		assert.equal(gap(kept, before, id) - gap(dropped, before, id), 1, `the blank row above ${id} was not dropped`);
	}
	assert.equal(dropped.ranges.get("e1").start, 0, "the first entry does not start the preview");
});

check("blocks are cached by every pi input that changes the drawing, and by key", () => {
	let calls = 0;
	const draw = { text: (_element, _ctx, own) => (calls++, own()) };
	const texts = 1;
	const one = [everyKind[14]];
	const base = preview.livePiRender();
	const run = (pi) => preview.drawPreview(one, WIDE, { theme, pi, draw, key: "k" });
	run(base);
	run(preview.livePiRender());
	assert.equal(calls, texts, "the same live inputs drew the entry again");
	for (const [name, pi] of [
		["markdownTheme", { ...base, markdownTheme: { ...base.markdownTheme } }],
		["markdownTransformers", { ...base, markdownTransformers: [...base.markdownTransformers] }],
		["messageRenderer", { ...base, messageRenderer: () => undefined }],
		["toolDefinition", { ...base, toolDefinition: () => undefined }],
		["outputPad", { ...base, outputPad: 5 }],
		["hideThinkingBlock", { ...base, hideThinkingBlock: true }],
		["hiddenThinkingLabel", { ...base, hiddenThinkingLabel: "x" }],
		["toolOutputExpanded", { ...base, toolOutputExpanded: true }],
	]) {
		calls = 0;
		run(pi);
		assert.equal(calls, texts, `a new ${name} was served from the cache`);
	}
	calls = 0;
	const versioned = [everyKind[1], everyKind[2]];
	const thinking = { thinking: (_element, _ctx, own) => (calls++, own()) };
	preview.drawPreview(versioned, WIDE, { theme, pi: base, draw: thinking, key: "v" });
	preview.drawPreview(versioned, WIDE, { theme, pi: { ...base, version: () => 99 }, draw: thinking, key: "v" });
	assert.equal(calls, 2, "a new tool version was served from the cache");
	calls = 0;
	const custom = [everyKind[3]];
	const customs = { custom: (_element, _ctx, own) => (calls++, own()) };
	preview.drawPreview(custom, WIDE, { theme, pi: base, draw: customs, key: "c" });
	preview.drawPreview(custom, WIDE, { theme, pi: base, draw: customs, key: "c" });
	assert.equal(calls, 1, "a custom message with the same renderer was drawn again");
	messageRenderers.set("notes", messageRenderers.get("notes").bind(null));
	preview.drawPreview(custom, WIDE, { theme, pi: preview.livePiRender(), draw: customs, key: "c" });
	assert.equal(calls, 2, "a replaced message renderer was served from the cache");
});

check("toolRow is the one-row drawing of a call", () => {
	const row = preview.toolRow(call("t1", "read", { path: "a.ts" }), undefined, NARROW, theme);
	assert.equal(row.length, 1);
	assert.match(plain(row)[0], /a\.ts/);
});

finish("neo-pi preview");
