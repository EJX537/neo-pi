# neo-pi/patch

Shared monkey patching of pi internals. Extensions do not assign to pi prototypes
themselves; they add a layer to a target declared in `targets.ts`.

```ts
import { ToolExecutionComponent } from "@earendil-works/pi-coding-agent";
import { neo } from "neo-pi";

const dispose = neo.patch.patch(neo.patch.componentRender(ToolExecutionComponent.prototype), {
	owner: "my-extension",       // one layer per owner; re-patching replaces it (reload-safe)
	order: 0,                    // higher runs outside lower
	around(next, width) {
		const lines = next(width);
		// ...read `this`, or rewrite `lines`
		return lines;
	},
	onError(error) { /* optional; default: record it in the log */ },
});
// dispose?.() removes only this layer. `undefined` means pi no longer has the method.
```

## Rules

- **Patching something new:** check `targets.ts` first. If the method is missing, add a
  target there. `neo.patch` holds only some of the targets. An extension that needs another passes
  a target of its own, `{ id, host, key }`, as `session-tree` does. The `id` must be the one
  `targets.ts` uses for that method, `Class.method`, so both share one wrapper.
- **Duck typing, no version gates.** A target that resolves to a function is patched.
  The layer validates the private fields it reads and throws when they look wrong.
- **A throwing layer is dropped** for the rest of the process, and the call falls
  through to the rest of the chain. A throw from pi itself propagates.
- **The wrapper is never removed.** It lives on the method and reads its layers from
  `globalThis`, so `/reload` and multiple extensions share one wrapper.
- **Never patch a method through the TUI proxy.** `captureTui` hands back pi's proxy, and a
  write through it lands on the renderer that is live: `/settings` builds a new renderer for
  the other TUI mode, and the layer stops running. Declare the target on
  `TuiAltScreen.prototype` instead.
- **State a layer reads goes on `globalThis` too.** pi loads modules without a cache, so a
  reload or an in-process child session loads a fresh copy that re-registers the layer. A
  layer that closes over module-local state would then read a copy that never saw the UI
  session's `session_start`. See `neo-pi/src/actions/state.ts`.

## After a pi upgrade

```sh
npm install            # after package.json pins the new pi packages
npm run check:patches  # every target still resolves
npm test               # layers' own checks on private fields
```

## Shapes

| Shape | Example | How |
|---|---|---|
| Prototype method | `assistantUpdateContent` | constant target |
| Inherited method | `overlayMouseDispatch` (on `TuiBase`) | host is the parent prototype |
| Getter | `sessionSystemPrompt` | `accessor: "get"`; layers take no arguments, setter is kept |
| Renderer method | `tuiRender`, `tuiPrepareKitty` | constant target on `TuiAltScreen.prototype` |
| Live instance | `terminalWrite(tui)` | target factory; get the TUI with `captureTui(ctx.ui)` in `session_start`; the terminal outlives a TUI-mode switch |
| Unexported class | `wheelScrollNext(tui)` | host reached through a live instance's prototype |
| Optional method | `componentHandleMouse(proto)` | `fallback` stands in when the host has none |
| Async method | `interactiveInit` | `async around`, `await next()`; a rejection is not caught |
| Picker replacement | `showTreeSelector`, `showSessionSelector` | a layer that returns without `next` keeps pi's picker closed; `next(…)` opens it, for example in regular mode |
| Read only | `interactiveToolDefinition` | no layer; `original` gives pi's method, called with another `this` |
| Refusal | `interactiveReloadCommand`, `sessionReload` | return without `next`; a layer that throws before `next` is dropped, and pi's method runs |

If a target sits on a prototype that does not own the method, the innermost layer calls
the parent's method as it is at call time. A later patch on the parent still runs.

## Layer order on shared targets

Equal orders run the later registration outside. `=` joins owners of the same order.

| Target | Outermost → innermost |
|---|---|
| `UserMessageComponent.render` | `neo-pi.user-cell` (0) |
| `ToolExecutionComponent.render` | `tool-display.tool-rail` (50) |
| `AssistantMessageComponent.updateContent` | `neo-pi.blocks` (0); extensions register splitters through `registerBlockSplitter` instead |
| `TuiAltScreen.getSelectionColumns` | `neo-pi.copy` (10), `neo-pi.copy.table` (0) |
| `TuiAltScreen.getActiveSelectionText` | `neo-pi.copy.table` (0), `neo-pi.copy` (-10) |
| `TuiAltScreen.doRender` | `neo-pi.resize` (20), `session-tree.history` (10), `neo-pi.copy` (-10), `neo-pi.focus` (-20) |
| `TuiAltScreen.applySearchHighlights` | `neo-pi.windows` = `neo-pi.focus` (0) |
| `TuiAltScreen.dispatchMouseToLayout` | `neo-pi.windows` = `neo-pi.actions` (0) |
| `TuiBase.dispatchMouseToOverlay` | `tui.pointer` = `neo-pi.focus` (0) |
| `TuiBase.compositeLineAt` | `neo-pi.windows` (1), `tui.glass` (0) |
| `TuiAltScreen.applySelection` | `neo-pi.caret-cursor` (10), `neo-pi.copy` (-10) |
| `TuiAltScreen.applySelectionHighlight` | `neo-pi.copy.table` (0) |
| `ScrollView.updateLayout` | `neo-pi.focus` = `session-tree.history` (0) |
| `Container.renderChildLines` | `neo-pi.attach` (0), `neo-pi.resize` (-10) |
| `TuiBase.handleTerminalInput` | `neo-pi.resize` (0) |
| `InteractiveMode.addMessageToChat` | `neo-pi.messages` = `session-tree.timeline` = `neo-pi-inline-editor.submitted` (0) |
| `InteractiveMode.renderSessionEntries` | `session-tree.history` = `session-tree.timeline` (0) |
| `InteractiveMode.switchTuiMode` | `neo-pi.windows` = `session-tree.history` = `neo-pi-inline-editor.mode` (0) |
| `InteractiveMode.init` | `neo-pi.interactive` = `neo-pi-statusline.early-mount` = `neo-pi-inline-editor.early-mount` (0) |

Splitters run highest `priority` first: neo-pi's code fences and tables (10), then mermaid's
diagrams (0).

On the selection targets, `neo-pi.copy` limits columns to a component's content before
`neo-pi.copy.table` cuts them to a cell, because the cut moves the selection it passes on. For
the copy, `neo-pi.copy.table` answers first for a selection that starts in a cell; otherwise
`neo-pi.copy` copies source text.

## Users

The layers in neo-pi, by owner. The files are under `src/`.

| Owner | File | What it layers on |
|---|---|---|
| `neo-pi.blocks` | `blocks/layer.ts` | `AssistantMessageComponent.updateContent` |
| `neo-pi.actions` | `actions/hover.ts` | each cell's `handleMouse`, for the right-click menu, and `dispatchMouseToLayout`, for the press claim |
| `neo-pi.user-cell` | `user/layer.ts` | `UserMessageComponent.render`: the one layer that calls the `registerUserCellRenderer` hook |
| `neo-pi.copy` | `copy/selection.ts` | the selection's columns and text; `applySelection`, where a selection reads the layout it is drawn on; `doRender`, which keeps a selection on its text through a resize |
| `neo-pi.copy.table` | `copy/table.ts` | the private selection methods in `selectionTargets`, `applySelectionHighlight` and `hasOverlay` |
| `neo-pi.caret-cursor` | `defaults/caret-cursor.ts` | `applySelection`: the terminal's cursor at a message's caret |
| `neo-pi.focus` | `host/focus.ts` | `applySearchHighlights` (the tint), `dispatchMouseToOverlay` (the pointer's place), `doRender` and `ScrollView.updateLayout` (the scroll settle) |
| `neo-pi.attach` | `host/attach.ts` | `Container.renderChildLines` |
| `neo-pi.renderer` | `host/renderer.ts` | `TuiBase.start` |
| `neo-pi.resize` | `resize/index.ts` | `doRender`, `Container.renderChildLines` and `handleTerminalInput` |
| `neo-pi.windows` | `windows/mount.ts` | the six targets in `docs/windows.md`, "Leaving fullscreen", and the `render` of the dock's part above the prompt |
| `neo-pi.live` | `live/layer.ts` | `applyLineResets` and `prepareTextLine` |
| `neo-pi.notices` | `notices/source.ts` | `showError`, `showWarning` and `showStatus` |
| `neo-pi.wheel` | `wheel/index.ts` | `parseSgrMouseEvent` and `WheelScrollAccelerator.next` |
| `neo-pi.display.fallback-title` | `display/fallback-title.ts` | `ToolExecutionComponent.createCallFallback`; the thinking label is pi's own Markdown transformer, not a patch |
| `neo-pi.interactive` | `patch/interactive.ts` | `InteractiveMode.init`, which keeps the instance a preview reads its tool renderers from |
| `neo-pi.messages` | `patch/messages.ts` | `InteractiveMode.addMessageToChat` |
| `neo-pi.reload-hold` | `patch/reload.ts` | `handleReloadCommand` and `AgentSession.reload`: the refusal while a reload hold is active |
| `tui.pointer`, `tui.glass` | `ui/pointer.ts`, `ui/glass.ts` | `dispatchMouseToOverlay`, and `compositeLineAt` |

The layers in other extensions:

| Owner | What it layers on |
|---|---|
| `tool-display.tool-rail`, `tool-display.skill` | a tool cell's `render`; a skill cell's `render` and `handleMouse` |
| `session-tree`, `session-resume` | `showTreeSelector` and `showSessionSelector`: they replace pi's pickers and call `next` to fall back to them |
| `session-tree.history` | `renderSessionEntries`, `renderKeptEntriesBelowNotice`, `switchTuiMode`, `doRender`, and `ScrollView`'s `updateLayout`, `scrollBy` and `scrollToStart` |
| `session-tree.timeline` | `addMessageToChat`, `renderSessionEntries` and `InteractiveMode.stop` |
| `neo-pi-inline-editor.submitted`, `.mode`, `.early-mount` | `addMessageToChat`, `updatePendingMessagesDisplay` and `getUserInput`; `switchTuiMode`; `InteractiveMode.init` |
| `neo-pi-statusline.early-mount` | `InteractiveMode.init` |
| `mermaid.debug` | the terminal's `write`, while its debug log is on |
| `pi-identity` | `_preparePromptAndToolLoadout` and `systemPrompt` on `AgentSession` |

Not neo-pi/patch's business: `pi-workflows/src/entry.ts` mutes `process.emitWarning` for one call, and `nohang`
keeps its own state on `globalThis`.
