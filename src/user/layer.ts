/**
 * The one layer on `UserMessageComponent.render`. It calls the registered renderer
 * (`registerUserCellRenderer`), hands its rows to the layers above, and, when the renderer
 * declares them, records the content columns on the message so a copy reads them through the
 * protocol. No renderer, or a renderer that returns nothing for this message, leaves pi's own
 * drawing in place.
 *
 * A renderer that throws is dropped for the rest of the process and reported once, so a faulty
 * frame does not take every user message down with it.
 *
 * The message is pi's component, so the columns go on the instance as `SELECTION_COLUMNS`, the
 * protocol's own shape (`neo-pi/copy`), and the layer takes them off again on a frame that
 * declares none.
 */

import type { ExtensionAPI, UserMessageComponent } from "@earendil-works/pi-coding-agent";
import { SELECTION_COLUMNS } from "../copy/protocol/index.ts";
import { record } from "../log/index.ts";
import { patch } from "../patch/patch.ts";
import { userMessageRender } from "../patch/targets.ts";
import { dropUserCellRenderer, setUserCellTheme, type UserCellDraw, userCellRenderer, userCellTheme } from "./cell.ts";

const OWNER = "neo-pi.user-cell";

/**
 * Draw user messages with the registered renderer. Call it once per load, before
 * `session_start` fires: that event carries the theme the renderer draws in. The returned
 * function removes the layer and its session watching; the theme stays, since the layer may have
 * drawn the frame on screen.
 */
export function installUserCell(pi: ExtensionAPI): () => void {
	const offStart = pi.on("session_start", (_event, ctx) => {
		if (ctx.hasUI) setUserCellTheme(ctx.ui.theme);
	});
	const dispose = patch(userMessageRender, {
		owner: OWNER,
		around(next, width) {
			const cell = this as UserMessageComponent;
			const renderer = userCellRenderer();
			if (!renderer) {
				noteColumns(cell, undefined);
				return next(width);
			}
			let draw: UserCellDraw | undefined;
			try {
				draw = renderer(cell, width, userCellTheme());
			} catch (error) {
				dropUserCellRenderer(renderer);
				const reason = error instanceof Error ? error.message : String(error);
				record("error", "user-cell", `renderer disabled: ${reason}`, error);
			}
			if (!draw) {
				noteColumns(cell, undefined);
				return next(width);
			}
			noteColumns(cell, draw);
			return [...draw.rows];
		},
	});
	return () => {
		offStart();
		dispose?.();
	};
}

/** Put the frame's declared columns on the message, or take an earlier frame's off. */
function noteColumns(cell: UserMessageComponent, draw: UserCellDraw | undefined): void {
	const columns = draw?.columns;
	if (!columns) {
		if (Object.prototype.hasOwnProperty.call(cell, SELECTION_COLUMNS)) delete (cell as unknown as Record<symbol, unknown>)[SELECTION_COLUMNS];
		return;
	}
	Object.defineProperty(cell, SELECTION_COLUMNS, { configurable: true, writable: true, value: columns });
}
