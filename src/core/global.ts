/**
 * The one place neo-pi reads a shared slot off `globalThis` under a `Symbol.for` key; see
 * docs/architecture.md, "State on globalThis", for why the shared state lives there.
 */

/** The value under `key`, storing `create()` there first when the slot is still empty. */
export function sharedState<T>(key: symbol, create: () => T): T {
	const root = globalThis as typeof globalThis & { [key: symbol]: T | undefined };
	return (root[key] ??= create());
}
