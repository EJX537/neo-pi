/**
 * Fitting styled pieces into a fixed width.
 */

import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

/**
 * `prefix + middle + suffix` in at most `width` columns. `middle` is cut first, so the prefix
 * and the stats in `suffix` survive on narrow terminals. `ellipsis` marks each cut, and defaults
 * to pi-tui's.
 */
export function fit(prefix: string, middle: string, suffix: string, width: number, ellipsis?: string): string {
	const room = width - visibleWidth(prefix) - visibleWidth(suffix);
	const shown = room > 0 ? truncateToWidth(middle, room, ellipsis) : "";
	return truncateToWidth(prefix + shown + suffix, width, ellipsis);
}
