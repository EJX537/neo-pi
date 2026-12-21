/**
 * neo-pi's internal barrel, for `src/` and the test suites. A consumer imports `neo` from
 * `neo-pi` (`src/api/client.ts`); this module is not an entry point. `neo-pi.ts` reads `Config`
 * from here. See `docs/architecture.md` for the api and its tiers.
 */

export {
	type Command,
	type HelpNode,
	type LayerBindings,
	type Position,
	registerCommand,
	registerContext,
	registerMode,
	setLayer,
} from "../core/index.ts";
export { editsText, isMainEditor, isPaste } from "../host/keys.ts";
export { editorFocused } from "../windows/index.ts";
export {
	type FocusProvider,
	getModes,
	type ModeState,
	type PiHost,
	registerFocusProvider,
	registerSurface,
	subscribe,
} from "../host/surfaces.ts";
export {
	bufDelete,
	createBuf,
	footerBuf,
	getCurrentWin,
	listBufs,
	listWins,
	on,
	openLayout,
	openWin,
	promptBuf,
	rectOf,
	sessionBuf,
	setCurrentWin,
	statusBuf,
	winClose,
	winScroll,
	winSetBuf,
	winSetConfig,
} from "../windows/index.ts";
export { drawPreview, livePiRender, toolRow } from "../preview/index.ts";
export { focusTints } from "../host/focus.ts";
export type { Config } from "../host/code-config.ts";
export { claimIndicator } from "../host/indicator.ts";
export { activeHolds, holdReload } from "./reload.ts";
export { notify } from "../notices/notify.ts";
export { EXTENSION_PRIORITY, NATIVE_PRIORITY } from "./priority.ts";
export { runAction, runSlash } from "./run.ts";
