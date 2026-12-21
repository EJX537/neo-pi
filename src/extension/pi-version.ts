/**
 * The pi versions neo-pi is verified against, from `piVersions` in its package.json.
 *
 * neo-pi patches pi's internals (`patch/targets.ts`), so a pi outside the range may have moved
 * something a layer relies on. It still loads, since a missing target only skips its patch, and
 * warns once per process. `scripts/verify-versions.mjs` fails a release outside the range, so
 * widening the range goes with verifying the release.
 *
 * Versions compare by their numeric `major.minor.patch` part; a pre-release or build suffix counts
 * as that version. An unreadable version or a range without readable `min` and `max` warns rather
 * than throwing: neo-pi cannot show that such a pi is inside the verified range.
 */

import { readFileSync } from "node:fs";
import { VERSION } from "@earendil-works/pi-coding-agent";

export interface PiVersions {
	/** Lowest verified version, inclusive. */
	min: string;
	/** Highest verified version, inclusive. */
	max: string;
}

const WARNED = Symbol.for("neo-pi.pi-version-warned.v1");
const root = globalThis as { [WARNED]?: true };

/** The warning for a pi outside the range, the first time this process asks; undefined otherwise. */
export function takePiVersionWarning(): string | undefined {
	if (root[WARNED]) return undefined;
	const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
		piVersions: PiVersions;
	};
	const warning = piVersionWarning(VERSION, pkg.piVersions);
	if (warning) root[WARNED] = true;
	return warning;
}

/**
 * The warning for `version` outside `range`, or undefined inside it. An unreadable version or
 * range returns a warning, so it never throws.
 */
export function piVersionWarning(version: string, range: Partial<PiVersions> | undefined): string | undefined {
	const minText = range?.min;
	const maxText = range?.max;
	const min = parseVersion(minText);
	const max = parseVersion(maxText);
	if (min === undefined || max === undefined) {
		return `neo-pi cannot read its piVersions range (min ${String(minText)}, max ${String(maxText)}); cannot check pi ${String(version)}`;
	}
	const current = parseVersion(version);
	if (current === undefined) {
		return `neo-pi cannot read pi's version (${String(version)}); it is verified on pi ${minText} to ${maxText}`;
	}
	if (compareVersions(current, min) >= 0 && compareVersions(current, max) <= 0) return undefined;
	return `neo-pi is verified on pi ${minText} to ${maxText}, and this is pi ${String(version)}; a patch may misbehave`;
}

type Version = readonly [number, number, number];

/** The numeric major.minor.patch of `raw`, ignoring a pre-release or build suffix. */
function parseVersion(raw: unknown): Version | undefined {
	if (typeof raw !== "string") return undefined;
	const match = /^(\d+)\.(\d+)\.(\d+)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/.exec(raw.trim());
	if (!match) return undefined;
	return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function compareVersions(a: Version, b: Version): number {
	for (let i = 0; i < 3; i++) {
		const diff = a[i] - b[i];
		if (diff !== 0) return diff;
	}
	return 0;
}
