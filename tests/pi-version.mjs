/**
 * neo-pi warns once when pi is outside `piVersions` in its package.json, and the range holds the
 * pi this suite runs against.
 *
 * Run: node tests/test-neo-pi-pi-version.mjs
 */
import assert from "node:assert/strict";
import {  mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createReporter, jiti, PI, src } from "./harness.mjs";

const { check: test, finish } = createReporter();

const { piVersionWarning, takePiVersionWarning } = await jiti.import(src("src/extension/pi-version.ts"));
const { VERSION } = await jiti.import("@earendil-works/pi-coding-agent");
const range = JSON.parse(readFileSync(src("package.json"), "utf8")).piVersions;
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A fake pi outside the range: takePiVersionWarning reads VERSION through this alias.
const { createJiti } = await import(`${PI}/jiti/lib/jiti.mjs`);
const fakePi = join(mkdtempSync(join(tmpdir(), "neo-pi-version-")), "pi.mjs");
writeFileSync(fakePi, 'export const VERSION = "99.0.0";\n');
const loadFakeVersion = () =>
	createJiti(import.meta.url, {
		moduleCache: false,
		alias: { "@earendil-works/pi-coding-agent": fakePi },
	}).import(src("src/extension/pi-version.ts"));
const outOfRange = await loadFakeVersion();
const reloadedOutOfRange = await loadFakeVersion();

test("versions inside the range, the bounds included, give no warning", () => {
	const r = { min: "1.9.1", max: "1.10.0" };
	for (const v of ["1.9.1", "1.9.9", "1.10.0"]) assert.equal(piVersionWarning(v, r), undefined, v);
});

test("versions outside the range are named, compared by number and not as text", () => {
	const r = { min: "1.9.1", max: "1.10.0" };
	for (const v of ["1.9.0", "1.10.1", "1.11.0", "2.0.0", "0.99.0"]) {
		assert.match(piVersionWarning(v, r), new RegExp(`verified on pi 1\\.9\\.1 to 1\\.10\\.0, and this is pi ${v.replaceAll(".", "\\.")}`), v);
	}
});

test("a pre-release or build tag compares by its numeric major.minor.patch", () => {
	const r = { min: "1.9.1", max: "1.10.0" };
	for (const v of ["1.9.1-rc.1", "1.9.5-beta.1", "1.10.0-rc.1", "1.10.0+build.5", "1.10.0-rc.1+build.5"]) {
		assert.equal(piVersionWarning(v, r), undefined, v);
	}
	for (const v of ["1.9.0-rc.1", "1.10.1-rc.1", "1.10.1+build.5"]) {
		assert.match(piVersionWarning(v, r), new RegExp(`and this is pi ${literal(v)}`), v);
	}
});

test("a missing or malformed version or range warns without throwing", () => {
	const r = { min: "1.9.1", max: "1.10.0" };
	for (const v of [undefined, null, "", " ", "abc", "1.10", "1.10.0.0", "v1.10.0", "1.x.0", 10]) {
		assert.match(piVersionWarning(v, r), /cannot read pi's version/, String(v));
	}
	for (const bad of [undefined, null, {}, { min: "1.9.1" }, { min: "1.9.1", max: undefined }, { min: "bad", max: "1.10.0" }]) {
		assert.match(piVersionWarning("1.10.0", bad), /cannot read its piVersions range/, String(bad));
	}
});

test("the range holds the pi this suite runs against", () => {
	assert.equal(piVersionWarning(VERSION, range), undefined, `pi ${VERSION} outside ${range.min} to ${range.max}`);
	assert.equal(takePiVersionWarning(), undefined);
});

test("the warning is taken once per process, across a module reload", () => {
	const WARNED = Symbol.for("neo-pi.pi-version-warned.v1");
	delete globalThis[WARNED];
	try {
		assert.match(outOfRange.takePiVersionWarning(), /verified on pi .* and this is pi 99\.0\.0/, "an out-of-range pi warns");
		assert.equal(outOfRange.takePiVersionWarning(), undefined, "the second call in the process is silent");
		assert.equal(reloadedOutOfRange.takePiVersionWarning(), undefined, "a fresh module copy after /reload stays silent");
	} finally {
		delete globalThis[WARNED];
	}
});

finish("neo-pi pi-version");
