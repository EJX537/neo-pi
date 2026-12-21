/**
 * Keeps the notice views in step with the settings, the notices and the covering layouts.
 */

import { syncFloat } from "./float.ts";
import { redrawPager } from "./pager.ts";
import { noticeSettings } from "./state.ts";
import { syncMsgWindow } from "./window.ts";

/** Show, hide or resize the float and the `msg` window, and redraw an open pager. */
export function syncNoticeView(): void {
	const settings = noticeSettings();
	syncMsgWindow(settings.view);
	syncFloat(settings.view);
	redrawPager();
}
