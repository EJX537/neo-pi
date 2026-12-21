/**
 * One neo-pi per process.
 *
 * The registries, the api slot and the patch layers live on `globalThis`, so a second copy loaded
 * from another directory would share their state, replace the api and re-own every patch layer.
 * The first copy claims the process with its directory; a copy from another directory throws, and
 * pi reports it as a failed extension. A `/reload` loads the same directory again, which passes,
 * and releases the claim at `session_shutdown`, so a moved directory loads too.
 *
 * The check runs as the entry's first import, not in the factory: modules the entry imports install
 * patch layers as they evaluate, so a check in the factory would come after the damage. The claim
 * itself is set by `claimInstance` once every import has evaluated: a copy whose later import throws
 * never reaches it, and so leaves no claim behind.
 */

import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const INSTANCE = Symbol.for("neo-pi.instance.v1");
const root = globalThis as { [INSTANCE]?: string };
// realpath: the `neo-pi` link in node_modules points at the same directory.
const here = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), "../.."));
const claimed = root[INSTANCE];
if (claimed !== undefined && claimed !== here) {
	throw new Error(`neo-pi is already loaded from ${claimed}; refusing a second copy from ${here}`);
}

/** Claims the process for this copy. The entry calls it after its imports have evaluated. */
export function claimInstance(): void {
	root[INSTANCE] = here;
}

/** Releases this copy's claim, so a `/reload` may load neo-pi from another directory. */
export function releaseInstance(): void {
	if (root[INSTANCE] === here) delete root[INSTANCE];
}
