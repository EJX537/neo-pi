/**
 * Worktree modification counts for the frame's top bar.
 *
 * The branch name comes from pi's footer data (see ./editor.ts), so only the
 * counts are read here. Render must never block: the first lookup starts in the
 * background and callers get zeros until it lands. Every later refresh reuses a
 * 2s cache.
 */

import { execFile } from "node:child_process";

export interface DirtyCounts {
	staged: number;
	unstaged: number;
	untracked: number;
}

const CLEAN: DirtyCounts = { staged: 0, unstaged: 0, untracked: 0 };
const CACHE_TTL_MS = 2000;
const TIMEOUT_MS = 200;
const STATUS_ARGS = ["status", "--porcelain", "--untracked-files=normal"];

interface CacheEntry {
	counts: DirtyCounts;
	/** When the last read settled. A fresh entry is stale, so the first call starts a read. */
	at: number;
	reading: boolean;
}

const cache = new Map<string, CacheEntry>();

function parsePorcelain(output: string): DirtyCounts {
	let staged = 0;
	let unstaged = 0;
	let untracked = 0;
	for (const line of output.split("\n")) {
		if (line.length < 2) continue;
		const [index, worktree] = [line[0], line[1]];
		if (index === "?" && worktree === "?") {
			untracked++;
			continue;
		}
		if (index !== " " && index !== "?") staged++;
		if (worktree !== " " && worktree !== "?") unstaged++;
	}
	return { staged, unstaged, untracked };
}

function sameCounts(a: DirtyCounts, b: DirtyCounts): boolean {
	return a.staged === b.staged && a.unstaged === b.unstaged && a.untracked === b.untracked;
}

/** `undefined` when git is missing, the directory is not a repo, or the call timed out. */
function read(cwd: string): Promise<DirtyCounts | undefined> {
	return new Promise((resolve) => {
		execFile("git", STATUS_ARGS, { cwd, timeout: TIMEOUT_MS, encoding: "utf8" }, (error, stdout) => {
			resolve(error ? undefined : parsePorcelain(stdout));
		});
	});
}

/**
 * Latest known counts for `cwd`, refreshed in the background.
 *
 * `onChange` fires when the read this call started changes the counts, so the
 * caller can repaint. Nothing waits on git.
 */
export function dirtyCounts(cwd: string, onChange?: () => void): DirtyCounts {
	const now = Date.now();
	const cached = cache.get(cwd);
	const entry: CacheEntry = cached ?? { counts: CLEAN, at: 0, reading: false };
	if (!cached) cache.set(cwd, entry);

	if (!entry.reading && now - entry.at >= CACHE_TTL_MS) {
		entry.reading = true;
		void read(cwd)
			.then((counts) => {
				if (!counts || sameCounts(counts, entry.counts)) return;
				entry.counts = counts;
				onChange?.();
			})
			.finally(() => {
				entry.at = Date.now();
				entry.reading = false;
			});
	}

	return entry.counts;
}

/** True when the worktree has any local modification. */
export function isDirty(counts: DirtyCounts): boolean {
	return counts.staged > 0 || counts.unstaged > 0 || counts.untracked > 0;
}
