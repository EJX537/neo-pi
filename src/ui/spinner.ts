/**
 * The spinner every live cell shows: the classic braille "dots" spinner (ora, cli-spinners),
 * turning clockwise. Each frame is one column wide, so it can sit in a `live` slot.
 */

export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const SPINNER_FRAME_MS = 80;

/** The frame to show at `now`. */
export function spinnerFrame(now = Date.now()): string {
	return SPINNER[Math.floor(now / SPINNER_FRAME_MS) % SPINNER.length];
}
