/**
 * The reload hold, on both paths that reload.
 *
 * pi tears down every extension runtime and starts it again, so anything an extension runs in the
 * background dies with the reload. `handleReloadCommand` is the interactive path: `/reload`, any
 * key bound to it, and an extension command's `ctx.reload()`. `AgentSession.reload` is the method
 * underneath it, and the one print and rpc modes call, so a reload from any of them stops there.
 *
 * The two refuse differently, as pi does. The interactive path warns and returns, beside pi's own
 * two refusals; the deeper path rejects, since a caller away from the TUI has nowhere to show a
 * warning. A layer must not throw before calling `next`: the patch wrapper would drop it and run
 * pi's method, which is the reload this refuses. `reloadRefusal` never throws for that reason, and
 * the warning falls back to the console when pi's status line does. The deeper layer hands pi's
 * options on: the interactive path passes `beforeSessionStart`, which pi runs before extensions
 * see `session_start`.
 *
 * This module is loaded by `patch/index.ts` with the rest of the targets, so the refusal is in
 * place before anything can ask for a reload.
 */

import { reloadRefusal } from "../api/reload.ts";
import { record } from "../log/index.ts";
import { patch } from "./patch.ts";
import { type InteractiveReloadInternals, interactiveReloadCommand, sessionReload } from "./targets.ts";

const OWNER = "neo-pi.reload-hold";

/**
 * pi's own warning slot, or the console when pi moves it. A throw here would drop the layer and
 * run pi's method, which is the reload this refuses.
 */
function warn(mode: InteractiveReloadInternals, message: string): void {
	try {
		mode.showWarning(message);
	} catch (error) {
		record("warning", "reload", message, error);
	}
}

patch(interactiveReloadCommand, {
	owner: OWNER,
	around(next) {
		const refusal = reloadRefusal();
		if (refusal === undefined) return next();
		warn(this, refusal);
		return Promise.resolve();
	},
});

patch(sessionReload, {
	owner: OWNER,
	around(next, options) {
		const refusal = reloadRefusal();
		if (refusal !== undefined) return Promise.reject(new Error(refusal));
		return next(options);
	},
});
