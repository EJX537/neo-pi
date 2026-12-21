import { record } from "../log/index.ts";
import { state } from "./state.ts";
import type { EventName, Events } from "./types.ts";

/**
 * Subscribe to an event, named after neovim's autocmds (`WinClosed`, `BufDelete`, `WinEnter`, …).
 * The returned function ends the subscription. A listener that throws is reported; the rest run.
 */
export function on<E extends EventName>(event: E, listener: (target: Events[E]) => void): () => void {
	const listeners = state().listeners[event] as Set<(target: Events[E]) => void>;
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

/** For the manager: tell every listener of `event` that `target` happened. */
export function emit<E extends EventName>(event: E, target: Events[E]): void {
	const listeners = state().listeners[event] as Set<(target: Events[E]) => void>;
	for (const listener of [...listeners]) {
		try {
			listener(target);
		} catch (error) {
			record("error", "windows", `a listener for ${event} threw`, error);
		}
	}
}
