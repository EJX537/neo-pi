/**
 * The consumer api, the package entry `neo-pi`.
 *
 * It has the same shape and types as the `neo` neo-pi builds (`src/api/neo.ts`), without evaluating
 * neo-pi. The work happens in the copy of neo-pi that pi loaded, which installs its api on
 * `globalThis` (`src/api/slot.ts`). A consumer pays for this file, the slot, the patch registry and
 * pi's patch targets, wherever pi places neo-pi in its load order.
 *
 * Members fall into four kinds:
 *
 * - **Constants** (`keys.ANY`, `keys.EXTENSION_PRIORITY`, `defaults.TREE`, the `copy` keys): defined
 *   here, readable at import.
 * - **Patching** (`neo.patch.*` except `toolDefinition`): imported directly. Its state is its own
 *   `globalThis` registry, so `patch` returns its real result at once, before neo-pi loads too.
 * - **Registrations** ({@link QUEUED}): before neo-pi installs, the call is queued and replayed in
 *   order when it does. The call returns a disposer either way: one that drops the queued call, or
 *   ends the registration once it ran.
 * - **Everything else** (`ui`, `windows`, `live`, `preview`, `keys.getModes`, ...): forwarded to
 *   neo-pi's api, and a call before neo-pi installed throws. Draws and key handlers run after
 *   every factory, so they always have it.
 *
 * Classes such as `Lines` come as types here. Construct one through `neo.ui`, as `new neo.ui.Lines()`.
 */

import type { NeoPi } from "./neo.ts";
import { type Pending, slot } from "./slot.ts";
import { COPY_SELECTION, SELECTION_COLUMNS, SELECTION_OFFSET, SELECTION_ROWS } from "../copy/protocol/keys.ts";
import { ANY } from "../core/types.ts";
import { PICKER, RESUME, TREE } from "../defaults/ids.ts";
import { EXTENSION_PRIORITY, NATIVE_PRIORITY } from "./priority.ts";
import { original, patch } from "../patch/patch.ts";
import {
	componentHandleMouse,
	componentRender,
	interactiveInit,
	sessionBuildIndex,
	sessionPreparePrompt,
	sessionRewriteFile,
	sessionSystemPrompt,
	handleSessionCommand,
	showModelSelector,
	showScopedModelsSelector,
	showThinkingSelector,
	showSessionSelector,
	showTreeSelector,
	terminalWrite,
	tuiPrepareKitty,
} from "../patch/targets.ts";
import { captureTui } from "../patch/tui.ts";

export type * from "./neo.ts";
export { NERD_FONTS } from "../ui/nerd-fonts.ts";
export { COPY_SELECTION, SELECTION_COLUMNS, SELECTION_OFFSET, SELECTION_ROWS };

type Namespace = Record<string, unknown>;

/** Members this module defines itself, per namespace. */
const OWN: Record<string, Namespace> = {
	keys: { ANY, EXTENSION_PRIORITY, NATIVE_PRIORITY },
	defaults: { PICKER, RESUME, TREE },
	copy: { COPY_SELECTION, SELECTION_COLUMNS, SELECTION_OFFSET, SELECTION_ROWS },
	patch: {
		captureTui,
		componentHandleMouse,
		componentRender,
		interactiveInit,
		original,
		patch,
		sessionBuildIndex,
		sessionPreparePrompt,
		sessionRewriteFile,
		sessionSystemPrompt,
		handleSessionCommand,
		showModelSelector,
		showScopedModelsSelector,
		showThinkingSelector,
		showSessionSelector,
		showTreeSelector,
		terminalWrite,
		tuiPrepareKitty,
	},
};

/** Registrations: each returns a disposer, or nothing, and none returns a value a caller reads. */
const QUEUED: Record<string, ReadonlySet<string>> = {
	keys: new Set([
		"claimIndicator",
		"holdReload",
		"onCommand",
		"onIndicatorClaim",
		"registerCommand",
		"registerContext",
		"registerFocusProvider",
		"registerMode",
		"registerSurface",
		"setLayer",
		"subscribe",
	]),
	cells: new Set(["registerBlockSplitter", "registerCell", "registerCellAction", "registerCodeRenderer", "registerUserCellRenderer"]),
	ui: new Set(["registerRail", "registerTool"]),
};

function api(namespace: string, name: string): Namespace {
	const installed = slot().api;
	if (!installed) {
		throw new Error(`neo-pi: neo.${namespace}.${name} was called before neo-pi loaded. Call it from a draw, a key handler or session_start, or check that neo-pi is enabled.`);
	}
	return (installed as unknown as Record<string, Namespace>)[namespace];
}

function member(name: string): unknown {
	const installed = slot().api;
	if (!installed) {
		throw new Error(`neo-pi: neo.${name} was called before neo-pi loaded. Call it from a draw, a key handler or session_start, or check that neo-pi is enabled.`);
	}
	return (installed as unknown as Record<string, unknown>)[name];
}

/** Run `name` now when neo-pi is installed; queue it otherwise. Returns a disposer either way. */
function register(namespace: string, name: string, args: unknown[]): unknown {
	const shared = slot();
	if (!shared.queueing && shared.api) return (api(namespace, name)[name] as (...args: unknown[]) => unknown)(...args);
	const call: Pending = { namespace, name, args, state: "queued" };
	shared.queue.push(call);
	return () => {
		if (call.state === "queued") call.state = "cancelled";
		else if (call.state === "ran" && typeof call.dispose === "function") (call.dispose as () => void)();
	};
}

function namespace(name: string): Namespace {
	const own = OWN[name] ?? {};
	const queued = QUEUED[name];
	const registrations = new Map<string, (...args: unknown[]) => unknown>();
	return new Proxy(own, {
		get(target, member) {
			if (typeof member !== "string") return undefined;
			if (member in target) return target[member];
			if (queued?.has(member)) {
				let fn = registrations.get(member);
				if (!fn) registrations.set(member, (fn = (...args: unknown[]) => register(name, member, args)));
				return fn;
			}
			return api(name, member)[member];
		},
	});
}

/** The api. Read a forwarded member per call, as `neo.ui.oneLine(text)`: a `/reload` replaces it. */
export const neo = {
	get notify() {
		return member("notify") as NeoPi["notify"];
	},
	keys: namespace("keys"),
	cells: namespace("cells"),
	copy: namespace("copy"),
	patch: namespace("patch"),
	defaults: namespace("defaults"),
	ui: namespace("ui"),
	windows: namespace("windows"),
	live: namespace("live"),
	preview: namespace("preview"),
} as unknown as NeoPi;
