/**
 * Neovim's window keys: `ctrl+w` then a key, as vim spells them. The bindings are in the native
 * layer (`defaults/index.ts`), so the shortcut menu shows them and `neo-pi.json` can rebind them
 * like any other key. Lower case moves between windows, closes and resizes them; upper case moves
 * the window itself to the far edge of the screen.
 */

import type { Command, LayerBindings } from "../core/index.ts";
import type { PiHost } from "../host/surfaces.ts";
import { isFloat } from "./state.ts";
import type { Dir, Side } from "./types.ts";
import {
	closeOtherWins,
	cycleWin,
	equalize,
	exchangeWin,
	getCurrentWin,
	moveWin,
	resizeCurrent,
	rotateWin,
	winClose,
	winMove,
} from "./windows.ts";

export const windowBindings: LayerBindings = {
	"*:normal": {
		"ctrl+w h": "win.left",
		"ctrl+w j": "win.down",
		"ctrl+w k": "win.up",
		"ctrl+w l": "win.right",
		"ctrl+w w": "win.cycle",
		"ctrl+w c": "win.close",
		"ctrl+w o": "win.only",
		"ctrl+w =": "win.equal",
		"ctrl+w <": "win.shrinkWidth",
		"ctrl+w >": "win.growWidth",
		"ctrl+w -": "win.shrinkHeight",
		"ctrl+w +": "win.growHeight",
		"ctrl+w H": "win.farLeft",
		"ctrl+w J": "win.farDown",
		"ctrl+w K": "win.farUp",
		"ctrl+w L": "win.farRight",
		"ctrl+w r": "win.rotate",
		"ctrl+w x": "win.exchange",
	},
};

const resize = (axis: Dir, amount: number) => () => resizeCurrent(axis, amount);

/** Take the current window to the far edge of the screen on `side`, as `ctrl+w H`, `J`, `K` and `L` do. */
const toEdge = (side: Side) => () => {
	const win = getCurrentWin();
	if (win && !isFloat(win)) winMove(win, { split: side });
};

export const windowCommands: Record<string, Command<PiHost>> = {
	"win.left": { description: "Window left", run: () => void moveWin("left") },
	"win.down": { description: "Window below", run: () => void moveWin("below") },
	"win.up": { description: "Window above", run: () => void moveWin("above") },
	"win.right": { description: "Window right", run: () => void moveWin("right") },
	"win.cycle": { description: "Next window", run: () => void cycleWin() },
	"win.close": {
		description: "Close window",
		run: (h) => {
			const win = getCurrentWin();
			if (win && !winClose(win)) h.pi.ui.notify("neo-pi: the last window cannot close", "warning");
		},
	},
	"win.only": { description: "Only this window", run: () => closeOtherWins() },
	"win.equal": { description: "Equal windows", run: () => equalize() },
	"win.shrinkWidth": { description: "Narrower", run: resize("row", -1) },
	"win.growWidth": { description: "Wider", run: resize("row", 1) },
	"win.shrinkHeight": { description: "Shorter", run: resize("col", -1) },
	"win.growHeight": { description: "Taller", run: resize("col", 1) },
	"win.farLeft": { description: "Left edge", run: toEdge("left") },
	"win.farDown": { description: "Bottom edge", run: toEdge("below") },
	"win.farUp": { description: "Top edge", run: toEdge("above") },
	"win.farRight": { description: "Right edge", run: toEdge("right") },
	"win.rotate": { description: "Rotate windows", run: () => rotateWin() },
	"win.exchange": { description: "Swap windows", run: () => exchangeWin() },
};
