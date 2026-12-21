/**
 * Where neo-pi leaves its api for `src/api/client.ts`, and the registrations a client queued while
 * there was none. One slot per process, on `globalThis`, so every module copy of the client and of
 * neo-pi shares it. A leaf with no runtime imports: every consumer evaluates it.
 */

import type { NeoPi } from "./neo.ts";

/** A registration made while the slot queued, replayed in order when neo-pi installs. */
export interface Pending {
	readonly namespace: string;
	readonly name: string;
	readonly args: readonly unknown[];
	/** `cancelled` when the caller disposed it while it was still queued; the flush skips it. */
	state: "queued" | "cancelled" | "ran";
	/** What the real call returned once it ran: the disposer the caller's handle forwards to. */
	dispose?: unknown;
}

export interface Slot {
	/**
	 * The api of the neo-pi copy that installed last. A `/reload` keeps it until the new copy
	 * replaces it, so a draw in between still has an api to call.
	 */
	api: NeoPi | undefined;
	/**
	 * True until neo-pi installs, and again from a `/reload`'s shutdown until the new copy
	 * installs: registrations then wait for the copy that will own them.
	 */
	queueing: boolean;
	queue: Pending[];
	/** Queued registrations that threw when the flush ran them, until neo-pi reports them. */
	errors: { call: string; error: unknown }[];
}

const SLOT = Symbol.for("neo-pi.api.v1");

export function slot(): Slot {
	const root = globalThis as { [SLOT]?: Slot };
	return (root[SLOT] ??= { api: undefined, queueing: true, queue: [], errors: [] });
}
