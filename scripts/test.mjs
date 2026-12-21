/**
 * Run every suite under `tests/`, one process each, and exit non-zero when one fails.
 * `node scripts/test.mjs windows keys` runs the suites whose names are given.
 */

import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const TESTS = join(dirname(fileURLToPath(import.meta.url)), "..", "tests");
const wanted = process.argv.slice(2);
const suites = readdirSync(TESTS)
	.filter((name) => name.endsWith(".mjs") && name !== "harness.mjs")
	.map((name) => name.slice(0, -".mjs".length))
	.filter((name) => wanted.length === 0 || wanted.includes(name))
	.sort();

const failed = suites.filter((name) => spawnSync(process.execPath, [join(TESTS, `${name}.mjs`)], { stdio: "inherit" }).status !== 0);
console.log(`\n${suites.length - failed.length}/${suites.length} suites passed${failed.length > 0 ? `; failed: ${failed.join(", ")}` : ""}`);
process.exitCode = failed.length === 0 ? 0 : 1;
