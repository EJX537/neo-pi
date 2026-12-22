/**
 * FramedEditor — a CustomEditor that draws its own rounded frame with session
 * metrics baked into the top and bottom borders, a π prompt glyph, and a set of
 * subtle animations driven by typing speed and agent activity.
 *
 *   ┌ thinking line (only while the agent works)
 *   ╭─ π · sonnet-4-5 · 󰧑 xhigh · pi · main *2 ──── 12.3%/200K · ~15 tok ─╮
 *   │  your prompt text                                                       │
 *   ╰──────────────────────────────── $0.012 · out 1.20K · hit 18.4K · in 412 ─╯
 *
 * The git branch and the statuses other extensions publish with
 * `ctx.ui.setStatus()` come from pi's footer data: the branch sits on the top
 * border, the statuses on the bottom border.
 *
 * The row content comes from the inherited layout so paste markers, grapheme
 * clusters and word wrapping behave exactly like the stock editor. The viewport
 * (scrolling for tall inputs) mirrors the stock editor as well, since we bypass
 * `super.render()` entirely.
 *
 * Every colour is read from the active theme (accent, text, dim, thinking*,
 * success/warning/error, syntax*), including the animation targets, so the frame
 * follows a `/theme` change with no hardcoded palette anywhere.
 */

import {
	type ContextUsage,
	CustomEditor,
	type ExtensionContext,
	type KeybindingsManager,
	type ReadonlyFooterDataProvider,
	type SessionEntry,
	type Theme,
	type ThemeColor,
} from "@earendil-works/pi-coding-agent";
import { CURSOR_MARKER, renderFakeCursor, truncateToWidth, visibleWidth, type EditorTheme, type TUI } from "@earendil-works/pi-tui";

import { neo } from "neo-pi";

import {
	ANIM_FRAME_MS,
	breathe,
	DecayPulse,
	equalizerBars,
	FrameTimer,
	THINKING_FRAME_MS,
	THINKING_WORDS,
	toolWord,
	TypingIntensity,
} from "./animation";
import { segmentRegistry, setFrameMounted, type Slot } from "./api";
import { frameLine, frameRow, fitSegments } from "./border";
import { cyclePalette, FG_RESET, towardColor } from "./colors";
import { dirtyCounts, isDirty } from "./git";
import { icons, withIcon } from "./icons";
import {
	estimateTokens,
	formatDuration,
	formatTokens,
	formatTokensShort,
	lastTurnTotals,
	sessionShape,
	sessionTotals,
	type UsageTotals,
} from "./metrics";

/**
 * Thinking levels painted by cycling theme colours instead of the flat
 * `thinking*` role. Empty by default: the theme already ships a colour per level
 * (mocha maps xhigh → mauve), and honouring it keeps the frame on palette. Add
 * e.g. "xhigh" here for a multi-colour label built from THINKING_CYCLE_ROLES.
 */
const CYCLED_THINKING_LEVELS = new Set<string>();

/** Theme roles cycled for levels listed in CYCLED_THINKING_LEVELS. */
const THINKING_CYCLE_ROLES: ThemeColor[] = [
	"accent",
	"mdLink",
	"success",
	"warning",
	"error",
	"syntaxType",
	"mdHeading",
];

/** Horizontal padding between the frame and the text. */
const PADDING_X = 1;

/** Fraction of terminal height the input may occupy before it scrolls. */
const VIEWPORT_RATIO = 0.3;
const VIEWPORT_MIN_LINES = 3;

/** Aggregated session metrics and context usage are reused for this long across animation frames. */
const METRICS_TTL_MS = 400;

const THINKING_ROLE: Record<string, ThemeColor> = {
	off: "thinkingOff",
	minimal: "thinkingMinimal",
	low: "thinkingLow",
	medium: "thinkingMedium",
	high: "thinkingHigh",
	xhigh: "thinkingXhigh",
	max: "thinkingMax",
};

/** One line produced by the inherited layout engine. */
interface LayoutLine {
	text: string;
	hasCursor: boolean;
	cursorPos?: number;
}

/** One visual row of pi-tui 1.11's editor layout. */
interface VisualRow {
	logicalLine: number;
	startCol: number;
	length: number;
	text: string;
}

interface VisualLayout {
	rows: readonly VisualRow[];
}

/**
 * Members of the base Editor that are `private` for TypeScript but are ordinary
 * runtime properties. Reaching them is what makes a from-scratch render possible.
 */
interface EditorInternals {
	tui: TUI;
	lastWidth: number;
	scrollOffset: number;
	state?: { cursorLine: number; cursorCol: number };
	/** pi-tui ≤1.10. */
	layoutText?(contentWidth: number): LayoutLine[];
	/** pi-tui 1.11. */
	getVisualLayout?(width: number): VisualLayout;
	layoutRows?(layout: VisualLayout, start: number, end: number, cursorRow: number): LayoutLine[];
	findCurrentVisualLine?(layout: VisualLayout): number;
	segment(text: string, mode: "grapheme" | "word"): Iterable<{ segment: string }>;
	autocompleteState: unknown;
	autocompleteList?: { render(width: number): string[] };
}

/**
 * Statuses arrive as free text, and pi's own footer flattens them to one line
 * before display. A border row must never receive a newline or a tab.
 */
function sanitizeStatusText(text: string): string {
	return text.replace(/[\r\n\t]/g, " ").replace(/ +/g, " ").trim();
}

/**
 * Theme roles for the context meter and the draft estimate, so `/1.0M` and
 * `~15 tok` read as numbers and units instead of fading into the border. Every
 * character carries its own colour; nothing falls back to the terminal default.
 */
const METER_ROLES = {
	symbol: "syntaxOperator",
	number: "syntaxNumber",
	unit: "mdListBullet",
} as const satisfies Record<string, ThemeColor>;

export interface FramedEditorDeps {
	ctx: ExtensionContext;
	/** Thinking level, cached by the extension's event handlers. */
	getThinkingLevel: () => string;
	/** Name of the tool currently executing, if any. */
	getActiveTool: () => string | undefined;
	/** pi's footer data: the git branch and the statuses other extensions publish. */
	getFooterData: () => ReadonlyFooterDataProvider | undefined;
}

interface MetricsSnapshot {
	at: number;
	turns: number;
	elapsedSeconds: number;
	totals: UsageTotals;
	lastTurn?: UsageTotals;
	lastTurnSeconds?: number;
}

export class FramedEditor extends CustomEditor {
	private readonly deps: FramedEditorDeps;
	private readonly internals: EditorInternals;

	private readonly typing = new TypingIntensity();
	private readonly typingTimer: FrameTimer;
	private readonly thinkingTimer: FrameTimer;
	private readonly submitPulse: DecayPulse;
	private readonly metricsPulse: DecayPulse;

	private lastText = "";
	private thinkingSince = 0;
	private wasThinking = false;
	private wasTyping = false;

	private metrics?: MetricsSnapshot;
	private metricsSignature = "";
	/** `getContextUsage()` walks the session branch, so it is sampled at most once per TTL. */
	private contextUsage?: { at: number; usage: ContextUsage | undefined };

	private readonly repaintSegments = () => this.requestRender();

	constructor(tui: TUI, theme: EditorTheme, keybindings: KeybindingsManager, deps: FramedEditorDeps) {
		super(tui, theme, keybindings, { paddingX: PADDING_X });
		this.deps = deps;
		this.internals = this as unknown as EditorInternals;
		setFrameMounted(this.repaintSegments);

		// Animation ticks change only the editor's output, so they skip re-rendering the transcript.
		const tick = () => {
			try {
				neo.ui.requestRepaint(this.internals.tui, this);
			} catch {
				/* editor is detached */
			}
		};
		this.typingTimer = new FrameTimer(ANIM_FRAME_MS, tick);
		this.thinkingTimer = new FrameTimer(THINKING_FRAME_MS, tick);
		this.submitPulse = new DecayPulse(tick);
		this.metricsPulse = new DecayPulse(tick);
	}

	/** Ask the TUI for a repaint; safe to call when detached. */
	requestRender(): void {
		try {
			this.internals.tui.requestRender();
		} catch {
			/* editor is detached */
		}
	}

	/** Stop every timer. Called when the extension tears the editor down. */
	dispose(): void {
		setFrameMounted(undefined, this.repaintSegments);
		this.typingTimer.stop();
		this.thinkingTimer.stop();
		this.submitPulse.stop();
		this.metricsPulse.stop();
	}

	// ── metrics ────────────────────────────────────────────

	private snapshotMetrics(now: number): MetricsSnapshot {
		if (this.metrics && now - this.metrics.at < METRICS_TTL_MS) return this.metrics;

		let entries: readonly SessionEntry[] = [];
		try {
			entries = this.deps.ctx.sessionManager.getEntries();
		} catch {
			/* session not ready */
		}

		const shape = sessionShape(entries);
		const totals = sessionTotals(entries);
		const lastTurn = lastTurnTotals(entries);
		const lastTurnSeconds =
			shape.lastPromptAt !== undefined && shape.lastReplyAt !== undefined && shape.lastReplyAt > shape.lastPromptAt
				? Math.round((shape.lastReplyAt - shape.lastPromptAt) / 1000)
				: undefined;

		const snapshot: MetricsSnapshot = {
			at: now,
			turns: shape.turns,
			elapsedSeconds: shape.startedAt ? Math.round((now - shape.startedAt) / 1000) : 0,
			totals,
			...(lastTurn ? { lastTurn } : {}),
			...(lastTurnSeconds !== undefined ? { lastTurnSeconds } : {}),
		};

		// Flash the metrics when the numbers actually move.
		const signature = `${snapshot.turns}|${totals.cost.toFixed(6)}|${totals.output}`;
		if (this.metricsSignature !== "" && signature !== this.metricsSignature && totals.output > 0) {
			this.metricsPulse.trigger();
		}
		this.metricsSignature = signature;

		this.metrics = snapshot;
		return snapshot;
	}

	// ── animation bookkeeping ──────────────────────────────

	private trackTyping(now: number): void {
		const text = this.getText();
		if (text !== this.lastText) {
			// A non-empty → empty transition means the prompt was submitted or cleared.
			if (this.lastText !== "" && text === "") this.submitPulse.trigger();
			this.typing.push(text.length - this.lastText.length, now);
			this.lastText = text;
		}

		this.typing.tick(now);
		const active = this.typing.active;
		if (active && !this.wasTyping) {
			this.typingTimer.start();
		} else if (!active && this.wasTyping) {
			this.typingTimer.stop();
			this.requestRender();
		}
		this.wasTyping = active;
	}

	private trackThinking(now: number, thinking: boolean): void {
		if (thinking && !this.wasThinking) {
			this.thinkingSince = now;
			this.thinkingTimer.start();
		} else if (!thinking && this.wasThinking) {
			this.thinkingTimer.stop();
			this.requestRender();
		}
		this.wasThinking = thinking;
	}

	// ── segment builders ───────────────────────────────────

	private modelSegment(theme: Theme, pulse: (ansi: string, text: string) => string): string | undefined {
		const model = this.deps.ctx.model;
		if (!model) return undefined;
		let name = model.name || model.id || "no-model";
		if (name.startsWith("Claude ")) name = name.slice(7);
		return pulse(theme.getFgAnsi("syntaxType"), withIcon(icons.model, name));
	}

	private thinkingSegment(theme: Theme): string {
		const level = this.deps.getThinkingLevel();
		const text = withIcon(icons.thinking, level);
		if (CYCLED_THINKING_LEVELS.has(level)) {
			return cyclePalette(
				text,
				THINKING_CYCLE_ROLES.map((role) => theme.getFgAnsi(role)),
			);
		}
		return theme.fg(THINKING_ROLE[level] ?? "dim", text);
	}

	private pathSegment(theme: Theme): string | undefined {
		const cwd = this.deps.ctx.cwd;
		if (!cwd) return undefined;
		const base = cwd.split("/").filter(Boolean).pop() ?? cwd;
		return theme.fg("mdLink", withIcon(icons.folder, base));
	}

	/** Branch from pi's footer data; only the dirty counts still need git. */
	private branchSegment(theme: Theme): string | undefined {
		const branch = this.deps.getFooterData()?.getGitBranch();
		if (!branch) return undefined;

		const counts = dirtyCounts(this.deps.ctx.cwd, () => this.requestRender());
		const parts = [theme.fg(isDirty(counts) ? "warning" : "success", withIcon(icons.branch, branch))];
		if (counts.staged > 0) parts.push(theme.fg("success", `+${counts.staged}`));
		if (counts.unstaged > 0) parts.push(theme.fg("warning", `*${counts.unstaged}`));
		if (counts.untracked > 0) parts.push(theme.fg("dim", `?${counts.untracked}`));
		return parts.join(" ");
	}

	/**
	 * The frame's own segments for a slot (order 0, in their given order) merged with those other
	 * extensions registered (api.ts), sorted by order. A segment that throws is skipped.
	 */
	private slotSegments(slot: Slot, own: string[], theme: Theme): string[] {
		const extra: { order: number; text: string }[] = [];
		for (const segment of segmentRegistry().segments.values()) {
			if (segment.slot !== slot) continue;
			let text: string | undefined;
			try {
				text = segment.render(theme);
			} catch {
				continue;
			}
			if (text === undefined) continue;
			const line = sanitizeStatusText(text);
			if (line !== "") extra.push({ order: segment.order, text: line });
		}
		if (extra.length === 0) return own;
		return [...own.map((text) => ({ order: 0, text })), ...extra].sort((a, b) => a.order - b.order).map((s) => s.text);
	}

	/** One segment per status, sorted by key so the border keeps a stable order. */
	private statusSegments(theme: Theme): string[] {
		const statuses = this.deps.getFooterData()?.getExtensionStatuses();
		if (!statuses || statuses.size === 0) return [];

		const segments: string[] = [];
		for (const [, text] of [...statuses.entries()].sort(([a], [b]) => a.localeCompare(b))) {
			const line = sanitizeStatusText(text);
			if (line !== "") segments.push(theme.fg("muted", line));
		}
		return segments;
	}

	private contextSegment(theme: Theme, now: number): string | undefined {
		if (!this.contextUsage || now - this.contextUsage.at >= METRICS_TTL_MS) {
			let usage: ContextUsage | undefined;
			try {
				usage = this.deps.ctx.getContextUsage();
			} catch {
				/* session not ready */
			}
			this.contextUsage = { at: now, usage };
		}
		const usage = this.contextUsage.usage;
		if (!usage || usage.contextWindow <= 0) return undefined;

		const percent =
			usage.percent ?? (usage.tokens !== null ? (usage.tokens / usage.contextWindow) * 100 : undefined);
		if (percent === undefined) return undefined;

		const role: ThemeColor = percent > 90 ? "error" : percent > 70 ? "warning" : "success";
		const meter = `${theme.fg(role, `${percent.toFixed(1)}%`)}${theme.fg(METER_ROLES.symbol, "/")}${theme.fg(METER_ROLES.number, formatTokensShort(usage.contextWindow))}`;
		return icons.context ? `${theme.fg(METER_ROLES.symbol, icons.context)}${theme.fg("dim", " ")}${meter}` : meter;
	}

	private draftSegment(theme: Theme): string | undefined {
		const tokens = estimateTokens(this.getText());
		if (tokens === 0) return undefined;
		return [
			theme.fg(METER_ROLES.symbol, "~"),
			theme.fg(METER_ROLES.number, formatTokensShort(tokens)),
			theme.fg("dim", " "),
			theme.fg(METER_ROLES.unit, "tok"),
		].join("");
	}

	private lastTurnSegments(
		metrics: MetricsSnapshot,
		theme: Theme,
		pulse: (ansi: string, text: string) => string,
	): string[] {
		const turn = metrics.lastTurn;
		if (!turn) return [];

		const parts: string[] = [];
		if (turn.cost > 0) parts.push(pulse(theme.getFgAnsi("warning"), `${icons.cost}${turn.cost.toFixed(3)}`));
		if (turn.output > 0) {
			parts.push(pulse(theme.getFgAnsi("syntaxNumber"), withIcon(icons.tokens, formatTokens(turn.output))));
		}
		if (turn.cacheRead > 0) {
			parts.push(pulse(theme.getFgAnsi("success"), withIcon(icons.cacheHit, formatTokens(turn.cacheRead))));
		}
		if (turn.input > 0) {
			parts.push(pulse(theme.getFgAnsi("error"), withIcon(icons.cacheMiss, formatTokens(turn.input))));
		}
		if (metrics.lastTurnSeconds !== undefined && metrics.lastTurnSeconds > 0) {
			parts.push(theme.fg("dim", formatDuration(metrics.lastTurnSeconds)));
		}
		return parts;
	}

	// ── render ─────────────────────────────────────────────

	render(width: number): string[] {
		if (width < 4) return [];

		const now = Date.now();
		const theme = this.deps.ctx.ui.theme;
		const accentAnsi = theme.getFgAnsi("accent");
		// Highlights brighten toward the theme's own text colour rather than pure
		// white, so a fast-typing flash stays inside the palette.
		const highlightAnsi = theme.getFgAnsi("text");
		const separator = theme.fg("dim", " · ");

		const thinking = (() => {
			try {
				return !this.deps.ctx.isIdle();
			} catch {
				return false;
			}
		})();

		this.trackTyping(now);
		this.trackThinking(now, thinking);
		const metrics = this.snapshotMetrics(now);

		// Frame colour: typing speed and the submit flash both brighten it.
		const frameHeat = Math.max(this.typing.shimmer(now), this.submitPulse.intensity);
		const paint = (text: string) =>
			frameHeat > 0.001 ? towardColor(accentAnsi, highlightAnsi, frameHeat, text) : theme.fg("accent", text);

		// Metric text pulse.
		const pulseIntensity = this.metricsPulse.intensity;
		const pulse = (ansi: string, text: string) =>
			pulseIntensity > 0.001
				? towardColor(ansi, highlightAnsi, pulseIntensity, text)
				: `${ansi}${text}${FG_RESET}`;

		const innerWidth = width - 2;
		// Drop the inner padding entirely on very narrow terminals so a row can
		// never end up wider than the frame.
		const padding = innerWidth >= 4 ? PADDING_X : 0;
		const contentWidth = Math.max(1, innerWidth - padding * 2);
		// Reserve one column so an end-of-line cursor never pushes past the frame.
		const layoutWidth = Math.max(1, contentWidth - 1);
		this.internals.lastWidth = layoutWidth;

		const { visible, hiddenBelow } = this.layoutViewport(layoutWidth);

		const out: string[] = [];

		// ── activity line ──
		if (thinking) {
			out.push(this.renderThinkingLine(width, now, theme));
			out.push("");
		}

		// ── top border ──
		const leftSegments = this.slotSegments(
			"top-left",
			[
				theme.fg("accent", "π"),
				this.modelSegment(theme, pulse),
				this.thinkingSegment(theme),
				this.pathSegment(theme),
				this.branchSegment(theme),
			].filter((segment): segment is string => segment !== undefined),
			theme,
		);

		// Both labels drop whole segments when space runs out, most important first.
		const rightSegments: string[] = [];
		const scrolledAbove = this.internals.scrollOffset;
		if (scrolledAbove > 0) rightSegments.push(theme.fg("dim", `↑${scrolledAbove}`));
		for (const segment of [this.contextSegment(theme, now), this.draftSegment(theme)]) {
			if (segment !== undefined) rightSegments.push(segment);
		}

		const topRight = fitSegments(this.slotSegments("top-right", rightSegments, theme), separator, Math.floor(width * 0.55));
		const topLeft = fitSegments(leftSegments, separator, width - 4 - visibleWidth(topRight) - 1);

		out.push(frameLine({ left: topLeft, right: topRight, width, paint, top: true }));

		// ── text rows ──
		for (const line of visible) {
			out.push(frameRow(...this.renderRow(line, contentWidth), innerWidth, padding, paint));
		}

		// ── autocomplete rows, inside the frame ──
		if (this.internals.autocompleteState && this.internals.autocompleteList) {
			for (const raw of this.internals.autocompleteList.render(contentWidth)) {
				const clipped = visibleWidth(raw) > contentWidth ? truncateToWidth(raw, contentWidth) : raw;
				out.push(frameRow(clipped, visibleWidth(clipped), innerWidth, padding, paint));
			}
		}

		// ── bottom border ──
		// The statuses other extensions publish have no row of their own, so they
		// share this border: scroll indicator first, then one segment per status.
		const bottomLeftSegments: string[] = [];
		if (hiddenBelow > 0) bottomLeftSegments.push(theme.fg("dim", `↓${hiddenBelow}`));
		bottomLeftSegments.push(...this.statusSegments(theme));

		const bottomLeft = fitSegments(this.slotSegments("bottom-left", bottomLeftSegments, theme), separator, Math.floor(width * 0.55));
		const bottomRight = fitSegments(
			this.slotSegments("bottom-right", this.lastTurnSegments(metrics, theme, pulse), theme),
			separator,
			width - 4 - visibleWidth(bottomLeft) - 1,
		);

		out.push(frameLine({ left: bottomLeft, right: bottomRight, width, paint, top: false }));

		return out;
	}

	/** The visible rows and how many lie below them, scrolling to keep the cursor in view. */
	private layoutViewport(layoutWidth: number): { visible: LayoutLine[]; hiddenBelow: number } {
		let rows = VIEWPORT_MIN_LINES;
		try {
			rows = Math.max(VIEWPORT_MIN_LINES, Math.floor(this.internals.tui.terminal.rows * VIEWPORT_RATIO));
		} catch {
			/* terminal size unavailable */
		}

		if (typeof this.internals.layoutRows === "function" && typeof this.internals.getVisualLayout === "function") {
			const layout = this.internals.getVisualLayout(layoutWidth);
			const cursorLine = this.cursorRow(layout);
			const offset = this.clampScroll(cursorLine, layout.rows.length, rows);
			const visible = this.internals.layoutRows(layout, offset, offset + rows, cursorLine);
			return { visible, hiddenBelow: Math.max(0, layout.rows.length - (offset + visible.length)) };
		}

		const layoutLines = this.internals.layoutText ? this.internals.layoutText(layoutWidth) : [];
		const cursorLine = Math.max(0, layoutLines.findIndex((line) => line.hasCursor));
		const offset = this.clampScroll(cursorLine, layoutLines.length, rows);
		const visible = layoutLines.slice(offset, offset + rows);
		return { visible, hiddenBelow: layoutLines.length - (offset + visible.length) };
	}

	private cursorRow(layout: VisualLayout): number {
		const found = this.internals.findCurrentVisualLine?.(layout);
		if (found !== undefined) return Math.max(0, found);
		const state = this.internals.state;
		if (!state) return 0;
		let row = layout.rows.findLastIndex(
			(r) => r.logicalLine === state.cursorLine && state.cursorCol >= r.startCol && state.cursorCol <= r.startCol + r.length,
		);
		if (row < 0) row = layout.rows.findLastIndex((r) => r.logicalLine === state.cursorLine);
		return Math.max(0, row);
	}

	private clampScroll(cursorLine: number, totalRows: number, rows: number): number {
		let offset = this.internals.scrollOffset;
		if (cursorLine < offset) offset = cursorLine;
		else if (cursorLine >= offset + rows) offset = cursorLine - rows + 1;
		offset = Math.max(0, Math.min(offset, Math.max(0, totalRows - rows)));
		this.internals.scrollOffset = offset;
		return offset;
	}

	/** Returns the row text (with the cursor drawn) and its visible width. */
	private renderRow(line: LayoutLine, contentWidth: number): [string, number] {
		let text = line.text;
		let cells = visibleWidth(text);

		if (line.hasCursor && line.cursorPos !== undefined) {
			const before = text.slice(0, line.cursorPos);
			const after = text.slice(line.cursorPos);
			// Zero-width marker so the TUI can park the hardware cursor here (IME).
			// renderFakeCursor lets the TUI drop the drawn cursor when showHardwareCursor is on.
			const marker = this.focused ? CURSOR_MARKER : "";

			if (after.length > 0) {
				const [first] = [...this.internals.segment(after, "grapheme")];
				const grapheme = first?.segment ?? "";
				text = `${before}${marker}${renderFakeCursor(grapheme)}${after.slice(grapheme.length)}`;
			} else {
				text = `${before}${marker}${renderFakeCursor(" ")}`;
				cells += 1;
			}
		}

		if (cells > contentWidth) {
			text = truncateToWidth(text, contentWidth);
			cells = contentWidth;
		}
		return [text, cells];
	}

	/** The equalizer + status word line shown above the frame while working. */
	private renderThinkingLine(width: number, now: number, theme: Theme): string {
		const elapsed = now - this.thinkingSince;
		const quiet = theme.getFgAnsi("dim");
		const accent = theme.getFgAnsi("accent");
		const bright = theme.getFgAnsi("text");
		const pulse = breathe(elapsed);

		// Low bars sit at the theme's dim colour and peak at the accent; the whole
		// meter breathes a little toward the text colour.
		const bars = equalizerBars(elapsed)
			.map(({ glyph, level }) => {
				const base = towardColor(quiet, accent, level, glyph);
				return pulse > 0.5 ? towardColor(accent, bright, (pulse - 0.5) * 2 * level, glyph) : base;
			})
			.join("");

		const activeTool = this.deps.getActiveTool();
		const word = activeTool
			? toolWord(activeTool)
			: THINKING_WORDS[Math.floor(elapsed / 2000) % THINKING_WORDS.length];
		const seconds = theme.fg("dim", ` ${formatDuration(Math.round(elapsed / 1000))}`);

		const line = ` ${bars} ${towardColor(accent, bright, pulse * 0.6, word)}${seconds}`;
		const pad = Math.max(0, width - visibleWidth(line));
		return line + " ".repeat(pad);
	}
}

export default FramedEditor;
