/**
 * pi's live `InteractiveMode`, and the tool renderers its session log draws with.
 *
 * A tool cell is drawn by the definition pi resolves for the call: the tool's own, wrapped in
 * every resolver an extension registered. pi reaches it through `getRegisteredToolDefinition`,
 * a method of the interactive mode, and the mode is nobody's public field. It is reachable
 * through `init`, the one method pi calls on it with `this` bound, so a layer there keeps it.
 * That layer belongs to this module, which `patch/index.ts` loads with the rest of the targets:
 * it is installed before pi starts the interactive UI.
 *
 * The mode outlives a `/reload` — pi re-evaluates extension modules, not its own objects — so
 * the instance is kept on `globalThis`, where a copy loaded after the reload finds it.
 */

import type { ToolRenderers } from "@earendil-works/pi-coding-agent";
import { original, patch } from "./patch.ts";
import { type InteractiveToolInternals, interactiveInit, interactiveToolDefinition } from "./targets.ts";

const OWNER = "neo-pi.interactive";
const MODE = Symbol.for("pi-neo-pi/interactive-mode.v1");

const root = globalThis as { [MODE]?: InteractiveToolInternals };

/** pi's interactive mode, or undefined until it runs: print and rpc modes never build one. */
export function interactiveMode(): InteractiveToolInternals | undefined {
	return root[MODE];
}

/**
 * The renderers pi's session log draws `toolName`'s cell with, or undefined when there is no
 * interactive mode, pi has no session yet, or pi no longer has the method.
 */
export function toolDefinition(toolName: string): ToolRenderers | undefined {
	const mode = root[MODE];
	if (mode?.session === undefined) return undefined;
	return original(interactiveToolDefinition)?.call(mode, toolName);
}

patch(interactiveInit, {
	owner: OWNER,
	around(next) {
		// The same object, seen as a preview reads it: the session, the TUI and the render inputs.
		root[MODE] = this as unknown as InteractiveToolInternals;
		return next();
	},
});
