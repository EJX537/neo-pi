/**
 * The layer and the timer behind live glyphs.
 *
 * The layer sits on `applyLineResets`, the last step before pi diffs a frame. It strips the
 * markers and records where each slot landed on screen. The timer outside pi's loop writes each
 * slot's new text straight to the terminal there. pi diffs against its own `previousScreen`, so
 * it never sees those writes. When pi redraws the row for its own reasons, the layer puts the
 * slot's current text in the line first, so pi never paints the stale text of a cached render.
 *
 * Fullscreen only: there the screen is fixed and the positions are exact, and `live()` marks no
 * text in regular mode. A slot that is cut (truncation, wrapping, or an overlay over one of its
 * markers) makes the timer re-render the owner every 250 ms instead.
 */

import { type Component, visibleWidth } from "@earendil-works/pi-tui";

import { record } from "../log/index.ts";
import { childLeafLines, childLinesOf } from "../patch/children.ts";
import { patch } from "../patch/patch.ts";
import { tuiApplyLineResets, tuiPrepareTextLine, type LineResetsInternals } from "../patch/targets.ts";
import { type Placed, state } from "./state.ts";

const OWNER = "neo-pi.live";
const PREFIX = "\x1b_pi-live";
/** Both markers carry the slot id, so a slot is still named when an overlay cuts away one of them. */
const START = "\x1b_pi-live;";
const END = "\x1b_pi-live-end;";
const MARKER = /\x1b_pi-live(-end)?;([^\x07]*)\x07/g;
const SGR = /\x1b\[[0-9;:]*m/g;
/** The fastest slot cadence (the 80 ms braille spinner). A tick skips slots whose text did not change. */
const TICK_MS = 80;
/** Fallback slots re-render everything per tick, so they tick at the old cell rate. */
const FALLBACK_TICK_MS = 250;

/** `text` without its SGR codes: what the terminal shows, and what the layer compares against. */
export const plain = (text: string) => text.replace(SGR, "");

/** `text` between the zero-width markers that name `id`'s slot. */
export function marked(id: string, text: string): string {
	return `${START}${id}\x07${text}${END}${id}\x07`;
}

/** The layer once installed, so a second call reuses it instead of replacing it. */
let layerDispose: (() => void) | undefined;
let stripOnPrepare: (() => void) | undefined;

/**
 * Installs the layer and returns its disposer, or undefined when pi no longer has the method it
 * patches. Call it once per pi process: later calls return the layer already installed.
 */
export function installLayer(): (() => void) | undefined {
	// pi writes some lines without `applyLineResets`: since pi-tui 1.11, the transcript it prints
	// while the external editor runs (`stopForExternalEditor`) goes through a fresh `TuiMainScreen`.
	stripOnPrepare ??= patch(tuiPrepareTextLine, {
		owner: OWNER,
		around(next, line) {
			return next(line.includes(PREFIX) ? line.replace(MARKER, "") : line);
		},
	});
	return (layerDispose ??= patch(tuiApplyLineResets, {
		owner: OWNER,
		around(next, lines) {
			// The layer outlives the animation: a line cached while it ran still holds markers when pi
			// paints again after `session_shutdown`.
			if (!state.installed) return next(strip(lines));
			if (!valid(this)) {
				if (!warned) record("warning", "live", "pi-tui renderer fields changed; live glyphs stay still until this is updated");
				warned = true;
				state.placed = [];
				state.fallback = new Set();
				stopTimer();
				return next(strip(lines));
			}
			// The exit transcript also runs through here once the alternate screen is gone (exit,
			// suspend, external editor). Forget positions, so a tick between a resume and pi's first
			// frame cannot write at the old rows.
			if (this.mode !== "fullscreen" || this.altScreenActive !== true) {
				state.placed = [];
				state.fallback = new Set();
				stopTimer();
				return next(strip(lines));
			}
			const placed: Placed[] = [];
			const seen = new Set<string>();
			const now = Date.now();
			for (let row = 0; row < lines.length; row++) {
				const line = lines[row];
				// Either marker alone counts: an overlay can cut away a slot's start but keep its end.
				if (!line.includes(PREFIX)) continue;
				for (const match of line.matchAll(MARKER)) seen.add(match[2]);
				const found = locate(line, row, now);
				placed.push(...found.placed);
				lines[row] = found.line.replace(MARKER, "");
			}
			// A slot whose cell left the transcript would hold its invalidate closure for good.
			if (state.slots.size > seen.size) evictChanged(this, seen);
			else unseen = "";
			for (const spot of placed) seen.delete(spot.id);
			state.renderer = this;
			state.placed = placed;
			state.shown = new Map(placed.map((spot) => [spot.id, spot.text]));
			// A marker with no slot left has no owner to re-render: its cached line stays as it was.
			state.fallback = new Set([...seen].filter((id) => state.slots.has(id)));
			schedule();
			return next(lines);
		},
	}));
}

/** The slots the last eviction check found off screen, as one key: the walk runs when they change. */
let unseen = "";

/**
 * Evict when the slots off screen are not the ones the last check found. A cell that leaves the
 * transcript takes its slot off screen, so it is caught on that frame. A slot that is only scrolled
 * away stays off screen frame after frame, and walking the whole transcript's rows for it each
 * frame would cost more than the frame itself.
 */
function evictChanged(renderer: LineResetsInternals, drawn: ReadonlySet<string>): void {
	const key = [...state.slots.keys()].filter((id) => !drawn.has(id)).join("\u0000");
	if (key === unseen) return;
	evict(renderer, drawn);
	unseen = [...state.slots.keys()].filter((id) => !drawn.has(id)).join("\u0000");
}

/** The slot ids pi's cached lines hold under a component, whether or not they are in view. */
function cachedIds(component: Component, into: Set<string>): Set<string> {
	const lines = childLinesOf(component);
	if (lines) {
		for (const part of childLeafLines(lines)) {
			for (const line of part) if (line.includes(PREFIX)) for (const match of line.matchAll(MARKER)) into.add(match[2]);
		}
	}
	const nested = component as { children?: readonly Component[]; child?: Component };
	const children = nested.children && nested.children.length > 0 ? nested.children : nested.child ? [nested.child] : [];
	for (const next of children) cachedIds(next, into);
	return into;
}

/**
 * Drop the slots the frame does not show and the components still hold in their cached lines: their
 * cells left the transcript. A slot that is only scrolled out of view stays, so it animates when it
 * comes back. The components come from the frame being drawn, not from the renderer's last layout,
 * which a forced redraw drops and which is one frame behind.
 */
function evict(renderer: LineResetsInternals, drawn: ReadonlySet<string>): void {
	const mounted = renderer as unknown as { layoutRoot?: Component; children?: readonly Component[] };
	const roots = mounted.layoutRoot ? [mounted.layoutRoot] : (mounted.children ?? []);
	if (roots.length === 0) return;
	const kept = new Set(drawn);
	for (const root of roots) cachedIds(root, kept);
	for (const id of [...state.slots.keys()]) {
		if (kept.has(id)) continue;
		state.slots.delete(id);
		state.rendered.delete(id);
		state.shown.delete(id);
		state.fallback.delete(id);
	}
}

/** `lines` without the live markers, mutated in place: what the terminal must always receive. */
function strip(lines: string[]): string[] {
	for (let row = 0; row < lines.length; row++) if (lines[row].includes(PREFIX)) lines[row] = lines[row].replace(MARKER, "");
	return lines;
}

/**
 * False when the renderer no longer looks like pi-tui 1.7.0. The layer then only strips the
 * markers, so nothing leaks to the terminal and every slot stays at its rendered text.
 * (It does not throw: pi-patch would drop it, and then nothing would strip the markers.)
 */
function valid(renderer: LineResetsInternals): boolean {
	return (
		typeof renderer.mode === "string" &&
		typeof renderer.stopped === "boolean" &&
		typeof renderer.terminal?.write === "function" &&
		typeof renderer.terminal.columns === "number" &&
		typeof renderer.terminal.rows === "number" &&
		typeof renderer.requestRender === "function" &&
		(renderer.mode !== "fullscreen" ||
			(typeof renderer.altScreenActive === "boolean" && typeof renderer.getSelectionBounds === "function" && "activeSearch" in renderer))
	);
}

let warned = false;

/**
 * Slots on one line whose markers both survived around the text they rendered, and the line
 * with each such slot's text brought up to `now`. A cached component's line still holds the
 * text of its last render. Without the update, every pi frame that redraws the row paints that
 * old text, and the next tick paints the new one: the slot flickers while pi renders often.
 * A slot whose width changed keeps its old text; the tick lays it out again.
 */
function locate(line: string, row: number, now: number): { placed: Placed[]; line: string } {
	const out: Placed[] = [];
	let result = "";
	let copied = 0;
	let open: { id: string; col: number; at: number; sgr: string } | undefined;
	for (const match of line.matchAll(MARKER)) {
		const at = match.index ?? 0;
		const id = match[2];
		if (match[1] === undefined) {
			const before = line.slice(0, at);
			open = { id, col: visibleWidth(before), at: at + match[0].length, sgr: (before.match(SGR) ?? []).join("") };
			continue;
		}
		if (open?.id !== id) continue;
		const text = plain(line.slice(open.at, at));
		if (text === state.rendered.get(open.id)) {
			const width = visibleWidth(text);
			const fresh = state.slots.get(open.id)?.text(now);
			let shown = text;
			if (fresh !== undefined && visibleWidth(fresh) === width) {
				result += `${line.slice(copied, open.at)}${fresh}`;
				copied = at;
				shown = plain(fresh);
			}
			out.push({ id: open.id, row, col: open.col, width, sgr: open.sgr, text: shown });
		}
		open = undefined;
	}
	return { placed: out, line: copied === 0 ? line : result + line.slice(copied) };
}

function schedule(): void {
	const active = state.placed.length > 0 || state.fallback.size > 0;
	if (active && !state.timer) {
		state.timer = setInterval(tick, TICK_MS);
		state.timer.unref?.();
	} else if (!active) {
		stopTimer();
	}
}

/** Stops the timer; the next frame with a slot on screen starts it again. */
export function stopTimer(): void {
	clearInterval(state.timer);
	state.timer = undefined;
}

function tick(): void {
	const renderer = state.renderer;
	if (!renderer || renderer.stopped) return stopTimer();
	const now = Date.now();

	if (state.fallback.size > 0 && now - state.lastFallback >= FALLBACK_TICK_MS) {
		state.lastFallback = now;
		for (const id of state.fallback) state.slots.get(id)?.invalidate();
		renderer.requestRender();
	}
	if (renderer.mode !== "fullscreen" || !renderer.altScreenActive) return;
	// A selection or search paints over rows; a write would erase it until pi redraws the row.
	if (renderer.getSelectionBounds?.() || renderer.activeSearch) return;

	let out = "";
	let relayout = false;
	const { columns, rows } = renderer.terminal;
	for (const spot of state.placed) {
		const slot = state.slots.get(spot.id);
		// Positions are from the last frame; after a resize they wait for pi's next one.
		if (!slot || spot.row >= rows || spot.col + spot.width > columns) continue;
		const text = slot.text(now);
		if (plain(text) === state.shown.get(spot.id)) continue;
		if (visibleWidth(text) !== spot.width) {
			slot.invalidate();
			relayout = true;
			continue;
		}
		state.shown.set(spot.id, plain(text));
		out += `\x1b[${spot.row + 1};${spot.col + 1}H\x1b[0m${spot.sgr}${text}`;
	}
	// Save and restore the cursor around the writes, as one synchronized update.
	if (out) renderer.terminal.write(`\x1b[?2026h\x1b7${out}\x1b[0m\x1b8\x1b[?2026l`);
	if (relayout) renderer.requestRender();
}
