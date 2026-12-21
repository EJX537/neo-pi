/**
 * Layers on pi's three ephemeral transcript lines: `showError`, `showWarning` and `showStatus`.
 * `ctx.ui.notify` reaches the same three through `showExtensionNotify`. A layer records the
 * notice and always calls `next`, so pi's transcript keeps the line as it did before.
 */

import { record as logFailure } from "../log/index.ts";
import { patch } from "../patch/patch.ts";
import { interactiveShowError, interactiveShowStatus, interactiveShowWarning } from "../patch/targets.ts";
import { recordNotice, recordStatusNotice } from "./state.ts";
import type { NoticeKind } from "./types.ts";

const OWNER = "neo-pi.notices";

function record(kind: NoticeKind, message: string): void {
	try {
		recordNotice(message, { kind });
	} catch (error) {
		logFailure("error", "notices", "failed to record a notice", error);
	}
}

function recordStatus(message: string, replaced: boolean): void {
	try {
		recordStatusNotice(message, replaced);
	} catch (error) {
		logFailure("error", "notices", "failed to record a status notice", error);
	}
}

/** Install the three layers; a reload replaces them by owner. */
export function installNoticeSource(): void {
	patch(interactiveShowError, {
		owner: OWNER,
		around(next, message) {
			record("error", message);
			return next(message);
		},
	});
	patch(interactiveShowWarning, {
		owner: OWNER,
		around(next, message) {
			record("warning", message);
			return next(message);
		},
	});
	patch(interactiveShowStatus, {
		owner: OWNER,
		around(next, message) {
			const before = this.chatContainer.children.length;
			const result = next(message);
			// pi replaces its previous status line only when nothing else joined the transcript.
			recordStatus(message, this.chatContainer.children.length === before);
			return result;
		},
	});
}
