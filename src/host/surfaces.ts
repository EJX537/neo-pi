/**
 * How contexts meet pi: which focused component a context lives at, how to give it focus, and
 * what it does with keys no binding matched. The core knows none of this. Stored on globalThis
 * like the core registry, for the same reasons.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { Component, Editor, TuiAltScreen } from "@earendil-works/pi-tui";
import type { HelpNode, Position } from "../core/index.ts";
import { sharedState } from "../core/global.ts";
import { record } from "../log/index.ts";

export interface ModesApi {
	current(): Position;
	/** Whether `mode` is on in `context`, by default the current one. */
	isOn(mode: string, context?: string): boolean;
	/** The mode `context` is in, or would start in; undefined for an unknown context. */
	modeOf(context: string): string | undefined;
	/** The key sequence typed so far, while one is pending. */
	pending(): string | undefined;
	/** The binding tree at `position`, by default the cursor's: what the shortcut menu shows. */
	help(position?: Position): HelpNode[];
	/** Every context and mode that is on. */
	positions(): Position[];
	/** The registered labels for a position. */
	labels(position: Position): { context: string; mode: string };
	/** Switch mode in the current context. Throws when it is not on there. */
	enter(mode: string): void;
	/** Move to a context, giving it pi's focus, in `mode` or the one it was last in. Throws for an unknown id. */
	focus(context: string, mode?: string): void;
	/** Back to the previous context. False when there is none. */
	back(): boolean;
	/**
	 * Run the registered command `id` with the host a key gets, for input that is not a key, such as
	 * a click. False when no such command exists or it declined. Unlike a key, a declined command
	 * goes to no surface's `unbound`: the caller decides what the input does instead.
	 */
	run(id: string): boolean;
	/** The focused element in `context` (default: the current one), innermost; undefined when none. */
	target(context?: string): Component | undefined;
	/** The focus path in `context`, outermost first: the element, then each element focused inside it. */
	path(context?: string): readonly Component[];
	/**
	 * Focus `path` in `context` (default: the current one), scroll its innermost element into
	 * view and repaint. An empty path clears the focus. Throws when an element is not among the
	 * focusables at its level.
	 */
	setPath(path: readonly Component[], context?: string): void;
	/** The focusables one level inside `parent` (omit for the top level) in `context`, in screen order. */
	focusables(parent?: Component, context?: string): Component[];
	/**
	 * Start a selection in `context` (default: the current one) at its focused element. It spans
	 * from there to wherever the focus moves at the same level, and ends when the context leaves
	 * the mode it started in or `clearAnchor` is called. Throws when nothing is focused.
	 */
	setAnchor(context?: string): void;
	clearAnchor(context?: string): void;
	/** The selected elements in `context`, in screen order: the anchored range, else the focused element. */
	selection(context?: string): Component[];
	/** The plain text of an element, from focus providers or the rows it drew. */
	textOf(element: Component, context?: string): string;
	/** Turn the region highlight on or off: a tint over the component a whole context lives at. Off by default. */
	highlightRegions(on: boolean): void;
	/**
	 * Paint `elements` in the copy flash for `ms`, then back to the usual tint; an empty list does
	 * nothing. One timer requests the frame that ends it: nothing repeats.
	 */
	flash(elements: readonly Component[], ms: number): void;
	/**
	 * Paint a character range of the transcript in the copy flash for `ms`: each entry is a row of
	 * the scroll content and its display columns `[start, end)`. It replaces a running flash, as
	 * `flash` does; a list with no columns does nothing.
	 */
	flashText(rows: readonly { row: number; start: number; end: number }[], ms: number): void;
	/** The background SGR a copy flashes the terminal's background in, for a component that draws its own flash. */
	flashBackground(): string;
	/** For the provider registry: drop focus paths that are no longer valid, and repaint. */
	refreshFocus(): void;
	/** Where `element` sits in the transcript's scroll content, from its last render; undefined when not in it. */
	contentSpan(element: Component): { top: number; height: number } | undefined;
	/** The transcript's visible content rows. */
	viewport(): { top: number; height: number } | undefined;
}

/** What pi's host hands every command and surface hook. */
export interface PiHost {
	readonly modes: ModesApi;
	readonly pi: ExtensionContext;
	/** The host runs only in fullscreen mode, so this is the alt-screen TUI. */
	readonly tui: TuiAltScreen;
	/** pi's main editor, once it has had focus. */
	readonly editor: Editor | undefined;
	readonly position: Position;
}

export interface KeyEvent {
	/** The raw terminal input. */
	data: string;
	/** The key id, or undefined for a paste or input pi cannot name as one key. */
	key: string | undefined;
}

export interface Surface {
	/** The context this surface serves. */
	context: string;
	/** Whether the context can be current while `component` has pi's focus. */
	owns(component: Component, host: Omit<PiHost, "position">): boolean;
	/** Give the context pi's focus. Omit when it lives at a component that keeps focus anyway. */
	focus?(host: PiHost): void;
	/** Input no binding matched. True consumes it; otherwise it reaches pi. */
	unbound?(event: KeyEvent, host: PiHost): boolean;
	/** The component the whole context covers on screen, for the region highlight. */
	region?(host: PiHost): Component | undefined;
	/**
	 * Whether pi's prompt shows its cursor while this context is current. Only one cursor shows at
	 * a time, so the prompt's cursor is hidden in every context that does not set this.
	 */
	editorCursor?: boolean;
	/**
	 * Called before each frame while the context is current, and when a key finds no focus: put the
	 * focus on an element when it has none (a context with an always-present cursor), or move it
	 * along with what the frame shows. Keep it cheap.
	 */
	ensureTarget?(host: PiHost): void;
}

/**
 * Says what can take focus inside a context. Providers are asked from the highest priority down;
 * the first that returns a list answers, so an extension can add focusables (a provider for its
 * own components) or override the native ones (a higher priority for the same parent).
 */
export interface FocusProvider {
	/** Identifies the provider; registering the same id again replaces it. */
	id: string;
	/** The native providers use 0; extensions conventionally 50. */
	priority: number;
	/**
	 * The focusables one level inside `parent` in `context`, in screen order; `parent` is undefined
	 * for the context's top level. Return undefined to leave the answer to the next provider.
	 */
	children(parent: Component | undefined, context: string, host: PiHost): Component[] | undefined;
	/**
	 * The plain text of an element, for copying a selection. Return undefined to leave it to the
	 * next provider; without any, the rows the element drew are used.
	 */
	text?(element: Component, context: string, host: PiHost): string | undefined;
}

/** What a subscriber sees: where the cursor is. */
export interface ModeState {
	position: Position;
	/** Labels and style hint from the registered context and mode. */
	contextLabel: string;
	modeLabel: string;
	modeColor: string | undefined;
	/** The count and the keys typed so far (`5 g`), while a count or a sequence is pending. */
	pending: string | undefined;
	/** The focused element in the current context, innermost. */
	target: Component | undefined;
}

/** What an `onCommand` listener sees: a key sequence that ran a command. */
export interface CommandRun {
	/** The keys, as the key map names them: `j`, `space ?`, `ctrl+w l`. */
	seq: string;
	/** The command id. */
	command: string;
	description: string;
	/** Where the keys were bound: the position before the command ran. */
	at: Position;
	/** The count typed before the keys (`5` in `5j`), undefined when none was typed. */
	count?: number;
}

interface Surfaces {
	/** Survive a host replacement (`/reload`, a new session): subscribers keep their subscription. */
	listeners: Set<(state: ModeState | undefined) => void>;
	commandListeners: Set<(run: CommandRun) => void>;
	/** The last published state, for subscribers that join late. */
	state?: ModeState;
	/** First-registration order; later surfaces win when several own the focused component and no history decides. */
	surfaces: Map<string, Surface>;
	/** Set by the running host; absent outside a fullscreen session. */
	api?: ModesApi;
	focusProviders: Map<string, FocusProvider>;
}

const SURFACES = Symbol.for("pi.neo-pi.surfaces.v1");

export function surfaces(): Surfaces {
	return sharedState<Surfaces>(SURFACES, () => ({ surfaces: new Map(), listeners: new Set(), commandListeners: new Set(), focusProviders: new Map() }));
}

/** Store `value` under `id`; the returned function removes it, if it is still the one stored. */
function put<T>(map: Map<string, T>, id: string, value: T): () => boolean {
	map.set(id, value);
	return () => {
		if (map.get(id) !== value) return false;
		map.delete(id);
		return true;
	};
}

export function registerFocusProvider(provider: FocusProvider): () => void {
	const shared = surfaces();
	shared.focusProviders ??= new Map(); // shared state created by an older copy of this file
	const release = put(shared.focusProviders, provider.id, provider);
	shared.api?.refreshFocus();
	return () => {
		if (release()) shared.api?.refreshFocus();
	};
}

/** The registered providers, highest priority first; among equals, the latest registration first. */
export function focusProviders(): FocusProvider[] {
	const all = [...(surfaces().focusProviders ?? new Map()).values()];
	return all.map((p, i) => ({ p, i })).sort((a, b) => b.p.priority - a.p.priority || b.i - a.i).map(({ p }) => p);
}

/** Serve `context` with `surface`; the returned function removes it. */
export function registerSurface(surface: Surface): () => void {
	return put(surfaces().surfaces, surface.context, surface);
}

/**
 * Follow the cursor: `listener` gets the current state at once, then every change. The state is
 * undefined while no host runs (outside fullscreen, between sessions). The subscription outlives
 * a host replacement; call the returned function to end it.
 */
export function subscribe(listener: (state: ModeState | undefined) => void): () => void {
	const shared = surfaces();
	shared.listeners.add(listener);
	listener(shared.state);
	return () => {
		shared.listeners.delete(listener);
	};
}

/**
 * Hear every command a key sequence runs, after it ran. A command that declined its key, a broken
 * sequence and keys no binding matched are not reported: those reach pi. A command run through
 * `ModesApi.run` is not a key, and is not reported either. The subscription outlives a host
 * replacement; call the returned function to end it.
 */
export function onCommand(listener: (run: CommandRun) => void): () => void {
	const shared = surfaces();
	shared.commandListeners ??= new Set(); // shared state created by an older copy of this file
	shared.commandListeners.add(listener);
	return () => {
		shared.commandListeners.delete(listener);
	};
}

/** For the host: report a command a key ran. */
export function emitCommand(run: CommandRun): void {
	for (const listener of surfaces().commandListeners ?? []) {
		try {
			listener(run);
		} catch (error) {
			record("error", "keys", "a command listener threw", error);
		}
	}
}

/** For the host: publish a state change. Unchanged states are not re-sent. */
export function publish(state: ModeState | undefined): void {
	const shared = surfaces();
	if (sameState(shared.state, state)) return;
	shared.state = state;
	for (const listener of shared.listeners) {
		try {
			listener(state);
		} catch (error) {
			record("error", "keys", "a subscriber threw", error);
		}
	}
}

function sameState(a: ModeState | undefined, b: ModeState | undefined): boolean {
	if (a === undefined || b === undefined) return a === b;
	return (
		a.position.context === b.position.context &&
		a.position.mode === b.position.mode &&
		a.contextLabel === b.contextLabel &&
		a.modeLabel === b.modeLabel &&
		a.modeColor === b.modeColor &&
		a.pending === b.pending &&
		a.target === b.target
	);
}

/** The running host's api; undefined outside a fullscreen session. Look it up per call: a reload replaces it. */
export function getModes(): ModesApi | undefined {
	return surfaces().api;
}
