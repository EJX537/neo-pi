/** The application-independent modal-key core. Nothing here imports pi. */

export {
	DEFAULT_LEADER_TIMEOUT,
	DEFAULT_TIMEOUT,
	defaultTimeouts,
	isRecord,
	isReservedName,
	MILLIS_EXPECTED,
	millisOf,
	reservedNameDiagnostic,
	type Timeouts,
	type UserConfig,
	userLayer,
} from "./config.ts";
export { describe } from "./describe.ts";
export { type HelpNode, helpPositions, helpTree } from "./help.ts";
export { compile, type Keymap, lookup, scopeChain } from "./keymap.ts";
export { MAX_COUNT, Machine, type Outcome } from "./machine.ts";
export { registerCommand, registerContext, registerMode, registry, setLayer } from "./registry.ts";
export * from "./types.ts";
