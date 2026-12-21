/**
 * What a selection copies, read from pi's settings files: the global `settings.json` in the agent
 * directory, then the project's `.pi/settings.json`, under the `neoPi` key:
 *
 *   "neoPi": { "copyMarkdown": "rendered" }
 *
 * - `copyMarkdown`: what a selection of Markdown copies. `rendered` (default) copies the text as
 *   drawn, without Markdown syntax but with list bullets and quote bars. `source` copies the
 *   Markdown it came from, and tables as Markdown rows when whole rows are selected.
 *
 * `cellActions.copyMarkdown` is the older key, still read as a fallback. The project file belongs
 * to the session's directory, which the extension names with `setCopyCwd` at session start: a
 * project that pi does not trust gets none. Until then it is the one under `process.cwd()`.
 *
 * Read on each copy, so an edit applies at once: a copy happens on a key or a mouse release, and
 * the two files are small.
 */

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import type { CopyMode } from "./protocol/index.ts";
import { sharedState } from "../core/global.ts";

interface Settings {
	copyMarkdown: CopyMode;
}

/** The key the setting lived under while the old `cell-actions` extension owned copying; still read. */
const LEGACY_KEY = "cellActions";
const KEY = "neoPi";

function section(path: string, key: string): Record<string, unknown> {
	if (!existsSync(path)) return {};
	try {
		const value = (JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>)[key];
		return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
	} catch {
		// A hand-edited file with a typo must not break copying.
		return {};
	}
}

/**
 * The session's directory for the project file: unset until a session names one, `null` for a
 * project pi does not trust, which reads no project file.
 */
interface ProjectDir {
	cwd?: string | null;
}

const CWD = Symbol.for("neo-pi/copy-cwd.v2");

// On globalThis, like the rest of the neo-pi state: a reload or a second module copy shares it.
function projectDir(): ProjectDir {
	return sharedState<ProjectDir>(CWD, () => ({}));
}

/**
 * Point the project settings file at the session's `cwd`. An undefined `cwd` drops it, for a
 * project pi does not trust (`ctx.isProjectTrusted()`). Until this is called the file is the one
 * under `process.cwd()`.
 */
export function setCopyCwd(cwd: string | undefined): void {
	projectDir().cwd = cwd ?? null;
}

/** The project settings file to read, or undefined when this session reads none. */
function projectPath(): string | undefined {
	const { cwd } = projectDir();
	const dir = cwd === undefined ? process.cwd() : cwd;
	return dir === null ? undefined : join(dir, ".pi", "settings.json");
}

export function settings(): Settings {
	const global = join(getAgentDir(), "settings.json");
	const project = projectPath();
	const inProject = (key: string) => (project === undefined ? {} : section(project, key));
	const merged = { ...section(global, LEGACY_KEY), ...inProject(LEGACY_KEY), ...section(global, KEY), ...inProject(KEY) };
	return { copyMarkdown: merged.copyMarkdown === "source" ? "source" : "rendered" };
}
