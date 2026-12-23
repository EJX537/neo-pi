/**
 * `entryOf`: the session entry behind a transcript cell, rebuilt from the session or added live.
 *
 * A stand-in interactive mode on pi's own prototype runs pi's `addMessageToChat` and keeps a real
 * in-memory session manager. A rebuilt component carries pi's `messageId`; a live component keeps
 * none, so the layer on `addMessageToChat` records the message and the lookup finds its entry.
 */
import assert from "node:assert/strict";
import { createReporter, jiti, PI, TUI_ENTRY } from "./harness.mjs";

const tui = await import(TUI_ENTRY);
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const themeModule = await import(`${PI}/@earendil-works/pi-coding-agent/dist/modes/interactive/theme/theme.js`);
const theme = themeModule.getThemeByName("catppuccin-mocha") ?? themeModule.getThemeByName("dark");
validateTheme(theme);
themeModule.setThemeInstance(theme);

function validateTheme(value) {
	if (!value) throw new Error("no pi theme loaded");
}

const { check, checkAsync, finish } = createReporter();

// Load the patch barrel so the `addMessageToChat` layer is installed, then the lookup it feeds.
await jiti.import(new URL("../src/patch/index.ts", import.meta.url).pathname);
const { entryOf } = await jiti.import(new URL("../src/cells/entries.ts", import.meta.url).pathname);

/** A stand-in interactive mode sharing pi's prototype, with a real in-memory session manager. */
async function boot() {
	const manager = agent.SessionManager.inMemory(process.cwd());
	const chat = new tui.Container();
	const renderers = new Map();
	const ui = { requestRender() {} };
	const mode = Object.create(agent.InteractiveMode.prototype);
	Object.assign(mode, {
		isInitialized: true,
		chatContainer: chat,
		outputPad: 1,
		hideThinkingBlock: false,
		hiddenThinkingLabel: "Thinking...",
		toolOutputExpanded: false,
		ui,
		runtimeHost: {
			session: {
				extensionRunner: {
					getMessageRenderer: (customType) => renderers.get(customType),
					getMarkdownTransformers: () => [],
				},
				sessionManager: manager,
				retryAttempt: 0,
			},
		},
		getMarkdownThemeWithSettings: () => agent.getMarkdownTheme(),
		getMarkdownTransformers: () => [],
	});
	// pi's `init` is what hands the mode to neo-pi; it returns at once on an initialized mode.
	await agent.InteractiveMode.prototype.init.call(mode);
	return { manager, chat, ui, mode, add: (message, options) => mode.addMessageToChat(message, options) };
}

const userMessage = (text, timestamp = Date.now()) => ({ role: "user", content: [{ type: "text", text }], timestamp });
const assistantMessage = (content, stopReason = "stop") => ({
	role: "assistant",
	content,
	api: "anthropic",
	provider: "anthropic",
	model: "claude-sonnet",
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	stopReason,
	timestamp: Date.now(),
});
const bashMessage = (command, output = "") => ({
	role: "bashExecution",
	command,
	output,
	exitCode: 0,
	cancelled: false,
	timestamp: Date.now(),
	excludeFromContext: false,
});

await checkAsync("a component rebuilt from the session carries pi's messageId and resolves to it", async () => {
	const { manager, chat, add } = await boot();
	const message = userMessage("loaded");
	const id = manager.appendMessage(message);
	add(message, { messageId: id });
	const component = chat.children.at(-1);
	assert.equal(component.messageId, id, "pi sets messageId on a rebuilt component");
	assert.equal(entryOf(component), id, "the entry id is read straight from the component");
});

await checkAsync("a live user message added after the session loaded resolves once it is saved", async () => {
	const { manager, chat, add } = await boot();
	const loaded = userMessage("loaded");
	add(loaded, { messageId: manager.appendMessage(loaded) });
	const live = userMessage("live");
	add(live);
	const component = chat.children.at(-1);
	assert.equal(component.messageId, undefined, "pi gives a live component no messageId");
	assert.equal(entryOf(component), undefined, "a message the session does not hold yet has no entry");
	const id = manager.appendMessage(live);
	assert.equal(entryOf(component), id, "the saved live message resolves through its message object");
});

await checkAsync("two live messages with the same text map to their own entries", async () => {
	const { manager, chat, add } = await boot();
	const first = userMessage("continue", 1);
	const second = userMessage("continue", 2);
	add(first);
	const firstComponent = chat.children.at(-1);
	add(second);
	const secondComponent = chat.children.at(-1);
	const firstId = manager.appendMessage(first);
	const secondId = manager.appendMessage(second);
	assert.notEqual(firstId, secondId);
	assert.equal(entryOf(firstComponent), firstId, "the first message keeps its own entry");
	assert.equal(entryOf(secondComponent), secondId, "the second message keeps its own entry");
});

await checkAsync("a live assistant component and its blocks resolve through the reply", async () => {
	const { manager, chat } = await boot();
	const message = assistantMessage([{ type: "text", text: "live reply" }]);
	const component = new agent.AssistantMessageComponent(message);
	chat.addChild(component);
	assert.equal(entryOf(component), undefined, "the reply is not saved yet");
	const id = manager.appendMessage(message);
	assert.equal(entryOf(component), id, "a streaming component resolves through lastMessage");
	const block = component.contentContainer.children.find((child) => child instanceof tui.Markdown);
	assert.ok(block, "pi drew a Markdown block in the reply");
	assert.equal(entryOf(block), id, "a block maps to the entry of the reply that owns it");
});

await checkAsync("a live custom message resolves to its custom_message entry", async () => {
	const { manager, chat, add } = await boot();
	const content = [{ type: "text", text: "a note" }];
	const message = { role: "custom", customType: "note", content, display: true, timestamp: Date.now() };
	add(message);
	const component = chat.children.at(-1);
	assert.equal(component.messageId, undefined);
	const id = manager.appendCustomMessageEntry("note", content, true);
	assert.equal(entryOf(component), id, "the custom entry matches the message fields");
});

await checkAsync("a tool cell maps to the assistant entry that holds its call", async () => {
	const { manager, chat, ui, mode } = await boot();
	const call = { type: "toolCall", id: "call-1", name: "read", arguments: { path: "x" } };
	const id = manager.appendMessage(assistantMessage([call], "toolUse"));
	const tool = new agent.ToolExecutionComponent("read", "call-1", { path: "x" }, {}, undefined, ui, process.cwd());
	chat.addChild(tool);
	assert.equal(entryOf(tool), id, "the tool cell resolves through the call id");
	const unknown = new agent.ToolExecutionComponent("read", "missing", {}, {}, undefined, ui, process.cwd());
	chat.addChild(unknown);
	assert.equal(entryOf(unknown), undefined, "a call no entry holds returns undefined");
});

await checkAsync("a bash cell resolves by its recorded id on a rebuild and by its place when live", async () => {
	const { manager, chat, ui, mode, add } = await boot();
	const loaded = bashMessage("echo hi", "hi");
	const loadedId = manager.appendMessage(loaded);
	add(loaded, { messageId: loadedId });
	const loadedCell = chat.children.at(-1);
	assert.equal(loadedCell.messageId, undefined, "pi does not put messageId on a bash cell");
	assert.equal(entryOf(loadedCell), loadedId, "the layer records the id pi passed");
	const liveCell = new agent.BashExecutionComponent("pwd", ui, false, 1);
	chat.addChild(liveCell);
	const liveId = manager.appendMessage(bashMessage("pwd", "/tmp"));
	assert.equal(entryOf(liveCell), liveId, "the live bash cell resolves by its place");
	// A running bash cell keeps pi-tui's Loader interval alive; finish it so the test process can exit.
	liveCell.setComplete(0, false);
});

await checkAsync("past a compaction a tool cell resolves by its call, and a new bash cell never takes an old run", async () => {
	const { manager, chat, ui } = await boot();
	const call = { type: "toolCall", id: "call-old", name: "read", arguments: { path: "x" } };
	const id = manager.appendMessage(assistantMessage([call], "toolUse"));
	manager.appendMessage(bashMessage("npm test"));
	const kept = manager.appendMessage(userMessage("kept"));
	manager.appendCompaction("what came before", kept, 1000);
	assert.ok(!manager.buildContextEntries().some((entry) => entry.id === id), "the compaction left the call out");
	const tool = new agent.ToolExecutionComponent("read", "call-old", { path: "x" }, {}, undefined, ui, process.cwd());
	chat.addChild(tool);
	assert.equal(entryOf(tool), id);
	const bash = new agent.BashExecutionComponent("npm test", ui, false, 1);
	chat.addChild(bash);
	const found = entryOf(bash);
	bash.setComplete(0, false);
	assert.equal(found, undefined, "the run is not saved yet");
});

await checkAsync("a cell that belongs to no message returns undefined", async () => {
	const { chat } = await boot();
	const status = new tui.Text("status line");
	chat.addChild(status);
	assert.equal(entryOf(status), undefined, "a status line has no entry");
	assert.equal(entryOf(new tui.Text("detached")), undefined, "a detached component has no entry");
});

finish("neo-pi entries");
