/**
 * A buffer names the context its keys belong to, and that context is current while its window
 * is. pi keeps its focus in the prompt, so a window context stays current only if its surface
 * claims the prompt's editor; this one registers over the surface the caller made for the same
 * context and passes every hook it sets straight through, so no second focus system appears.
 *
 * The hooks are also where the window tree meets pi's theme: `ui.theme` is pi's live proxy, so
 * a separator drawn after this one capture follows `/theme`.
 */

import { isMainEditor } from "../host/keys.ts";
import { type PiHost, registerSurface, type Surface, surfaces } from "../host/surfaces.ts";
import { state } from "./state.ts";
import { listWins, windowOf } from "./windows.ts";

/** Make sure `context` has a surface that keeps it current while one of its windows has it. */
export function ensureSurface(context: string): void {
	const shared = surfaces();
	const mine = state().surfaces.get(context);
	const registered = shared.surfaces.get(context);
	if (mine && registered === mine.wrapper) return;
	const inner = registered === mine?.wrapper ? undefined : registered;
	const wrapper: Surface = {
		context,
		owns(component, host) {
			remember(host);
			if (inner?.owns?.(component, host)) return true;
			// pi's main editor before the window views: it can be the prompt window's view itself, and
			// every window context lives there while pi's focus stays in the prompt.
			if (isMainEditor(component)) return listWins().some((win) => win.buf.context === context);
			const showing = windowOf(component);
			return showing !== undefined && showing.buf.context === context;
		},
		focus(host) {
			remember(host);
			if (inner?.focus) inner.focus(host);
			else focusPrompt(host);
		},
		region(host) {
			remember(host);
			const region = inner?.region?.(host);
			if (region) return region;
			const current = state().current;
			return current?.buf.context === context ? current.view : undefined;
		},
		editorCursor: inner?.editorCursor,
		ensureTarget: inner?.ensureTarget && ((host) => inner?.ensureTarget?.(host)),
		unbound: inner?.unbound && ((event, host) => inner?.unbound?.(event, host) ?? false),
	};
	state().surfaces.set(context, { inner, wrapper });
	registerSurface(wrapper);
}

/** Keep the theme the separators draw with: pi's proxy, so it follows a change as it happens. */
function remember(host: Omit<PiHost, "position">): void {
	state().theme = host.pi.ui.theme;
}

/** Where a window context puts pi's focus: the prompt, which keeps the keys and the cursor. */
function focusPrompt(host: PiHost): void {
	if (host.editor) host.tui.setFocus(host.editor);
}
