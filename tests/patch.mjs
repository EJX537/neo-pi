/**
 * Unit checks for neo-pi/src/patch: layer order, reload replacement, disposal and the
 * error policy, against plain objects rather than pi classes.
 *
 * Run: node tests/test-pi-patch.mjs
 */

import assert from "node:assert/strict";
import { createReporter, jiti, src } from "./harness.mjs";

const { original, owners, patch, target } = await jiti.import(src("src/patch/patch.ts"));

const reporter = createReporter();
const check = (name, fn) => reporter.check(name, fn);

let n = 0;
/** A fresh class and a target on its `greet`, with a unique id per call. */
function fixture() {
	class Host {
		constructor() {
			this.calls = [];
		}
		greet(name) {
			this.calls.push("original");
			return `hi ${name}`;
		}
	}
	return { Host, t: target({ id: `test.${n++}`, host: () => Host.prototype, key: "greet" }) };
}

const tag = (owner, order) => ({
	owner,
	order,
	around(next, name) {
		this.calls.push(owner);
		return `${owner}(${next(name)})`;
	},
});

check("layers run outermost first by order; among equals the later one wraps the earlier", () => {
	const { Host, t } = fixture();
	patch(t, tag("a"));
	patch(t, tag("b", 5));
	patch(t, tag("c"));
	assert.deepEqual(owners(t), ["b", "c", "a"]);
	assert.equal(new Host().greet("x"), "b(c(a(hi x)))");
});

check("patching again with the same owner replaces its layer, not stacks", () => {
	const { Host, t } = fixture();
	patch(t, tag("a"));
	const wrapper = Host.prototype.greet;
	patch(t, { owner: "a", around: (next, name) => `A2(${next(name)})` });
	assert.equal(Host.prototype.greet, wrapper, "wrapper reinstalled");
	assert.equal(new Host().greet("x"), "A2(hi x)");
});

check("dispose removes only its own layer, and a stale disposer is a no-op", () => {
	const { Host, t } = fixture();
	const stale = patch(t, tag("a"));
	patch(t, tag("a"));
	const disposeB = patch(t, tag("b"));
	stale();
	assert.deepEqual(owners(t), ["b", "a"]);
	disposeB();
	assert.equal(new Host().greet("x"), "a(hi x)");
});

check("original returns pi's method, before and after patching", () => {
	const { Host, t } = fixture();
	const own = Host.prototype.greet;
	assert.equal(original(t), own);
	patch(t, tag("a"));
	assert.equal(original(t), own);
});

check("a missing target patches nothing", () => {
	const t = target({ id: `test.${n++}`, host: () => ({}), key: "gone" });
	assert.equal(patch(t, tag("a")), undefined);
	assert.equal(original(t), undefined);
});

check("a layer that throws before next is dropped and the call falls through", () => {
	const { Host, t } = fixture();
	const errors = [];
	patch(t, tag("outer", 1));
	patch(t, { owner: "bad", around: () => { throw new Error("boom"); }, onError: (e) => errors.push(e.message) });
	const host = new Host();
	assert.equal(host.greet("x"), "outer(hi x)");
	assert.deepEqual(errors, ["boom"]);
	assert.deepEqual(owners(t), ["outer"]);
	assert.deepEqual(host.calls, ["outer", "original"]);
});

check("a layer that throws after next keeps the result and does not run pi twice", () => {
	const { Host, t } = fixture();
	patch(t, { owner: "late", around(next, name) { next(name); throw new Error("late"); }, onError() {} });
	const host = new Host();
	assert.equal(host.greet("x"), "hi x");
	assert.deepEqual(host.calls, ["original"]);
	assert.deepEqual(owners(t), []);
});

check("a throw from pi itself propagates and drops no layer", () => {
	const t = target({ id: `test.${n++}`, host: () => Thrower.prototype, key: "run" });
	class Thrower {
		run() {
			throw new Error("pi");
		}
	}
	patch(t, { owner: "a", around: (next) => next() });
	assert.throws(() => new Thrower().run(), /pi/);
	assert.deepEqual(owners(t), ["a"]);
});

await reporter.checkAsync("the registry survives a module reload", async () => {
	const { Host, t } = fixture();
	patch(t, tag("a"));
	const reloaded = await jiti.import(src("src/patch/patch.ts"));
	reloaded.patch(t, tag("b"));
	assert.equal(new Host().greet("x"), "b(a(hi x))");
});

check("a replaced owner keeps its place in the chain", () => {
	const { Host, t } = fixture();
	patch(t, tag("a"));
	patch(t, tag("b"));
	patch(t, tag("a"));
	assert.deepEqual(owners(t), ["b", "a"]);
	assert.equal(new Host().greet("x"), "b(a(hi x))");
});

check("an inherited method is looked up live, so a later parent patch still runs", () => {
	class Base {
		ping() {
			return "base";
		}
	}
	class Child extends Base {}
	const childTarget = target({ id: `test.${n++}`, host: () => Child.prototype, key: "ping" });
	patch(childTarget, { owner: "child", around: (next) => `child(${next()})` });
	assert.ok(!Object.hasOwn(Child.prototype, "ping") || Child.prototype.ping !== Base.prototype.ping);
	const baseTarget = target({ id: `test.${n++}`, host: () => Base.prototype, key: "ping" });
	patch(baseTarget, { owner: "base", around: (next) => `base-layer(${next()})` });
	assert.equal(new Child().ping(), "child(base-layer(base))");
	assert.equal(original(childTarget), Base.prototype.ping, "original of an inherited target is the parent's live method");
});

check("a fallback stands in for a missing method", () => {
	class Bare {}
	const t = target({ id: `test.${n++}`, host: () => Bare.prototype, key: "handle", fallback: () => "none" });
	patch(t, { owner: "a", around: (next) => `a(${next()})` });
	assert.equal(new Bare().handle(), "a(none)");
});

check("getter targets wrap the getter and keep the setter", () => {
	class Box {
		constructor() {
			this._v = "v";
		}
		get value() {
			return this._v;
		}
		set value(next) {
			this._v = next;
		}
	}
	const t = target({ id: `test.${n++}`, host: () => Box.prototype, key: "value", accessor: "get" });
	patch(t, { owner: "a", around(next) { return `<${next()}>`; } });
	const box = new Box();
	assert.equal(box.value, "<v>");
	box.value = "w";
	assert.equal(box.value, "<w>");
});

check("instance targets patch one object and leave its class alone", () => {
	const { Host } = fixture();
	const one = new Host();
	const other = new Host();
	const t = target({ id: `test.${n++}`, host: () => one, key: "greet" });
	const dispose = patch(t, tag("inst"));
	assert.equal(one.greet("x"), "inst(hi x)");
	assert.equal(other.greet("x"), "hi x");
	dispose();
	assert.equal(one.greet("x"), "hi x");
});

await reporter.checkAsync("async layers await next", async () => {
	class Mode {
		async init() {
			return "ready";
		}
	}
	const t = target({ id: `test.${n++}`, host: () => Mode.prototype, key: "init" });
	patch(t, { owner: "a", async around(next) { return `a(${await next()})`; } });
	assert.equal(await new Mode().init(), "a(ready)");
});

reporter.finish("pi-patch");
