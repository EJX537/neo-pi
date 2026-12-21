/**
 * Session metric aggregation and number formatting.
 *
 * All aggregation walks `sessionManager.getEntries()`, which returns the entries
 * of the current branch, so the numbers always describe the visible transcript.
 */

import type { SessionEntry } from "@earendil-works/pi-coding-agent";

export interface UsageTotals {
	input: number;
	output: number;
	cacheRead: number;
	cacheWrite: number;
	cost: number;
}

export interface SessionShape {
	/** Number of user turns in the branch. */
	turns: number;
	/** Epoch ms of the earliest message, or undefined for an empty session. */
	startedAt?: number;
	/** Epoch ms of the most recent user message. */
	lastPromptAt?: number;
	/** Epoch ms of the most recent assistant message. */
	lastReplyAt?: number;
}

const EMPTY_TOTALS: UsageTotals = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0 };

/** 1_234 → "1.23K", 1_500_000 → "1.50M". */
export function formatTokens(count: number): string {
	if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(2)}M`;
	if (count >= 1_000) return `${(count / 1_000).toFixed(2)}K`;
	return `${count}`;
}

/** Compact variant used where horizontal space is tight: 1_234 → "1.2k". */
export function formatTokensShort(count: number): string {
	if (count >= 10_000_000) return `${Math.round(count / 1_000_000)}M`;
	if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M`;
	if (count >= 10_000) return `${Math.round(count / 1_000)}k`;
	if (count >= 1_000) return `${(count / 1_000).toFixed(1)}k`;
	return `${count}`;
}

/** Seconds → "42s" / "5m 12s" / "1h 23m". */
export function formatDuration(seconds: number): string {
	if (seconds < 1) return "<1s";
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
	const hours = Math.floor(minutes / 60);
	return `${hours}h ${minutes % 60}m`;
}

/** Crude token estimate for text that has not been sent yet (~4 chars/token). */
export function estimateTokens(text: string): number {
	if (text.trim().length === 0) return 0;
	return Math.max(1, Math.ceil(text.length / 4));
}

function entryTime(entry: SessionEntry): number | undefined {
	const ms = new Date(entry.timestamp).getTime();
	return Number.isNaN(ms) ? undefined : ms;
}

function isMessage(entry: SessionEntry): entry is Extract<SessionEntry, { type: "message" }> {
	return entry.type === "message";
}

function usageOf(entry: SessionEntry): UsageTotals | undefined {
	if (!isMessage(entry) || entry.message.role !== "assistant") return undefined;
	const usage = entry.message.usage;
	if (!usage) return undefined;
	return {
		input: usage.input ?? 0,
		output: usage.output ?? 0,
		cacheRead: usage.cacheRead ?? 0,
		cacheWrite: usage.cacheWrite ?? 0,
		cost: usage.cost?.total ?? 0,
	};
}

function addUsage(a: UsageTotals, b: UsageTotals): UsageTotals {
	return {
		input: a.input + b.input,
		output: a.output + b.output,
		cacheRead: a.cacheRead + b.cacheRead,
		cacheWrite: a.cacheWrite + b.cacheWrite,
		cost: a.cost + b.cost,
	};
}

/** Turn count and the timestamps needed for durations. */
export function sessionShape(entries: readonly SessionEntry[]): SessionShape {
	const shape: SessionShape = { turns: 0 };
	for (const entry of entries) {
		if (!isMessage(entry)) continue;
		const at = entryTime(entry);
		if (at !== undefined && (shape.startedAt === undefined || at < shape.startedAt)) shape.startedAt = at;

		if (entry.message.role === "user") {
			shape.turns++;
			if (at !== undefined && (shape.lastPromptAt === undefined || at > shape.lastPromptAt)) {
				shape.lastPromptAt = at;
			}
		} else if (entry.message.role === "assistant") {
			if (at !== undefined && (shape.lastReplyAt === undefined || at > shape.lastReplyAt)) {
				shape.lastReplyAt = at;
			}
		}
	}
	return shape;
}

/** Cumulative usage for the whole branch. */
export function sessionTotals(entries: readonly SessionEntry[]): UsageTotals {
	let totals = EMPTY_TOTALS;
	for (const entry of entries) {
		const usage = usageOf(entry);
		if (usage) totals = addUsage(totals, usage);
	}
	return totals;
}

/**
 * Usage for the latest turn: every assistant message after the last user
 * message, summed (a turn can contain many assistant messages when tools run).
 * Returns undefined while the turn has produced no usage yet.
 */
export function lastTurnTotals(entries: readonly SessionEntry[]): UsageTotals | undefined {
	let lastUserIndex = -1;
	for (let i = entries.length - 1; i >= 0; i--) {
		const entry = entries[i];
		if (isMessage(entry) && entry.message.role === "user") {
			lastUserIndex = i;
			break;
		}
	}
	if (lastUserIndex === -1) return undefined;

	let totals = EMPTY_TOTALS;
	let found = false;
	for (let i = lastUserIndex + 1; i < entries.length; i++) {
		const usage = usageOf(entries[i]);
		if (!usage) continue;
		totals = addUsage(totals, usage);
		found = true;
	}
	return found ? totals : undefined;
}
