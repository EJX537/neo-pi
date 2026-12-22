/**
 * A `Container`'s private record of its last render. pi-tui up to 1.10 keeps each direct child's
 * rows in `parts` and the joined output in `lines`; 1.11 keeps one entry per child (`lines`, or a
 * nested plain container's own record) and joins on demand. Both shapes are read through these
 * helpers.
 */

import type { Component } from "@earendil-works/pi-tui";

export type ChildLinesEntry =
	| { kind: "lines"; lines: readonly string[] }
	| { kind: "nested"; childLines: ChildLinesRecord };

export interface ChildLinesRecord {
	width: number;
	children: readonly Component[];
	height?: number;
	entries?: readonly ChildLinesEntry[];
	joinLines?: () => readonly string[];
	parts?: readonly (readonly string[])[];
	lines?: readonly string[];
}

export function childLinesOf(component: Component): ChildLinesRecord | undefined {
	return (component as { childLines?: ChildLinesRecord }).childLines;
}

/** The rows each direct child drew, in child order. */
export function childParts(record: ChildLinesRecord): readonly (readonly string[])[] {
	if (record.parts !== undefined) return record.parts;
	return (record.entries ?? []).map((entry) => (entry.kind === "lines" ? entry.lines : childOutput(entry.childLines)));
}

/** The record's children's rows joined in order, as the container draws them. */
export function childOutput(record: ChildLinesRecord): readonly string[] {
	if (record.lines !== undefined) return record.lines;
	return record.joinLines?.() ?? [];
}

/** Number of rows the record holds. */
export function childHeight(record: ChildLinesRecord): number {
	if (record.height !== undefined) return record.height;
	return childOutput(record).length;
}

/**
 * Every leaf child's rows under the record, without joining nested containers on the way: for
 * walks that scan cached lines for markers and recurse into the children themselves.
 */
export function* childLeafLines(record: ChildLinesRecord): Generator<readonly string[]> {
	if (record.parts !== undefined) {
		yield* record.parts;
		return;
	}
	yield* nestedLeafLines(record.entries ?? []);
}

function* nestedLeafLines(entries: readonly ChildLinesEntry[]): Generator<readonly string[]> {
	for (const entry of entries) {
		if (entry.kind === "lines") yield entry.lines;
		else yield* nestedLeafLines(entry.childLines.entries ?? []);
	}
}
