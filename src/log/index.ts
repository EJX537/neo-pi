/**
 * One place every neo-pi failure goes through: a ring of entries on `globalThis`, a file in pi's
 * agent directory, and a notice for the user.
 *
 * `patch/patch.ts` imports this module, and every consumer extension evaluates that file, so this
 * module reaches nothing inside `src/` and keeps its own `globalThis` cast (like `patch/` and
 * `copy/protocol/` do).
 */

import { appendFileSync, mkdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

export type LogLevel = "error" | "warning";

/** One failure, repeated occurrences counted rather than repeated. */
export interface LogEntry {
	/** Milliseconds since the epoch of the latest occurrence. */
	at: number;
	level: LogLevel;
	/** The area that failed, such as `windows`. */
	source: string;
	message: string;
	/** The thrown error's stack or text, when a throw caused the entry. */
	detail?: string;
	/** How many times this source and message were recorded. */
	count: number;
}

/** Shows a logged message to the user: pi's `ui.notify` while a session runs. */
export type LogNotice = (message: string, level: LogLevel) => void;

interface FileSink {
	readonly dir: string;
	readonly path: string;
	/** The file's size after the last write; undefined before the first. */
	size?: number;
	/** Why the file stopped being written, after the first failure. */
	failed?: string;
	/** Whether the directory is known to exist. */
	made?: boolean;
}

interface LogState {
	/** Entries by level, source and message, keyed in the order each was first recorded. */
	entries: Map<string, LogEntry>;
	/** The entries already shown to the user; {@link forgetNotices} empties it. */
	shown: Set<string>;
	notice?: LogNotice;
	file?: FileSink;
	now: () => number;
}

const STATE = Symbol.for("neo-pi.log.v1");
const MAX_ENTRIES = 200;
const MAX_BYTES = 5 * 1024 * 1024;
export const LOG_FILE = "neo-pi.log";

function state(): LogState {
	const root = globalThis as { [STATE]?: LogState };
	return (root[STATE] ??= { entries: new Map(), shown: new Set(), now: () => Date.now() });
}

/**
 * Point the log at pi's agent directory and at the function that shows a notice. A reload calls
 * it again; a session end clears the notice with `notice: undefined`. Entries recorded before a
 * sink exists still reach it when it arrives.
 */
export function installLog(options: { dir?: string; notice?: LogNotice; now?: () => number }): void {
	const s = state();
	if (options.now !== undefined) s.now = options.now;
	if (options.dir !== undefined) {
		const path = join(options.dir, LOG_FILE);
		if (s.file?.path !== path) {
			s.file = { dir: options.dir, path };
			for (const entry of s.entries.values()) append(s, entry);
		}
	}
	const had = s.notice !== undefined;
	s.notice = options.notice;
	if (!had && s.notice !== undefined) for (const [key, entry] of s.entries) show(s, key, entry);
}

/**
 * Record a failure from `source`. The same level, source and message bumps the earlier entry's
 * count instead of adding one, so it writes no second line and shows no second notice; a newer
 * throw's detail replaces the earlier one.
 */
export function record(level: LogLevel, source: string, message: string, error?: unknown): void {
	const s = state();
	const text = oneLine(message);
	const detail = detailOf(error);
	const key = `${level}\0${source}\0${text}`;
	const seen = s.entries.get(key);
	if (seen !== undefined) {
		seen.count += 1;
		seen.at = s.now();
		if (detail !== undefined) seen.detail = detail;
		// Without a notice sink the console got this message already: no second line per frame.
		if (s.notice !== undefined) show(s, key, seen);
		return;
	}
	const entry: LogEntry = { at: s.now(), level, source, message: text, detail, count: 1 };
	s.entries.set(key, entry);
	for (const oldest of s.entries.keys()) {
		if (s.entries.size <= MAX_ENTRIES) break;
		s.entries.delete(oldest);
	}
	append(s, entry);
	show(s, key, entry);
}

/**
 * Run `fn` at a boundary neo-pi does not own: an extension's splitter, listener, buffer or hook.
 * A throw is recorded as an error from `source`, described by `what`, and `fn` returns `fallback`,
 * so one extension's bug cannot stop a frame or a key.
 */
export function capture<T>(source: string, what: string, fallback: T, fn: () => T): T {
	try {
		return fn();
	} catch (error) {
		record("error", source, what, error);
		return fallback;
	}
}

/** Let the same messages show again, such as after the user config was reloaded. */
export function forgetNotices(): void {
	state().shown.clear();
}

/** The recorded entries, oldest first. */
export function logEntries(): LogEntry[] {
	return [...state().entries.values()].sort((a, b) => a.at - b.at);
}

/** The log as text for the `/neo-pi log` view. */
export function describeLog(): string {
	const entries = logEntries();
	const lines =
		entries.length === 0
			? ["neo-pi: no failures recorded"]
			: [`neo-pi log: ${entries.length} ${entries.length === 1 ? "entry" : "entries"}`, ""];
	for (const entry of entries) lines.push(...formatEntry(entry));
	const file = state().file;
	if (file !== undefined) lines.push("", `log file: ${file.failed === undefined ? file.path : `${file.path} (not written: ${file.failed})`}`);
	return lines.join("\n");
}

/** Drop every entry and notice record. For tests. */
export function clearLog(): void {
	const s = state();
	s.entries.clear();
	s.shown.clear();
}

function formatEntry(entry: LogEntry): string[] {
	const count = entry.count > 1 ? ` (x${entry.count})` : "";
	const lines = [`${new Date(entry.at).toISOString()} ${entry.level} [${entry.source}] ${entry.message}${count}`];
	if (entry.detail !== undefined) for (const line of entry.detail.split("\n")) lines.push(`    ${line.trimEnd()}`);
	return lines;
}

function show(s: LogState, key: string, entry: LogEntry): void {
	if (s.shown.has(key)) return;
	const message = entry.message.startsWith("neo-pi ") ? entry.message : `neo-pi: ${entry.message}`;
	if (s.notice === undefined) {
		console.warn(message, ...(entry.detail === undefined ? [] : [entry.detail]));
		return;
	}
	s.shown.add(key);
	try {
		s.notice(message, entry.level);
	} catch (error) {
		s.shown.delete(key);
		console.warn(message, error);
	}
}

function append(s: LogState, entry: LogEntry): void {
	const file = s.file;
	if (file === undefined || file.failed !== undefined) return;
	const text = `${formatEntry(entry).join("\n")}\n`;
	try {
		if (file.made !== true) {
			mkdirSync(file.dir, { recursive: true });
			file.made = true;
		}
		file.size ??= sizeOf(file.path);
		const bytes = Buffer.byteLength(text);
		if (file.size > 0 && file.size + bytes > MAX_BYTES) {
			renameSync(file.path, `${file.path}.1`);
			file.size = 0;
		}
		appendFileSync(file.path, text);
		file.size += bytes;
	} catch (error) {
		file.failed = error instanceof Error ? error.message : String(error);
		console.warn(`neo-pi: cannot write ${file.path}: ${file.failed}`);
	}
}

function sizeOf(path: string): number {
	try {
		return statSync(path).size;
	} catch {
		return 0;
	}
}

function oneLine(message: string): string {
	return message.replace(/\s*\n\s*/g, " ").trim();
}

function detailOf(error: unknown): string | undefined {
	if (error === undefined) return undefined;
	if (error instanceof Error) return error.stack ?? `${error.name}: ${error.message}`;
	return String(error);
}
