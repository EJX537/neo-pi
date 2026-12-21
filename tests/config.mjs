/** neo-pi config loading: neo-pi.ts layers and reserved names, neo-pi.json and its byte-order mark. No pi involved. */
import assert from "node:assert/strict";
import {  mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReporter, jiti } from "./harness.mjs";

const { checkAsync, finish } = createReporter();
const dir = mkdtempSync(join(tmpdir(), "neo-pi-config-"));
process.env.PI_CODING_AGENT_DIR = dir;
const codeConfig = await jiti.import(new URL("../src/host/code-config.ts", import.meta.url).pathname);
const userConfig = await jiti.import(new URL("../src/host/user-config.ts", import.meta.url).pathname);
const core = await jiti.import(new URL("../src/core/index.ts", import.meta.url).pathname);

/** A fresh registry with one context and two commands to bind in it. */
function fresh() {
	delete globalThis[Symbol.for("modal-keys.registry.v1")];
	core.registerMode({ id: "normal", label: "N" });
	core.registerContext({ id: "session", modes: { normal: true }, defaultMode: "normal" });
	core.registerCommand("session.top", { description: "Top", run() {} });
	core.registerCommand("session.bottom", { description: "Bottom", run() {} });
}

let written = 0;
/** Write a config file into the scratch dir and return its path. */
function file(text, name = `entry${++written}.ts`) {
	const path = join(dir, name);
	writeFileSync(path, text);
	return path;
}

const messages = (diagnostics) => diagnostics.map((d) => d.message).join("\n");
const bound = (scope, keys) => core.compile(core.registry()).scopes.get(scope)?.get(keys)?.command;

await checkAsync("a layer source the config cannot use is reported, and the helper layer keeps the name", async () => {
	fresh();
	const path = file('export default (m) => { m.setLayer({ source: "neo-pi.ts", priority: 110, override: true, bindings: { "session:normal": { Q: "session.top" } } }); };');
	const result = await codeConfig.loadCodeConfig(path);
	assert.ok(messages(result.diagnostics).includes('layer source "neo-pi.ts" is reserved'), messages(result.diagnostics));
	assert.equal(bound("session:normal", "Q"), undefined, "the layer was left out");
	result.dispose();
});

await checkAsync("a config layer cannot replace the neo-pi.json data layer either", async () => {
	fresh();
	const { layer } = core.userLayer("neo-pi.json", 100, { bindings: { "session:normal": { Z: "session.top" } } });
	const off = core.setLayer(layer);
	const path = file('export default (m) => { m.setLayer({ source: "neo-pi.json", priority: 100, bindings: { "session:normal": { Y: "session.bottom" } } }); };');
	const result = await codeConfig.loadCodeConfig(path);
	assert.ok(messages(result.diagnostics).includes('layer source "neo-pi.json" is reserved'), messages(result.diagnostics));
	assert.equal(bound("session:normal", "Z"), "session.top", "the data layer survives");
	assert.equal(bound("session:normal", "Y"), undefined, "the code layer was left out");
	result.dispose();
	off();
});

await checkAsync("m.map with a scope named __proto__ or constructor writes nothing onto Object", async () => {
	fresh();
	const path = file('export default (m) => { m.map("__proto__", "zzz", "session.top"); m.map("constructor", "q", "session.top"); };');
	const result = await codeConfig.loadCodeConfig(path);
	const all = messages(result.diagnostics);
	assert.ok(all.includes('scope "__proto__" is a reserved name'), all);
	assert.ok(all.includes('scope "constructor" is a reserved name'), all);
	assert.equal(({}).zzz, undefined, "Object.prototype is untouched");
	assert.equal(Object.q, undefined, "Object is untouched");
	result.dispose();
});

await checkAsync("a key sequence named __proto__ is reported and leaves the rest of the layer alone", async () => {
	fresh();
	const path = file('export default (m) => { m.map("session:normal", "__proto__", "session.top"); m.map("session:normal", "ok", "session.bottom"); };');
	const result = await codeConfig.loadCodeConfig(path);
	assert.ok(messages(result.diagnostics).includes('key sequence "__proto__" is a reserved name'), messages(result.diagnostics));
	assert.deepEqual([...core.compile(core.registry()).scopes.get("session:normal").keys()], ["ok"]);
	result.dispose();
});

await checkAsync("an unmap that removes nothing is reported by the keymap", async () => {
	fresh();
	const path = file('export default (m) => { m.unmap("session:normal", "Q"); };');
	const result = await codeConfig.loadCodeConfig(path);
	assert.deepEqual(result.diagnostics, []);
	assert.ok(messages(core.compile(core.registry()).diagnostics).includes('session:normal "Q": nothing to remove there or below it'));
	result.dispose();
});

await checkAsync("a leading byte-order mark in neo-pi.json does not lose the bindings", async () => {
	fresh();
	writeFileSync(join(dir, "neo-pi.json"), `\uFEFF${JSON.stringify({ bindings: { "session:normal": { j: "session.top" } } })}`);
	const result = userConfig.loadUserConfig();
	assert.deepEqual(result.diagnostics, [], "the file loads");
	assert.equal(bound("session:normal", "j"), "session.top", "and its bindings apply");
	result.dispose();
});

finish("neo-pi config");
