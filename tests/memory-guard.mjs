/**
 * Kills the process once it holds more than `TEST_MEMORY_LIMIT_MB` (4096), and says so. Importing
 * the file starts it.
 *
 * A failed `assert.equal` on two TUI components prints both and diffs the lines, in typed arrays
 * that `--max-old-space-size` does not count: one took 300 GB. The diff blocks the main thread, so
 * the watch is a worker.
 */

import { isMainThread, Worker } from "node:worker_threads";

const WATCH = `
const { writeSync } = require("node:fs");
const { workerData: limit } = require("node:worker_threads");
setInterval(() => {
	const used = process.memoryUsage.rss() / 2 ** 20;
	if (used <= limit) return;
	writeSync(2, "\\nmemory guard: this test holds " + Math.round(used) + " MB, over the limit of " + limit + " MB, and was killed. " +
		"A failed assert.equal or deepEqual on a component does this: compare with assert.ok(a === b).\\n");
	process.kill(process.pid, "SIGKILL");
}, 100);
`;

const limit = Number(process.env.TEST_MEMORY_LIMIT_MB ?? 4096);
if (!(limit > 0)) throw new Error(`TEST_MEMORY_LIMIT_MB is not a number above 0: ${process.env.TEST_MEMORY_LIMIT_MB}`);

if (isMainThread) new Worker(WATCH, { eval: true, workerData: limit, execArgv: [], env: {} }).unref();
