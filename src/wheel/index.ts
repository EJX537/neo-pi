/**
 * Velocity-based wheel acceleration for the fullscreen TUI on macOS: a basic TUI improvement.
 *
 * pi-tui's WheelScrollAccelerator turns acceleration off for local macOS sessions
 * (`accelerate === false`). It assumes the OS has already accelerated the input, so every
 * event moves exactly one line. In Ghostty and similar terminals that makes long
 * transcripts painfully slow to scroll.
 *
 * The class isn't exported, so neo-pi reaches the live instance through the
 * captured TUI and replaces `next()` on its prototype (pi-patch target `wheelScrollNext`). That covers every
 * accelerator in the process, including ones created after a fullscreen toggle. Explicit
 * numeric `fullscreenWheelScrollLines` settings are still honoured unchanged, and a terminal
 * that reports one event per notch (`accelerate === true`) keeps pi's own curve.
 *
 * It also keeps a sideways scroll from reading as a click. pi-tui's wheel parser takes only the
 * vertical codes 64 and 65. The SGR mouse parser then reads a horizontal code (66, 67) or an
 * extended button (128 and up) by its low bits, so a trackpad's sideways drift arrives as a
 * right or left press and opens the cell menu. `dropWheelPresses` hands those to pi as no event.
 */

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import type { TUI } from "@earendil-works/pi-tui";
import { onRendererStart } from "../host/renderer.ts";
import { patch } from "../patch/patch.ts";
import { sgrMouseParse, type WheelScrollInternals, wheelScrollNext } from "../patch/targets.ts";
import { captureTui } from "../patch/tui.ts";

/**
 * One event per line, already OS-accelerated (local macOS). Slow scrolling stays at 1 line per
 * event (<= ~33 events/s), eases in through moderate speeds, and fast flicks reach 5 lines per
 * event at 125 events/s.
 */
const OS_ACCELERATED_CURVE = { slowGapMs: 30, fastGapMs: 8, maxLines: 5, exponent: 1.5 };

// Same constants as pi-tui.
const BURST_GAP_MS = 5;
const GESTURE_GAP_MS = 200;

/** Lines per event at the average `gap` between them: 1 at `slowGapMs`, `maxLines` at `fastGapMs`. */
function linesForGap(gap: number): number {
	const { slowGapMs, fastGapMs, maxLines, exponent } = OS_ACCELERATED_CURVE;
	const slowRate = 1 / slowGapMs;
	const fastRate = 1 / fastGapMs;
	const t = Math.min(1, Math.max(0, (1 / gap - slowRate) / (fastRate - slowRate)));
	return 1 + t ** exponent * (maxLines - 1);
}

/** The OS-accelerated curve, with pi's burst and gesture handling kept around it. */
function acceleratedNext(this: WheelScrollInternals, direction: number, now: number): number {
	if (this.lines !== "auto") return Number.isFinite(this.lines) ? Math.max(1, Math.floor(this.lines)) : 1;
	const gap = now - this.lastTime;
	const sameGesture = direction === this.lastDirection && gap <= GESTURE_GAP_MS;
	this.lastTime = now;
	this.lastDirection = direction;
	if (!sameGesture) {
		this.averageGap = undefined;
		this.carry = 0;
		return 1;
	}
	if (gap < BURST_GAP_MS) return 1;
	this.averageGap = this.averageGap === undefined ? gap : (this.averageGap + gap) / 2;
	const lines = linesForGap(this.averageGap) + this.carry;
	const whole = Math.floor(lines);
	this.carry = lines - whole;
	return whole;
}

/** Bits of an SGR button code that mark a wheel event (64) or buttons 8 to 11 (128). */
const NOT_A_PRESS = 64 | 128;

/**
 * Make pi-tui's SGR mouse parser return nothing for the wheel codes its wheel parser left: pi
 * then consumes the sequence as an unknown mouse event. Patched on the prototype, at load.
 */
function dropWheelPresses(): void {
	patch(sgrMouseParse, {
		owner: "neo-pi.wheel",
		around(next, data) {
			const event = next.call(this, data);
			return event && (event.button & NOT_A_PRESS) !== 0 ? undefined : event;
		},
	});
}

/**
 * Install the wheel curve on every session start in the TUI, and on every fullscreen renderer pi
 * starts. Call it at load: it registers both listeners itself.
 *
 * The second listener is for a session that starts in regular mode, where pi's renderer is a
 * `TuiMainScreen` with no accelerator to patch: `/settings` then builds a fullscreen renderer,
 * and without it that renderer keeps pi's own curve. Patching the accelerator's prototype covers
 * every accelerator pi creates afterwards, so installing once is enough.
 */
export function installWheel(pi: ExtensionAPI): void {
	dropWheelPresses();
	const install = (tui: TUI) => {
		patch(wheelScrollNext(tui), {
			owner: "neo-pi.wheel",
			around(next, direction, now) {
				return this.accelerate ? next.call(this, direction, now) : acceleratedNext.call(this, direction, now);
			},
		});
	};
	pi.on("session_start", async (_event, ctx) => {
		if (ctx.mode !== "tui") return;
		const tui = captureTui(ctx.ui);
		if (tui) install(tui);
	});
	onRendererStart(install);
}
