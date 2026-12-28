/**
 * Run the suites under `tests/`, one process each and several at a time, and exit non-zero when one
 * fails. A suite that passes prints one line; one that fails prints everything it wrote.
 *
 * `node scripts/test.mjs windows keys` runs the suites with those names, and the ones whose names
 * start with them and a dash: `windows` is `windows-tree`, `windows-layout` and so on. A run of one
 * suite prints its output as it comes. `TEST_JOBS=1` runs them one after another.
 */

import { spawn } from "node:child_process";
import { readdirSync } from "node:fs";
import { availableParallelism } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const TESTS = join(dirname(fileURLToPath(import.meta.url)), "..", "tests");
/** Modules the suites load, which hold no checks. */
const SUPPORT = new Set(["harness", "memory-guard"]);
/** Suites that bound a time: they run alone, after the others, so a time is the code's and not the load's. */
const ALONE = new Set(["speed"]);
/** A suite takes a few seconds. One that hangs would otherwise hold the run with nothing on screen. */
const TIMEOUT_MS = 120_000;

const all = readdirSync(TESTS)
	.filter((name) => name.endsWith(".mjs"))
	.map((name) => name.slice(0, -".mjs".length))
	.filter((name) => !SUPPORT.has(name))
	.sort();
const matches = (suite, name) => suite === name || suite.startsWith(`${name}-`);

const wanted = process.argv.slice(2);
const unknown = wanted.filter((name) => !all.some((suite) => matches(suite, name)));
if (unknown.length > 0) {
	console.error(`no suite named ${unknown.join(", ")}; the suites are ${all.join(", ")}`);
	process.exit(1);
}
const suites = wanted.length === 0 ? all : all.filter((suite) => wanted.some((name) => matches(suite, name)));

const jobs = Number(process.env.TEST_JOBS ?? availableParallelism());
if (!Number.isInteger(jobs) || jobs < 1) {
	console.error(`TEST_JOBS is not a whole number above 0: ${process.env.TEST_JOBS}`);
	process.exit(1);
}

/** Run one suite to its end. `output` is empty when the suite wrote straight to the terminal. */
function run(suite, stdio) {
	return new Promise((resolve) => {
		const started = performance.now();
		const child = spawn(process.execPath, [join(TESTS, `${suite}.mjs`)], { stdio, timeout: TIMEOUT_MS, killSignal: "SIGKILL" });
		const chunks = [];
		child.stdout?.on("data", (chunk) => chunks.push(chunk));
		child.stderr?.on("data", (chunk) => chunks.push(chunk));
		const end = (ok, why = "") => resolve({ suite, ok, why, ms: performance.now() - started, output: Buffer.concat(chunks).toString() });
		child.on("error", (error) => end(false, error.message));
		child.on("close", (code, signal) => end(code === 0, signal ? `killed by ${signal}` : code === 0 ? "" : `exit ${code}`));
	});
}

const started = performance.now();
const results = [];
if (suites.length === 1) {
	results.push(await run(suites[0], "inherit"));
} else {
	const drain = async (queue) => {
		for (let suite = queue.shift(); suite !== undefined; suite = queue.shift()) {
			const result = await run(suite, ["ignore", "pipe", "pipe"]);
			results.push(result);
			const seconds = `${(result.ms / 1000).toFixed(1)}s`;
			if (result.ok) console.log(`ok   ${suite} (${seconds}) ${result.output.trimEnd().split("\n").at(-1)}`);
			else console.log(`${result.output.trimEnd()}\nFAIL ${suite} (${seconds}) ${result.why}`);
		}
	};
	const together = suites.filter((suite) => !ALONE.has(suite));
	await Promise.all(Array.from({ length: Math.min(jobs, together.length) }, () => drain(together)));
	await drain(suites.filter((suite) => ALONE.has(suite)));
}

const failed = results.filter((result) => !result.ok);
const names = failed.map(({ suite, why }) => `${suite} (${why})`).sort();
console.log(`\n${results.length - failed.length}/${results.length} suites passed in ${((performance.now() - started) / 1000).toFixed(1)}s${failed.length > 0 ? `; failed: ${names.join(", ")}` : ""}`);
process.exitCode = failed.length === 0 ? 0 : 1;
