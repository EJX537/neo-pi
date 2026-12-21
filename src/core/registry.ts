/**
 * Everything registered with the modal-key model: contexts, modes, commands, and binding
 * layers. It lives on globalThis under a `Symbol.for` key, so registrations survive module
 * reloads and every module copy shares them; a registrant may run before or after the host.
 * Each change bumps `version`, which tells the keymap to recompile.
 */

import type { Command, ContextDef, Layer, ModeDef } from "./types.ts";
import { sharedState } from "./global.ts";

export interface Registry {
	contexts: Map<string, ContextDef>;
	modes: Map<string, ModeDef>;
	commands: Map<string, Command<never>>;
	/** In registration order, which breaks priority ties. */
	layers: Map<string, Layer>;
	version: number;
}

const REGISTRY = Symbol.for("modal-keys.registry.v1");

export function registry(): Registry {
	return sharedState<Registry>(REGISTRY, () => ({
		contexts: new Map(),
		modes: new Map(),
		commands: new Map(),
		layers: new Map(),
		version: 0,
	}));
}

/** Store `value` under `id`. The returned function removes it, if it is still the one stored. */
function put<T>(map: Map<string, T>, id: string, value: T): () => void {
	const reg = registry();
	map.set(id, value);
	reg.version++;
	return () => {
		if (map.get(id) !== value) return;
		map.delete(id);
		reg.version++;
	};
}

export const registerContext = (context: ContextDef) => put(registry().contexts, context.id, context);
export const registerMode = (mode: ModeDef) => put(registry().modes, mode.id, mode);
/** Command ids are namespaced by convention: `session.scroll.down`, `agents.stop`. */
export const registerCommand = <H>(id: string, command: Command<H>) => put(registry().commands, id, command as Command<never>);
/** Set a binding layer, replacing any earlier layer from the same source. */
export const setLayer = (layer: Layer) => put(registry().layers, layer.source, layer);
