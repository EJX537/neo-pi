/**
 * Compiles the registry into the key table the cursor reads, and reports what is wrong with it.
 *
 * Layers merge in priority order, so a higher layer's binding replaces a lower one's and `null`
 * masks it. A mask covers its own scope and every scope below it in the chain, so a narrower
 * scope can take a key away from `*`. A replacement from another source counts as a conflict
 * unless that layer sets `override`; a mask that takes another source's binding away at a
 * broader scope is reported too, `override` or not. After merging, bindings to unknown contexts,
 * modes or commands are dropped with a warning: the extension that defines them may simply not be
 * loaded, and a scope whose context lacks the mode never applies at all.
 *
 * Lookup at a position walks its scope chain, most specific first: for the context and each
 * ancestor, then `*`, the scope with the current mode before the one with `*`. A complete
 * sequence runs as soon as it is typed, so a longer sequence that extends it anywhere along
 * one chain can never run; compile reports that as a conflict too.
 */

import { cleanLayerData } from "./config.ts";
import type { Registry } from "./registry.ts";
import { ANY, type ContextDef, type Diagnostic, type Position } from "./types.ts";

export interface Bound {
	command: string;
	source: string;
}

/** A mask, and a binding it takes away at a broader scope in some chain. */
export interface Hidden {
	/** The scope of the mask. */
	maskScope: string;
	/** The keys it takes away: these keys, or the sequences that start with them. */
	maskKeys: string;
	/** The scope of the binding it takes away. */
	scope: string;
	/** The keys of that binding. */
	keys: string;
}

export interface Keymap {
	/** The registry version this was compiled from. */
	version: number;
	/** Scope → key sequence → binding. */
	scopes: Map<string, Map<string, Bound>>;
	/** Scope → key sequence → the layer that masked it: unbound there and in every scope below. */
	masks: Map<string, Map<string, string>>;
	/** The bindings the masks take away at a broader scope, for the report. */
	hidden: Hidden[];
	/** Context id → its modes that are on. */
	enabled: Map<string, Set<string>>;
	/** Context id → the mode it starts in: its default, or its first mode that is on. */
	initial: Map<string, string>;
	/** Alias name → the key ids it expands to, after every layer: `leader` → `["space"]`. */
	aliases: Map<string, string[]>;
	diagnostics: Diagnostic[];
}

export type Lookup =
	| { kind: "run"; bound: Bound }
	/** Next key → description, or `…` when more keys follow. */
	| { kind: "pending"; next: Map<string, string> }
	| { kind: "none" };

const ALIAS = /^<([\w-]+)>$/;

export function compile(reg: Registry): Keymap {
	const diagnostics: Diagnostic[] = [];
	const warn = (message: string) => diagnostics.push({ level: "warning", message });
	const error = (message: string) => diagnostics.push({ level: "error", message });
	// Layers may come from plain JS: keep only their valid parts.
	const layers = [...reg.layers.values()]
		.map((layer) => ({
			source: String(layer.source),
			priority: Number.isFinite(layer.priority) ? layer.priority : 0,
			override: layer.override === true,
			...cleanLayerData(String(layer.source), layer as unknown as Record<string, unknown>, diagnostics),
		}))
		.sort((a, b) => a.priority - b.priority);

	const written = new Map<string, string>();
	for (const layer of layers) {
		for (const [name, keys] of Object.entries(layer.aliases ?? {})) written.set(name, keys);
	}
	const aliases = expandAliases(written, error);

	const enabled = new Map<string, Set<string>>();
	const initial = new Map<string, string>();
	for (const context of reg.contexts.values()) {
		const on = { ...context.modes };
		for (const layer of layers) {
			for (const [mode, value] of Object.entries(layer.modes?.[context.id] ?? {})) {
				if (Object.hasOwn(context.modes, mode)) on[mode] = value;
				else warn(`${layer.source}: context "${context.id}" does not support mode "${mode}"`);
			}
		}
		for (const mode of Object.keys(on)) {
			if (!reg.modes.has(mode)) warn(`context "${context.id}" lists unknown mode "${mode}"`);
		}
		const modes = new Set(Object.keys(on).filter((mode) => on[mode] && reg.modes.has(mode)));
		enabled.set(context.id, modes);
		const start = modes.has(context.defaultMode) ? context.defaultMode : [...modes][0];
		if (start === undefined) error(`context "${context.id}" has no mode turned on`);
		else {
			if (start !== context.defaultMode) warn(`context "${context.id}": default mode "${context.defaultMode}" is off, starting in "${start}"`);
			initial.set(context.id, start);
		}
	}
	for (const layer of layers) {
		for (const id of Object.keys(layer.modes ?? {})) {
			if (!reg.contexts.has(id)) warn(`${layer.source}: modes for unknown context "${id}"`);
		}
	}
	checkParents(reg.contexts, warn);

	const scopes = new Map<string, Map<string, Bound>>();
	const masks = new Map<string, Map<string, string>>();
	/** The binding each mask removed from its own scope, so it removed something: mask key → binding. */
	const removed = new Map<string, Bound>();
	for (const layer of layers) {
		for (const [scope, entries] of Object.entries(layer.bindings ?? {})) {
			if (!parseScope(scope)) {
				error(`${layer.source}: scope "${scope}" is not "<context>:<mode>" (use * for any)`);
				continue;
			}
			let table = scopes.get(scope);
			if (!table) scopes.set(scope, (table = new Map()));
			let masked = masks.get(scope);
			if (!masked) masks.set(scope, (masked = new Map()));
			const seenHere = new Map<string, string>();
			for (const [written, command] of Object.entries(entries)) {
				const keys = expand(written, aliases, (message) => warn(`${layer.source}: ${scope} "${written}": ${message}`));
				if (typeof keys !== "string") {
					error(`${layer.source}: ${scope} "${written}": unknown alias <${keys.missing}>`);
					continue;
				}
				const twin = seenHere.get(keys);
				if (twin !== undefined) error(`${layer.source}: ${scope} "${written}" and "${twin}" are the same keys`);
				seenHere.set(keys, written);
				const previous = table.get(keys);
				if (command === null) {
					if (previous && previous.source !== layer.source && !layer.override) {
						warn(`${scope} "${keys}": ${layer.source} removes ${previous.source} (${previous.command})`);
					}
					if (previous) removed.set(maskKey(scope, keys), previous);
					table.delete(keys);
					masked.set(keys, layer.source);
					continue;
				}
				if (previous && previous.source !== layer.source && !layer.override && previous.command !== command) {
					warn(`${scope} "${keys}": ${layer.source} (${command}) replaces ${previous.source} (${previous.command})`);
				}
				table.set(keys, { command, source: layer.source });
				masked.delete(keys);
			}
		}
	}

	for (const [scope, table] of scopes) {
		const { context, mode } = parseScope(scope)!;
		const unknown =
			context !== ANY && !reg.contexts.has(context)
				? `unknown context "${context}"`
				: mode !== ANY && !reg.modes.has(mode)
					? `unknown mode "${mode}"`
					: undefined;
		const dead = unknown === undefined && isDeadScope(reg, context, mode);
		for (const [keys, bound] of table) {
			if (dead) {
				warn(`${bound.source}: ${scope} "${keys}": context "${context}" does not support mode "${mode}"`);
				continue;
			}
			const reason = unknown ?? (reg.commands.has(bound.command) ? undefined : `unknown command "${bound.command}"`);
			if (!reason) continue;
			warn(`${bound.source}: ${scope} "${keys}" dropped: ${reason}`);
			table.delete(keys);
		}
		if (!dead) continue;
		// A mask here removed a binding that could never run either: report that binding too.
		for (const keys of masks.get(scope)?.keys() ?? []) {
			const gone = removed.get(maskKey(scope, keys));
			if (gone) warn(`${gone.source}: ${scope} "${keys}": context "${context}" does not support mode "${mode}"`);
		}
		table.clear();
	}

	// A mask in an unknown scope says nothing. In a mode its context lacks it can do nothing. One
	// that removes nothing is probably a typo.
	const hidden: Hidden[] = [];
	for (const [scope, table] of masks) {
		const { context, mode } = parseScope(scope)!;
		if ((context !== ANY && !reg.contexts.has(context)) || (mode !== ANY && !reg.modes.has(mode))) {
			masks.delete(scope);
			continue;
		}
		if (isDeadScope(reg, context, mode)) {
			for (const [keys, source] of table) {
				warn(`${source}: ${scope} "${keys}": the mask does nothing, context "${context}" does not support mode "${mode}"`);
			}
			masks.delete(scope);
			continue;
		}
		for (const [keys, source] of table) {
			const dropped = hiddenBelow(reg, scopes, scope, keys);
			for (const { scope: at, keys: atKeys } of dropped) {
				hidden.push({ maskScope: scope, maskKeys: keys, scope: at, keys: atKeys });
			}
			warnHidden(scope, keys, source, dropped, warn);
			if (removed.has(maskKey(scope, keys)) || dropped.length > 0) continue;
			warn(`${source}: ${scope} "${keys}": nothing to remove there or below it`);
		}
	}

	const keymap: Keymap = { version: reg.version, scopes, masks, hidden, enabled, initial, aliases, diagnostics };
	checkPrefixes(keymap, reg.contexts, warn);
	return keymap;
}

/** The scopes consulted at a position, most specific first. */
export function scopeChain(contexts: Map<string, ContextDef>, position: Position): string[] {
	const chain: string[] = [];
	const seen = new Set<string>();
	for (let id: string | undefined = position.context; id !== undefined && !seen.has(id); id = contexts.get(id)?.parent) {
		seen.add(id);
		chain.push(`${id}:${position.mode}`, `${id}:${ANY}`);
	}
	chain.push(`${ANY}:${position.mode}`, `${ANY}:${ANY}`);
	return chain;
}

export function lookup(keymap: Keymap, chain: readonly string[], seq: string, describe: (command: string) => string): Lookup {
	for (const scope of chain) {
		// A mask stops the walk like a binding does: nothing below it can run either.
		if (keymap.masks.get(scope)?.has(seq)) return { kind: "none" };
		const bound = keymap.scopes.get(scope)?.get(seq);
		if (bound) return { kind: "run", bound };
	}
	const next = new Map<string, string>();
	const prefix = `${seq} `;
	const masked = new Set<string>();
	for (const scope of chain) {
		for (const keys of keymap.masks.get(scope)?.keys() ?? []) if (keys.startsWith(prefix)) masked.add(keys);
		for (const [keys, bound] of keymap.scopes.get(scope) ?? []) {
			if (!keys.startsWith(prefix) || masked.has(keys)) continue;
			const [key, ...rest] = keys.slice(prefix.length).split(" ");
			if (!next.has(key)) next.set(key, rest.length > 0 ? "…" : describe(bound.command));
		}
	}
	return next.size > 0 ? { kind: "pending", next } : { kind: "none" };
}

/** A binding that applies at a position: no more specific scope along the chain shadows it. */
export interface Effective {
	keys: string;
	command: string;
	scope: string;
}

/**
 * Every binding that applies along a scope chain, most specific scope first per key sequence.
 * A mask from this scope or a more specific one drops a key, and every sequence that starts with
 * it: masking `space` takes away `space n` too, as it does for `lookup`.
 */
export function effective(keymap: Keymap, chain: readonly string[]): Effective[] {
	const out = new Map<string, Effective>();
	const masked = new Set<string>();
	const maskedAt = (keys: string): boolean => {
		for (const mask of masked) if (covers(mask, keys)) return true;
		return false;
	};
	for (const scope of chain) {
		for (const keys of keymap.masks.get(scope)?.keys() ?? []) masked.add(keys);
		for (const [keys, bound] of keymap.scopes.get(scope) ?? []) {
			if (out.has(keys) || maskedAt(keys)) continue;
			out.set(keys, { keys, command: bound.command, scope });
		}
	}
	return [...out.values()];
}

function parseScope(scope: string): Position | undefined {
	const match = /^([^:\s]+):([^:\s]+)$/.exec(scope);
	return match ? { context: match[1], mode: match[2] } : undefined;
}

function splitKeys(keys: string): string[] {
	return keys.trim().split(/\s+/).filter(Boolean);
}

function expand(written: string, aliases: Map<string, string[]>, warn: (message: string) => void): string | { missing: string } {
	const out: string[] = [];
	for (const token of splitKeys(written)) {
		const name = ALIAS.exec(token)?.[1];
		if (name === undefined) {
			if (token.length > 1 && token.includes("<")) warn(`"${token}" is not an alias reference: an alias is one <name> token`);
			out.push(token);
		} else {
			const keys = aliases.get(name);
			if (!keys) return { missing: name };
			out.push(...keys);
		}
	}
	return out.join(" ");
}

/** Resolve aliases that refer to other aliases. A cycle or an unknown reference drops the alias. */
function expandAliases(written: Map<string, string>, error: (m: string) => void): Map<string, string[]> {
	const resolved = new Map<string, string[]>();
	const dropped = new Set<string>();
	const reported = new Set<string>();
	const resolve = (name: string, trail: string[]): string[] | undefined => {
		const done = resolved.get(name);
		if (done) return done;
		if (dropped.has(name)) return undefined;
		const at = trail.indexOf(name);
		if (at >= 0) {
			// Report each cycle once, naming every alias in it, however many of them we started from.
			const cycle = [...trail.slice(at), name];
			const key = cycle.slice(0, -1).sort().join(" ");
			if (!reported.has(key)) {
				reported.add(key);
				error(`alias cycle: ${cycle.map((n) => `<${n}>`).join(" → ")}`);
			}
			for (const member of cycle) dropped.add(member);
			return undefined;
		}
		const keys: string[] = [];
		for (const token of splitKeys(written.get(name)!)) {
			const ref = ALIAS.exec(token)?.[1];
			if (ref === undefined) keys.push(token);
			else if (!written.has(ref)) {
				error(`alias <${name}>: unknown alias <${ref}>`);
				dropped.add(name);
				return undefined;
			} else {
				const inner = resolve(ref, [...trail, name]);
				if (!inner) {
					dropped.add(name);
					return undefined;
				}
				keys.push(...inner);
			}
		}
		resolved.set(name, keys);
		return keys;
	};
	for (const name of written.keys()) resolve(name, []);
	return resolved;
}

/** Identifies one mask of one key sequence in one scope. */
const maskKey = (scope: string, keys: string): string => `${scope}\u0000${keys}`;

/** Whether masking `maskKeys` takes `keys` away too: the same sequence, or one it starts. */
const covers = (maskKeys: string, keys: string): boolean => keys === maskKeys || keys.startsWith(`${maskKeys} `);

/** Whether a scope can never apply: its context does not support its mode. */
const isDeadScope = (reg: Registry, context: string, mode: string): boolean =>
	context !== ANY && mode !== ANY && !Object.hasOwn(reg.contexts.get(context)?.modes ?? {}, mode);

/** A binding a mask takes away at a broader scope in some chain. */
interface Dropped {
	scope: string;
	keys: string;
	bound: Bound;
}

/** The bindings a mask takes away: at a scope below it in some chain, by its keys or ones they start. */
function hiddenBelow(reg: Registry, scopes: Map<string, Map<string, Bound>>, scope: string, keys: string): Dropped[] {
	const found = new Map<string, Dropped>();
	for (const context of reg.contexts.values()) {
		for (const mode of Object.keys(context.modes)) {
			const chain = scopeChain(reg.contexts, { context: context.id, mode });
			const at = chain.indexOf(scope);
			if (at < 0) continue;
			for (const below of chain.slice(at + 1)) {
				for (const [other, bound] of scopes.get(below) ?? []) {
					if (covers(keys, other)) found.set(maskKey(below, other), { scope: below, keys: other, bound });
				}
			}
		}
	}
	return [...found.values()];
}

/** Warn about what a mask takes away from another source, naming both; a count when it takes several. */
function warnHidden(scope: string, keys: string, source: string, dropped: Dropped[], warn: (m: string) => void): void {
	const groups = new Map<string, { scope: string; source: string; commands: string[] }>();
	for (const { scope: at, bound } of dropped) {
		if (bound.source === source) continue;
		const id = maskKey(at, bound.source);
		let group = groups.get(id);
		if (!group) groups.set(id, (group = { scope: at, source: bound.source, commands: [] }));
		group.commands.push(bound.command);
	}
	for (const group of groups.values()) {
		const what =
			group.commands.length === 1 ? `${group.source} (${group.commands[0]})` : `${group.commands.length} bindings from ${group.source}`;
		warn(`${scope} "${keys}": ${source} hides ${what} at ${group.scope}`);
	}
}

function checkParents(contexts: Map<string, ContextDef>, warn: (m: string) => void): void {
	for (const context of contexts.values()) {
		if (context.parent !== undefined && !contexts.has(context.parent)) warn(`context "${context.id}": unknown parent "${context.parent}"`);
		const seen = new Set<string>();
		for (let id: string | undefined = context.id; id !== undefined; id = contexts.get(id)?.parent) {
			if (seen.has(id)) {
				warn(`context "${context.id}": parent chain loops at "${id}"`);
				break;
			}
			seen.add(id);
		}
	}
}

/** At every reachable position, report sequences that a shorter one along the chain makes unreachable. */
function checkPrefixes(keymap: Keymap, contexts: Map<string, ContextDef>, warn: (m: string) => void): void {
	const reported = new Set<string>();
	for (const [context, modes] of keymap.enabled) {
		for (const mode of modes) {
			/** keys → the scope that answers first, most specific kept; a mask answers too. */
			const reachable = new Map<string, { scope: string; masked: boolean }>();
			for (const scope of scopeChain(contexts, { context, mode })) {
				for (const keys of keymap.masks.get(scope)?.keys() ?? []) {
					if (!reachable.has(keys)) reachable.set(keys, { scope, masked: true });
				}
				for (const keys of keymap.scopes.get(scope)?.keys() ?? []) {
					if (!reachable.has(keys)) reachable.set(keys, { scope, masked: false });
				}
			}
			for (const [keys, entry] of reachable) {
				if (entry.masked) continue; // masking a key is the point
				const tokens = keys.split(" ");
				for (let n = 1; n < tokens.length; n++) {
					const prefix = tokens.slice(0, n).join(" ");
					const blocker = reachable.get(prefix);
					if (blocker === undefined) continue;
					const first = blocker.masked ? `${blocker.scope} "${prefix}" is masked` : `${blocker.scope} "${prefix}" runs first`;
					const message = `${entry.scope} "${keys}" never runs: ${first}`;
					if (!reported.has(message)) warn(message);
					reported.add(message);
				}
			}
		}
	}
}
