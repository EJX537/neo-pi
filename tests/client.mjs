/**
 * `neo-pi` before and after neo-pi installs: queued registrations replay in order, a
 * disposer taken while queued drops the call or ends the registration, `patch` works at once,
 * and a forwarded member throws a named error until neo-pi loads. Its own process, since the api
 * slot lives on `globalThis` and the harness installs neo-pi's api at load.
 *
 * Run: node tests/test-neo-pi-client.mjs
 */
import { createReporter, jiti, src } from "./harness.mjs";
import { join } from "node:path";
import assert from "node:assert/strict";

const t = createReporter();
const SLOT = Symbol.for("neo-pi.api.v1");
// The harness installed neo-pi's api; start from a process where neo-pi has not loaded yet.
const installed = globalThis[SLOT].api;
globalThis[SLOT] = { api: undefined, queueing: true, queue: [], errors: [] };

const { neo } = await jiti.import(src("src/api/client.ts"));
const { installApi, queueUntilInstall, takeQueueErrors } = await jiti.import(src("src/api/install.ts"));
const { registry } = await jiti.import(src("src/core/registry.ts"));

t.check("constants are readable before neo-pi loads", () => {
	assert.equal(neo.keys.EXTENSION_PRIORITY, 50);
	assert.equal(neo.defaults.TREE, "tree");
	assert.equal(neo.copy.COPY_SELECTION, Symbol.for("pi-copy/copy-selection"));
});

t.check("a forwarded member throws a named error before neo-pi loads", () => {
	assert.throws(() => neo.ui.oneLine("x"), /neo\.ui\.oneLine was called before neo-pi loaded/);
});

t.check("patch runs at once, before neo-pi loads", () => {
	const host = { greet: () => "hi" };
	const target = { id: "test.greet", host: () => host, key: "greet" };
	const dispose = neo.patch.patch(target, { owner: "test", around: (next) => `${next()}!` });
	assert.equal(host.greet(), "hi!");
	dispose();
	assert.equal(host.greet(), "hi");
});

const kept = neo.keys.registerContext({ id: "client.kept", label: "kept", modes: { normal: true }, defaultMode: "normal" });
const dropped = neo.keys.registerContext({ id: "client.dropped", label: "dropped", modes: { normal: true }, defaultMode: "normal" });
neo.keys.registerCommand("client.order.a", { run() {} });
neo.keys.registerCommand("client.order.b", { run() {} });
neo.cells.registerCellAction("client", "boom", () => { throw new Error("unused"); });
neo.keys.setLayer(undefined); // throws inside the real setLayer: a missing layer has no source

t.check("registrations queue and do not touch the registry", () => {
	assert.equal(registry().contexts.has("client.kept"), false);
	assert.equal(globalThis[SLOT].queue.length, 6);
});

dropped();
installApi();

t.check("the flush replays queued calls in order and skips a cancelled one", () => {
	assert.equal(registry().contexts.has("client.kept"), true);
	assert.equal(registry().contexts.has("client.dropped"), false);
	const ids = [...registry().commands.keys()];
	assert.ok(ids.indexOf("client.order.a") < ids.indexOf("client.order.b"));
	assert.equal(globalThis[SLOT].queue.length, 0);
});

t.check("a queued call that throws is kept for the report, and the rest still ran", () => {
	const errors = takeQueueErrors();
	assert.equal(errors.length, 1);
	assert.match(errors[0], /^neo\.keys\.setLayer: /);
	assert.deepEqual(takeQueueErrors(), []);
});

t.check("a disposer taken while queued ends the registration once it ran", () => {
	kept();
	assert.equal(registry().contexts.has("client.kept"), false);
});

t.check("after install, a registration runs at once and returns the real disposer", () => {
	const off = neo.keys.registerContext({ id: "client.direct", label: "d", modes: { normal: true }, defaultMode: "normal" });
	assert.equal(registry().contexts.has("client.direct"), true);
	off();
	assert.equal(registry().contexts.has("client.direct"), false);
	assert.equal(neo.ui.oneLine("a\nb"), installed.ui.oneLine("a\nb"));
});

t.check("a reload queues again until the new copy installs", () => {
	queueUntilInstall();
	neo.keys.registerContext({ id: "client.reload", label: "r", modes: { normal: true }, defaultMode: "normal" });
	neo.ui.registerTool("client_tool", { label: "CT" });
	assert.equal(registry().contexts.has("client.reload"), false);
	assert.equal(typeof neo.ui.oneLine, "function", "the old api still serves draws during the reload");
	assert.equal(neo.ui.toolLabel("client_tool"), "Client Tool", "a queued look waits for the install");
	installApi();
	assert.equal(registry().contexts.has("client.reload"), true);
	assert.equal(neo.ui.toolLabel("client_tool"), "CT", "the flush registered the look");
});

t.finish("neo-pi client");
