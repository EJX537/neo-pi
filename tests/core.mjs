/** neo-pi core: layering, null removal, aliases, scope chain, conflicts, cursor. No pi involved. */
import assert from "node:assert/strict";
import { createReporter, jiti } from "./harness.mjs";

const { check: test, finish } = createReporter();
const core = await jiti.import(new URL("../src/core/index.ts", import.meta.url).pathname);
/** Not on the core barrel: only the help tree and this suite ask for the flattened layer. */
const { effective } = await jiti.import(new URL("../src/core/keymap.ts", import.meta.url).pathname);

/** A fresh registry per scenario: the core keeps it on globalThis. */
function fresh() {
	delete globalThis[Symbol.for("modal-keys.registry.v1")];
	const ran = [];
	core.registerMode({ id: "normal", label: "N" });
	core.registerMode({ id: "insert", label: "I" });
	core.registerContext({ id: "session", modes: { normal: true }, defaultMode: "normal" });
	core.registerContext({ id: "panel", modes: { normal: true, insert: false }, defaultMode: "normal" });
	core.registerContext({ id: "panel.cell", parent: "panel", modes: { normal: true }, defaultMode: "normal" });
	for (const id of ["a", "b", "c", "top"]) core.registerCommand(id, { description: id.toUpperCase(), run: () => ran.push(id) });
	return ran;
}
const messages = (keymap) => keymap.diagnostics.map((d) => d.message);

test("higher layer wins; a replacement from another source is a conflict", () => {
	fresh();
	core.setLayer({ source: "native", priority: 0, bindings: { "session:normal": { j: "a" } } });
	core.setLayer({ source: "ext", priority: 50, bindings: { "session:normal": { j: "b" } } });
	const km = core.compile(core.registry());
	assert.equal(km.scopes.get("session:normal").get("j").command, "b");
	assert.ok(messages(km).some((m) => m.includes("ext (b) replaces native (a)")));
});

test("the user layer overrides silently and null removes", () => {
	fresh();
	core.setLayer({ source: "native", priority: 0, bindings: { "session:normal": { j: "a", k: "b" } } });
	const { layer, diagnostics } = core.userLayer("user", 100, { bindings: { "session:normal": { j: "c", k: null } } });
	assert.deepEqual(diagnostics, []);
	core.setLayer(layer);
	const km = core.compile(core.registry());
	assert.equal(km.scopes.get("session:normal").get("j").command, "c");
	assert.equal(km.scopes.get("session:normal").has("k"), false);
	assert.deepEqual(messages(km), []);
});

test("aliases expand, and a user alias redefines the native one", () => {
	fresh();
	core.setLayer({ source: "native", priority: 0, aliases: { leader: "space" }, bindings: { "*:normal": { "<leader> c": "a" } } });
	let km = core.compile(core.registry());
	assert.ok(km.scopes.get("*:normal").has("space c"));
	core.setLayer({ source: "user", priority: 100, override: true, aliases: { leader: "," } });
	km = core.compile(core.registry());
	assert.ok(km.scopes.get("*:normal").has(", c"));
});

test("unknown alias, scope, context, mode and command are reported and dropped", () => {
	fresh();
	core.setLayer({
		source: "x",
		priority: 0,
		bindings: { "*:normal": { "<nope> a": "a", q: "missing" }, "ghost:normal": { a: "a" }, "session:ghost": { a: "a" }, bad: { a: "a" } },
	});
	const all = messages(core.compile(core.registry())).join("\n");
	for (const expected of ["unknown alias <nope>", 'unknown command "missing"', 'unknown context "ghost"', 'unknown mode "ghost"', 'scope "bad"']) {
		assert.ok(all.includes(expected), expected);
	}
});

test("lookup walks the context's parents, then *; mode before *", () => {
	const ran = fresh();
	core.setLayer({
		source: "native",
		priority: 0,
		bindings: { "*:*": { x: "c" }, "panel:normal": { x: "b" }, "panel:*": { y: "c" }, "panel.cell:normal": { z: "a" } },
	});
	const m = new core.Machine("panel.cell");
	for (const key of ["z", "x", "y"]) assert.equal(m.feed(key, {}).kind, "ran");
	assert.deepEqual(ran, ["a", "b", "c"]);
	m.focus("session");
	ran.length = 0;
	m.feed("x", {});
	assert.deepEqual(ran, ["c"]);
});

test("help: the effective binding tree, shadowing applied, sequences as submenus", () => {
	fresh();
	core.setLayer({
		source: "native",
		priority: 0,
		bindings: { "*:*": { x: "c", "space a": "a", "space g t": "top" }, "panel:normal": { x: "b" } },
	});
	const m = new core.Machine("panel.cell");
	const tree = m.help();
	assert.deepEqual(tree.map((n) => n.key), ["x", "space"], "leaves before submenus");
	assert.equal(tree[0].command, "b", "the more specific scope shadows *:*");
	assert.equal(tree[0].scope, "panel:normal");
	const space = tree[1];
	assert.equal(space.label, "a g");
	assert.deepEqual(space.children.map((n) => [n.key, n.label]), [["a", "A"], ["g", "t"]]);
	assert.equal(space.children[1].children[0].label, "TOP");
	assert.equal(m.help({ context: "session", mode: "normal" })[0].command, "c", "another position");
	assert.deepEqual(
		m.positions().map((p) => `${p.context}:${p.mode}`),
		["session:normal", "panel:normal", "panel.cell:normal"],
		"only modes that are on",
	);
});

test("a shorter sequence along one chain makes a longer one unreachable", () => {
	fresh();
	core.setLayer({ source: "native", priority: 0, bindings: { "*:normal": { "space c": "a" } } });
	core.setLayer({ source: "ext", priority: 50, bindings: { "panel:normal": { "space c x": "b" } } });
	assert.ok(messages(core.compile(core.registry())).some((m) => m.includes('"space c x" never runs')));
});

test("sequences: pending shows continuations, a wrong key breaks", () => {
	const ran = fresh();
	core.setLayer({ source: "native", priority: 0, bindings: { "session:normal": { "g g": "top", "g x y": "a" } } });
	const m = new core.Machine("session");
	const pending = m.feed("g", {});
	assert.equal(pending.kind, "pending");
	assert.deepEqual([...pending.next], [["g", "TOP"], ["x", "…"]]);
	assert.equal(m.feed("q", {}).kind, "broken");
	m.feed("g", {});
	assert.equal(m.feed("g", {}).kind, "ran");
	assert.deepEqual(ran, ["top"]);
});

/** A registry where `session:normal` counts and `panel:normal` does not; `n` records the count it got. */
function counting() {
	fresh();
	delete globalThis[Symbol.for("modal-keys.registry.v1")];
	const got = [];
	core.registerMode({ id: "normal", label: "N", counts: true });
	core.registerMode({ id: "plain", label: "P" });
	core.registerContext({ id: "session", modes: { normal: true }, defaultMode: "normal" });
	core.registerContext({ id: "panel", modes: { plain: true }, defaultMode: "plain" });
	core.registerCommand("n", { description: "N", run: (_h, count) => void got.push(count) });
	core.registerCommand("zero", { description: "Zero", run: () => void got.push("zero") });
	core.setLayer({
		source: "native",
		priority: 0,
		bindings: { "session:normal": { j: "n", "g g": "n", 0: "zero" }, "panel:plain": { j: "n", 5: "zero" } },
	});
	return got;
}

test("counts: digits before a key reach its command, 0 extends but does not start one", () => {
	const got = counting();
	const m = new core.Machine("session");
	assert.deepEqual(m.feed("j", {}), { kind: "ran", seq: "j", command: "n", at: { context: "session", mode: "normal" } }, "no count: none passed");
	assert.deepEqual(m.feed("1", {}), { kind: "count", count: 1 });
	assert.deepEqual(m.feed("0", {}), { kind: "count", count: 10 }, "0 extends a count");
	assert.equal(m.pendingCount(), 10);
	assert.equal(m.feed("j", {}).count, 10);
	assert.equal(m.pendingCount(), undefined, "the count goes with the key that used it");
	m.feed("0", {});
	m.feed("3", {});
	m.feed("g", {});
	assert.equal(m.pendingCount(), 3, "the count waits through a pending sequence");
	m.feed("g", {});
	assert.deepEqual(got, [undefined, 10, "zero", 3], "a lone 0 runs its own binding");
});

test("counts: a broken sequence or cancel drops the count; a mode without counts keeps digits as keys", () => {
	const got = counting();
	const m = new core.Machine("session");
	m.feed("4", {});
	assert.equal(m.feed("q", {}).kind, "broken", "a count with no binding after it is broken, not unbound");
	m.feed("j", {});
	m.feed("4", {});
	m.cancel();
	m.feed("j", {});
	m.feed("9", {});
	m.feed("9", {});
	for (let i = 0; i < 4; i++) m.feed("9", {});
	assert.equal(m.pendingCount(), core.MAX_COUNT, "a count stops growing at its limit");
	m.cancel();
	m.focus("panel");
	assert.equal(m.feed("5", {}).kind, "ran", "in a mode without counts a digit is a key");
	assert.equal(m.feed("3", {}).kind, "unbound");
	assert.deepEqual(got, [undefined, undefined, "zero"]);
});

test("a declining command reports declined", () => {
	fresh();
	core.registerCommand("no", { description: "", run: () => false });
	core.setLayer({ source: "native", priority: 0, bindings: { "session:normal": { n: "no" } } });
	assert.equal(new core.Machine("session").feed("n", {}).kind, "declined");
});

test("timeouts: 1000 ms for sequences and 0 for the leader by default, both configurable", () => {
	assert.deepEqual(core.userLayer("u", 100, {}).timeouts, { sequence: 1000, leader: 0 });
	assert.deepEqual(core.userLayer("u", 100, { timeout: 500, leaderTimeout: 2000 }).timeouts, { sequence: 500, leader: 2000 });
	for (const key of ["timeout", "leaderTimeout"]) {
		for (const bad of [-1, "500", Number.NaN]) {
			const { timeouts, diagnostics } = core.userLayer("u", 100, { [key]: bad });
			assert.deepEqual(timeouts, { sequence: 1000, leader: 0 });
			assert.ok(diagnostics.some((d) => d.message.includes(`${key} must be`)), `${key} ${String(bad)}`);
		}
	}
	assert.deepEqual(core.userLayer("u", 100, { timeout: 500, leaderTimeout: 0 }).diagnostics, [], "both are known keys");
});

test("each context keeps its own mode; off modes refuse; a layer can switch modes on", () => {
	fresh();
	const m = new core.Machine("session");
	m.focus("panel");
	assert.throws(() => m.enter("insert"), /not on/);
	core.setLayer({ source: "user", priority: 100, override: true, modes: { panel: { insert: true } } });
	m.enter("insert");
	assert.deepEqual(m.position(), { context: "panel", mode: "insert" });
	m.focus("session");
	assert.equal(m.position().mode, "normal");
	m.focus("panel");
	assert.equal(m.position().mode, "insert");
	assert.equal(m.back(), true);
	assert.equal(m.position().context, "session");
});

test("a layer cannot add a mode a context does not support", () => {
	fresh();
	core.setLayer({ source: "user", priority: 100, override: true, modes: { session: { insert: true } } });
	assert.ok(messages(core.compile(core.registry())).some((m) => m.includes('does not support mode "insert"')));
});

test("registry changes recompile and report", () => {
	fresh();
	const seen = [];
	const m = new core.Machine("session", (d) => seen.push(d.length));
	core.setLayer({ source: "x", priority: 0, bindings: { "session:normal": { q: "missing" } } });
	m.position();
	assert.deepEqual(seen, [0, 1]);
});

test("user config shape errors are diagnostics; valid parts are kept", () => {
	fresh();
	const { layer, diagnostics } = core.userLayer("user", 100, { bindings: { "session:normal": { j: "a", k: 3 } }, extra: 1 });
	assert.deepEqual(layer.bindings, { "session:normal": { j: "a" } });
	assert.equal(diagnostics.length, 2);
});

test("aliases nest; cycles and empty aliases are reported", () => {
	fresh();
	core.setLayer({
		source: "x",
		priority: 0,
		aliases: { a1: "space", a2: "<a1> x", loop: "<loop>", empty: " " },
		bindings: { "*:normal": { "<a2>": "a", "<loop> q": "b", "<empty> q": "c" } },
	});
	const km = core.compile(core.registry());
	assert.deepEqual([...km.scopes.get("*:normal").keys()], ["space x"]);
	const all = messages(km).join("\n");
	assert.ok(all.includes("alias cycle: <loop> → <loop>"));
	assert.ok(all.includes('aliases["empty"]'));
});

test("an alias cycle of two or more is reported once and names every alias in it", () => {
	fresh();
	core.setLayer({ source: "x", priority: 0, aliases: { a1: "<a2>", a2: "<a3>", a3: "<a1>", free: "space" } });
	const cycles = messages(core.compile(core.registry())).filter((m) => m.startsWith("alias cycle"));
	assert.deepEqual(cycles, ["alias cycle: <a1> → <a2> → <a3> → <a1>"]);
});

test("history keeps each context once and skips unregistered ones", () => {
	fresh();
	const m = new core.Machine("session");
	for (let i = 0; i < 5; i++) {
		m.focus("panel");
		m.focus("session");
	}
	assert.deepEqual(m.recent(), ["panel"]);
	const off = core.registerContext({ id: "gone", modes: { normal: true }, defaultMode: "normal" });
	m.focus("gone");
	m.focus("session");
	off();
	assert.equal(m.back(), true);
	assert.equal(m.position().context, "panel");
	assert.equal(m.back(), false);
});

test("null removing another source's binding without override is reported", () => {
	fresh();
	core.setLayer({ source: "native", priority: 0, bindings: { "session:normal": { j: "a" } } });
	core.setLayer({ source: "ext", priority: 50, bindings: { "session:normal": { j: null } } });
	assert.ok(messages(core.compile(core.registry())).some((m) => m.includes("ext removes native (a)")));
});

test("a null masks its scope and every scope below it in the chain", () => {
	fresh();
	core.registerContext({ id: "session.message", parent: "session", modes: { normal: true }, defaultMode: "normal" });
	core.registerContext({ id: "input", modes: { normal: true }, defaultMode: "normal" });
	core.setLayer({ source: "native", priority: 0, bindings: { "*:normal": { "space n": "a" } } });
	const { layer, diagnostics } = core.userLayer("neo-pi.json", 100, { bindings: { "session:normal": { "space n": null } } });
	assert.deepEqual(diagnostics, []);
	core.setLayer(layer);
	const km = core.compile(core.registry());
	assert.deepEqual(messages(km), ['session:normal "space n": neo-pi.json hides native (a) at *:normal'], "reported as a mask, not as pointless");
	const contexts = core.registry().contexts;
	const bound = (context) =>
		effective(km, core.scopeChain(contexts, { context, mode: "normal" })).some((e) => e.keys === "space n");
	assert.equal(bound("session"), false, "session:normal masks the *:normal binding");
	assert.equal(bound("session.message"), false, "the child context inherits the mask");
	assert.equal(bound("input"), true, "input:normal is not below session:normal");
	assert.equal(bound("panel"), true, "no other context is below it either");
	assert.deepEqual(new core.Machine("session").feed("space", {}), { kind: "unbound" }, "the leader offers no continuation");
	assert.equal(new core.Machine("input").feed("space", {}).kind, "pending", "it does elsewhere");
});

test("a null that masks nothing anywhere in the chain is reported", () => {
	fresh();
	core.setLayer({ source: "native", priority: 0, bindings: { "session:normal": { j: "a" } } });
	const { layer } = core.userLayer("neo-pi.json", 100, { bindings: { "panel:normal": { q: null }, "*:normal": { j: null } } });
	core.setLayer(layer);
	const all = messages(core.compile(core.registry())).join("\n");
	assert.ok(all.includes('panel:normal "q": nothing to remove there or below it'), all);
	assert.ok(all.includes('*:normal "j": nothing to remove there or below it'), "a wildcard cannot mask a narrower scope");
});

test("a mask on a prefix leaves the sequences it covers out of the menu", () => {
	fresh();
	core.setLayer({ source: "native", priority: 0, bindings: { "*:normal": { "space n": "a", "space t": "b" } } });
	core.setLayer({ source: "user", priority: 100, override: true, bindings: { "session:normal": { space: null } } });
	assert.deepEqual(new core.Machine("session").help(), [], "nothing sits under the masked leader");
	assert.deepEqual(
		new core.Machine("panel").help().map((n) => [n.key, n.label]),
		[["space", "n t"]],
		"a position the mask does not reach keeps them",
	);
});

test("the report lists the masks and marks the binding each one takes away", () => {
	fresh();
	core.setLayer({ source: "native", priority: 0, bindings: { "*:normal": { x: "a" } } });
	core.setLayer({ source: "user", priority: 100, override: true, bindings: { "session:normal": { x: null } } });
	const lines = core.describe(core.registry()).split("\n");
	const marked = lines.filter((line) => line.includes("(masked at session:normal)"));
	assert.equal(marked.length, 1, lines.join("\n"));
	assert.ok(marked[0].includes("native"), "the masked binding is marked, not shown as active");
	const masks = lines.indexOf("Masks");
	assert.ok(masks > 0, "the report has a Masks section");
	assert.equal(lines[masks + 1], "  session:normal");
	assert.ok(lines[masks + 2].includes("user"), "with the layer that wrote the mask");
});

test("a mask that takes away another source's binding at a broader scope is reported", () => {
	fresh();
	core.setLayer({ source: "native", priority: 0, bindings: { "*:normal": { x: "a", "space n": "b", "space t": "c" } } });
	core.setLayer({ source: "ext", priority: 50, bindings: { "session:normal": { x: null } } });
	let all = messages(core.compile(core.registry())).join("\n");
	assert.ok(all.includes('session:normal "x": ext hides native (a) at *:normal'), all);

	core.setLayer({ source: "user", priority: 100, override: true, bindings: { "session:normal": { space: null } } });
	all = messages(core.compile(core.registry())).join("\n");
	assert.ok(all.includes('session:normal "space": user hides 2 bindings from native at *:normal'), all);
});

test("a mask in a mode the context does not support is reported, and the binding keeps its warning", () => {
	fresh();
	core.setLayer({ source: "ext", priority: 0, bindings: { "session:insert": { x: "a", y: "b" } } });
	core.setLayer({ source: "user", priority: 100, override: true, bindings: { "session:insert": { x: null } } });
	const km = core.compile(core.registry());
	const all = messages(km).join("\n");
	assert.ok(all.includes('ext: session:insert "x": context "session" does not support mode "insert"'), all);
	assert.ok(all.includes('ext: session:insert "y": context "session" does not support mode "insert"'), all);
	assert.ok(all.includes('user: session:insert "x": the mask does nothing'), all);
	assert.equal(km.masks.has("session:insert"), false, "the mask of a dead scope is dropped");
	const report = core.describe(core.registry());
	const keyMap = report.slice(report.indexOf("Bindings"), report.indexOf("Masks"));
	assert.ok(!keyMap.includes("session:insert"), `the report does not print it as active:\n${report}`);
});

test("a masked prefix makes the sequences that extend it unreachable", () => {
	fresh();
	core.setLayer({ source: "native", priority: 0, bindings: { "*:normal": { "space n": "a" }, "session:normal": { "space t": "b" } } });
	core.setLayer({ source: "user", priority: 100, override: true, bindings: { "session:normal": { space: null } } });
	const all = messages(core.compile(core.registry())).join("\n");
	assert.ok(all.includes('*:normal "space n" never runs: session:normal "space" is masked'), all);
	assert.ok(all.includes('session:normal "space t" never runs: session:normal "space" is masked'), all);
});

test("the first onCompile sees the position the machine starts in", () => {
	fresh();
	const seen = [];
	// The callback runs before the constructor returns, so a closure cannot reach the machine. The
	// subclass reaches it through the parameter property: the base constructor assigns it, which
	// runs this setter, and the getter hands back a callback that knows the instance.
	class Cursor extends core.Machine {
		set onCompile(_fn) {}
		get onCompile() {
			return () => seen.push(this.position());
		}
	}
	new Cursor("session");
	assert.deepEqual(seen, [{ context: "session", mode: "normal" }]);
});

test("reserved names in config data are reported and never reach a prototype", () => {
	fresh();
	const data = JSON.parse(
		String.raw`{"aliases":{"__proto__":"space"},"modes":{"__proto__":{"normal":true}},"bindings":{"__proto__":{"j":"a"},"session:normal":{"__proto__":"a","j":"a"}}}`,
	);
	const { layer, diagnostics } = core.userLayer("neo-pi.json", 100, data);
	const all = diagnostics.map((d) => d.message).join("\n");
	for (const expected of ['aliases["__proto__"]', 'modes["__proto__"]', 'bindings["__proto__"]', 'bindings["session:normal"]["__proto__"]']) {
		assert.ok(all.includes(expected), expected);
	}
	assert.deepEqual(Object.getPrototypeOf(layer.bindings), Object.prototype, "the bindings keep their prototype");
	assert.deepEqual(Object.keys(layer.bindings), ["session:normal"], "the __proto__ scope is left out");
	assert.deepEqual(layer.bindings["session:normal"], { j: "a" }, "so is the __proto__ key sequence");
	assert.deepEqual(messages(core.compile(core.registry())), [], "nothing is left for the keymap to complain about");
});

test("a binding in a mode its context does not support is reported", () => {
	fresh();
	core.setLayer({ source: "x", priority: 0, bindings: { "session:insert": { x: "a" } } });
	assert.ok(messages(core.compile(core.registry())).some((m) => m.includes('context "session" does not support mode "insert"')));
});

test("a malformed alias token is reported instead of quietly becoming a key", () => {
	fresh();
	core.setLayer({
		source: "x",
		priority: 0,
		aliases: { leader: "space" },
		bindings: { "session:normal": { "<leader><leader>": "a", "<leader > c": "b", "<leader> t": "c" } },
	});
	const km = core.compile(core.registry());
	const all = messages(km).join("\n");
	assert.ok(all.includes('"<leader><leader>" is not an alias reference'), all);
	assert.ok(all.includes('"<leader" is not an alias reference'), all);
	assert.ok(km.scopes.get("session:normal").has("space t"), "a well-formed reference still expands");
});

test("malformed layers from code are reported, not thrown", () => {
	fresh();
	core.setLayer({ source: "bad", priority: "high", aliases: { leader: 5 }, bindings: { "*:normal": null, "session:normal": { j: 3, k: "a" } } });
	const km = core.compile(core.registry());
	assert.equal(km.scopes.get("session:normal").get("k").command, "a");
	assert.ok(km.diagnostics.length >= 3);
});

finish("neo-pi core");
