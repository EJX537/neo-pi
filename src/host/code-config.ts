/**
 * The user's config as code: `neo-pi.ts` in pi's agent directory, like nvim's `init.lua`. It
 * default-exports a function that receives a `Config`: the full public api plus nvim-style
 * helpers (`map`, `unmap`, `alias`, `set`). It runs after `neo-pi.json`, so code wins.
 *
 *   import type { Config } from "./extensions/neo-pi/src/api/index.ts";
 *   export default (m: Config) => {
 *   	m.set({ leaderTimeout: 0 });
 *   	m.map("session:normal", "<leader> G", "session.bottom");
 *   	m.map("session:normal", "y", (h) => h.pi.ui.notify("copied"), "Copy cell");
 *   };
 *
 * Helper bindings form one layer at the user's priority, under the reserved source
 * `neo-pi.ts`: `m.setLayer` refuses that source and `neo-pi.json`, so the config cannot replace
 * the layer its own data or helpers live in. Every registration made through `m` (helpers or raw
 * api functions on it) is undone before the next run, so `/neo-pi reload` applies edits without
 * leaving stale contexts, commands or providers behind. The file is loaded with a fresh jiti
 * instance each time, so edits are always read anew. The jiti is pi's own, resolved from pi's
 * package directory: neo-pi has no dependencies, and pi has already loaded it. jiti's file cache stays on: its entries are
 * keyed by a hash of the source, so an edit misses it, and an unchanged file skips loading Babel
 * and the transform, about 50 ms of every start.
 *
 * The undoing reaches only what goes through `m`. A registration the file makes by importing the
 * api directly, and one a module it imports makes, stays until pi reloads the extension.
 */

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { getAgentDir, getPackageDir } from "@earendil-works/pi-coding-agent";
import {
	type Command,
	type ContextDef,
	type Diagnostic,
	isReservedName,
	type Layer,
	MILLIS_EXPECTED,
	millisOf,
	type ModeDef,
	registerCommand,
	registerContext,
	registerMode,
	reservedNameDiagnostic,
	setLayer,
	type Timeouts,
} from "../core/index.ts";
import { type FocusProvider, getModes, type ModesApi, type PiHost, registerFocusProvider, registerSurface, type Surface, subscribe } from "./surfaces.ts";
import { USER_SOURCE } from "./user-config.ts";

const CODE_SOURCE = "neo-pi.ts";
/** Above `neo-pi.json` (100), so code wins. */
const CODE_PRIORITY = 110;

/** Layer sources the extension loads or adds itself: a config layer would replace one of them. */
const RESERVED_SOURCES: ReadonlySet<string> = new Set([CODE_SOURCE, USER_SOURCE]);

export const codeConfigPath = () => join(getAgentDir(), CODE_SOURCE);

type CreateJiti = (id: string, options: { moduleCache: boolean }) => { import(id: string, options: { default: true }): Promise<unknown> };

/** pi's jiti, the one pi loads extensions with. Resolved on first use, so a pi without it fails only here. */
const piJiti = (): CreateJiti => createRequire(join(getPackageDir(), "package.json"))("jiti").createJiti;

/**
 * What `neo-pi.ts` receives. Every registration through it is undone before the next run.
 * Registering by importing the api directly, or through a module the file imports, is not.
 */
export interface Config {
	/** Wait times for pending key sequences; see `timeout` and `leaderTimeout` in neo-pi.schema.json. */
	set(options: { timeout?: number; leaderTimeout?: number }): void;
	/** Define `<name>` for key sequences, e.g. `alias("leader", "space")`. */
	alias(name: string, keys: string): void;
	/**
	 * Bind `keys` in `scope` (`<context>:<mode>`, `*` for any). `action` is a command id, or a
	 * function that becomes a command with `description` (shown in `/neo-pi` and `<leader> ?`).
	 */
	map(scope: string, keys: string, action: string | Command<PiHost>["run"], description?: string): void;
	/** Remove a binding a lower layer made. */
	unmap(scope: string, keys: string): void;
	/** Turn a mode on or off in a context that supports it. */
	mode(context: string, mode: string, on: boolean): void;

	// The full public api, tracked for reload.
	registerContext(context: ContextDef): void;
	registerMode(mode: ModeDef): void;
	registerCommand(id: string, command: Command<PiHost>): void;
	setLayer(layer: Layer): void;
	registerSurface(surface: Surface): void;
	registerFocusProvider(provider: FocusProvider): void;
	/** Follow the cursor; see `subscribe` in the api. */
	subscribe(listener: Parameters<typeof subscribe>[0]): void;
	/** The running host, once pi's fullscreen session has started. */
	modes(): ModesApi | undefined;
}

export interface CodeConfigResult {
	dispose: () => void;
	/** Overrides for the timeouts `neo-pi.json` set; only the keys the file set. */
	timeouts: Partial<Timeouts>;
	diagnostics: Diagnostic[];
}

/** Run `neo-pi.ts` if it exists. A throw is reported and whatever it registered is undone. */
export async function loadCodeConfig(path = codeConfigPath()): Promise<CodeConfigResult> {
	const undo: (() => void)[] = [];
	const dispose = () => {
		for (const step of undo.splice(0).reverse()) {
			try {
				step();
			} catch {
				/* a user disposer failed; keep undoing the rest */
			}
		}
	};
	if (!existsSync(path)) return { dispose, timeouts: {}, diagnostics: [] };

	const timeouts: Partial<Timeouts> = {};
	const diagnostics: Diagnostic[] = [];
	// Without a prototype, no name the config can write reaches an object it does not own.
	const aliases: Record<string, string> = Object.create(null);
	const bindings: Record<string, Record<string, string | null>> = Object.create(null);
	const modes: Record<string, Record<string, boolean>> = Object.create(null);
	let inline = 0;

	/** Report a name that would reach a prototype instead of adding an entry; true when refused. */
	const reserved = (where: string, name: string): boolean => {
		if (!isReservedName(name)) return false;
		diagnostics.push(reservedNameDiagnostic(CODE_SOURCE, `${where} "${name}"`));
		return true;
	};

	const config: Config = {
		set(options) {
			if (options.timeout !== undefined) timeouts.sequence = millis(options.timeout, "timeout");
			if (options.leaderTimeout !== undefined) timeouts.leader = millis(options.leaderTimeout, "leaderTimeout");
		},
		alias(name, keys) {
			if (reserved("alias", name)) return;
			aliases[name] = keys;
		},
		map(scope, keys, action, description) {
			if (reserved("scope", scope) || reserved("key sequence", keys)) return;
			let command = action;
			if (typeof action === "function") {
				command = `user.${++inline}`;
				undo.push(registerCommand(command, { description: description ?? `${scope} ${keys}`, run: action }));
			}
			(bindings[scope] ??= Object.create(null))[keys] = command as string;
		},
		unmap(scope, keys) {
			if (reserved("scope", scope) || reserved("key sequence", keys)) return;
			(bindings[scope] ??= Object.create(null))[keys] = null;
		},
		mode(context, mode, on) {
			if (reserved("context", context) || reserved("mode", mode)) return;
			(modes[context] ??= Object.create(null))[mode] = on;
		},
		registerContext: (context) => void undo.push(registerContext(context)),
		registerMode: (mode) => void undo.push(registerMode(mode)),
		registerCommand: (id, command) => void undo.push(registerCommand(id, command)),
		setLayer(layer) {
			const source = String(layer?.source);
			if (RESERVED_SOURCES.has(source)) {
				diagnostics.push({ level: "warning", message: `${CODE_SOURCE}: layer source "${source}" is reserved and is left out` });
				return;
			}
			undo.push(setLayer(layer));
		},
		registerSurface: (surface) => void undo.push(registerSurface(surface)),
		registerFocusProvider: (provider) => void undo.push(registerFocusProvider(provider)),
		subscribe: (listener) => void undo.push(subscribe(listener)),
		modes: () => getModes(),
	};

	try {
		const jiti = piJiti()(import.meta.url, { moduleCache: false });
		const entry = await jiti.import(path, { default: true });
		if (typeof entry !== "function") throw new Error("must default-export a function: export default (m: Config) => { … }");
		await entry(config);
		undo.push(setLayer({ source: CODE_SOURCE, priority: CODE_PRIORITY, override: true, aliases, modes, bindings }));
		return { dispose, timeouts, diagnostics };
	} catch (error) {
		dispose();
		const message = error instanceof Error ? error.message : String(error);
		return { dispose, timeouts: {}, diagnostics: [...diagnostics, { level: "error", message: `${path}: ${message}` }] };
	}
}

function millis(value: number, key: string): number {
	const wait = millisOf(value);
	if (wait === undefined) throw new Error(`${key} ${MILLIS_EXPECTED}`);
	return wait;
}
