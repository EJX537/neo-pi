/**
 * neo-pi imports nothing outside its own tree: paths inside it, `@earendil-works/*` and `node:*`.
 * neo-pi has no dependencies: it uses only what pi provides.
 * Checked: static imports and re-exports, `import()` and `require()` calls, string paths passed to
 * `jiti.import`, paths held in a `const`, `let` or `var`, and template literals without a
 * substitution. A dynamic call whose path cannot be read (a concatenation, or a template with a
 * substitution) is reported, never passed: a scan that cannot see the path cannot clear it.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { createReporter, ROOT } from "./harness.mjs";

const { check: test, finish } = createReporter();

const NEO_PI = ROOT;
const SRC = join(NEO_PI, "src");

/** The module files the scan reads: TypeScript, TSX and JavaScript, `.mjs` included. */
const SOURCE_FILE = /\.(ts|mts|tsx|mjs|js)$/;

/** Every module file under `dir`, in path order, without dependencies or vendored trees. */
function sources(dir) {
	return readdirSync(dir)
		.sort()
		.flatMap((name) => {
			if (name === "node_modules" || name.startsWith(".")) return [];
			const path = join(dir, name);
			if (statSync(path).isDirectory()) return sources(path);
			return SOURCE_FILE.test(path) ? [path] : [];
		});
}

// A path passed to import() often arrives in a constant or a template, so those are read too.
const PATTERNS = [
	/(?<!\.)\bimport\s*\(\s*["']([^"']+)["']\s*[,)]/g, // import("x")
	/(?<!\.)\bimport\s*\(\s*`([^`${]+)`\s*[,)]/g, // import(`x`)
	/(?<!\.)\bimport\s+["']([^"']+)["']/g, // import "x"
	/\bfrom\s*["']([^"']+)["']/g, // import … from "x", export … from "x"
	/\bjiti\s*\.\s*import\s*\(\s*["']([^"']+)["']\s*[,)]/g, // jiti.import("x")
	/\brequire\s*\(\s*["']([^"']+)["']\s*[,)]/g, // require("x"), and import x = require("x")
	/\brequire\s*\(\s*`([^`${]+)`\s*[,)]/g, // require(`x`)
];
// A path held in a variable, and a variable built by concatenation, which names no path at all.
const DECLARED = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*["']([^"']+)["']\s*(?=[;,\n]|$)/g;
const CONCATENATED = /\b(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=\n]+)?=\s*["'`][^"'`\n]*["'`]\s*\+/g;
const INDIRECT = [
	/(?<!\.)\bimport\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]/g, // import(PATH)
	/\bjiti\s*\.\s*import\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]/g, // jiti.import(PATH)
	/\brequire\s*\(\s*([A-Za-z_$][\w$]*)\s*[,)]/g, // require(PATH)
];
/** A call whose path cannot be read from the source, so no scan can check it. */
const UNRESOLVED = [
	/(?<!\.)\bimport\s*\(\s*["'`][^"'`]*["'`]\s*\+/g, // import("a" + b)
	/(?<!\.)\bimport\s*\(\s*[A-Za-z_$][\w$]*\s*\+/g, // import(PATH + "/x")
	/(?<!\.)\bimport\s*\(\s*`[^`]*\${/g, // import(`a${b}`)
	/\brequire\s*\(\s*["'`][^"'`]*["'`]\s*\+/g, // require("a" + b)
	/\brequire\s*\(\s*[A-Za-z_$][\w$]*\s*\+/g, // require(PATH + "/x")
	/\brequire\s*\(\s*`[^`]*\${/g, // require(`a${b}`)
];

/** The module paths `text` names, in source order, and the calls whose path it cannot read. */
function scan(text) {
	const named = new Map([...text.matchAll(DECLARED)].map(([, name, value]) => [name, value]));
	const joined = new Set([...text.matchAll(CONCATENATED)].map(([, name]) => name));
	const specifiers = [];
	const unresolved = [];
	for (const pattern of PATTERNS) for (const [, value] of text.matchAll(pattern)) specifiers.push(value);
	for (const pattern of INDIRECT) {
		for (const [call, name] of text.matchAll(pattern)) {
			if (named.has(name)) specifiers.push(named.get(name));
			else if (joined.has(name)) unresolved.push(call);
		}
	}
	for (const pattern of UNRESOLVED) for (const [call] of text.matchAll(pattern)) unresolved.push(call.replace(/\s+/g, " "));
	return { specifiers, unresolved };
}

/** Whether `path` is `dir` or below it. */
const inside = (path, dir) => path === dir || path.startsWith(dir + sep);

/** Why `specifier` may not be imported from `file` (inside neo-pi), or undefined when it stays inside. */
function violation(file, specifier) {
	if (specifier.startsWith("node:") || specifier.startsWith("@earendil-works/")) return undefined;
	if (!specifier.startsWith(".")) return `${specifier} is a package; neo-pi has no dependencies`;
	const target = resolve(dirname(file), specifier);
	if (inside(target, NEO_PI)) return undefined;
	return `resolves to ${relative(ROOT, target)}, outside neo-pi`;
}

test("the scan reads static imports, dynamic imports and jiti paths", () => {
	const text = [
		'import { a } from "./a.ts";',
		'export { b } from "neo-pi/cells";',
		'import "node:fs";',
		'const FRAME = "../another-extension/api.ts";',
		"void import(FRAME);",
		'void import("./b.ts");',
		'const jiti = createJiti();',
		'void jiti.import("./c.ts", { default: true });',
	].join("\n");
	assert.deepEqual(scan(text).specifiers.sort(), ["./a.ts", "./b.ts", "./c.ts", "../another-extension/api.ts", "node:fs", "neo-pi/cells"].sort());
});

test("the scan reads require() calls, including TypeScript's import-equals", () => {
	const text = ['const { patch } = require("pi-patcher");', 'import cells = require("pi-cells");'].join("\n");
	assert.deepEqual(scan(text).specifiers, ["pi-patcher", "pi-cells"]);
});

test("the scan reads a path written as a template literal", () => {
	assert.deepEqual(scan("await import(`../src/api/index.ts`);").specifiers, ["../src/api/index.ts"]);
	assert.deepEqual(scan("void require(`./b.ts`);").specifiers, ["./b.ts"]);
});

test("the scan reads a path held in const, let or var", () => {
	const text = [
		'const ONE = "pi-copy";',
		'let TWO = "../src/api/index.ts";',
		'var THREE = "./c.ts";',
		"void import(ONE);",
		"void jiti.import(TWO);",
		"void require(THREE);",
	].join("\n");
	assert.deepEqual(scan(text).specifiers, ["pi-copy", "../src/api/index.ts", "./c.ts"]);
});

test("a path the scan cannot read is reported, never passed", () => {
	const joined = scan('await import("../neo-pi" + "/src/api/index.ts");');
	assert.deepEqual(joined.specifiers, [], "half a concatenation was read as a path");
	assert.equal(joined.unresolved.length, 1, "the concatenation passed the scan");
	const held = scan(['let API = "pi-" + "copy";', "await import(API);"].join("\n"));
	assert.deepEqual(held.specifiers, []);
	assert.equal(held.unresolved.length, 1, "a concatenated constant passed the scan");
	const substituted = scan("await import(`../src/${name}.ts`);");
	assert.deepEqual(substituted.specifiers, []);
	assert.equal(substituted.unresolved.length, 1, "a substituted template passed the scan");
	assert.equal(scan('await import("./fine.ts");').unresolved.length, 0, "a plain path was reported");
});

test("the scan reads .tsx, .mjs and .js files, and skips node_modules", () => {
	const root = mkdtempSync(join(tmpdir(), "neo-pi-boundary-"));
	const names = ["a.ts", "b.mts", "c.tsx", "d.mjs", "e.js"];
	mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
	for (const name of names) writeFileSync(join(root, name), "");
	writeFileSync(join(root, "node_modules", "pkg", "dependency.js"), "");
	writeFileSync(join(root, "notes.md"), "");
	assert.deepEqual(sources(root).map((path) => basename(path)), names);
});

const files = sources(SRC);

test("the scan covers neo-pi's sources", () => {
	assert.ok(files.length > 20, `only ${files.length} files found under ${relative(ROOT, SRC)}`);
});

test("no file under neo-pi/src imports from outside neo-pi", () => {
	const found = files.flatMap((file) =>
		scan(readFileSync(file, "utf8")).specifiers.flatMap((specifier) => {
			const why = violation(file, specifier);
			return why ? [`${relative(ROOT, file)}: "${specifier}" ${why}`] : [];
		}),
	);
	assert.deepEqual(found, [], `neo-pi must import no sibling extension:\n${found.join("\n")}`);
});

test("every dynamic import under neo-pi/src names a path the scan can read", () => {
	const found = files.flatMap((file) =>
		scan(readFileSync(file, "utf8")).unresolved.map((call) => `${relative(ROOT, file)}: ${call}`),
	);
	assert.deepEqual(found, [], `give the call a literal path:\n${found.join("\n")}`);
});

finish("neo-pi boundary");
