/**
 * neo-pi's reload holds: the refusal on both paths that reload, and the registry across a reload
 * of the extension that took a hold.
 *
 * Both paths are pi's own methods, called with a receiver that reaches pi's first guard: a session
 * that streams. So a call that names a hold was stopped by the layer, and a call that answers with
 * pi's warning reached pi. The last checks are `/neo-pi force-reload`, the way out of a stale hold.
 */
import assert from "node:assert/strict";
import { createReporter, jiti, loadExtension, PI, src } from "./harness.mjs";

const { check, checkAsync, finish } = createReporter();
/** Each call re-evaluates the module, as a /reload does; the state they share lives on globalThis. */
const load = (relative) => jiti.import(src(relative));

const holds = await load("src/api/reload.ts");
// Loading the patch entry installs the refusal, as loading neo-pi does before pi can reload.
await load("src/patch/index.ts");
const { owners } = await load("src/patch/patch.ts");
const { interactiveReloadCommand, sessionReload } = await load("src/patch/targets.ts");
const agent = await import(`${PI}/@earendil-works/pi-coding-agent/dist/index.js`);
const { AgentSession, InteractiveMode } = agent;

/** What pi answers a reload with while the agent streams; the layer's own refusal is a different one. */
const PI_REFUSAL = "Wait for the current response to finish before reloading.";

/** pi's interactive mode as a reload call sees it: the status line it warns in, and a streaming session. */
const mode = () => {
	const warnings = [];
	const session = { isStreaming: true, isCompacting: false };
	return { warnings, self: { session, showWarning: (message) => warnings.push(message) } };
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

await checkAsync("the refusal is installed on pi's two reload paths, and installing again replaces it", async () => {
	assert.deepEqual(owners(interactiveReloadCommand), ["neo-pi.reload-hold"]);
	assert.deepEqual(owners(sessionReload), ["neo-pi.reload-hold"]);
	await load("src/patch/index.ts");
	assert.deepEqual(owners(interactiveReloadCommand), ["neo-pi.reload-hold"], "a reload does not stack layers");
	assert.deepEqual(owners(sessionReload), ["neo-pi.reload-hold"]);
});

await checkAsync("a reload refuses while a hold is active, and names the reason", async () => {
	const { warnings, self } = mode();
	let stopped = false;
	const release = holds.holdReload("2 subagents are running", async () => {
		stopped = true;
	});
	await InteractiveMode.prototype.handleReloadCommand.call(self);
	assert.deepEqual(warnings, ["Cannot reload while 2 subagents are running."]);
	assert.equal(stopped, false, "a refusal never stops the work behind a hold");
	release();
});

await checkAsync("an extension command's ctx.reload() refuses outside the TUI too, and passes once released", async () => {
	const release = holds.holdReload("a workflow is running");
	await assert.rejects(AgentSession.prototype.reload.call({ isStreaming: true }), {
		message: "Cannot reload while a workflow is running.",
	});
	release();
	await assert.rejects(AgentSession.prototype.reload.call({ isStreaming: true }), { message: PI_REFUSAL });
	assert.deepEqual(holds.activeHolds(), []);
});

await checkAsync("the reload reaches pi once every hold is released", async () => {
	const { warnings, self } = mode();
	const subagents = holds.holdReload("2 subagents are running");
	const workflow = holds.holdReload("a workflow is running");
	await InteractiveMode.prototype.handleReloadCommand.call(self);
	assert.deepEqual(warnings, ["Cannot reload while 2 subagents are running and a workflow is running."]);

	subagents();
	await InteractiveMode.prototype.handleReloadCommand.call(self);
	assert.equal(warnings.length, 2, "one hold still refuses");

	workflow();
	await InteractiveMode.prototype.handleReloadCommand.call(self);
	assert.deepEqual(warnings, [
		"Cannot reload while 2 subagents are running and a workflow is running.",
		"Cannot reload while a workflow is running.",
		PI_REFUSAL,
	]);
});

await checkAsync("the session layer hands pi's options on, so beforeSessionStart still runs", async () => {
	// A session that passes pi's two guards and reaches the options: the call ends at the runner.
	const seen = [];
	const self = { isStreaming: false, isCompacting: false, get _extensionRunner() { throw new Error("stop here"); } };
	const options = { beforeSessionStart: () => seen.push("before") };
	const { sessionReload: target } = await load("src/patch/targets.ts");
	const { patch } = await load("src/patch/patch.ts");
	// An inner layer records what reached it: the reload-hold layer sits outside it.
	const undo = patch(target, { owner: "test.args", order: -1, around(next, ...args) { seen.push(args); return Promise.resolve(); } });
	try {
		await AgentSession.prototype.reload.call(self, options);
	} finally {
		undo?.();
	}
	assert.equal(seen.length, 1, "the inner layer did not run");
	assert.equal(seen[0][0], options, "the reload-hold layer dropped pi's options");
	void self;
});

await checkAsync("a reason function that throws still refuses the reload", async () => {
	const { warnings, self } = mode();
	const release = holds.holdReload(() => {
		throw new Error("boom");
	});
	try {
		await InteractiveMode.prototype.handleReloadCommand.call(self);
		assert.deepEqual(warnings, ["Cannot reload while a reload hold is active."], "the reload got through");
		assert.deepEqual(owners(interactiveReloadCommand), ["neo-pi.reload-hold"], "the throw dropped the layer");
		await assert.rejects(AgentSession.prototype.reload.call({ isStreaming: false }), { message: "Cannot reload while a reload hold is active." });
	} finally {
		release();
	}
});

check("a release called twice is harmless", () => {
	const release = holds.holdReload("2 subagents are running");
	release();
	release();
	assert.deepEqual(holds.activeHolds(), []);
});

await checkAsync("a hold survives a reload of the extension that took it", async () => {
	const before = await load("src/api/reload.ts");
	const release = before.holdReload("2 subagents are running");
	const after = await load("src/api/reload.ts");
	assert.notEqual(after, before, "the module was re-evaluated");
	assert.deepEqual(after.activeHolds().map((hold) => hold.reason), ["2 subagents are running"]);
	assert.equal(after.reloadRefusal(), "Cannot reload while 2 subagents are running.");

	release();
	assert.deepEqual(after.activeHolds(), [], "the release taken before the reload still ends it");
});

check("activeHolds lists every hold with its reason and its stop callback", () => {
	const stop = async () => {};
	const subagents = holds.holdReload("2 subagents are running", stop);
	const workflow = holds.holdReload("a workflow is running");
	const listed = holds.activeHolds();
	assert.deepEqual(listed.map((hold) => hold.reason), ["2 subagents are running", "a workflow is running"]);
	assert.equal(listed[0].stop, stop);
	assert.equal(listed[1].stop, undefined, "a hold without a stop callback lists none");

	subagents();
	workflow();
	assert.equal(listed.length, 2, "a snapshot, unchanged by a release");
	assert.deepEqual(holds.activeHolds(), []);
});

check("a reason given as a function is read when a reload asks", () => {
	let count = 2;
	const release = holds.holdReload(() => `${count} jobs are running`);
	assert.equal(holds.reloadRefusal(), "Cannot reload while 2 jobs are running.");
	count = 1;
	assert.equal(holds.reloadRefusal(), "Cannot reload while 1 jobs are running.");
	release();
});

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

finish("reload-hold");
