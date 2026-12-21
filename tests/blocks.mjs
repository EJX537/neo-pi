/**
 * neo-pi's block hook: one layer on `AssistantMessageComponent.updateContent` runs the registered
 * splitters over each `Markdown` child of an assistant message, highest priority first, and
 * replaces the children with the blocks they return. No extension patches the method itself.
 */
import assert from "node:assert/strict";
import { createReporter, jiti, PI, TUI_ENTRY } from "./harness.mjs";

const tui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.theme;
themeModule.setThemeInstance?.(theme);
const { check, checkAsync, finish } = createReporter();

const blocks = await jiti.import(new URL("../src/blocks/index.ts", import.meta.url).pathname);
const piPatch = await jiti.import(new URL("../src/patch/index.ts", import.meta.url).pathname);
const log = await jiti.import(new URL("../src/log/index.ts", import.meta.url).pathname);

blocks.installBlocks();

const message = (text) => ({ role: "assistant", content: [{ type: "text", text }], stopReason: "stop" });
const component = (text) => new agent.AssistantMessageComponent(message(text), false, agent.getMarkdownTheme());
const childNames = (instance) => instance.contentContainer.children.map((child) => child.constructor.name);
const plain = (instance, width = 40) => instance.render(width).map((line) => tui.stripTerminalSequences(line).trim());
const registered = () => blocks.blockSplitters().map((splitter) => splitter.id);

/** A splitter that only acts on text marked @@, keeping the child's Markdown fields. */
const markedText = (id, priority) => ({
	id,
	priority,
	split({ markdown }) {
		const fields = blocks.markdownFields(markdown);
		if (!fields.text.includes("@@")) return undefined;
		return fields.text
			.split("\n\n")
			.map((part) => new tui.Text(part.replace("@@", "").trim(), fields.paddingX, fields.paddingY));
	},
});

check("the layer owns the patch, and installing again replaces it", () => {
	assert.deepEqual(piPatch.owners(piPatch.assistantUpdateContent), ["neo-pi.blocks"]);
	assert.notEqual(agent.AssistantMessageComponent.prototype.updateContent, piPatch.original(piPatch.assistantUpdateContent));
	blocks.installBlocks();
	assert.deepEqual(piPatch.owners(piPatch.assistantUpdateContent), ["neo-pi.blocks"]);
});

check("no splitter registered: pi's own children stay as they are", () => {
	const instance = component("Plain **markdown**.");
	assert.deepEqual(childNames(instance), ["Spacer", "Markdown"]);
	const child = instance.contentContainer.children[1];
	instance.updateContent(message("Plain **markdown**, grown."));
	assert.equal(instance.contentContainer.children[1], child, "the child was rebuilt");
});

check("a splitter's blocks land where the child was, one Spacer between", () => {
	const dispose = blocks.registerBlockSplitter(markedText("test.marked", 0));
	try {
		const instance = component("@@ first\n\nsecond");
		assert.deepEqual(childNames(instance), ["Spacer", "Text", "Spacer", "Text"]);
		// pi's spacer before the first visible child, then the hook's between the two blocks.
		assert.deepEqual(plain(instance), ["", "first", "", "second"]);
	} finally {
		dispose();
	}
});

check("a splitter leaves the children it does not own to the next one", () => {
	const seen = [];
	let firstCalls = 0;
	const first = {
		id: "test.first",
		priority: 10,
		split({ markdown }) {
			firstCalls++;
			const fields = blocks.markdownFields(markdown);
			if (!fields.text.includes("AAA")) return undefined;
			const rest = fields.text.replace("AAA", "").trim();
			return [new tui.Text("a block", fields.paddingX, fields.paddingY), new tui.Markdown(rest, fields.paddingX, fields.paddingY, fields.theme, fields.defaultTextStyle, fields.options)];
		},
	};
	const second = {
		id: "test.second",
		priority: 0,
		split({ markdown }) {
			seen.push(blocks.markdownFields(markdown).text);
			return undefined;
		},
	};
	const undo = [blocks.registerBlockSplitter(first), blocks.registerBlockSplitter(second)];
	try {
		assert.deepEqual(registered(), ["test.first", "test.second"]);
		component("AAA\n\nrest of it");
		assert.deepEqual(seen, ["rest of it"], "the later splitter did not see what the earlier one left");
		assert.equal(firstCalls, 1, "a splitter is not run on the Markdown it returned");
	} finally {
		for (const dispose of undo.reverse()) dispose();
	}
});

check("equal priorities keep registration order, and a reloaded id keeps its place", () => {
	const ids = ["test.a", "test.b", "test.c"].map((id) => ({ id, split: () => undefined }));
	const undo = ids.map((splitter) => blocks.registerBlockSplitter(splitter));
	try {
		assert.deepEqual(registered(), ["test.a", "test.b", "test.c"]);
		const replacement = blocks.registerBlockSplitter({ id: "test.b", split: () => undefined });
		assert.deepEqual(registered(), ["test.a", "test.b", "test.c"], "a replaced id moved or stacked");
		replacement();
	} finally {
		for (const dispose of undo.reverse()) dispose();
	}
	assert.deepEqual(registered(), [], "a reloaded copy left its own entry behind");
});

check("a disposable splitter's removal does not take a reloaded copy with it", () => {
	const dispose = blocks.registerBlockSplitter({ id: "test.reloaded", split: () => undefined });
	const replacement = blocks.registerBlockSplitter({ id: "test.reloaded", split: () => undefined });
	try {
		dispose();
		assert.deepEqual(registered(), ["test.reloaded"], "the replaced splitter was removed");
	} finally {
		replacement();
	}
});

check("a splitter that throws is dropped, reported once, and the rest still splits", () => {
	const notes = [];
	let calls = 0;
	const working = blocks.registerBlockSplitter(markedText("test.working", 0));
	const broken = blocks.registerBlockSplitter({
		id: "test.broken",
		priority: 20,
		split() {
			calls++;
			throw new Error("Markdown internals changed");
		},
		onError: (error) => notes.push(error.message),
	});
	const original = console.warn;
	console.warn = (line) => notes.push(String(line));
	try {
		const instance = component("@@ first\n\nsecond");
		assert.deepEqual(notes, ["Markdown internals changed"]);
		assert.equal(calls, 1);
		assert.deepEqual(registered(), ["test.working"], "the broken splitter is still registered");
		assert.deepEqual(childNames(instance), ["Spacer", "Text", "Spacer", "Text"], "the splitter after it did not run");
		component("@@ again\n\nmore");
		assert.equal(calls, 1, "the dropped splitter ran again");
	} finally {
		console.warn = original;
		working();
		broken();
	}
});

check("a splitter without onError is reported once on the console", () => {
	const warnings = [];
	const original = console.warn;
	console.warn = (line) => warnings.push(String(line));
	const dispose = blocks.registerBlockSplitter({
		id: "test.warns",
		split() {
			throw new Error("boom");
		},
	});
	try {
		component("anything");
		assert.equal(warnings.length, 1);
		assert.match(warnings[0], /test\.warns disabled: boom/);
	} finally {
		console.warn = original;
		dispose();
	}
});

check("markdownFields throws when a pi upgrade renamed a field", () => {
	const markdown = new tui.Markdown("text", 1, 0, agent.getMarkdownTheme());
	assert.equal(blocks.markdownFields(markdown).text, "text");
	delete markdown.text;
	assert.throws(() => blocks.markdownFields(markdown), /Markdown internals changed/);
});

await checkAsync("the registry is on globalThis, so a reloaded module copy shares it", async () => {
	const copy = await jiti.import(new URL("../src/blocks/index.ts", import.meta.url).pathname);
	const dispose = copy.registerBlockSplitter({ id: "test.reload", priority: 1, split: () => undefined });
	try {
		assert.deepEqual(registered(), ["test.reload"], "the fresh copy registered into its own registry");
	} finally {
		dispose();
	}
	assert.deepEqual(registered(), []);
});

await checkAsync("a reloaded copy splits the messages the first copy installed", async () => {
	const copy = await jiti.import(new URL("../src/blocks/index.ts", import.meta.url).pathname);
	const dispose = copy.registerBlockSplitter(markedText("test.copy", 0));
	try {
		assert.deepEqual(childNames(component("@@ copied")), ["Spacer", "Text"]);
	} finally {
		dispose();
	}
});

await checkAsync("a failing layer tells the user once, then pi's own rendering takes over", async () => {
	const notes = [];
	log.clearLog();
	log.installLog({ notice: (text, level) => notes.push([level, text]) });
	const dispose = blocks.registerBlockSplitter(markedText("test.fails", 0));
	const warnings = [];
	const original = console.warn;
	console.warn = (line) => warnings.push(String(line));
	try {
		// A container pi still fills, but whose `children` the hook can no longer read: a pi upgrade.
		const instance = component("@@ first");
		instance.contentContainer = { children: "not a list", clear() {}, addChild() {}, render: () => [] };
		instance.updateContent(message("@@ first"));
		assert.deepEqual(piPatch.owners(piPatch.assistantUpdateContent), [], "the failing layer is still installed");
		assert.equal(warnings.length, 0, "the failure went to the console, not to the user");
		assert.deepEqual(notes.map(([level]) => level), ["error"], "the user was not told exactly once: " + JSON.stringify(notes));
		assert.match(notes[0][1], /code blocks, tables and diagrams are off: AssistantMessageComponent internals changed/);
		// The layer is gone, so every later message renders as pi draws it, without a second notice.
		assert.deepEqual(childNames(component("@@ second")), ["Spacer", "Markdown"]);
		assert.equal(notes.length, 1, "the notice was repeated");
	} finally {
		console.warn = original;
		dispose();
		log.installLog({ notice: undefined });
		log.clearLog();
	}
});

finish("neo-pi blocks");
