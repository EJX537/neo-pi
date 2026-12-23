# neo-pi/patch

Shared monkey patching of pi internals. Extensions do not assign to pi prototypes
themselves; they add a layer to a target declared in `targets.ts`.

```ts
import { assistantUpdateContent, patch } from "neo-pi/patch";

const dispose = patch(assistantUpdateContent, {
	owner: "my-extension",       // one layer per owner; re-patching replaces it (reload-safe)
	order: 0,                    // higher runs outside lower
	around(next, message, isStreaming) {
		next(message, isStreaming);
		// ...read or rewrite `this`
	},
	onError(error) { /* optional; default: record it in the log */ },
});
// dispose?.() removes only this layer. `undefined` means pi no longer has the method.
```

## Rules

- **Patching something new:** check `targets.ts` first. If the method is missing, add a
  target there. Do not patch inline in an extension.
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
npm run sync           # tsconfig paths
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

| Target | Outermost → innermost |
|---|---|
| `UserMessageComponent.render` | `neo-pi.user-cell` (0) |
| `ToolExecutionComponent.render` | `tool-display.tool-rail` (50) |
| `AssistantMessageComponent.updateContent` | `neo-pi.blocks` (0); extensions register splitters through `registerBlockSplitter` instead |
| `TuiAltScreen.getSelectionColumns` | `neo-pi.copy` (10), `neo-pi.copy.table` (0) |
| `TuiAltScreen.getActiveSelectionText` | `neo-pi.copy.table` (0), `neo-pi.copy` (-10) |
| `TuiAltScreen.doRender` | `neo-pi.resize` (20), `neo-pi.copy` (-10), `neo-pi.focus` (-20) |
| `TuiAltScreen.applySelection` | `neo-pi.caret-cursor` (10), `neo-pi.copy` (-10) |
| `TuiAltScreen.applySelectionHighlight` | `neo-pi.copy.table` (0) |
| `ScrollView.updateLayout` | `neo-pi.focus` (0) |
| `Container.renderChildLines` | `neo-pi.attach` (0), `neo-pi.resize` (-10) |
| `TuiBase.handleTerminalInput` | `neo-pi.resize` (0) |
| `InteractiveMode.addMessageToChat` | `neo-pi.messages` (0) |

Splitters run highest `priority` first: neo-pi's code fences and tables (10), then mermaid's
diagrams (0).

On the selection targets, `selection-source` limits columns to a component's content before
`table-selection` cuts them to a cell, because the cut moves the selection it passes on. For
the copy, `table-selection` answers first for a selection that starts in a cell; otherwise
`selection-source` copies source text.

## Users

The layers on pi internals, by owner: `neo-pi/blocks` (the layer on `updateContent`),
`neo-pi/actions` (the right-click menu on each cell's
`handleMouse`, and the press claim around `dispatchMouseToLayout`), `neo-pi/user` (`neo-pi.user-cell`: the one layer that
calls the `registerUserCellRenderer` hook), `neo-pi/copy`
(table-selection, selection-source, and selection-paint: `TuiAltScreen.applySelection`, where a
selection reads the layout it is drawn on rather than `currentLayout`, which is the frame before), `neo-pi/defaults` (owner `neo-pi.caret-cursor`: the terminal's cursor at a message's caret, on the same target), `mermaid` (patch, debug), `neo-pi/ui` (pointer, glass,
float, live), `neo-pi/display` (`neo-pi.display.fallback-title`: the readable title on a tool pi draws
from its raw name; the thinking label is pi's own Markdown transformer, not a patch), `tool-display`
(user-message box, tool-rail), `pi-identity`,
`session-tree` (`showTreeSelector`) and `session-resume` (`showSessionSelector`), which replace pi's
pickers and call `next` to fall back to them, `neo-pi/reload` (owner `neo-pi.reload-hold`: the
refusal on `InteractiveMode.handleReloadCommand` and `AgentSession.reload` while a reload hold is
active), `neo-pi-statusline.early-mount` and `neo-pi-inline-editor.early-mount`, `neo-pi/wheel` (owner `neo-pi.wheel`), `neo-pi/focus` (owner `neo-pi.focus`: the tint on
`TuiAltScreen.applySearchHighlights`, the pointer's place on `TuiBase.dispatchMouseToOverlay`, and the scroll settle on `TuiAltScreen.doRender` and
`ScrollView.updateLayout`), `neo-pi/attach` (owner `neo-pi.attach`: `Container.renderChildLines`),
`neo-pi/resize` (owner `neo-pi.resize`: `TuiAltScreen.doRender`, `Container.renderChildLines` and
`TuiBase.handleTerminalInput`), `neo-pi/messages` (owner `neo-pi.messages`: `InteractiveMode.addMessageToChat`), and
`neo-pi/windows` (owner `neo-pi.windows`: `TuiAltScreen.setLayoutRoot`, plus the painted frame on
`TuiAltScreen.applySearchHighlights`, where it reads each window's place and size), and
`neo-pi/interactive.ts` (owner `neo-pi.interactive`: `InteractiveMode.init`, which keeps the
instance a preview reads its tool renderers from).

Not neo-pi/patch's business: `pi-workflows/entry.ts` mutes `process.emitWarning` for one call, and `nohang`
keeps its own state on `globalThis`.
