/**
 * neo-pi's side of `src/api/client.ts`: install the api in the slot and replay what clients queued.
 * Only neo-pi's factory and the test harness import this module.
 */

import { neo } from "./neo.ts";
import { slot } from "./slot.ts";
import { dropRailPainter } from "../ui/rail.ts";

/**
 * Install `neo` as the api clients call, then run every queued registration in the order it was
 * made. A registration that throws is kept for {@link takeQueueErrors}; the rest still run.
 */
export function installApi(): void {
	const shared = slot();
	// The process start or a `/reload`: a painter still set belongs to extensions that are gone. A child
	// session installs without queueing, and the painter of the session around it stays.
	if (shared.queueing) dropRailPainter();
	shared.api = neo;
	shared.queueing = false;
	const namespaces = neo as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>;
	for (const call of shared.queue.splice(0)) {
		if (call.state === "cancelled") continue;
		call.state = "ran";
		try {
			call.dispose = namespaces[call.namespace][call.name](...call.args);
		} catch (error) {
			shared.errors.push({ call: `neo.${call.namespace}.${call.name}`, error });
		}
	}
}

/** Queue registrations until the next {@link installApi}: a `/reload` is about to load a new copy. */
export function queueUntilInstall(): void {
	slot().queueing = true;
}

/** The registrations that threw in a flush since the last call, as lines to report. */
export function takeQueueErrors(): string[] {
	return slot().errors.splice(0).map(({ call, error }) => `${call}: ${error instanceof Error ? error.message : String(error)}`);
}
