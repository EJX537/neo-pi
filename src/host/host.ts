/**
 * Runs the core against pi: one terminal-input listener feeds keys to the core's machine. pi's
 * own listeners run first, so the fullscreen viewport claims its keys (page up, transcript
 * search) before any binding sees them.
 *
 * Before each key the host matches pi's focused component to a context. A context is served by
 * its own surface or its nearest ancestor's. When the current context's surface owns the focused
 * component, the cursor stays put. Otherwise it follows, in order: the most recent earlier
 * context whose surface owns it, the home context, then the newest such surface. A component no
 * surface owns (pi's selectors, dialogs) gets every key untouched.
 *
 * Inside a context, focus.ts keeps which element is focused (a transcript cell, then an element
 * inside it) and tints it on the painted frame. What can take focus comes from focus providers.
 *
 * The host publishes where the cursor is (`subscribe` in surfaces.ts); it draws no indicator
 * itself. While pi's focus is on a component no context owns, the last position stands: pi
 * gives focus back to where it was when such a dialog closes. The TUI is pi's live renderer proxy, which `/settings` can switch to regular mode
 * without a session event, so fullscreen is checked per key. A throw here would reach pi's
 * uncaught-exception handler and exit, so errors become notifications.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import { type Component, type Editor, isKeyRelease, type TuiAltScreen } from "@earendil-works/pi-tui";
import { type Diagnostic, defaultTimeouts, type Timeouts, type HelpNode, Machine, type Outcome, type Position, registry } from "../core/index.ts";
import { gateEditorCursor } from "./editor-cursor.ts";
import { closeAutocomplete } from "./autocomplete.ts";
import { renderConsumedKey } from "./immediate.ts";
import { clearAttachHost, setAttachHost } from "./attach.ts";
import { Focus } from "./focus.ts";
import { Hint } from "./hint.ts";
import { replaceJumpHint } from "./jump-hint.ts";
import { isMainEditor, isPaste, keyOf } from "./keys.ts";
import { forgetNotices, record } from "../log/index.ts";
import { emitCommand, type KeyEvent, type ModesApi, type PiHost, publish, type Surface, surfaces } from "./surfaces.ts";

export class Host implements ModesApi {
	private readonly machine: Machine<PiHost>;
	private readonly hint: Hint;
	private readonly focusState: Focus;
	private editor: Editor | undefined;
	/** Removes the cursor gate from the editor it was installed on. */
	private ungateCursor: (() => void) | undefined;
	/** Identifies this host in the attachment registry. */
	private readonly attachOwner = {};
	/** Restores the jump-to-latest label on the renderer it was installed on. */
	private unjumpHint: (() => void) | undefined;
	private cursorShown: boolean | undefined;
	/** Milliseconds a pending sequence waits for its next key; 0 waits forever. */
	private timeouts: Timeouts = defaultTimeouts();
	private timer: ReturnType<typeof setTimeout> | undefined;

	/** `home` is where the cursor starts, and where it goes when focus lands on a shared component. */
	constructor(
		private readonly pi: ExtensionContext,
		private readonly tui: TuiAltScreen,
		private readonly home: string,
	) {
		this.hint = new Hint(pi.ui.theme);
		this.machine = new Machine<PiHost>(home, (diagnostics) => this.report("keys", diagnostics));
		this.focusState = new Focus(tui, pi.ui.theme, () => {
			const { context, mode } = this.machine.position();
			this.painting = true;
			try {
				this.path(context);
			} finally {
				this.painting = false;
			}
			return {
				context,
				selected: this.focusState.selection(context, mode, this.host()),
				region: this.surfaceFor(context)?.region?.(this.host()),
			};
		}, () => this.focusables(undefined, home), (message) => this.report("keys", [{ level: "warning", message }]));
		setAttachHost(this.attachOwner, { tui });
	}

	target(context = this.machine.position().context): Component | undefined {
		return this.path(context).at(-1);
	}

	/**
	 * The focus path; a context with an always-present cursor gets one first if it has none. A
	 * painted frame always asks the surface, so a cursor can follow what the frame added.
	 */
	path(context = this.machine.position().context): readonly Component[] {
		const path = this.focusState.prune(context, this.host());
		if ((path.length > 0 && !this.painting) || this.inEnsure) return path;
		this.inEnsure = true;
		try {
			this.ensureTarget(context);
		} finally {
			this.inEnsure = false;
		}
		return this.focusState.path(context);
	}

	/** Set while a surface's `ensureTarget` runs, which reads the path itself. */
	private inEnsure = false;

	setPath(path: readonly Component[], context = this.machine.position().context): void {
		if (this.painting) {
			this.focusState.setPathInFrame(path, context, this.host());
			return;
		}
		this.focusState.setPath(path, context, this.host());
		this.publish();
	}

	focusables(parent?: Component, context = this.machine.position().context): Component[] {
		return this.focusState.focusables(parent, context, this.host());
	}

	highlightRegions(on: boolean): void {
		this.focusState.highlightRegions(on);
	}

	flash(elements: readonly Component[], ms: number): void {
		this.focusState.flash(elements, ms);
	}

	flashText(rows: readonly { row: number; start: number; end: number }[], ms: number): void {
		this.focusState.flashText(rows, ms);
	}

	flashBackground(): string {
		return this.focusState.flashBackground();
	}

	setAnchor(context = this.machine.position().context): void {
		const mode = this.machine.modeOf(context);
		if (mode === undefined) throw new Error(`unknown context "${context}"`);
		this.focusState.setAnchor(context, mode);
	}

	clearAnchor(context = this.machine.position().context): void {
		this.focusState.clearAnchor(context);
	}

	selection(context = this.machine.position().context): Component[] {
		return this.focusState.selection(context, this.machine.modeOf(context) ?? "", this.host());
	}

	textOf(element: Component, context = this.machine.position().context): string {
		return this.focusState.text(element, context, this.host());
	}

	refreshFocus(): void {
		this.focusState.prune(this.machine.position().context, this.host());
		this.publish();
		this.tui.requestRender();
	}

	contentSpan(element: Component): { top: number; height: number } | undefined {
		return this.focusState.contentSpan(element);
	}

	viewport(): { top: number; height: number } | undefined {
		return this.focusState.viewport();
	}

	current() {
		return this.machine.position();
	}

	isOn(mode: string, context?: string): boolean {
		return this.machine.isOn(mode, context);
	}

	modeOf(context: string): string | undefined {
		return this.machine.modeOf(context);
	}

	pending(): string | undefined {
		return this.machine.pendingKeys();
	}

	help(position?: Position): HelpNode[] {
		return this.machine.help(position);
	}

	positions(): Position[] {
		return this.machine.positions();
	}

	labels(position: Position): { context: string; mode: string } {
		const { contexts, modes } = registry();
		return {
			context: contexts.get(position.context)?.label ?? position.context,
			mode: modes.get(position.mode)?.label ?? position.mode,
		};
	}

	enter(mode: string): void {
		this.machine.enter(mode);
		this.settled();
	}

	focus(context: string, mode?: string): void {
		this.machine.focus(context, mode);
		this.surfaceFor(context)?.focus?.(this.host());
		this.settled();
	}

	run(id: string): boolean {
		const command = registry().commands.get(id);
		if (!command) return false;
		this.cancel();
		let result: ReturnType<typeof command.run>;
		try {
			result = command.run(this.host() as never);
		} catch (error) {
			this.fail(error);
			return true;
		}
		this.settled();
		if (result instanceof Promise) result.catch((error: unknown) => this.fail(error));
		return result !== false;
	}

	back(): boolean {
		const moved = this.machine.back();
		if (moved) {
			this.surfaceFor(this.machine.position().context)?.focus?.(this.host());
			this.settled();
		}
		return moved;
	}

	/** Track pi's main editor; when pi or an extension replaces it, the cursor gate moves along. */
	private adoptEditor(component: Component | null | undefined): void {
		if (!isMainEditor(component) || component === this.editor) return;
		this.ungateCursor?.();
		this.editor = component;
		this.ungateCursor = gateEditorCursor(component, () => this.editorCursorShown());
		if (!this.ungateCursor) this.report("keys", [{ level: "warning", message: "pi-tui's Editor exposes no prompt layout: the prompt shows its cursor in every context" }]);
		this.tui.requestRender();
	}

	/**
	 * Start on a fullscreen renderer: `renderer` when pi has already built one (`/settings`
	 * switched from regular mode), else the live renderer behind the proxy.
	 */
	start(renderer: TuiAltScreen = this.tui): void {
		this.focusState.start();
		this.rendererStarted(renderer);
	}

	/**
	 * pi started another renderer (a `/settings` mode switch): what lives on one has to move to
	 * it. The component tree is the same, so the editor and its cursor gate stay put.
	 */
	rendererStarted(renderer: TuiAltScreen): void {
		this.adoptEditor(renderer.getFocusedComponent());
		this.adoptRenderer(renderer);
		this.publish();
	}

	private adoptRenderer(renderer: TuiAltScreen): void {
		this.unjumpHint?.();
		this.unjumpHint = replaceJumpHint(renderer, this.pi.ui.theme, this, "cell.last");
		if (!this.unjumpHint) this.report("keys", [{ level: "warning", message: "pi-tui's TuiAltScreen has no scrollToEndIndicator: the jump-to-latest pill keeps pi's key" }]);
	}

	stop(): void {
		clearAttachHost(this.attachOwner);
		this.ungateCursor?.();
		this.ungateCursor = undefined;
		this.unjumpHint?.();
		this.unjumpHint = undefined;
		this.clearTimeout();
		this.focusState.stop();
		this.hint.hide();
		publish(undefined);
	}

	/** Record each diagnostic under `source`; `fresh` forgets earlier notices and recompiles the keymap. */
	report(source: string, diagnostics: Diagnostic[], fresh = false): void {
		if (fresh) {
			forgetNotices();
			this.machine.position(); // recompile, reporting the keymap's diagnostics anew
			this.publish(); // labels may have changed
		}
		for (const { level, message } of diagnostics) record(level, source, message);
	}

	/**
	 * Errors before routing (a broken surface, say) let the key through, so pi stays usable; an
	 * error from a binding's command consumes the key it was bound to.
	 */
	handle(data: string): { consume: true } | undefined {
		if (isKeyRelease(data)) return undefined;
		let surface: Surface | undefined;
		try {
			surface = this.tui.mode === "fullscreen" ? this.sync() : undefined;
		} catch (error) {
			this.fail(error);
			return undefined;
		}
		if (!surface) {
			this.machine.cancel();
			this.hint.hide();
			// Regular mode leaves the transcript to the terminal: nothing modal applies there.
			if (this.tui.mode === "fullscreen") this.publish();
			else publish(undefined);
			return undefined;
		}
		let consumed = true;
		try {
			consumed = this.route(data, surface);
		} catch (error) {
			this.fail(error);
		}
		if (!consumed) return undefined;
		renderConsumedKey(this.tui);
		return { consume: true };
	}

	/** Point the cursor at the context pi's focus is in; the surface that serves it, or undefined. */
	private sync(): Surface | undefined {
		const focused = this.tui.getFocusedComponent();
		if (!focused) return undefined;
		this.adoptEditor(focused);
		const base = this.baseHost();
		const owns = (context: string) => {
			const surface = this.surfaceFor(context);
			return surface?.owns(focused, base) ? surface : undefined;
		};
		const current = owns(this.machine.position().context);
		if (current) return current;
		const candidates = [...this.machine.recent(), this.home, ...[...surfaces().surfaces.keys()].reverse()];
		for (const candidate of candidates) {
			if (!registry().contexts.has(candidate)) continue;
			const surface = owns(candidate);
			if (!surface) continue;
			this.machine.follow(candidate);
			this.settled();
			return surface;
		}
		return undefined;
	}

	/** True when the input is consumed. */
	private route(data: string, surface: Surface): boolean {
		const key = isPaste(data) ? undefined : keyOf(data);
		const event: KeyEvent = { data, key };
		if (key === undefined) {
			this.cancel();
			return surface.unbound?.(event, this.host()) ?? false;
		}
		const outcome: Outcome = this.machine.feed(key, this.host());
		switch (outcome.kind) {
			case "count":
				this.hint.hide();
				this.publish();
				this.armTimeout();
				return true;
			case "pending":
				this.hint.show(outcome.seq, outcome.next);
				this.publish();
				this.armTimeout();
				return true;
			case "ran":
				this.settled();
				emitCommand({
					seq: outcome.seq,
					command: outcome.command,
					description: registry().commands.get(outcome.command)?.description ?? outcome.command,
					at: outcome.at,
					count: outcome.count,
				});
				outcome.pending?.catch((error: unknown) => this.fail(error));
				return true;
			case "broken":
				this.settled();
				return true;
			case "declined":
			case "unbound":
				this.settled();
				return surface.unbound?.(event, this.host()) ?? false;
		}
	}

	private cancel(): void {
		this.machine.cancel();
		this.settled();
	}

	/** A key sequence ended, or the cursor moved: drop the pending wait, hide the hint, publish. */
	private settled(): void {
		this.clearTimeout();
		this.hint.hide();
		this.publish();
	}

	/** Set how long pending sequences wait for their next key; 0 waits forever. */
	setTimeouts(timeouts: Timeouts): void {
		this.timeouts = timeouts;
	}

	/**
	 * Each key of a sequence restarts the wait; when it runs out, the sequence is dropped. The
	 * leader alone has its own wait, so its hint can stay open while you read it.
	 */
	private armTimeout(): void {
		this.clearTimeout();
		const leaderOnly = this.machine.pendingKeys() === this.machine.alias("leader");
		const wait = leaderOnly ? this.timeouts.leader : this.timeouts.sequence;
		if (wait <= 0) return;
		this.timer = setTimeout(() => {
			this.timer = undefined;
			this.machine.cancel();
			this.settled();
			this.tui.requestRender();
		}, wait);
		this.timer.unref?.();
	}

	private clearTimeout(): void {
		if (this.timer !== undefined) clearTimeout(this.timer);
		this.timer = undefined;
	}

	/** Let the context's surface put the focus somewhere when it has none. Errors are reported, not thrown. */
	private ensureTarget(context: string): void {
		const surface = this.surfaceFor(context);
		if (!surface?.ensureTarget) return;
		try {
			surface.ensureTarget(this.host());
		} catch (error) {
			record("error", "keys", error instanceof Error ? error.message : String(error), error);
		}
	}

	/** Set while a painted frame moves the focus: a `setPath` it makes then skips scroll and repaint. */
	private painting = false;

	/**
	 * Whether the prompt draws its cursor: always outside fullscreen, where the prompt is the whole
	 * of the UI, else while the current context's surface sets `editorCursor`.
	 */
	private editorCursorShown(): boolean {
		if (this.tui.mode !== "fullscreen") return true;
		return this.surfaceFor(this.machine.position().context)?.editorCursor === true;
	}

	private publish(): void {
		this.focusState.dropStaleAnchors((context) => this.machine.modeOf(context));
		// The editor caches its output: redraw it when its cursor appears or goes.
		const shown = this.editorCursorShown();
		if (shown !== this.cursorShown) {
			this.cursorShown = shown;
			if (!shown && this.editor) closeAutocomplete(this.editor);
			this.tui.requestRender();
		}
		const position = this.machine.position();
		const labels = this.labels(position);
		publish({
			position,
			contextLabel: labels.context,
			modeLabel: labels.mode,
			modeColor: registry().modes.get(position.mode)?.color,
			target: this.focusState.target(position.context),
			pending: this.pendingLabel(),
		});
	}

	/** The count and the keys typed so far, as the indicator shows them: `5`, `5 g`, `ctrl+w`. */
	private pendingLabel(): string | undefined {
		const parts = [this.machine.pendingCount(), this.machine.pendingKeys()].filter((part) => part !== undefined);
		return parts.length > 0 ? parts.join(" ") : undefined;
	}

	/** The surface serving a context: its own, or its nearest ancestor's. */
	private surfaceFor(context: string): Surface | undefined {
		const { contexts } = registry();
		const seen = new Set<string>();
		for (let id: string | undefined = context; id !== undefined && !seen.has(id); id = contexts.get(id)?.parent) {
			seen.add(id);
			const surface = surfaces().surfaces.get(id);
			if (surface) return surface;
		}
		return undefined;
	}

	private fail(error: unknown): void {
		this.machine.cancel();
		this.settled();
		record("error", "keys", error instanceof Error ? error.message : String(error), error);
	}

	private baseHost(): Omit<PiHost, "position"> {
		return { modes: this, pi: this.pi, tui: this.tui, editor: this.editor };
	}

	private host(): PiHost {
		return { ...this.baseHost(), position: this.machine.position() };
	}
}
