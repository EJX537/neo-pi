/**
 * Animation state machines and constants for the framed editor.
 *
 * Two independent effects drive the frame:
 *   - typing intensity: fast attack while characters arrive, exponential
 *     release once the keyboard goes quiet
 *   - decay pulses: one-shot flashes (submit, metrics update) that fade out
 *
 * Both are plain numeric state; the editor owns the timers that advance them.
 */

/** Words-per-minute at which the frame reaches pure white. */
export const TYPING_WHITE_WPM = 300;
/** Sliding window used to estimate typing speed. */
export const TYPING_WINDOW_MS = 1000;
/** Maximum characters counted per change event, so a paste cannot flash white. */
export const TYPING_DELTA_CAP = 4;
/** Portion of the remaining distance covered per frame while typing. */
export const TYPING_ATTACK = 0.2;
/** Multiplier applied per frame once typing stops. */
export const TYPING_RELEASE = 0.8;
/** Grace period after the last keystroke before the release kicks in. */
export const TYPING_IDLE_MS = 150;
/** Headroom above 1 so the flicker cannot dip below white at full speed. */
export const TYPING_MAX = 1.2;
/**
 * Frame interval for the typing and pulse animations, matching pi's own spinner. In fullscreen a
 * tick re-renders only the editor (`requestRepaint`); elsewhere it re-renders the whole screen.
 */
export const ANIM_FRAME_MS = 80;
/**
 * Frame interval for the equalizer line. On a 6MB session a full frame measured ~2.2ms and an
 * editor-only frame ~1.25ms (idle model), so 25fps costs about 3% of a core.
 */
export const THINKING_FRAME_MS = 40;
/** Frame interval for pulse decay. */
export const PULSE_FRAME_MS = ANIM_FRAME_MS;
/** Multiplier per frame for one-shot pulses: 0.95 per 16ms, so a pulse still fades in ~1.5s. */
export const PULSE_RELEASE = 0.95 ** (PULSE_FRAME_MS / 16);

/** Estimates typing intensity in 0..TYPING_MAX from text-length deltas. */
export class TypingIntensity {
	private events: Array<{ at: number; chars: number }> = [];
	private value = 0;
	private lastKeyAt = 0;

	/** Record a text change of `delta` characters. */
	push(delta: number, now: number): void {
		if (delta === 0) return;
		this.events.push({ at: now, chars: Math.min(Math.abs(delta), TYPING_DELTA_CAP) });
		this.lastKeyAt = now;
	}

	/** Advance the envelope one frame and return the current intensity. */
	tick(now: number): number {
		this.events = this.events.filter((event) => now - event.at < TYPING_WINDOW_MS);
		const chars = this.events.reduce((sum, event) => sum + event.chars, 0);
		// 1 word == 5 characters, scaled from the sampling window to a minute.
		const wpm = (chars / 5) * (60_000 / TYPING_WINDOW_MS);
		const target = Math.max(0, Math.min(TYPING_MAX, wpm / TYPING_WHITE_WPM));

		if (now - this.lastKeyAt > TYPING_IDLE_MS) {
			this.value *= TYPING_RELEASE;
		} else {
			this.value += (target - this.value) * TYPING_ATTACK;
		}
		if (this.value < 0.01) this.value = 0;
		return this.value;
	}

	/** True while there is anything left to animate. */
	get active(): boolean {
		return this.value > 0 || this.events.length > 0;
	}

	/** Intensity with a speed-proportional shimmer, clamped to 0..1. */
	shimmer(now: number): number {
		if (this.value <= 0.001) return 0;
		return Math.max(0, Math.min(1, this.value + Math.sin(now / 70) * 0.12 * this.value));
	}
}

/** A one-shot flash that decays toward zero on its own timer. */
export class DecayPulse {
	private value = 0;
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(private readonly onFrame: () => void) {}

	get intensity(): number {
		return this.value;
	}

	/** Trigger (or re-trigger) the flash. */
	trigger(): void {
		this.value = 1;
		if (this.timer) return;
		this.timer = setInterval(() => {
			this.value *= PULSE_RELEASE;
			if (this.value < 0.01) {
				this.value = 0;
				this.stop();
			}
			this.onFrame();
		}, PULSE_FRAME_MS);
		this.timer.unref?.();
	}

	stop(): void {
		if (!this.timer) return;
		clearInterval(this.timer);
		this.timer = undefined;
	}
}

/** A self-stopping repeating animation timer. */
export class FrameTimer {
	private timer: ReturnType<typeof setInterval> | undefined;

	constructor(
		private readonly intervalMs: number,
		private readonly onFrame: () => void,
	) {}

	get running(): boolean {
		return this.timer !== undefined;
	}

	start(): void {
		if (this.timer) return;
		this.timer = setInterval(this.onFrame, this.intervalMs);
		this.timer.unref?.();
	}

	stop(): void {
		if (!this.timer) return;
		clearInterval(this.timer);
		this.timer = undefined;
	}
}

/** Status words shown while the model is thinking (no tool running). */
export const THINKING_WORDS = [
	"thinking hard",
	"pondering",
	"cranking neurons",
	"cooking up an answer",
	"crunching numbers",
	"shuffling tokens",
	"consulting the vibes",
];

/** Status word shown while a tool is executing. */
export function toolWord(toolName: string): string {
	return `running ${toolName}`;
}

const BARS = [..."▁▂▃▄▅▆▇█"];

/** One bar of the equalizer: a glyph plus its normalised height in 0..1. */
export interface EqualizerBar {
	glyph: string;
	/** 0 = lowest bar, 1 = tallest. The caller maps this onto theme colours. */
	level: number;
}

/**
 * A five-bar VU meter driven by phase-shifted sinusoids.
 *
 * Only geometry is produced here — no colour — so the caller can paint the bars
 * by interpolating between two theme roles.
 */
export function equalizerBars(elapsedMs: number): EqualizerBar[] {
	const out: EqualizerBar[] = [];
	for (let i = 0; i < 5; i++) {
		const phase = (Math.sin(elapsedMs / 120 + i * 0.9) + 1) / 2;
		const index = Math.round(phase * (BARS.length - 1));
		out.push({ glyph: BARS[index], level: index / (BARS.length - 1) });
	}
	return out;
}

/** A 0..1 breathing envelope for the status word, independent of the bars. */
export function breathe(elapsedMs: number): number {
	return (Math.sin(elapsedMs / 120) + 1) / 2;
}
