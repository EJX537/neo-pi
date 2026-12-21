/**
 * pi's own pickers as contexts: the tree picker (`/tree`, the `app.session.tree` key, the double
 * `escape`) and the session picker (`/resume`, the `app.session.resume` key).
 *
 * A picker context is current while pi's picker component has pi's focus, and it binds no key:
 * pi's picker handles its own keys, so one that no layer binds reaches it unchanged. The mode is
 * `picker` rather than `normal` for that reason: the `*:normal` bindings of the native set
 * expect pi's prompt and transcript, and would take the picker's keys.
 *
 * The contexts are the place extensions layer on. `session-tree` and `session-resume` replace a
 * picker through a `neo-pi/patch` target and register child contexts for their panes, such as
 * `{ id: "tree.preview", parent: "tree" }`. Panes run in `normal` mode, so both contexts support
 * it too: keys every pane shares go in `tree:normal` or `resume:normal`, and pi's own picker,
 * which opens in `picker` mode, never sees them.
 */

import { SessionSelectorComponent, TreeSelectorComponent } from "@earendil-works/pi-coding-agent";
// The leaf, not the `core/index.ts` barrel: every consumer evaluates this module, and the barrel
// would bring the keymap, machine, config and help modules with it.
import { registerContext } from "../core/registry.ts";
import { registerSurface } from "../host/surfaces.ts";
import { NORMAL, PICKER, RESUME, TREE } from "./ids.ts";

export { PICKER, RESUME, TREE };

/** Register both contexts, and the surfaces that claim pi's picker components. */
export function registerPickers(): () => void {
	const disposers = [
		registerContext({ id: TREE, label: "tree", modes: { [PICKER]: true, [NORMAL]: true }, defaultMode: PICKER }),
		registerContext({ id: RESUME, label: "resume", modes: { [PICKER]: true, [NORMAL]: true }, defaultMode: PICKER }),
		// No `unbound` hook: a key that no binding matched is not consumed, so it reaches pi's picker.
		registerSurface({ context: TREE, owns: (component) => component instanceof TreeSelectorComponent }),
		registerSurface({ context: RESUME, owns: (component) => component instanceof SessionSelectorComponent }),
	];
	return () => {
		for (const dispose of disposers.reverse()) dispose();
	};
}
