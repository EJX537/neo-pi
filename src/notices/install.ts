/**
 * Installs the notices surface: the three pi transcript layers, the settings sync and the cover
 * subscription. Called from neo-pi's factory. The float is a window, so the window layer detaches
 * it across a TUI mode switch and attaches it again, and its own `layout` reads the terminal size
 * every frame.
 */

import { onCoverChange } from "../windows/mount.ts";
import { installNoticeSource } from "./source.ts";
import { noticeState, setNoticesSync } from "./state.ts";
import { syncNoticeView } from "./view.ts";

/** Install the notice layers and view sync. Repeat calls (a reload) replace the previous copy's. */
export function installNotices(): void {
	installNoticeSource();
	const s = noticeState();
	s.coverOff?.();
	setNoticesSync(syncNoticeView);
	s.coverOff = onCoverChange(syncNoticeView);
	syncNoticeView();
}
