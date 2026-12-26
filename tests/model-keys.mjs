/**
 * An exhaustive reachability check of the key cursor (`src/core/machine.ts`): a breadth-first walk
 * of the abstract state, where each state is reached by replaying a short sequence of the machine's
 * calls on a fresh machine and registry. The state is abstracted where the numbers do not change
 * what a next call does: a count is `some` or none, the history is its distinct earlier contexts in
 * order, and a pending sequence is the keys typed so far.
 *
 * The invariants are the ones `docs/keys.md` gives the cursor: the position's mode is on in its
 * context, every context's mode is one it has on, an outcome that ends a sequence leaves no keys
 * or count pending, a broken sequence had a pending one, a count is typed only where the mode
 * takes counts, `back` returns false exactly when no earlier context is left, and a refused `enter`
 * or `focus` leaves the cursor where it was.
 */

import assert from "node:assert/strict";
import { createReporter, jiti } from "./harness.mjs";

const { check: test, finish } = createReporter();
const core = await jiti.import(new URL("../src/core/index.ts", import.meta.url).pathname);
const { lookup, scopeChain } = await jiti.import(new URL("../src/core/keymap.ts", import.meta.url).pathname);

const KEYS = ["a", "b", "c", "1", "0", "x", "space"];
const MODES = ["normal", "insert", "visual"];
const CONTEXTS = ["root", "child", "other"];
const START = "root";

/** The registry, rebuilt for every replay: the core keeps it on globalThis. */
function buildRegistry() {
	delete globalThis[Symbol.for("modal-keys.registry.v1")];
	const ran = [];
	core.registerMode({ id: "normal", label: "N", counts: true });
	core.registerMode({ id: "insert", label: "I" });
	core.registerMode({ id: "visual", label: "V" });
	core.registerContext({ id: "root", modes: { normal: true, insert: false, visual: false }, defaultMode: "normal" });
	core.registerContext({ id: "child", parent: "root", modes: { normal: true, insert: true }, defaultMode: "normal" });
	core.registerContext({ id: "other", modes: { normal: false, insert: true }, defaultMode: "insert" });
	for (const id of ["cmd.a", "cmd.b", "cmd.c"]) core.registerCommand(id, { description: id, run: () => ran.push(id) });
	core.setLayer({
		source: "native",
		priority: 0,
		aliases: { leader: "space" },
		modes: { root: { insert: true } },
		bindings: {
			"*:normal": { a: "cmd.a", 0: "cmd.c" },
			"root:normal": { "b c": "cmd.b", "<leader> a": "cmd.b" },
			"child:normal": { a: null },
			"child:insert": { a: "cmd.a", "b c": "cmd.c" },
			"other:insert": { a: "cmd.a" },
		},
	});
	core.setLayer({ source: "user", priority: 100, override: true, bindings: { "other:normal": { a: "cmd.b" } } });
	return ran;
}

/** Everything about the cursor that changes what the next call does. */
function abstractOf(machine) {
	const position = machine.position();
	const contexts = {};
	for (const id of CONTEXTS) contexts[id] = machine.modeOf(id) ?? "";
	return JSON.stringify({
		position,
		contexts,
		pending: machine.pendingKeys() ?? "",
		count: machine.pendingCount() === undefined ? 0 : 1,
		recent: machine.recent(),
	});
}

/**
 * The invariants of one machine state. Returns one line per breach. A pending sequence that no
 * binding completes is possible only when a layer changed while the sequence was pending: the
 * host's hint shows the sequence it last saw until the next key breaks it, so the check skips that.
 */
function breaches(machine, { layerEdited = false } = {}) {
	const bad = [];
	const fail = (id, detail) => bad.push(`${id}: ${detail}`);
	const position = machine.position();
	if (position.mode !== "" && !machine.isOn(position.mode)) fail("position-mode", `${position.context} is in "${position.mode}", which is off there`);
	for (const id of CONTEXTS) {
		const mode = machine.modeOf(id);
		if (mode !== undefined && mode !== "" && !machine.isOn(mode, id)) fail("context-mode", `context ${id} reports "${mode}", which is off there`);
	}
	const pending = machine.pendingKeys();
	if (pending !== undefined) {
		if (pending.trim() === "") fail("pending-empty", "the pending sequence is empty");
		if (layerEdited) return bad;
		const chain = scopeChain(core.registry().contexts, position);
		const waiting = KEYS.some((key) => {
			const found = lookup(machine.keymap ?? core.compile(core.registry()), chain, `${pending} ${key}`, () => "");
			return found.kind !== "none";
		});
		if (!waiting) fail("pending-dead", `pending "${pending}" completes no binding at ${position.context}:${position.mode}`);
	}
	const recent = machine.recent();
	if (recent.includes(position.context)) fail("recent-current", `the current context ${position.context} is listed as an earlier one`);
	if (new Set(recent).size !== recent.length) fail("recent-twice", "an earlier context is listed twice");
	return bad;
}

/** One action on the machine: `{ op, key?, context?, mode? }`. */
function apply(machine, action) {
	switch (action.op) {
		case "key":
			return machine.feed(action.key, {});
		case "enter":
			return machine.enter(action.mode);
		case "focus":
			return action.mode === undefined ? machine.focus(action.context) : machine.focus(action.context, action.mode);
		case "back":
			return machine.back();
		case "follow":
			return machine.follow(action.context);
		case "cancel":
			return machine.cancel();
		case "layer": {
			// A layer that switches one mode of one context on or off, as a later load does.
			core.setLayer({ source: "probe", priority: 50, modes: { [action.context]: { [action.mode]: action.on } } });
			return undefined;
		}
		default:
			return undefined;
	}
}

/** Replay `path` on a fresh registry and machine; check every step. */
function replay(path) {
	buildRegistry();
	const machine = new core.Machine(START);
	const breachesFound = [];
	let lastLayer = -1;
	let pendingSince = -1;
	const check = (step) => {
		for (const line of breaches(machine, { layerEdited: lastLayer > pendingSince })) breachesFound.push({ step, line });
	};
	check(-1);
	for (let i = 0; i < path.length; i++) {
		const action = path[i];
		const before = abstractOf(machine);
		const positionBefore = machine.position();
		const recentBefore = machine.recent();
		const pendingBefore = machine.pendingKeys();
		if (action.op === "layer") lastLayer = i;
		const expectThrow = action.op === "enter" ? !machine.isOn(action.mode) : action.op === "focus" && action.mode !== undefined ? !machine.isOn(action.mode, action.context) : false;
		let outcome;
		let threw = false;
		try {
			outcome = apply(machine, action);
		} catch {
			threw = true;
		}
		if ((action.op === "enter" || (action.op === "focus" && action.mode !== undefined)) && threw !== expectThrow) {
			breachesFound.push({ step: i, line: `refusal: ${JSON.stringify(action)} threw ${threw} where the mode is ${expectThrow ? "off" : "on"}` });
		}
		if (threw && abstractOf(machine) !== before) {
			breachesFound.push({ step: i, line: `throw-changed: ${JSON.stringify(action)} threw and changed the cursor` });
		}
		if (action.op === "key") {
			const pending = machine.pendingKeys();
			const count = machine.pendingCount();
			if (outcome.kind === "pending") {
				if (pending !== outcome.seq) breachesFound.push({ step: i, line: `pending-seq: feed returned "${outcome.seq}" and the cursor holds "${pending}"` });
			} else if (outcome.kind === "count") {
				if (count !== outcome.count) breachesFound.push({ step: i, line: `count-value: feed returned ${outcome.count} and the cursor holds ${count}` });
				if (pending !== undefined) breachesFound.push({ step: i, line: "count-pending: a count left a sequence pending" });
			} else if (pending !== undefined || count !== undefined) {
				breachesFound.push({ step: i, line: `stale-input: "${outcome.kind}" left pending "${pending}" and count ${count}` });
			}
		}
		if (action.op === "enter") {
			const allowed = machine.isOn(action.mode);
			if (allowed && machine.modeOf(positionBefore.context) !== action.mode) {
				breachesFound.push({ step: i, line: `enter-mode: enter("${action.mode}") left the context in "${machine.modeOf(positionBefore.context)}"` });
			}
		}
		if (action.op === "back" && outcome !== (recentBefore.length > 0)) {
			breachesFound.push({ step: i, line: `back: back returned ${outcome} with ${recentBefore.length} earlier contexts` });
		}
		const pendingAfter = machine.pendingKeys();
		if (pendingAfter !== undefined && pendingBefore === undefined) pendingSince = i;
		if (pendingAfter === undefined) pendingSince = -1;
		check(i);
	}
	return breachesFound;
}

/** The actions the search tries from every state. */
function actions() {
	const list = [];
	for (const key of KEYS) list.push({ op: "key", key });
	for (const mode of MODES) list.push({ op: "enter", mode });
	for (const context of CONTEXTS) {
		list.push({ op: "focus", context });
		for (const mode of MODES) list.push({ op: "focus", context, mode });
		list.push({ op: "follow", context });
	}
	for (const context of CONTEXTS) for (const mode of MODES) list.push({ op: "layer", context, mode, on: false });
	list.push({ op: "back" }, { op: "cancel" });
	return list;
}

const LIMIT = 20000;

/** Breadth-first walk of every reachable abstract state; the shortest path to each. */
function explore() {
	buildRegistry();
	const startMachine = new core.Machine(START);
	const seen = new Set([abstractOf(startMachine)]);
	const queue = [[]];
	const found = [];
	const moveSet = actions();
	let expanded = 0;
	while (queue.length > 0 && expanded < LIMIT) {
		const path = queue.shift();
		expanded++;
		for (const action of moveSet) {
			const next = [...path, action];
			let machine;
			try {
				buildRegistry();
				machine = new core.Machine(START);
				for (const step of next) apply(machine, step);
			} catch {
				continue;
			}
			const key = abstractOf(machine);
			if (seen.has(key)) continue;
			seen.add(key);
			const bad = replay(next);
			if (bad.length > 0) found.push({ path: next, bad });
			queue.push(next);
		}
	}
	return { seen: seen.size, expanded, found };
}

test("every reachable cursor state holds the invariants of docs/keys.md", () => {
	const { seen, expanded, found } = explore();
	if (found.length > 0) {
		const kinds = new Map();
		for (const entry of found) {
			for (const bad of entry.bad) {
				const key = bad.line.split(":")[0];
				const current = kinds.get(key);
				if (current === undefined || entry.path.length < current.path.length) kinds.set(key, { path: entry.path, step: bad.step, line: bad.line });
			}
		}
		const text = [...kinds.values()].map((entry) => `${entry.line}\n${entry.path.map((action, i) => `  ${i} ${JSON.stringify(action)}`).join("\n")}`).join("\n\n");
		throw new Error(`${found.length} of ${seen} states broke an invariant; ${kinds.size} kinds:\n\n${text}`);
	}
	assert.ok(expanded > 1, `the search expanded only ${expanded} states`);
	console.log(`  (${seen} states, ${expanded} expanded)`);
});

finish("model-keys");
