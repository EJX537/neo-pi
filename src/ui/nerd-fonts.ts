/**
 * Whether to draw Nerd Font icons, shared by every extension that draws them.
 * `PI_NERD_FONTS=0` (or `POWERLINE_NERD_FONTS=0`) swaps in plain Unicode for a font without them.
 *
 * Icons are drawn one cell wide with one space after them. That assumes the terminal draws them
 * from a monospaced symbols font, such as `Symbols Nerd Font Mono` set as a fallback font.
 */

const setting = (process.env.PI_NERD_FONTS ?? process.env.POWERLINE_NERD_FONTS)?.toLowerCase();

export const NERD_FONTS = setting !== "0" && setting !== "false";
