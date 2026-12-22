/**
 * Resolve every pi-patch target against the installed pi and report the ones that moved.
 * Run after a pi upgrade: `npm run check:patches`, with `PI_NODE_MODULES` naming that pi. Exits 1 when a target is missing.
 * A target whose `since` is later than that pi is reported as `absent`, not missing.
 *
 * Only the method's presence is checked. The private fields a layer reads are listed in
 * src/patch/targets.ts and covered by the suites.
 */

import { jiti, piAtLeast, src, TUI_ENTRY } from "../tests/harness.mjs";

const { original, staticTargets, tuiTargets } = await jiti.import(src("src/patch/index.ts"));
const { TuiAltScreen } = await import(TUI_ENTRY);

// A TUI over a dummy terminal: never started, only inspected.
const terminal = { columns: 80, rows: 24, write() {} };
const tui = new TuiAltScreen(terminal);

let missing = 0;
let absent = 0;
const targets = [...staticTargets, ...tuiTargets(tui)];
for (const target of targets) {
	const ok = typeof original(target) === "function";
	if (!ok && target.since !== undefined && !piAtLeast(target.since)) {
		absent++;
		console.log(`absent  ${target.id} (since pi ${target.since})`);
		continue;
	}
	if (!ok) missing++;
	console.log(`${ok ? "ok     " : "MISSING"} ${target.id}`);
}
console.log(`\n${targets.length - missing - absent}/${targets.length - absent} targets resolve${absent > 0 ? `, ${absent} from a later pi` : ""}`);
process.exitCode = missing === 0 ? 0 : 1;
