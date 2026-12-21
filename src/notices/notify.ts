/**
 * `neo.notify` for extensions: show an ephemeral message without writing it to pi's transcript.
 */

import { recordNotice } from "./state.ts";
import type { NotifyOptions } from "./types.ts";

/**
 * Show an ephemeral notice. A notice with the same `id` replaces the earlier one in place. `kind`
 * defaults to `"info"`; the config's `errorTimeout` and `timeout` apply unless `timeout` is set.
 * This call does not write to pi's transcript.
 */
export function notify(message: string, options: NotifyOptions | null = {}): void {
	recordNotice(message, options ?? {});
}
