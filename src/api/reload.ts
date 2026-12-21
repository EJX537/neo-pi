/**
 * Reload holds: background work a `/reload` would kill, and the refusal it earns.
 *
 * A reload tears every extension runtime down and starts it again, and anything an extension
 * runs behind pi's back is lost with it: a subagent, a workflow run, a watcher. pi refuses a
 * reload while its own agent streams or compacts, and pi has no event that lets an extension
 * refuse one, so neo-pi keeps the holds here and the layers in `patch/reload.ts` read them on
 * every path that reloads.
 *
 * The holds live on `globalThis`; see docs/architecture.md, "State on globalThis".
 *
 * A reload is refused while any hold is active, and it never calls {@link ReloadHold.stop}:
 * stopping is for the other caller that must move the session, such as a jump to another tree
 * entry, which asks the holder to end its work first. A hold whose release never runs would
 * refuse every reload until pi restarts, so {@link dropHolds} clears the registry for the forced
 * reload the `/neo-pi force-reload` command runs.
 */

import { sharedState } from "../core/global.ts";

/** Ends the work a hold protects, and resolves once that work has ended. */
export type ReloadStop = () => Promise<void>;

/** One active hold, as {@link activeHolds} reports it. */
export interface ReloadHold {
	/**
	 * Why the reload is refused, phrased to follow "while": `2 subagents are running`. A hold
	 * may take the reason as a function, and this is what that function answered at this call.
	 */
	readonly reason: string;
	/** Ends the work and resolves once it has ended; absent when the holder can only be waited for. */
	readonly stop?: ReloadStop;
}

interface Entry {
	/** Read when a reload is refused, so a hold follows the work it speaks for. */
	readonly reason: string | (() => string);
	readonly stop?: ReloadStop;
}

const HOLDS = Symbol.for("neo-pi.reload-holds.v1");

/** Insertion order: the order the holds were taken, which is the order a refusal names them in. */
const holds = sharedState(HOLDS, () => new Set<Entry>());

/**
 * Refuses every reload until the returned release is called. `reason` says why, phrased to
 * follow "while"; pass a function when the count it names changes while the hold lasts.
 * `stop` lets a caller other than a reload end the work and wait for it.
 *
 * The release is idempotent: calling it twice is harmless.
 */
export function holdReload(reason: string | (() => string), stop?: ReloadStop): () => void {
	const entry: Entry = { reason, stop };
	holds.add(entry);
	return () => {
		holds.delete(entry);
	};
}

/** Said for a hold whose reason function throws: the hold still holds. */
const UNNAMED = "a reload hold is active";

/**
 * Drops every hold, and returns the reasons it dropped, in the order they were taken. The reload
 * a hold refused then goes through, and whatever work that hold spoke for dies with it: this is
 * the way out of a hold whose release is never called, short of restarting pi.
 */
export function dropHolds(): string[] {
	const dropped = activeHolds().map((hold) => hold.reason);
	holds.clear();
	return dropped;
}

/**
 * Every active hold, in the order they were taken. A snapshot: releasing one does not change it.
 * Never throws: the reload layers call it before pi's method, and a throw there would drop the
 * layer and let the reload through. A reason function that throws reads as {@link UNNAMED}.
 */
export function activeHolds(): ReloadHold[] {
	return [...holds].map((entry) => ({ reason: reasonOf(entry.reason), stop: entry.stop }));
}

function reasonOf(reason: string | (() => string)): string {
	if (typeof reason === "string") return reason;
	try {
		return reason();
	} catch {
		return UNNAMED;
	}
}

/**
 * The warning a reload shows while a hold is active, in the style of pi's own "Wait for the
 * current response to finish before reloading.": undefined when the way is clear.
 */
export function reloadRefusal(): string | undefined {
	const reasons = activeHolds().map((hold) => hold.reason);
	if (reasons.length === 0) return undefined;
	const last = reasons[reasons.length - 1];
	const listed = reasons.length === 1 ? last : `${reasons.slice(0, -1).join(", ")} and ${last}`;
	return `Cannot reload while ${listed}.`;
}
