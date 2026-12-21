/**
 * The log: every failure goes through one module. A repeated message counts up instead of
 * repeating, a notice shows once, `forgetNotices` lets it show again, the file gets one line per
 * message and rotates to `.1`, and `capture` turns a throw into its fallback.
 */
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReporter, jiti } from "./harness.mjs";

const { check, finish } = createReporter();
const log = await jiti.import(new URL("../src/log/index.ts", import.meta.url).pathname);

const dir = mkdtempSync(join(tmpdir(), "neo-pi-log-"));
const file = join(dir, "neo-pi.log");

check("a recorded failure lands in the ring, and a repeat counts up", () => {
	log.clearLog();
	log.record("error", "windows", "buffer 1 threw while drawing", new Error("boom"));
	log.record("error", "windows", "buffer 1 threw while drawing", new Error("boom again"));
	const entries = log.logEntries();
	assert.equal(entries.length, 1);
	assert.equal(entries[0].count, 2);
	assert.equal(entries[0].source, "windows");
	assert.match(entries[0].detail ?? "", /boom again/, "the newer throw's detail is kept");
});

check("a notice shows once, and forgetNotices lets it show again", () => {
	log.clearLog();
	const shown = [];
	log.installLog({ notice: (message, level) => shown.push([level, message]) });
	try {
		log.record("warning", "config", "neo-pi.json: bad entry");
		log.record("warning", "config", "neo-pi.json: bad entry");
		assert.deepEqual(shown, [["warning", "neo-pi: neo-pi.json: bad entry"]]);
		log.forgetNotices();
		log.record("warning", "config", "neo-pi.json: bad entry");
		assert.equal(shown.length, 2, "the message was shown again after forgetNotices");
	} finally {
		log.installLog({ notice: undefined });
	}
});

check("a message already prefixed with neo-pi is not prefixed twice", () => {
	log.clearLog();
	const shown = [];
	log.installLog({ notice: (message) => shown.push(message) });
	try {
		log.record("warning", "extension", "neo-pi is verified on pi 1.8.0 to 1.10.0");
		assert.deepEqual(shown, ["neo-pi is verified on pi 1.8.0 to 1.10.0"]);
	} finally {
		log.installLog({ notice: undefined });
	}
});

check("without a notice sink a failure warns on the console", () => {
	log.clearLog();
	const warned = [];
	const original = console.warn;
	console.warn = (...args) => warned.push(args.map(String).join(" "));
	try {
		log.record("error", "blocks", "splitter test disabled: boom", new Error("boom"));
	} finally {
		console.warn = original;
	}
	assert.equal(warned.length, 1);
	assert.match(warned[0], /^neo-pi: splitter test disabled: boom/);
	assert.match(warned[0], /boom/);
});

check("a failure recorded before the sink exists shows when the sink arrives", () => {
	log.clearLog();
	log.record("warning", "config", "a load-time problem");
	const shown = [];
	log.installLog({ notice: (message, level) => shown.push([level, message]) });
	try {
		assert.deepEqual(shown, [["warning", "neo-pi: a load-time problem"]]);
	} finally {
		log.installLog({ notice: undefined });
	}
});

check("capture returns the callback's value, and its fallback on a throw", () => {
	log.clearLog();
	assert.equal(
		log.capture("windows", "a draw threw", [], () => ["line"]).join(),
		"line",
	);
	assert.deepEqual(
		log.capture("windows", "a draw threw", [], () => {
			throw new Error("boom");
		}),
		[],
	);
	assert.deepEqual(
		log.logEntries().map((entry) => entry.message),
		["a draw threw"],
	);
});

check("entries land in the agent directory's log file, one line per message", () => {
	log.clearLog();
	log.installLog({ dir });
	const warned = [];
	const original = console.warn;
	console.warn = (...args) => warned.push(args.join(" "));
	try {
		log.record("error", "windows", "buffer 7 threw while drawing", new Error("boom"));
		log.record("error", "windows", "buffer 7 threw while drawing", new Error("boom"));
		log.record("warning", "config", "neo-pi.json: bad entry");
	} finally {
		console.warn = original;
		log.installLog({ notice: undefined });
	}
	const text = readFileSync(file, "utf8");
	const lines = text.trimEnd().split("\n");
	assert.match(lines[0], /^\d{4}-\d{2}-\d{2}T.* error \[windows\] buffer 7 threw while drawing$/);
	assert.match(lines[1], /^\s+Error: boom/);
	assert.equal(lines.filter((line) => line.includes("buffer 7 threw while drawing")).length, 1, "the repeat wrote a second line");
	assert.match(lines[lines.length - 1], /warning \[config\] neo-pi\.json: bad entry$/);
});

check("the log file rotates to .1 once it would pass the limit", () => {
	log.clearLog();
	const big = mkdtempSync(join(tmpdir(), "neo-pi-log-big-"));
	const path = join(big, "neo-pi.log");
	// A file just under the 5 MB limit: the next line passes it and moves the file to `.1`.
	writeFileSync(path, "x".repeat(5 * 1024 * 1024 - 16) + "\n");
	log.installLog({ dir: big });
	const original = console.warn;
	console.warn = () => {};
	try {
		log.record("warning", "config", "the line that rotates");
	} finally {
		console.warn = original;
		log.installLog({ notice: undefined });
	}
	assert.match(readFileSync(`${path}.1`, "utf8"), /^x+\n$/);
	assert.match(readFileSync(path, "utf8"), /the line that rotates/);
	assert.ok(statSync(path).size < 1024, "the new file did not start at its first line");
});

finish("neo-pi log");
