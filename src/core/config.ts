/**
 * Validation of layer data. Layers come from code (other extensions, possibly plain JS) and from
 * user config (parsed JSON), so the keymap trusts neither: bad shapes become diagnostics and
 * whatever is valid is kept. User config is data only: it binds keys to registered commands,
 * defines aliases and switches modes, never runs code.
 *
 * Names that a plain object already answers to (`__proto__`, `constructor`, `prototype`) are
 * reported and left out: assigning them would set a prototype or write onto `Object` instead of
 * adding an entry. `JSON.parse` keeps `"__proto__"` as an ordinary own key, so a config can
 * contain one without meaning to.
 */

import type { Diagnostic, Layer, LayerBindings } from "./types.ts";

export interface UserConfig {
	aliases?: Record<string, string>;
	modes?: Record<string, Record<string, boolean>>;
	bindings?: LayerBindings;
}

const TOP_LEVEL = ["$schema", "timeout", "leaderTimeout", "aliases", "modes", "bindings"];

/** Names a plain object already answers to: an entry with one would reach a prototype. */
const RESERVED_NAMES = new Set(["__proto__", "constructor", "prototype"]);

/** Whether `name` must not be used as the key of a layer's record. */
export const isReservedName = (name: string): boolean => RESERVED_NAMES.has(name);

/** The warning a config gets for a name that would reach a prototype; the entry is left out. */
export const reservedNameDiagnostic = (source: string, where: string): Diagnostic => ({
	level: "warning",
	message: `${source}: ${where} is a reserved name and is left out`,
});

/** Whether `value` is an object that is not an array, and not `null`. */
export const isRecord = (value: unknown): value is Record<string, unknown> =>
	typeof value === "object" && value !== null && !Array.isArray(value);

/** How long a pending key sequence waits for its next key, as in Vim's `timeoutlen`. */
export const DEFAULT_TIMEOUT = 1000;

/** How long the leader alone waits; 0 keeps its hint open until the next key. */
export const DEFAULT_LEADER_TIMEOUT = 0;

/** Wait times for pending key sequences, in milliseconds; 0 waits forever. */
export interface Timeouts {
	/** Any pending sequence. */
	sequence: number;
	/** While the pending keys are exactly the leader. */
	leader: number;
}

/** The waits a config that sets neither timeout gets. */
export const defaultTimeouts = (): Timeouts => ({ sequence: DEFAULT_TIMEOUT, leader: DEFAULT_LEADER_TIMEOUT });

/** What a wait must be, for the message a config gets when it is something else. */
export const MILLIS_EXPECTED = "must be a number of milliseconds, 0 or more";

/** The wait `value` names; undefined when it is not a finite number of milliseconds, 0 or more. */
export const millisOf = (value: unknown): number | undefined =>
	typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;

export function userLayer(
	source: string,
	priority: number,
	data: unknown,
): { layer: Layer; timeouts: Timeouts; diagnostics: Diagnostic[] } {
	const diagnostics: Diagnostic[] = [];
	const layer: Layer = { source, priority, override: true };
	const timeouts = defaultTimeouts();
	if (!isRecord(data)) {
		diagnostics.push({ level: "error", message: `${source}: the config must be an object` });
		return { layer, timeouts, diagnostics };
	}
	for (const key of Object.keys(data)) {
		if (!TOP_LEVEL.includes(key)) diagnostics.push({ level: "warning", message: `${source}: unknown key "${key}"` });
	}
	const millis = (key: "timeout" | "leaderTimeout", fallback: number) => {
		const value = data[key];
		if (value === undefined) return fallback;
		const wait = millisOf(value);
		if (wait !== undefined) return wait;
		diagnostics.push({ level: "error", message: `${source}: ${key} ${MILLIS_EXPECTED}` });
		return fallback;
	};
	timeouts.sequence = millis("timeout", DEFAULT_TIMEOUT);
	timeouts.leader = millis("leaderTimeout", DEFAULT_LEADER_TIMEOUT);
	const layerData = cleanLayerData(source, data, diagnostics);
	return { layer: { ...layer, ...layerData }, timeouts, diagnostics };
}

/** Reports what is wrong with one part of a layer's data. */
interface Reporter {
	/** A part of the wrong shape or type, which is left out. */
	bad(path: string, expected: string): void;
	/** A name that would reach a prototype, which is left out. */
	reserved(path: string): void;
}

/** The valid aliases, modes and bindings of `data`; each invalid part is reported and left out. */
export function cleanLayerData(source: string, data: Record<string, unknown>, diagnostics: Diagnostic[]): UserConfig {
	const report: Reporter = {
		bad: (path, expected) => diagnostics.push({ level: "error", message: `${source}: ${path} must be ${expected}` }),
		reserved: (path) => diagnostics.push(reservedNameDiagnostic(source, path)),
	};
	const out: UserConfig = {};
	out.aliases = recordOf(data.aliases, "aliases", isKeys, "a non-empty key sequence", report);
	if (data.modes !== undefined) {
		out.modes = {};
		for (const [context, modes] of Object.entries(asRecord(data.modes, "modes", report))) {
			if (reservedName(report, "modes", context)) continue;
			out.modes[context] = recordOf(modes, `modes.${context}`, (v): v is boolean => typeof v === "boolean", "a boolean", report) ?? {};
		}
	}
	if (data.bindings !== undefined) {
		out.bindings = {};
		for (const [scope, entries] of Object.entries(asRecord(data.bindings, "bindings", report))) {
			if (reservedName(report, "bindings", scope)) continue;
			const table = recordOf(entries, `bindings["${scope}"]`, (v): v is string | null => v === null || isKeys(v), "a command id or null", report) ?? {};
			for (const keys of Object.keys(table)) {
				if (isKeys(keys)) continue;
				report.bad(`bindings["${scope}"] key "${keys}"`, "a non-empty key sequence");
				delete table[keys];
			}
			out.bindings[scope] = table as Record<string, string | null>;
		}
	}
	return out;
}

const isKeys = (v: unknown): v is string => typeof v === "string" && /\S/.test(v);

/** Report `name` when it would reach a prototype; true when the caller must skip it. */
function reservedName(report: Reporter, parent: string, name: string): boolean {
	if (!isReservedName(name)) return false;
	report.reserved(`${parent}["${name}"]`);
	return true;
}

function asRecord(v: unknown, path: string, report: Reporter): Record<string, unknown> {
	if (isRecord(v)) return v;
	report.bad(path, "an object");
	return {};
}

function recordOf<T>(
	v: unknown,
	path: string,
	valid: (v: unknown) => v is T,
	expected: string,
	report: Reporter,
): Record<string, T> | undefined;
function recordOf(v: unknown, path: string, valid: (v: unknown) => boolean, expected: string, report: Reporter) {
	if (v === undefined) return undefined;
	const out: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(asRecord(v, path, report))) {
		if (reservedName(report, path, key)) continue;
		if (valid(value)) out[key] = value;
		else report.bad(`${path}["${key}"]`, expected);
	}
	return out;
}
