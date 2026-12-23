/**
 * Shared test bootstrap: a jiti loader with the alias map pi's extension loader uses, over the
 * pi packages installed as dev dependencies.
 *
 * `PI_NODE_MODULES=/path/to/node_modules` runs the suites against another pi build, such as a
 * managed install under `~/.pi/agent/install/releases/<version>/node_modules`. Otherwise the
 * packages are found the way Node finds them: in this checkout's `node_modules`, or in the
 * `node_modules` of a directory above it when an npm workspace hoisted them there.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import "./memory-guard.mjs";

/** The neo-pi checkout. */
export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** The `node_modules` holding pi: the env override, or the first one up from the checkout. */
function findPi() {
	if (process.env.PI_NODE_MODULES !== undefined) return process.env.PI_NODE_MODULES;
	for (let dir = ROOT; ; dir = dirname(dir)) {
		const candidate = join(dir, "node_modules");
		if (existsSync(join(candidate, "@earendil-works/pi-coding-agent"))) return candidate;
		if (dirname(dir) === dir) return join(ROOT, "node_modules");
	}
}

export const PI = findPi();

if (!existsSync(join(PI, "@earendil-works/pi-coding-agent"))) {
	throw new Error(`pi is missing from ${PI}: run npm install, or set PI_NODE_MODULES`);
}

const PI_VERSION = JSON.parse(readFileSync(join(PI, "@earendil-works/pi-coding-agent/package.json"), "utf8")).version;

/** Whether the pi under test is `version` (`major.minor.patch`) or later. A pre-release counts as its version. */
export function piAtLeast(version) {
	const [a, b] = [PI_VERSION, version].map((text) => text.split(/[-+]/)[0].split(".").map(Number));
	const at = a.findIndex((part, i) => part !== b[i]);
	return at === -1 || a[at] > b[at];
}

const { createJiti } = await import(`${PI}/jiti/lib/jiti.mjs`);

/**
 * pi's loader resolves pi-tui from pi-coding-agent's location, which picks its nested copy when
 * one exists. Use the same copy so `instanceof` and module state match.
 */
const nested = (name) => {
	const path = `${PI}/@earendil-works/pi-coding-agent/node_modules/@earendil-works/${name}`;
	return existsSync(path) ? path : `${PI}/@earendil-works/${name}`;
};
export const TUI_ENTRY = `${nested("pi-tui")}/dist/index.js`;

/** jiti instance mirroring pi's extension aliases. */
export const jiti = createJiti(import.meta.url, {
	moduleCache: false,
	alias: {
		"@earendil-works/pi-coding-agent": `${PI}/@earendil-works/pi-coding-agent/dist/index.js`,
		"@earendil-works/pi-agent-core": `${nested("pi-agent-core")}/dist/index.js`,
		"@earendil-works/pi-tui": TUI_ENTRY,
		"@earendil-works/pi-ai/compat": `${nested("pi-ai")}/dist/compat.js`,
		"@earendil-works/pi-ai/providers/all": `${nested("pi-ai")}/dist/providers/all.js`,
		"@earendil-works/pi-ai": `${nested("pi-ai")}/dist/compat.js`,
		typebox: `${PI}/typebox/build/index.mjs`,
		"typebox/value": `${PI}/typebox/build/value/index.mjs`,
		"typebox/compile": `${PI}/typebox/build/compile/index.mjs`,
	},
});

/** A path inside the neo-pi checkout. */
export const src = (path) => join(ROOT, path);

/**
 * An extensions directory that holds neo-pi's consumers (`tool-display`, `neo-pi-code-cell`,
 * `session-tree`, ...). The checks that draw a consumer through neo-pi run only when it is set,
 * and report as skipped otherwise.
 */
export const CONSUMERS = process.env.NEO_PI_CONSUMERS ? resolve(process.env.NEO_PI_CONSUMERS) : undefined;

/** A path inside the consumers directory; only call it when `CONSUMERS` is set. */
export const consumer = (path) => {
	if (CONSUMERS === undefined) throw new Skip();
	return join(CONSUMERS, path);
};

/** Thrown by `needsConsumers()` and `needsPi()`: the reporter counts the check as skipped, not failed. */
class Skip extends Error {
	constructor(needs = "NEO_PI_CONSUMERS") {
		super(`needs ${needs}`);
	}
}

/** Skip the current check on a pi older than `version`. */
export function needsPi(version) {
	if (!piAtLeast(version)) throw new Skip(`pi ${version}`);
}

/** Skip the current check unless `NEO_PI_CONSUMERS` is set. */
export function needsConsumers() {
	if (CONSUMERS === undefined) throw new Skip();
}

/** End a suite that only draws consumers, when none are set: it reports itself skipped. */
export function suiteNeedsConsumers(label) {
	if (CONSUMERS !== undefined) return;
	console.log(`${label}: skipped, set NEO_PI_CONSUMERS to an extensions directory`);
	process.exit(0);
}

/**
 * Install neo-pi's api, as pi does by loading neo-pi's own extension. `neo-pi`
 * (`src/api/client.ts`) forwards to it, and every draw path reads it.
 */
export async function installNeoPiApi() {
	const api = await jiti.import(src("src/api/install.ts"));
	api.installApi();
}

await installNeoPiApi();

/** Load an extension the way pi does and return its factory: a path in neo-pi, or an absolute one. */
export async function loadExtension(path) {
	const factory = await jiti.import(isAbsolute(path) ? path : src(path), { default: true });
	if (typeof factory !== "function") throw new Error(`${path} must default-export a factory`);
	return factory;
}

/**
 * A container's `childLines` shape across pi-tui versions: ≤1.10 keeps each child's rows in
 * `parts` and the joined output in `lines`; 1.11 keeps `entries` and joins through `joinLines()`.
 */
export function childRowsOf(record) {
	if (!record) return [];
	if (record.parts !== undefined) return record.parts;
	const output = (nested) => (nested.lines !== undefined ? nested.lines : (nested.joinLines?.() ?? []));
	return (record.entries ?? []).map((entry) => (entry.kind === "lines" ? entry.lines : output(entry.childLines)));
}

export function childOutputOf(record) {
	if (!record) return [];
	if (record.lines !== undefined) return record.lines;
	return record.joinLines?.() ?? [];
}

/** PI_TEST_VERBOSE=1 shows the whole assertion diff instead of its first lines. */
const FAILURE_LINES = process.env.PI_TEST_VERBOSE ? Infinity : 3;

function failureLines(error) {
	return String(error?.message ?? error).split("\n").slice(0, FAILURE_LINES).join("\n       ");
}

/** The reporter the suites share. */
export function createReporter() {
	let passed = 0;
	let failed = 0;
	let skipped = 0;
	const report = (name, error) => {
		if (error instanceof Skip) {
			skipped++;
			console.log(`  skip ${name}`);
		} else if (error === undefined) {
			passed++;
			console.log(`  ok   ${name}`);
		} else {
			failed++;
			console.log(`  FAIL ${name}\n       ${failureLines(error)}`);
		}
	};
	return {
		check(name, fn) {
			try {
				fn();
				report(name);
			} catch (error) {
				report(name, error);
			}
		},
		async checkAsync(name, fn) {
			try {
				await fn();
				report(name);
			} catch (error) {
				report(name, error);
			}
		},
		finish(label) {
			console.log(`\n${label}: ${passed} passed, ${failed} failed${skipped > 0 ? `, ${skipped} skipped` : ""}`);
			process.exitCode = failed === 0 ? 0 : 1;
			return failed;
		},
	};
}
